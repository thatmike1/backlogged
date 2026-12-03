import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackloggedRegistry } from "../actions.js";
import * as db from "../db/index.js";
import { emptyMetadata, type GameData, type GameStatus } from "../types/index.js";
import { createDiscovery } from "../../discovery/actions.js";
import { createComparison } from "./actions.js";
import { calibrated, fit, LEVEL, nextPair, probe, promotable, RECENT, standings, type Outcome, type Rated, type Vote } from "./model.js";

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
  const votes = (count: number) => Array.from({ length: count }, () => win(1, 2));
  const round = (value: number) => Math.round(value * 100) / 100;
  // one narrows the gap, two bring them exactly level, three flip them
  assert.deepEqual([round(strength(votes(1), 1)), round(strength(votes(1), 2))], [8.63, 8.87]);
  assert.ok(Math.abs(strength(votes(2), 1) - strength(votes(2), 2)) < 1e-9);
  assert.ok(strength(votes(3), 1) > strength(votes(3), 2));
  // it does not jump past the 9s it never met, nor past the 10
  assert.ok(strength(votes(3), 1) < strength(votes(3), 3));
  assert.ok(strength(votes(3), 1) < strength(votes(3), 6));
});

test("against different 9s, an 8.5 needs four wins to pass the ones it beat and five to pass the rest", () => {
  const games = [{ id: 1, rating: 8.5 }, ...[2, 3, 4, 5, 6, 7].map((id) => ({ id, rating: 9 }))];
  const beat = (count: number) => standings(games, Array.from({ length: count }, (_, i) => win(1, 2 + i)));
  const place = (count: number) => beat(count).findIndex(({ id }) => id === 1);
  const three = beat(3);
  assert.ok(Math.abs(three.find(({ id }) => id === 1)!.strength - three.find(({ id }) => id === 2)!.strength) < 1e-9);
  assert.equal(place(4), 2);
  assert.equal(place(5), 0);
});

test("one stray vote moves games closer but does not flip the list", () => {
  // every pair rated apart stays in rating order; only games that shared a rating may swap among themselves
  for (const votes of [[win(1, 2)], [win(5, 2)], [win(7, 6)]]) {
    const ranked = standings(shelf, votes);
    for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1]!.rating >= ranked[i]!.rating, JSON.stringify(votes));
  }
  assert.ok(strength([win(5, 2)], 5) > 7 && strength([win(5, 2)], 2) < 9);
});

test("the stray-vote guarantee holds down to half a point and no further", () => {
  // one vote moves each game BETA * TAU^2 / 2 = 0.125 toward the other, so a gap of 0.25 ends exactly level
  const close = [{ id: 1, rating: 9.75 }, { id: 2, rating: 10 }];
  const level = fit(close, [win(1, 2)]).mean;
  assert.ok(Math.abs(level[0]! - level[1]!) < 1e-9);
  const apart = [{ id: 1, rating: 9.5 }, { id: 2, rating: 10 }];
  const kept = fit(apart, [win(1, 2)]).mean;
  assert.ok(kept[1]! - kept[0]! > 0.2);
});

test("an exact tie keeps the higher rating first, whatever the solver's last digits", () => {
  // eight wins of a 7 over a 9 put both exactly at 8; the 9 stays first on the rating tiebreak
  for (const [low, high, count] of [[7, 9, 8], [8.5, 9, 2], [7, 8.75, 7], [3, 10, 28]] as const) {
    const games = [{ id: 1, rating: low }, { id: 2, rating: high }];
    assert.equal(standings(games, Array.from({ length: count }, () => win(1, 2)))[0]!.id, 2, `${low} vs ${high}`);
  }
  // the same tie reached through a third game, where the solver's leftover lands on the other side
  const three = [{ id: 1, rating: 8.5 }, { id: 2, rating: 9 }, { id: 3, rating: 1 }];
  const votes: Vote[] = [win(1, 2), win(1, 2), { left: 1, right: 3, outcome: "equal" }, { left: 2, right: 3, outcome: "equal" }];
  assert.equal(standings(three, votes)[0]!.id, 2);
});

test("about equal pulls two games together without ordering them", () => {
  const tie: Vote = { left: 1, right: 2, outcome: "equal" };
  assert.ok(strength([tie], 1) > 8.5 && strength([tie], 2) < 9);
  assert.ok(strength([tie], 1) < strength([tie], 2));
  // games half a point apart are already "about equal", so one such answer moves them only a little
  assert.ok(strength([tie], 2) - strength([tie], 1) > 0.4);
  // swapping sides of a tie changes nothing
  assert.equal(strength([tie], 1), strength([{ left: 2, right: 1, outcome: "equal" }], 1));
});

