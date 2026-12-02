import type { DatabaseSync } from "node:sqlite";
import { ActionError, defineAction } from "oneset";
import { z } from "zod";
import type { BackloggedAction } from "../actions.js";
import * as db from "../db/index.js";
import { calibrated, fit, nextPair, standings, type Outcome } from "./model.js";

const igdbId = z.number().int().positive();
const outcome = z.enum(["left", "right", "equal", "skip"]);
type Recorded = { id: number; left: number; right: number; outcome: Outcome | "skip"; createdAt: string };

/** Compare: which of two rated games did Mike enjoy more. votes calibrate the ratings, never overwrite them. */
export function createComparison(store: DatabaseSync, random: () => number = Math.random): readonly BackloggedAction[] {
  function rated() {
    return db.getLibrary(store).flatMap((entry) => entry.userRating === null ? [] : [entry]);
  }

  // votes are stored by internal game id and read back by IGDB id, the id every client uses
  function history(): Recorded[] {
    return store.prepare(`
      SELECT c.id, l.igdb_id AS left_id, r.igdb_id AS right_id, c.outcome, c.created_at
      FROM comparisons c JOIN games l ON l.id = c.left_game_id JOIN games r ON r.id = c.right_game_id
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

  return [
    defineAction({
      name: "comparison.next",
      area: "compare",
      summary: "Get the next pair of rated games to compare: the closest or least certain matchup first. Ratings are left out so they do not sway the vote.",
      mutates: false,
      input: z.strictObject({ avoid: z.tuple([igdbId, igdbId]).optional() }),
      run: ({ avoid }) => {
        const { entries, votes, games, decided } = current();
        const pair = nextPair(fit(games, decided), votes, random, avoid);
        const byId = new Map(entries.map((entry) => [entry.game.igdbId, entry]));
        return {
          pair: pair ? { left: card(byId.get(pair[0])!), right: card(byId.get(pair[1])!) } : null,
          ...progress(votes, entries.length),
          message: pair ? null : entries.length < 2 ? "Rate at least two games to compare them."
            : "No close calls left: every pair is answered, skipped or clearly apart. Rating more games opens new ones.",
        };
      },
    }),
    defineAction({
      name: "comparison.vote",
      area: "compare",
      summary: "Record which of two rated games the user enjoyed more: left, right, equal, or skip when they cannot say. Stored apart from the ratings.",
      mutates: true,
      input: z.strictObject({ left: igdbId, right: igdbId, outcome }),
      run: ({ left, right, outcome }) => db.transaction(store, () => {
        if (left === right) throw new ActionError(400, "same_game", "Compare two different games.");
        const ids = [left, right].map((id) => {
          const game = db.getGameByIgdbId(store, id);
          const entry = game && db.getLibraryEntry(store, game.id);
          if (!game || entry?.userRating == null) {
            throw new ActionError(404, "not_rated", "Both games need a rating on the shelf to be compared.");
          }
          return game.id;
        });
        const id = store.prepare("INSERT INTO comparisons (left_game_id, right_game_id, outcome) VALUES (?, ?, ?)")
          .run(ids[0]!, ids[1]!, outcome).lastInsertRowid;
        return { id: Number(id), ...progress(history(), rated().length) };
      }),
    }),
    defineAction({
      name: "comparison.undo",
      area: "compare",
      summary: "Take back the latest comparison vote (or skip) and return its pair so it can be answered again.",
      mutates: true,
      input: z.strictObject({}),
      run: () => db.transaction(store, () => {
        const last = history().at(-1);
        if (!last) return { undone: null, ...progress([], rated().length) };
        store.prepare("DELETE FROM comparisons WHERE id = ?").run(last.id);
        const byId = new Map(rated().map((entry) => [entry.game.igdbId, entry]));
        const left = byId.get(last.left);
        const right = byId.get(last.right);
        return {
          undone: { id: last.id, outcome: last.outcome, pair: left && right ? { left: card(left), right: card(right) } : null },
          ...progress(history(), byId.size),
        };
      }),
    }),
    defineAction({
      name: "comparison.standings",
      area: "compare",
      summary: "Rated games in calibrated order: each original rating beside the score the comparison votes give it on the same 1-10 scale.",
      mutates: false,
      input: z.strictObject({}),
      run: () => {
        const { entries, votes, games, decided } = current();
        const byId = new Map(entries.map((entry) => [entry.game.igdbId, entry]));
        return {
          games: standings(games, decided).map(({ id, rating, strength, sd, votes: count }, index) => {
            const { game } = byId.get(id)!;
            return {
              rank: index + 1, igdbId: id, name: game.name, coverUrl: game.coverUrl, userRating: rating,
              calibrated: calibrated(strength), strength: Math.round(strength * 1000) / 1000,
              uncertainty: Math.round(sd * 100) / 100, votes: count,
            };
          }),
          ...progress(votes, entries.length),
        };
      },
    }),
  ];
}
