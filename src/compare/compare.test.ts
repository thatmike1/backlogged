import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackloggedRegistry } from "../actions.js";
import * as db from "../db/index.js";
import { emptyMetadata, type GameData, type GameStatus } from "../types/index.js";
import { createDiscovery } from "../../discovery/actions.js";
import { createComparison } from "./actions.js";
import { calibrated, fit, nextPair, standings, type Vote } from "./model.js";

function game(igdbId: number, name: string): GameData {
  return {
    igdbId, name, slug: `game-${igdbId}`, summary: null, storyline: null, coverUrl: null, releaseDate: null,
    rating: null, ratingCount: null, genres: [], themes: [], platforms: [], gameModes: [], similarGames: [],
    metadata: emptyMetadata,
  };
}

function setup(shelf: [number, string, GameStatus, number | null][]) {
  const store = db.getDb(":memory:");
  for (const [igdbId, name, status, userRating] of shelf) {
    const id = db.upsertGame(store, game(igdbId, name));
    db.addToLibrary(store, id, status, { userRating });
  }
  const discovery = createDiscovery(store, async () => []);
  const registry = createBackloggedRegistry(store, {
    source: { searchGames: async () => [], getGameById: async () => null, getGamesByIds: async () => [] },
    extend: () => [...discovery.actions, ...createComparison(store, () => 0.25)],
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const run = (name: string, input: object = {}) => Promise.resolve().then(() => registry.run(name, input, undefined)) as Promise<any>;
  return { store, run };
}

const shelf = [
  { id: 1, rating: 8.5 }, { id: 2, rating: 9 }, { id: 3, rating: 9 }, { id: 4, rating: 9 },
  { id: 5, rating: 7 }, { id: 6, rating: 10 }, { id: 7, rating: 4 },
];
const win = (left: number, right: number): Vote => ({ left, right, outcome: "left" });
const strength = (votes: Vote[], id: number) => standings(shelf, votes).find((game) => game.id === id)!.strength;

test("with no votes every game sits exactly at its rating", () => {
  for (const game of standings(shelf, [])) assert.equal(game.strength, game.rating);
});

test("a few consistent votes move an 8.5 above a 9", () => {
  const three = [win(1, 2), win(1, 2), win(1, 2)];
  assert.ok(strength(three, 1) > strength(three, 2));
  // it does not jump past the 9s it never met, nor past the 10
  assert.ok(strength(three, 1) < strength(three, 3));
  assert.ok(strength(three, 1) < strength(three, 6));
});

test("one stray vote moves games closer but does not flip the list", () => {
  // every pair rated apart stays in rating order; only games that shared a rating may swap among themselves
  for (const votes of [[win(1, 2)], [win(5, 2)], [win(7, 6)]]) {
    const ranked = standings(shelf, votes);
    for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1]!.rating >= ranked[i]!.rating, JSON.stringify(votes));
  }
  assert.ok(strength([win(5, 2)], 5) > 7 && strength([win(5, 2)], 2) < 9);
});

test("about equal pulls two games together without ordering them", () => {
  const tie: Vote = { left: 1, right: 2, outcome: "equal" };
  assert.ok(strength([tie], 1) > 8.5 && strength([tie], 2) < 9);
  assert.ok(strength([tie], 1) < strength([tie], 2));
  // swapping sides of a tie changes nothing
  assert.equal(strength([tie], 1), strength([{ left: 2, right: 1, outcome: "equal" }], 1));
});

test("the calibrated score stays on 1-10 and the worst game keeps its own rating", () => {
  const losses = [win(5, 7), win(1, 7), win(2, 7)];
  const worst = strength(losses, 7);
  assert.ok(worst < 4 && worst > 3, `worst game sits near its 4, got ${worst}`);
  assert.equal(calibrated(12.3), 10);
  assert.equal(calibrated(0.2), 1);
  assert.equal(calibrated(8.64), 8.6);
});

test("the next pair is the one most likely in the wrong order, never a skipped or just-asked pair", () => {
  const key = (pair: [number, number] | null) => pair && [...pair].sort().join(":");
  const games = [{ id: 1, rating: 9 }, { id: 2, rating: 8.5 }, { id: 3, rating: 5 }];
  const model = fit(games, []);
  assert.equal(key(nextPair(model, [], () => 0.25)), "1:2");
  assert.equal(key(nextPair(model, [{ left: 2, right: 1, outcome: "skip" }], () => 0.25)), "2:3");
  assert.equal(key(nextPair(model, [], () => 0.25, [2, 1])), "2:3");
});

test("comparison actions vote, undo and report standings apart from the ratings", async () => {
  const { store, run } = setup([
    [11, "Eight and a half", "played", 8.5],
    [12, "Nine", "played", 9],
    [13, "Unrated", "played", null],
  ]);
  const first = await run("comparison.next");
  assert.deepEqual([first.pair.left.igdbId, first.pair.right.igdbId].sort(), [11, 12]);
  assert.equal("userRating" in first.pair.left, false);
  await assert.rejects(run("comparison.vote", { left: 11, right: 13, outcome: "left" }), /rating/);

  const before = await run("comparison.standings");
  assert.equal((await run("comparison.vote", { left: 11, right: 12, outcome: "left" })).votes, 1);
  const standings = await run("comparison.standings");
  // one vote narrows the gap without flipping it
  assert.deepEqual(standings.games.map((row: { igdbId: number }) => row.igdbId), [12, 11]);
  assert.ok(standings.games[1].strength > 8.5 && standings.games[0].strength < 9);
  assert.equal(db.getLibrary(store).find(({ game }) => game.igdbId === 11)?.userRating, 8.5);

  const undone = await run("comparison.undo");
  assert.equal(undone.undone.outcome, "left");
  assert.deepEqual(await run("comparison.standings"), before);
  assert.equal(undone.votes, 0);
  assert.equal((await run("comparison.undo")).undone, null);
});

test("unrated queue puts played games first and leaves wishlist and never-for-me out", async () => {
  const { run } = setup([
    [21, "Backlog", "backlog", null],
    [22, "Played", "played", null],
    [23, "Wished", "wishlist", null],
    [24, "Never", "skipped", null],
    [25, "Dropped", "dropped", null],
    [26, "Rated", "played", 7],
  ]);
  const queue = await run("recall.unrated");
  assert.deepEqual(queue.entries.map((entry: { game: { igdbId: number } }) => entry.game.igdbId), [22, 25, 21]);
  assert.deepEqual(queue.entries.map((entry: { ask: string }) => entry.ask), ["rate", "rate", "clarify"]);
  assert.deepEqual([queue.rate, queue.clarify], [2, 1]);
});

test("open recommendations off the shelf feed the Suggested queue until answered", async () => {
  const { store, run } = setup([[31, "Shelved", "backlog", null]]);
  const loose = db.upsertGame(store, game(32, "Suggested"));
  const shelved = db.getGameByIgdbId(store, 31)!.id;
  const open = db.logRecommendation(store, loose, "tracker: maybe");
  db.logRecommendation(store, shelved, "tracker: on the shelf already");
  const batch = await run("recall.batch", { mode: "recommended" });
  assert.deepEqual(batch.games.map((item: { igdbId: number; recommendation: { id: number } }) =>
    [item.igdbId, item.recommendation.id]), [[32, open]]);
  await run("recommendation.respond", { id: open, response: "maybe_later" });
  assert.equal((await run("recall.batch", { mode: "recommended" })).games.length, 0);
});