test("the calibrated score stays on 1-10 and the lowest game stays anchored near its rating", () => {
  const losses = [win(5, 7), win(1, 7), win(2, 7)];
  const worst = strength(losses, 7);
  assert.ok(worst < 4 && worst > 3, `lowest game sits near its 4, got ${worst}`);
  assert.equal(calibrated(12.3), 10);
  assert.equal(calibrated(0.2), 1);
  assert.equal(calibrated(8.64), 8.6);
});

test("the fit lands on the mode even under many lopsided votes", () => {
  const pair = [{ id: 1, rating: 3 }, { id: 2, rating: 10 }];
  let previous = 3;
  for (const count of [1, 10, 40, 41, 42, 60, 116, 200, 252, 300, 400]) {
    const votes = Array.from({ length: count }, () => win(1, 2));
    const { mean } = fit(pair, votes);
    const { gradient } = probe(pair, votes, mean);
    assert.ok(Math.max(...gradient.map(Math.abs)) < 1e-6, `stationary after ${count} votes`);
    // more wins never pull the 3 back down
    assert.ok(mean[0]! > previous, `${count} wins move the 3 up`);
    previous = mean[0]!;
  }
  // a pile of "about equal" between a 1 and a 10 pulls them together, never apart, and stays finite
  const level = fit([{ id: 1, rating: 1 }, { id: 2, rating: 10 }], Array.from({ length: 10000 }, (): Vote => ({ left: 1, right: 2, outcome: "equal" }))).mean;
  assert.ok(level[0]! > 1 && level[1]! < 10 && level[0]! < level[1]!);
  // a broken input fails loudly instead of returning NaN strengths
  assert.throws(() => fit([{ id: 1, rating: Number.NaN }, { id: 2, rating: 9 }], [win(1, 2)]));
  const library = [{ id: 1, rating: 1 }, ...Array.from({ length: 24 }, (_, i) => ({ id: i + 2, rating: 10 }))];
  const votes = library.slice(1).flatMap(({ id }) => Array.from({ length: 5 }, () => win(1, id)));
  const { mean } = fit(library, votes);
  assert.ok(Math.max(...probe(library, votes, mean).gradient.map(Math.abs)) < 1e-6);
});

test("the covariance is the inverse of the negative Hessian at the mode", () => {
  const votes: Vote[] = [win(1, 2), win(1, 2), { left: 2, right: 5, outcome: "equal" }, win(7, 6), win(3, 1)];
  const games: Rated[] = shelf;
  const { mean, covariance } = fit(games, votes);
  const n = games.length;
  const step = 1e-5;
  // negative Hessian by central differences of the gradient, times the covariance, should be the identity
  const hessian = Array.from({ length: n }, (_, column) => {
    const up = Float64Array.from(mean);
    const down = Float64Array.from(mean);
    up[column]! += step;
    down[column]! -= step;
    const high = probe(games, votes, up).gradient;
    const low = probe(games, votes, down).gradient;
    return Array.from({ length: n }, (_, row) => -(high[row]! - low[row]!) / (2 * step));
  });
  for (let row = 0; row < n; row += 1) {
    for (let column = 0; column < n; column += 1) {
      let product = 0;
      for (let k = 0; k < n; k += 1) product += hessian[k]![row]! * covariance[k * n + column]!;
      assert.ok(Math.abs(product - (row === column ? 1 : 0)) < 1e-5, `entry ${row},${column}: ${product}`);
    }
  }
});

const key = (pair: [number, number] | null) => pair && [...pair].sort((a, b) => a - b).join(":");
type Asked = { left: number; right: number; outcome: Outcome | "skip" };

test("the next pair is the one most likely in the wrong order, never a skipped pair, the just-asked one last", () => {
  const games = [{ id: 1, rating: 9 }, { id: 2, rating: 8.5 }, { id: 3, rating: 8 }];
  const model = fit(games, []);
  assert.equal(key(nextPair(model, [], () => 0.25)), "1:2");
  assert.equal(key(nextPair(model, [{ left: 2, right: 1, outcome: "skip" }], () => 0.25)), "2:3");
  assert.equal(key(nextPair(model, [], () => 0.25, [2, 1])), "2:3");
  // games far apart are not worth asking about
  assert.equal(nextPair(fit([{ id: 1, rating: 9 }, { id: 2, rating: 4 }], []), [], () => 0.25), null);
  // with only one pair, the just-asked pair comes back rather than nothing
  const two = [{ id: 1, rating: 8.5 }, { id: 2, rating: 9 }];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "left" }];
  assert.equal(key(nextPair(fit(two, [win(1, 2)]), history, () => 0.25, [1, 2])), "1:2");
});

