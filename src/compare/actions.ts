import { ownerFilter, ownerInsert } from "../db/owner.js";
import type { DatabaseSync } from "node:sqlite";
import { ActionError, defineAction } from "oneset";
import { z } from "zod";
import type { BackloggedAction } from "../actions.js";
import * as db from "../db/index.js";
import { hasPlayed } from "../scale.mjs";
import { calibrated, fit, nextPair, promotable, records, standings, type Fit, type Outcome } from "./model.js";

const igdbId = z.number().int().positive();
const outcome = z.enum(["left", "right", "equal", "skip"]);
type Recorded = { id: number; left: number; right: number; outcome: Outcome | "skip"; createdAt: string };

const answers = ["left", "right", "equal", "skip"] as const;
type Answer = (typeof answers)[number];
const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Compare: which of two rated games did Mike enjoy more. votes calibrate the ratings, never overwrite them.
 * it asks which he enjoyed more, so it only takes games he has played: a vibe rating on an unplayed game is left out.
 */
export function createComparison(store: DatabaseSync, random: () => number = Math.random, owner?: number): readonly BackloggedAction[] {
  function rated() {
    return db.getLibrary(store, undefined, undefined, owner).flatMap((entry) => entry.userRating === null || !hasPlayed(entry.status) ? [] : [entry]);
  }

  // votes are stored by internal game id and read back by IGDB id, the id every client uses
  function history(): Recorded[] {
    return store.prepare(`
      SELECT c.id, l.igdb_id AS left_id, r.igdb_id AS right_id, c.outcome, c.created_at
      FROM comparisons c JOIN games l ON l.id = c.left_game_id JOIN games r ON r.id = c.right_game_id
      WHERE ${ownerFilter(owner, "c")}
      ORDER BY c.id
    `).all().map((row) => ({
      id: row.id as number,
      left: row.left_id as number,
      right: row.right_id as number,
      outcome: row.outcome as Recorded["outcome"],
      createdAt: row.created_at as string,
    }));
  }

  function current() {
    const entries = rated();
    const votes = history();
    return {
      entries,
      votes,
      games: entries.map(({ game, userRating }) => ({ id: game.igdbId, rating: userRating! })),
      decided: votes.flatMap(({ left, right, outcome }) => outcome === "skip" ? [] : [{ left, right, outcome }]),
    };
  }

  const card = ({ game }: ReturnType<typeof rated>[number]) => ({
    igdbId: game.igdbId,
    name: game.name,
    coverUrl: game.coverUrl,
    releaseDate: game.releaseDate,
    genres: game.genres,
    platforms: game.platforms,
  });

  function progress(votes: Recorded[], count: number) {
    const counted = votes.filter(({ outcome }) => outcome !== "skip");
    return { votes: counted.length, skips: votes.length - counted.length, ratedGames: count };
  }

  type State = ReturnType<typeof current>;
  type Pair = readonly [number, number];

  function cards(state: State, pair: Pair | null) {
    if (!pair) return null;
    const left = state.entries.find(({ game }) => game.igdbId === pair[0]);
    const right = state.entries.find(({ game }) => game.igdbId === pair[1]);
    return left && right ? { left: card(left), right: card(right) } : null;
  }

  function emptyMessage(state: State) {
    return state.entries.length < 2 ? "Rate at least two games you have played to compare them."
      : "No close calls left: every pair is answered, skipped or clearly apart. Rating more games opens new ones.";
  }

  /**
   * the pair that follows each answer to `pair`: the same fit and picker run on the history plus that one answer,
   * avoiding `pair`, exactly as `comparison.next` with `avoid: pair` would after the real vote. a skip leaves the
   * fit as it is, so `model` (the fit of `state`) is reused for it
   */
  function lookAhead(state: State, pair: Pair | null, model: Fit) {
    if (!pair) return null;
    const ahead = {} as Record<Answer, ReturnType<typeof cards>>;
    for (const outcome of answers) {
      const answer = { id: 0, left: pair[0], right: pair[1], outcome, createdAt: "" };
      const after = outcome === "skip" ? model : fit(state.games, [...state.decided, { left: pair[0], right: pair[1], outcome }]);
      ahead[outcome] = cards(state, nextPair(after, [...state.votes, answer], random, pair));
    }
    return ahead;
  }

  /** a pair the page already moved to is kept while it is still a fair question: two played, rated, different games, not the pair just answered, never skipped */
  function stillValid(state: State, showing: Pair | undefined, answered: Pair): showing is Pair {
    if (!showing || showing[0] === showing[1] || pairKey(...showing) === pairKey(...answered)) return false;
    const ids = new Set(state.games.map(({ id }) => id));
    if (!ids.has(showing[0]) || !ids.has(showing[1])) return false;
    const key = pairKey(...showing);
    return !state.votes.some(({ left, right, outcome }) => outcome === "skip" && pairKey(left, right) === key);
  }

  /**
   * the promotion a vote earns: the game it went to, when this vote is the one that made it promotable (see
   * `promotable` in model.ts). a game already promotable before the vote is not offered again; the standings still mark it
   */
  function promotion(before: State, after: State, winner: number | null) {
    if (winner === null || promotable(before.games, before.decided).has(winner) || !promotable(after.games, after.decided).has(winner)) return null;
    const entry = after.entries.find(({ game }) => game.igdbId === winner)!;
    const row = standings(after.games, after.decided).find(({ id }) => id === winner)!;
    const { wins, losses } = records(after.games, after.decided).get(winner)!;
    return { igdbId: winner, name: entry.game.name, userRating: entry.userRating!, calibrated: calibrated(row.strength), wins, losses };
  }

  return [
    defineAction({
      name: "comparison.next",
      area: "compare",
      summary: "Get the next pair of played, rated games to compare: the closest or least certain matchup first. Ratings are left out so they do not sway the vote. `ahead` holds the pair that follows each answer.",
      mutates: false,
      input: z.strictObject({ avoid: z.tuple([igdbId, igdbId]).optional() }),
      run: ({ avoid }) => {
        const state = current();
        const model = fit(state.games, state.decided);
        const pair = nextPair(model, state.votes, random, avoid);
        return {
          pair: cards(state, pair),
          ahead: lookAhead(state, pair, model),
          ...progress(state.votes, state.entries.length),
          message: pair ? null : emptyMessage(state),
        };
      },
    }),
    defineAction({
      name: "comparison.vote",
      area: "compare",
      summary: "Record which of two played, rated games the user enjoyed more: left, right, equal, or skip when they cannot say. Stored apart from the ratings. Pass `showing`, the pair already on screen, to keep it as the next pair; returns that pair (or the server's own) and its `ahead`. `promote` names the winner when this vote is the one that made a game rated 9 up keep winning enough to offer it a promotion to 10 (only an offer: set the rating with library.update), else null.",
      mutates: true,
      input: z.strictObject({ left: igdbId, right: igdbId, outcome, showing: z.tuple([igdbId, igdbId]).optional() }),
      run: ({ left, right, outcome, showing }) => db.transaction(store, () => {
        if (left === right) throw new ActionError(400, "same_game", "Compare two different games.");
        const ids = [left, right].map((id) => {
          const game = db.getGameByIgdbId(store, id);
          const entry = game && db.getLibraryEntry(store, game.id, owner);
          if (!game || !entry || entry.userRating === null) {
            throw new ActionError(404, "not_rated", "Both games need a rating on the shelf to be compared.");
          }
          if (!hasPlayed(entry.status)) {
            throw new ActionError(409, "not_played", "Compare asks which game you enjoyed more, so both need to be played, playing or dropped.");
          }
          return game.id;
        });
        const before = current();
        const scope = ownerInsert(owner);
        const id = store.prepare(`INSERT INTO comparisons (${scope.column}left_game_id, right_game_id, outcome) VALUES (${scope.value}?, ?, ?)`)
          .run(ids[0]!, ids[1]!, outcome).lastInsertRowid;
        const state = current();
        const model = fit(state.games, state.decided);
        const pair = stillValid(state, showing, [left, right]) ? showing : nextPair(model, state.votes, random, [left, right]);
        return {
          id: Number(id),
          ...progress(state.votes, state.entries.length),
          pair: cards(state, pair),
          ahead: lookAhead(state, pair, model),
          message: pair ? null : emptyMessage(state),
          promote: promotion(before, state, outcome === "left" ? left : outcome === "right" ? right : null),
        };
      }),
    }),
    defineAction({
      name: "comparison.undo",
      area: "compare",
      summary: "Take back the latest comparison vote (or skip) and return its pair so it can be answered again, with `ahead` for that pair. Pass `id`, the vote `comparison.vote` returned, to undo that vote only: when it is no longer the latest (another client voted since, or it is already undone) nothing is deleted and the call fails with 409 `not_latest_vote`.",
      mutates: true,
      input: z.strictObject({ id: z.number().int().positive().optional() }),
      run: ({ id }) => db.transaction(store, () => {
        const last = history().at(-1);
        // the check and the delete share one write lock, so another client's vote cannot slip in between
        if (id !== undefined && last?.id !== id) {
          throw new ActionError(409, "not_latest_vote", "That answer is no longer the latest one: another client answered since, or it was already taken back. Nothing was undone.");
        }
        if (!last) return { undone: null, ahead: null, ...progress([], rated().length) };
        store.prepare(`DELETE FROM comparisons WHERE id = ? AND ${ownerFilter(owner)}`).run(last.id);
        const state = current();
        const pair = cards(state, [last.left, last.right]);
        return {
          undone: { id: last.id, outcome: last.outcome, pair },
          ahead: pair ? lookAhead(state, [last.left, last.right], fit(state.games, state.decided)) : null,
          ...progress(state.votes, state.entries.length),
        };
      }),
    }),
    defineAction({
      name: "comparison.standings",
      area: "compare",
      summary: "Played, rated games in calibrated order: each original rating beside the score the comparison votes give it on the same 1-10 scale. `promotable` marks a game rated 9 up that keeps winning, which the page offers to promote to 10.",
      mutates: false,
      input: z.strictObject({}),
      run: () => {
        const { entries, votes, games, decided } = current();
        const byId = new Map(entries.map((entry) => [entry.game.igdbId, entry]));
        const rows = standings(games, decided);
        const offer = promotable(games, decided, rows);
        return {
          games: rows.map(({ id, rating, strength, sd, votes: count }, index) => {
            const { game } = byId.get(id)!;
            return {
              rank: index + 1, igdbId: id, name: game.name, coverUrl: game.coverUrl, userRating: rating,
              calibrated: calibrated(strength), strength: Math.round(strength * 1000) / 1000,
              uncertainty: Math.round(sd * 100) / 100, votes: count, promotable: offer.has(id),
            };
          }),
          ...progress(votes, entries.length),
        };
      },
    }),
  ];
}
