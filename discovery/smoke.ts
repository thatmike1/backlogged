import "dotenv/config";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createBackloggedRegistry } from "../src/actions.js";
import * as db from "../src/db/index.js";
import { hasIgdbCredentials } from "../src/services/igdb.js";
import { createDiscovery } from "./actions.js";

assert.ok(hasIgdbCredentials(), "Configure the Backlogged IGDB app before running the live smoke.");
const path = process.env.BACKLOGGED_DB ?? fileURLToPath(new URL("../data/backlogged.db", import.meta.url));
const store = new DatabaseSync(path, { readOnly: true });

const sources = z.enum(["live", "cache", "mixed", "unavailable"]);
const game = z.object({ igdbId: z.number(), genres: z.array(z.string()), releaseDate: z.number().nullable() });
const pick = z.object({ game, kind: z.enum(["ranked", "wildcard"]), reasons: z.array(z.unknown()) });
const discovery = z.object({ ranked: z.array(pick), wildcard: pick.nullable(), source: sources, message: z.string().nullable() });
const recall = z.object({ games: z.array(game), source: sources });
const fit = z.object({ game, similar: z.array(game), source: sources });

try {
  const service = createDiscovery(store);
  const registry = createBackloggedRegistry(store, { cachedGame: service.findGame, extend: () => service.actions });
  const action = (name: string, input: object = {}) => registry.run(name, input, undefined);
  const library = new Set(db.getLibrary(store).map(({ game }) => game.igdbId));
  const rejected = new Set(db.getRejectedGameIds(store).map((id) => db.getGameById(store, id)?.igdbId));
  function checkFresh(games: z.infer<typeof game>[]) {
    const ids = games.map(({ igdbId }) => igdbId);
    assert.equal(new Set(ids).size, ids.length, "Duplicate game");
    assert.ok(ids.every((id) => !library.has(id) && !rejected.has(id)), "An excluded game crossed the API.");
  }

  const profile = z.object({ libraryCount: z.number(), favorites: z.array(z.unknown()) }).parse(await action("taste.profile"));
  assert.equal(profile.libraryCount, library.size);
  const started = Date.now();
  let picks = discovery.parse(await action("discovery.get", { limit: 5 }));
  const coldMs = Date.now() - started;
  for (let retry = 0; picks.message && retry < 3; retry++) {
    await setTimeout(550);
    picks = discovery.parse(await action("discovery.get", { limit: 5 }));
  }
  assert.equal(picks.ranked.length, 5);
  assert.equal(picks.wildcard?.kind, "wildcard");
  assert.equal(picks.message, null);
  checkFresh([...picks.ranked, picks.wildcard].map(({ game }) => game));
  console.log("Discovery", picks.source, picks.ranked.length, "ranked + 1 wildcard,", coldMs, "ms cold");

  const first = picks.ranked[0].game;
  const detail = fit.parse(await action("discovery.fit", { igdbId: first.igdbId }));
  assert.equal(detail.game.igdbId, first.igdbId);
  assert.ok(detail.similar.every(({ igdbId }) => igdbId !== first.igdbId));
  checkFresh(detail.similar);
  console.log("Fit", detail.source, detail.similar.length, "similar");

  const year = 2004;
  const byYear = recall.parse(await action("recall.batch", { mode: "year", year }));
  assert.ok(byYear.games.length > 0);
  assert.ok(byYear.games.every(({ releaseDate }) =>
    releaseDate !== null && new Date(releaseDate * 1000).getUTCFullYear() === year,
  ));
  checkFresh(byYear.games);
  console.log("Recall (year)", byYear.source, byYear.games.length);

  const byGenre = recall.parse(await action("recall.batch", { mode: "genre", genre: "Platform" }));
  assert.ok(byGenre.games.length > 0);
  assert.ok(byGenre.games.every(({ genres }) => genres.includes("Platform")));
  checkFresh(byGenre.games);
  console.log("Recall (genre)", byGenre.source, byGenre.games.length);

  const byFavorites = recall.parse(await action("recall.batch", { mode: "favorites" }));
  if (profile.favorites.length) assert.ok(byFavorites.games.length > 0);
  checkFresh(byFavorites.games);
  console.log("Recall (favorites)", byFavorites.source, byFavorites.games.length);
} finally {
  store.close();
}