test("without an explicit avoid the latest pair is not asked back to back", () => {
  const games = [{ id: 1, rating: 9 }, { id: 2, rating: 9 }, { id: 3, rating: 8.5 }];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "left" }];
  assert.notEqual(key(nextPair(fit(games, [win(1, 2)]), history, () => 0.25)), "1:2");
});

test("standings count only the votes the fit uses", () => {
  const votes: Vote[] = [win(1, 999), win(1, 1), win(1, 2)];
  const row = standings(shelf, votes).find(({ id }) => id === 1)!;
  assert.equal(row.votes, 1);
  assert.equal(row.strength, strength([win(1, 2)], 1));
});

/** a simulated Mike: answers from true values, decisively when they differ by at least `margin`, else "equal" */
function session(games: Rated[], truth: Map<number, number>, questions: number, margin = 0.2) {
  const history: Asked[] = [];
  let avoid: [number, number] | undefined;
  for (let asked = 0; asked < questions; asked += 1) {
    const decided = history.flatMap(({ left, right, outcome }) => outcome === "skip" ? [] : [{ left, right, outcome }]);
    const pair = nextPair(fit(games, decided), history, () => 0.5, avoid);
    if (!pair) break;
    const [left, right] = pair;
    const gap = truth.get(left)! - truth.get(right)!;
    history.push({ left, right, outcome: Math.abs(gap) < margin ? "equal" : gap > 0 ? "left" : "right" });
    avoid = pair;
  }
  return history as Vote[];
}

test("on a shelf full of tied ratings, a game rated too low is caught early", () => {
  // his shelf has hundreds of same-rated pairs; every other question goes to pairs rated apart
  const games: Rated[] = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, rating: 10 })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: 200 + i, rating: 9 })),
    { id: 300, rating: 8.5 },
    ...Array.from({ length: 6 }, (_, i) => ({ id: 400 + i, rating: 8.5 })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: 500 + i, rating: 8 })),
  ];
  const truth = new Map(games.map(({ id, rating }) => [id, id === 300 ? 9.5 : rating]));
  const votes = session(games, truth, 60);
  const ranked = standings(games, votes);
  const place = ranked.findIndex(({ id }) => id === 300);
  const firstNine = ranked.findIndex(({ rating }) => rating === 9);
  assert.ok(place < firstNine, `the underrated 8.5 sits above the 9s after 60 questions (place ${place}, first 9 at ${firstNine})`);
});

test("a pair answered about equal is not asked again while it stays level, so a small pool runs out", () => {
  const games: Rated[] = [{ id: 1, rating: 10 }, { id: 2, rating: 10 }, { id: 3, rating: 10 }];
  const votes = session(games, new Map(games.map(({ id }) => [id, 10])), 50);
  assert.equal(votes.length, 3);
  assert.ok(votes.every(({ outcome }) => outcome === "equal"));
});

test("an 8.5 and a 9 answered about equal are not asked again", () => {
  const games: Rated[] = [{ id: 1, rating: 8.5 }, { id: 2, rating: 9 }, { id: 3, rating: 6 }];
  const history: Vote[] = [{ left: 1, right: 2, outcome: "equal" }];
  assert.equal(nextPair(fit(games, history), history, () => 0.5), null);
  assert.ok(LEVEL > 0.5);
});

test("an upset answered about equal afterwards is no longer a rematch", () => {
  const games: Rated[] = [{ id: 1, rating: 8 }, { id: 2, rating: 9.25 },
    ...Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, rating: 5 }))];
  // the upset, then "about equal", then five questions elsewhere: an odd turn, where a rematch would go first
  const elsewhere = Array.from({ length: 5 }, (_, i): Vote => ({ left: 10 + 2 * i, right: 11 + 2 * i, outcome: "equal" }));
  const history: Vote[] = [win(1, 2), { left: 1, right: 2, outcome: "equal" }, ...elsewhere];
  const model = fit(games, history);
  assert.ok(model.mean[1]! - model.mean[0]! > LEVEL, "still apart, so only the rematch rule could bring it back");
  assert.notEqual(key(nextPair(model, history, () => 0.5)), "1:2");
});

test("a pair that went back and forth fades as a rematch; an exact tie against the votes comes back", () => {
  const fives = Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, rating: 5 }));
  // filler among the 5s, so the pairs under test are off cooldown and the next turn is odd
  const filler = (count: number) => Array.from({ length: count }, (_, i): Vote => ({ left: 10 + 2 * i, right: 11 + 2 * i, outcome: "equal" }));
  // 1 beat 2 three to two, but game 3 says 2 > 3 > 1, so the fit puts 2 above 1 against the pair's own net;
  // four of those five votes cancelled out, so the pair is discounted like one asked four times
  const tens: Rated[] = [{ id: 1, rating: 10 }, { id: 2, rating: 10 }, { id: 3, rating: 10 }, ...fives];
  const side = [win(2, 3), win(2, 3), win(3, 1), win(3, 1), win(2, 3), win(3, 1)];
  const split = [win(1, 2), win(2, 1), win(1, 2), win(2, 1), win(1, 2), ...side, ...filler(6)];
  const model = fit(tens, split);
  assert.ok(model.mean[1]! > model.mean[0]!);
  assert.notEqual(key(nextPair(model, split, () => 0.5)), "1:2");
  // eight wins of a 1 over a 3 leave them exactly level; the 3 shows first on its rating, against every vote,
  // so the pair comes back whichever side of zero the solver's last digits land
  const low: Rated[] = [{ id: 1, rating: 1 }, { id: 2, rating: 3 }, ...fives];
  const upsets = [...Array.from({ length: 8 }, () => win(1, 2)), ...filler(7)];
  assert.equal(standings(low, upsets).find(({ id }) => id === 1 || id === 2)!.id, 2);
  assert.equal(key(nextPair(fit(low, upsets), upsets, () => 0.5)), "1:2");
});

test("a pair called about equal comes back once other votes pull it apart", () => {
  const games: Rated[] = [{ id: 1, rating: 8 }, { id: 2, rating: 8.5 }, { id: 3, rating: 9 }];
  const history: Vote[] = [{ left: 1, right: 2, outcome: "equal" }, win(2, 3), win(2, 3), win(2, 3)];
  const model = fit(games, history);
  assert.ok(model.mean[1]! - model.mean[0]! > Math.max(LEVEL, 0.5));
  // with the fresher 8 vs 9 skipped, the reopened pair is what is left
  const asked: Asked[] = [...history, { left: 1, right: 3, outcome: "skip" }];
  assert.equal(key(nextPair(model, asked, () => 0.5)), "1:2");
});

test("about equal reopens on new evidence only, and an earlier decided vote does not hold it back", () => {
  const games = (...r: number[]): Rated[] => r.map((rating, i) => ({ id: i + 1, rating }));
  const make = (...rows: [number, number, Asked["outcome"]][]): Asked[] => rows.map(([left, right, outcome]) => ({ left, right, outcome }));
  const decided = (h: Asked[]) => h.filter((v): v is Vote => v.outcome !== "skip");
  // a gap that was already there when he said "about equal" does not bring the pair straight back
  const first = make([3, 4, "equal"], [2, 4, "equal"], [3, 2, "equal"], [3, 1, "right"], [1, 4, "equal"]);
  assert.notEqual(key(nextPair(fit(games(9.5, 8, 8.5, 8.5), decided(first)), first, () => 0.5)), "1:4");
  // 9 and 8.5: a decided vote, then "about equal" at a gap of 0.21; later votes widen it to 0.8, so it comes back
  const second = make([2, 5, "right"], [4, 1, "equal"], [5, 2, "equal"], [5, 3, "right"], [1, 2, "right"], [5, 3, "right"],
    [2, 1, "left"], [5, 3, "right"], [1, 2, "right"], [2, 4, "left"], [1, 3, "skip"], [5, 1, "left"], [3, 5, "right"],
    [2, 4, "equal"], [5, 1, "right"], [5, 3, "right"], [3, 2, "equal"], [1, 2, "left"], [2, 1, "equal"]);
  assert.equal(key(nextPair(fit(games(9.5, 9, 8, 10, 8.5), decided(second)), second, () => 0.5)), "2:5");
});

test("about equal on games a point apart stays settled after one unrelated vote", () => {
  // the equal pulls a 9 and a 10 to 0.93 apart; one 10 then beating another 10 nudges it to 1.03, past the rating
  // gap but not widened by WIDEN since the answer, so it is not new evidence
  const games: Rated[] = [{ id: 1, rating: 9 }, { id: 2, rating: 10 }, { id: 3, rating: 10 },
    ...Array.from({ length: 10 }, (_, i) => ({ id: 10 + i, rating: 6 }))];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "equal" }, win(2, 3), { left: 1, right: 3, outcome: "skip" },
    ...Array.from({ length: 5 }, (_, i): Vote => ({ left: 10 + 2 * i, right: 11 + 2 * i, outcome: "equal" }))];
  const decided = history.filter((v): v is Vote => v.outcome !== "skip");
  const model = fit(games, decided);
  assert.ok(model.mean[1]! - model.mean[0]! > 1);
  for (const draw of [0.1, 0.5, 0.9]) assert.notEqual(key(nextPair(model, history, () => draw)), "1:2");
});

test("about equal reopens when other votes flip the pair, not only when they widen it", () => {
  // an 8 and a 9 called level (-0.93 apart after the answer), then the 8 beats the 10s and the 7s beat the 9: the
  // 8 now stands 0.76 above the 9. the gap is smaller than right after the answer, but it crossed to the other side
  const games: Rated[] = [{ id: 1, rating: 8 }, { id: 2, rating: 9 }, { id: 3, rating: 10 }, { id: 4, rating: 10 }, { id: 5, rating: 7 }, { id: 6, rating: 7 }];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "equal" },
    ...[3, 4, 3, 4, 3, 4].map((ten) => win(1, ten)), ...[5, 6, 5, 6, 5, 6].map((seven) => win(seven, 2))];
  const model = fit(games, history.filter((v): v is Vote => v.outcome !== "skip"));
  assert.ok(model.mean[0]! - model.mean[1]! > LEVEL);
  // with every other pair skipped, the flipped pair is what is left
  const others: Asked[] = [];
  for (let a = 1; a <= 6; a += 1) for (let b = a + 1; b <= 6; b += 1) if (a !== 1 || b !== 2) others.push({ left: a, right: b, outcome: "skip" });
  assert.equal(key(nextPair(model, [...history, ...others], () => 0.5)), "1:2");
});

test("a second about equal settles a pair for good, even when other votes flip it again", () => {
  // the flip case above, but he called the 8 and the 9 level a second time before the flip: no third ask
  const games: Rated[] = [{ id: 1, rating: 8 }, { id: 2, rating: 9 }, { id: 3, rating: 10 }, { id: 4, rating: 10 }, { id: 5, rating: 7 }, { id: 6, rating: 7 }];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "equal" }, { left: 2, right: 1, outcome: "equal" },
    ...[3, 4, 3, 4, 3, 4, 3].map((ten) => win(1, ten)), ...[5, 6, 5, 6, 5, 6, 5].map((seven) => win(seven, 2))];
  const model = fit(games, history.filter((v): v is Vote => v.outcome !== "skip"));
  assert.ok(model.mean[0]! - model.mean[1]! > LEVEL);
  const others: Asked[] = [];
  for (let a = 1; a <= 6; a += 1) for (let b = a + 1; b <= 6; b += 1) if (a !== 1 || b !== 2) others.push({ left: a, right: b, outcome: "skip" });
  assert.equal(nextPair(model, [...history, ...others], () => 0.5), null);
  // one "about equal" with the same votes does reopen it, so the second answer is what settles it
  const once = [history[0]!, ...history.slice(2)];
  assert.equal(key(nextPair(fit(games, once.filter((v): v is Vote => v.outcome !== "skip")), [...once, ...others], () => 0.5)), "1:2");
});

test("a short session ends only when nothing is open, not because a game was just shown", () => {
  // "about equal" on the first pair; 9 vs 10 is still open even though the 9 was just on screen
  const games: Rated[] = [{ id: 1, rating: 8.5 }, { id: 2, rating: 9 }, { id: 3, rating: 10 }];
  const history: Vote[] = [{ left: 1, right: 2, outcome: "equal" }];
  assert.equal(key(nextPair(fit(games, history), history, () => 0.5)), "2:3");
});

test("tied standings form fixed groups, whatever order the games come in", () => {
  const games: Rated[] = [{ id: 1, rating: 9.24999991 }, { id: 2, rating: 9 }, { id: 3, rating: 8.75000009 }];
  const votes = [win(3, 1), win(3, 1)];
  const orders = [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0], [0, 2, 1], [2, 0, 1]].map((perm) =>
    standings(perm.map((k) => games[k]!), votes).map(({ id }) => id).join(","));
  assert.equal(new Set(orders).size, 1, orders.join(" | "));
});

test("a loop of three games runs out instead of being asked forever", () => {
  // A over B, B over C, C over A, every time: each pair stays an upset against the standings
  const games: Rated[] = [{ id: 1, rating: 10 }, { id: 2, rating: 10 }, { id: 3, rating: 10 },
    ...Array.from({ length: 8 }, (_, i) => ({ id: 10 + i, rating: 5 }))];
  const prefers = new Map([["1:2", 1], ["2:3", 2], ["1:3", 3]]);
  const history: Vote[] = [];
  let loop = 0;
  for (let asked = 0; asked < 200; asked += 1) {
    const pair = nextPair(fit(games, history), history, () => 0.5);
    if (!pair) break;
    const winner = prefers.get(key(pair)!);
    if (winner) loop += 1;
    history.push(winner ? { left: winner, right: pair[0] === winner ? pair[1] : pair[0], outcome: "left" } : { left: pair[0], right: pair[1], outcome: "equal" });
  }
  assert.ok(loop < 40, `the loop was asked ${loop} times`);
});

test("at an exact tie between same-rated games, a vote that agrees with the shown order is no rematch", () => {
  // three 10s, each beating the next once: all level, shown 1, 2, 3 by id
  const games: Rated[] = [{ id: 1, rating: 10 }, { id: 2, rating: 10 }, { id: 3, rating: 10 },
    ...Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, rating: 5 }))];
  const filler = Array.from({ length: 6 }, (_, i): Vote => ({ left: 10 + 2 * i, right: 11 + 2 * i, outcome: "equal" }));
  const history: Vote[] = [win(1, 2), win(2, 3), win(3, 1), ...filler];
  assert.deepEqual(standings(games, history).slice(0, 3).map(({ id }) => id), [1, 2, 3]);
  // 3 beat 1 but stands below it: only that pair is a rematch
  assert.equal(key(nextPair(fit(games, history), history, () => 0.5)), "1:3");
});

test("a skipped question does not use up the turn for pairs rated apart", () => {
  const games: Rated[] = [{ id: 1, rating: 9 }, { id: 2, rating: 9 }, { id: 3, rating: 9 }, { id: 4, rating: 8.5 }, { id: 5, rating: 8.5 }];
  const history: Asked[] = [{ left: 1, right: 2, outcome: "left" }, { left: 3, right: 4, outcome: "skip" }];
  const pair = nextPair(fit(games, [win(1, 2)]), history, () => 0.5)!;
  const rating = (id: number) => games.find((game) => game.id === id)!.rating;
  assert.notEqual(rating(pair[0]), rating(pair[1]));
});

test("one game rated off the half-point grid does not fill the session", () => {
  // a lone 9.75 sits a quarter point from every 10 and 9.5, closer than any other pair rated apart
  const games: Rated[] = [{ id: 1, rating: 9.75 },
    ...Array.from({ length: 8 }, (_, i) => ({ id: 10 + i, rating: 10 })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: 20 + i, rating: 9.5 })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: 30 + i, rating: 9 }))];
  const votes = session(games, new Map(games.map(({ id, rating }) => [id, rating])), 30);
  const shown = votes.filter(({ left, right }) => left === 1 || right === 1).length;
  assert.ok(shown <= 30 / RECENT + 1, `the 9.75 was shown ${shown} times in 30 questions`);
  // and no pair comes back within a few questions
  for (let i = 0; i < votes.length; i += 1) {
    const pair = key([votes[i]!.left, votes[i]!.right]);
    assert.ok(!votes.slice(i + 1, i + 4).some(({ left, right }) => key([left, right]) === pair), `pair ${pair} repeated`);
  }
});

test("an upset that the fit still disagrees with comes back as a rematch before fresh ties", () => {
  const games: Rated[] = [
    { id: 1, rating: 8.5 }, { id: 2, rating: 9 },
    ...Array.from({ length: 8 }, (_, i) => ({ id: 10 + i, rating: 7 })),
  ];
  // the upset, then two questions among the 7s
  const history: Vote[] = [win(1, 2), win(10, 11), win(12, 13)];
  // the next turn is a cross turn: the rematch outranks the untouched pairs of 7s
  assert.equal(key(nextPair(fit(games, history), history, () => 0.5)), "1:2");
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

test("the shift down a point moves every strength down exactly a point and changes no pick", () => {
  const votes: Vote[] = [win(1, 2), win(1, 3), { left: 5, right: 7, outcome: "equal" }, win(7, 5), win(6, 1)];
  const lower = shelf.map(({ id, rating }) => ({ id, rating: rating - 1 }));
  const before = standings(shelf, votes);
  const after = standings(lower, votes);
  assert.deepEqual(after.map(({ id }) => id), before.map(({ id }) => id));
  before.forEach((game, index) => {
    assert.ok(Math.abs(after[index]!.strength - (game.strength - 1)) < 1e-9);
    assert.ok(Math.abs(after[index]!.sd - game.sd) < 1e-12);
  });
  const history = votes.map((vote) => ({ ...vote }));
  assert.deepEqual(nextPair(fit(lower, votes), history, () => 0.5), nextPair(fit(shelf, votes), history, () => 0.5));
});

const pairIds = (pair: { left: { igdbId: number }; right: { igdbId: number } } | null) =>
  pair && [pair.left.igdbId, pair.right.igdbId] as [number, number];

const compareShelf: [number, string, GameStatus, number | null][] = [
  [41, "Seven", "played", 7], [42, "Seven and a half", "played", 7.5], [43, "Eight", "dropped", 8],
  [44, "Eight too", "playing", 8], [45, "Nine", "played", 9], [46, "Vibe", "wishlist", 8], [47, "Hoped", "backlog", 9],
];

test("compare takes only played games: vibe ratings are never shown, voted on or ranked", async () => {
  const { store, run } = setup(compareShelf);
  const first = await run("comparison.next");
  assert.equal(first.ratedGames, 5);
  const seen = new Set<number>();
  let next = first;
  for (let turn = 0; turn < 12 && next.pair; turn += 1) {
    for (const id of pairIds(next.pair)!) seen.add(id);
    next = await run("comparison.vote", { left: next.pair.left.igdbId, right: next.pair.right.igdbId, outcome: "left" });
  }
  assert.equal(seen.has(46) || seen.has(47), false);
  await assert.rejects(run("comparison.vote", { left: 41, right: 46, outcome: "left" }), /played/);
  await assert.rejects(run("comparison.vote", { left: 47, right: 45, outcome: "equal" }), /played/);
  const ranked = (await run("comparison.standings")).games.map((game: { igdbId: number }) => game.igdbId);
  assert.deepEqual([...ranked].sort(), [41, 42, 43, 44, 45]);

  // a game voted on and later moved off played leaves the fit; its old votes are ignored, not an error
  db.updateLibraryEntry(store, db.getGameByIgdbId(store, 45)!.id, { status: "wishlist" });
  const after = await run("comparison.standings");
  assert.deepEqual(after.games.map((game: { igdbId: number }) => game.igdbId).sort(), [41, 42, 43, 44]);
  assert.equal((await run("comparison.next")).ratedGames, 4);
});

test("look-ahead: ahead[answer] is the pair comparison.next returns after really voting that answer", async () => {
  for (const outcome of ["left", "right", "equal", "skip"] as const) {
    const { run } = setup(compareShelf);
    // a little history first, so the answers lead to different places
    const opening = await run("comparison.next");
    await run("comparison.vote", { left: opening.pair.left.igdbId, right: opening.pair.right.igdbId, outcome: "right" });
    const shown = await run("comparison.next", { avoid: pairIds(opening.pair) });
    const pair = pairIds(shown.pair)!;
    assert.deepEqual(Object.keys(shown.ahead).sort(), ["equal", "left", "right", "skip"]);
    await run("comparison.vote", { left: pair[0], right: pair[1], outcome });
    const real = await run("comparison.next", { avoid: pair });
    assert.deepEqual(shown.ahead[outcome], real.pair, outcome);
  }
});

test("a vote keeps the pair the page already shows, and undo hands back the ahead of its pair", async () => {
  const { run } = setup(compareShelf);
  const shown = await run("comparison.next");
  const pair = pairIds(shown.pair)!;
  const showing = pairIds(shown.ahead.equal)!;
  const voted = await run("comparison.vote", { left: pair[0], right: pair[1], outcome: "equal", showing });
  assert.deepEqual(pairIds(voted.pair), showing);
  assert.deepEqual(voted.ahead, (await run("comparison.next", { avoid: pair })).ahead);
  assert.equal(voted.votes, 1);

  // undo restores the pair together with the ahead it had before the vote
  const undone = await run("comparison.undo");
  assert.deepEqual(pairIds(undone.undone.pair), pair);
  assert.deepEqual(undone.ahead, shown.ahead);

  // a showing pair that is no longer a fair question is replaced by the server's own pick
  const again = await run("comparison.vote", { left: pair[0], right: pair[1], outcome: "left", showing: [pair[1], pair[0]] });
  assert.deepEqual(again.pair, (await run("comparison.next", { avoid: pair })).pair);
  const vibe = await run("comparison.vote", { left: pair[0], right: pair[1], outcome: "left", showing: [41, 46] });
  assert.notDeepEqual(pairIds(vibe.pair), [41, 46]);
  assert.ok(vibe.ahead);
});

test("undo with a vote id takes back that vote only, and refuses when another vote came after it", async () => {
  const { store, run } = setup(compareShelf);
  const count = () => Number(store.prepare("SELECT count(*) AS n FROM comparisons").get()?.n);
  const shown = await run("comparison.next");
  const pair = pairIds(shown.pair)!;
  const mine = await run("comparison.vote", { left: pair[0], right: pair[1], outcome: "left" });
  // another tab answers the next pair before this page's undo lands
  const other = pairIds(mine.pair)!;
  const theirs = await run("comparison.vote", { left: other[0], right: other[1], outcome: "right" });
  await assert.rejects(run("comparison.undo", { id: mine.id }), (error: { status?: number; code?: string }) =>
    error.status === 409 && error.code === "not_latest_vote");
  assert.equal(count(), 2);
  assert.deepEqual(store.prepare("SELECT id FROM comparisons ORDER BY id").all().map(({ id }) => id), [mine.id, theirs.id]);

  // the latest vote by id goes, and the same id a second time is refused rather than taking the one before it
  const undone = await run("comparison.undo", { id: theirs.id });
  assert.equal(undone.undone.id, theirs.id);
  await assert.rejects(run("comparison.undo", { id: theirs.id }), /no longer the latest/);
  assert.equal(count(), 1);
  // with no id, undo keeps taking the latest vote, as the connector calls it
  assert.equal((await run("comparison.undo")).undone.id, mine.id);
  await assert.rejects(run("comparison.undo", { id: mine.id }), /no longer the latest/);
  assert.equal((await run("comparison.undo")).undone, null);
});

// a canon shelf: one 9 to watch, twenty-three other 9s, a 9.5, an 8.5 and a 10
const canon: Rated[] = [
  ...Array.from({ length: 24 }, (_, i) => ({ id: i + 1, rating: 9 })),
  { id: 50, rating: 9.5 }, { id: 51, rating: 8.5 }, { id: 52, rating: 10 },
];
const wins = (id: number, opponents: number[]) => opponents.map((other) => win(id, other));

test("a 9 is offered a 10 once its wins carry it halfway there, and not before", () => {
  const others = [2, 3, 4, 5, 6, 7, 8];
  assert.equal(promotable(canon, wins(1, others.slice(0, 4))).has(1), false);
  assert.ok(promotable(canon, wins(1, others.slice(0, 5))).has(1));
  assert.ok(promotable(canon, wins(1, others)).has(1));
  // winning only some of its votes is not "keeps winning"
  const mixed = [...wins(1, others), ...others.slice(0, 7).map((other) => win(other, 1))];
  assert.equal(promotable(canon, mixed).has(1), false);
});

test("the offer is for the canon only: no 10, no game below a 9, no 9.5 the votes never lifted", () => {
  assert.equal(promotable(canon, []).size, 0);
  assert.equal(promotable(canon, wins(52, [1, 2, 3, 4, 5, 6])).has(52), false);
  assert.equal(promotable(canon, wins(51, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).has(51), false);
  assert.equal(promotable(canon, [win(50, 1)]).has(50), false);
  assert.ok(promotable(canon, wins(50, [1, 2, 3])).has(50));
});

test("a vote offers the promotion when it is the one that tips a 9 over, and standings mark it after", async () => {
  const { run } = setup([
    [101, "Rising", "played", 9],
    ...[102, 103, 104, 105, 106, 107].map((id): [number, string, GameStatus, number] => [id, `Nine ${id}`, "played", 9]),
    [108, "Eight", "played", 8],
  ]);
  const offers = [];
  for (const other of [102, 103, 104, 105, 106]) {
    offers.push((await run("comparison.vote", { left: other, right: 101, outcome: "right" })).promote);
  }
  // with only seven 9s each beaten one drops more, so the fourth win already carries it
  const tipped = offers.findIndex((offer) => offer !== null);
  assert.ok(tipped > 0);
  assert.deepEqual(offers[tipped], { igdbId: 101, name: "Rising", userRating: 9, calibrated: offers[tipped].calibrated, wins: tipped + 1, losses: 0 });
  assert.ok(offers[tipped].calibrated >= 9.5);
  assert.ok(offers.slice(tipped + 1).every((offer) => offer === null));
  const { games } = await run("comparison.standings");
  assert.deepEqual(games.filter((row: { promotable: boolean }) => row.promotable).map((row: { igdbId: number }) => row.igdbId), [101]);
  // once he takes it, a 10 is not offered again
  await run("library.update", { igdbId: 101, userRating: 10 });
  assert.equal((await run("comparison.vote", { left: 101, right: 107, outcome: "left" })).promote, null);
});
