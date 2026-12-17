import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { createBackloggedRegistry } from "../src/actions.js";
import * as db from "../src/db/index.js";
import { emptyMetadata, type GameData } from "../src/types/index.js";
import { createDiscovery } from "./actions.js";
import { createCatalog, idQuery } from "./catalog.js";
import { FAVORITE_RATING } from "../src/scale.mjs";

const releaseDate = Date.UTC(2014, 5, 1) / 1000;

function game(igdbId: number, name: string, fields: Partial<GameData> = {}): GameData {
  return {
    igdbId, name, slug: `game-${igdbId}`, summary: null, storyline: null, coverUrl: null, releaseDate,
    rating: 90, ratingCount: 400, genres: ["Platform"], themes: ["Time travel"], platforms: ["PC (Microsoft Windows)"], gameModes: [],
    similarGames: [], ...fields,
  };
}

const favorite = game(101, "Clock Garden", {
  similarGames: [202, 203, 204, 205, 207],
});
const favoriteMetadata = { ...emptyMetadata, franchises: ["Clock"], developers: ["Studio Copper"] };
const hydratedFavorite = { ...favorite, metadata: favoriteMetadata };
const pool = [
  game(202, "Clock Garden 2", { metadata: favoriteMetadata, similarGames: [101, 203, 204, 205, 207] }),
  game(203, "Rejected Game"),
  game(204, "Backlog Game"),
  game(205, "Skipped Game"),
  game(206, "Pattern Breaker", { genres: ["Puzzle"], themes: [] }),
  game(207, "Clock Garden 3", { metadata: favoriteMetadata }),
  game(208, "Copper Orbit", { genres: ["Shooter"], metadata: { ...emptyMetadata, developers: ["Studio Copper"] } }),
  game(209, "Next Year", { releaseDate: Date.UTC(2015, 0, 1) / 1000 }),
];
const pickResult = z.object({
  ranked: z.array(z.object({
    id: z.number(), kind: z.literal("ranked"), tasteScore: z.number(), reasonMessage: z.string().nullable(),
    reasons: z.array(z.object({ source: z.object({ id: z.number(), name: z.string(), rating: z.number() }) })),
  })),
  wildcard: z.object({ id: z.number(), kind: z.literal("wildcard") }).nullable(),
  source: z.string(),
  message: z.string().nullable(),
});
const gamesResult = z.object({
  games: z.array(z.object({ igdbId: z.number() })), source: z.string(), message: z.string().nullable(),
});

function deferGames() {
  let resolve: ((games: GameData[]) => void) | undefined;
  const promise = new Promise<GameData[]>((done) => { resolve = done; });
  assert.ok(resolve);
  return { promise, resolve };
}

function setup(fetchGames?: (query: string) => Promise<GameData[]>, allowLookup = () => true) {
  const store = db.getDb(":memory:");
  const remoteGames = [hydratedFavorite, ...pool];
  const queries: string[] = [];
  const source = {
    searchGames: async () => remoteGames,
    getGameById: async (igdbId: number) => {
      if (!allowLookup()) throw Error("Synthetic IGDB outage");
      return remoteGames.find((game) => game.igdbId === igdbId) ?? null;
    },
    getGamesByIds: async (ids: readonly number[]) => remoteGames.filter(({ igdbId }) => ids.includes(igdbId)),
  };
  const discovery = createDiscovery(store, (query) => {
    queries.push(query);
    if (fetchGames) return fetchGames(query);
    const ids = query.match(/^where id = \(([0-9,]+)\)/)?.[1];
    if (ids) return source.getGamesByIds(ids.split(",").map(Number));
    if (query.includes("involved_companies.company.name")) return Promise.resolve(pool.filter(({ metadata }) => metadata));
    if (query.includes("genres.name")) return Promise.resolve(pool.filter(({ genres }) => genres.includes("Platform")));
    return Promise.resolve(pool);
  });
  const registry = createBackloggedRegistry(store, { source, cachedGame: discovery.findGame, extend: () => discovery.actions });
  const action = (name: string, input: object = {}) => Promise.resolve().then(() => registry.run(name, input, undefined));
  return { store, action, queries };
}

async function seed({ store, action }: ReturnType<typeof setup>) {
  db.upsertGame(store, favorite);
  await action("library.add", { igdbId: favorite.igdbId, status: "played", userRating: 8, notes: "private test note" });
  await action("library.add", { igdbId: 204 });
  await action("library.add", { igdbId: 205, status: "skipped" });
  const log = z.object({ id: z.number() }).parse(await action("recommendation.log", { igdbId: 203 }));
  await action("recommendation.respond", { ...log, response: "rejected" });
}

test("discovery hydrates favorites, excludes saved and rejected titles, and refits against edits", async (t) => {
  const fixture = setup();
  t.after(() => fixture.store.close());
  await seed(fixture);
  const { action, queries } = fixture;

  const input = { limit: 3, excludeIds: [209] };
  const before = pickResult.parse(await action("discovery.get", input));
  assert.equal(before.source, "live");
  assert.equal(before.message, null);
  const matched = before.ranked.find(({ id }) => id === 202);
  assert.ok(matched);
  assert.ok(matched.tasteScore > 0);
  assert.deepEqual(matched.reasons[0]?.source, { id: 101, name: "Clock Garden", rating: 8 });
  assert.equal(matched.reasonMessage, null);
  assert.ok(before.wildcard);
  assert.deepEqual([...before.ranked.map(({ id }) => id), before.wildcard.id].sort(), [202, 206, 207, 208]);
  assert.ok(queries.some((query) => query.includes("involved_companies.company.name")));
  const profile = await action("taste.profile");
  assert.partialDeepStrictEqual(profile, {
    libraryCount: 3, ratedCount: 1,
    favorites: [{ igdbId: 101, name: "Clock Garden", userRating: 8 }],
    topGenres: [{ name: "Platform", count: 1 }],
    topThemes: [{ name: "Time travel", count: 1 }],
  });
  assert.doesNotMatch(JSON.stringify(profile), /private test note/);

  await action("library.update", { igdbId: 101, userRating: 7 });
  const warmed = pickResult.parse(await action("discovery.get", input));
  const updated = warmed.ranked.find(({ id }) => id === 202);
  assert.ok(updated);
  assert.ok(updated.tasteScore < matched.tasteScore);
  assert.equal(updated.reasons[0]?.source.rating, 7);
  assert.equal(warmed.source, "cache");

  await action("library.update", { igdbId: 101, userRating: 2 });
  const after = pickResult.parse(await action("discovery.get", { ...input, limit: 8 }));
  const changed = after.ranked.find(({ id }) => id === 202);
  assert.ok(changed);
  assert.ok(changed.tasteScore < 0);
  assert.deepEqual(changed.reasons, []);
  assert.ok(changed.reasonMessage);
  assert.equal(after.wildcard, null);
  assert.partialDeepStrictEqual(await action("taste.profile"), { favorites: [], topGenres: [], topThemes: [] });
});

test("Discover only offers PC games from his chosen year on, 2000 unless he changed it, while Recall still finds console and older games", async (t) => {
  const consoleOnly = game(301, "Clock Garden Console", { platforms: ["PlayStation 5"], similarGames: [101] });
  const old = game(302, "Clock Garden 1998", { releaseDate: Date.UTC(1998, 0, 1) / 1000, similarGames: [101] });
  const fixture = setup((query) => Promise.resolve([...pool, consoleOnly, old]));
  t.after(() => fixture.store.close());
  await seed(fixture);
  const { action, queries } = fixture;

  const picks = pickResult.parse(await action("discovery.get", { limit: 8 }));
  const shown = [...picks.ranked.map(({ id }) => id), picks.wildcard?.id];
  assert.ok(shown.length > 1);
  assert.ok(!shown.includes(301) && !shown.includes(302));
  assert.ok(queries.some((query) => query.includes("platforms = (6)") && query.includes("first_release_date >= ")));

  assert.ok(queries.some((query) => query.includes(`first_release_date >= ${Date.UTC(2000, 0, 1) / 1000}`)));

  const recalled = gamesResult.parse(await action("recall.batch", { mode: "genre", genre: "Platform", limit: 24 }));
  const recalledIds = recalled.games.map(({ igdbId }) => igdbId);
  assert.ok(recalledIds.includes(301) && recalledIds.includes(302));

  const settings = z.strictObject({ fromYear: z.number() });
  assert.deepEqual(settings.parse(await action("discovery.settings")), { fromYear: 2000 });
  assert.deepEqual(settings.parse(await action("discovery.configure", { fromYear: 1995 })), { fromYear: 1995 });
  assert.deepEqual(settings.parse(await action("discovery.settings")), { fromYear: 1995 });
  const older = pickResult.parse(await action("discovery.get", { limit: 8 }));
  assert.ok([...older.ranked.map(({ id }) => id), older.wildcard?.id].includes(302));
  assert.ok(!older.ranked.some(({ id }) => id === 301) && older.wildcard?.id !== 301);

  await action("discovery.configure", { fromYear: 2015 });
  const newer = pickResult.parse(await action("discovery.get", { limit: 8 }));
  assert.deepEqual([...newer.ranked.map(({ id }) => id), newer.wildcard?.id].filter(Boolean), [209]);
  for (const fromYear of [1969, new Date().getUTCFullYear() + 1, 2001.5]) {
    await assert.rejects(action("discovery.configure", { fromYear }), { code: "invalid_input" });
  }
  await assert.rejects(action("discovery.configure", {}), { code: "invalid_input" });
});

test("Recall selectors enforce filters, exclude rejects, and preserve library swipe and undo behavior", async (t) => {
  const fixture = setup();
  t.after(() => fixture.store.close());
  await seed(fixture);
  const { action } = fixture;

  const genre = { mode: "genre", genre: "platform", excludeIds: [209] };
  const genreBatch = gamesResult.parse(await action("recall.batch", genre));
  assert.deepEqual(genreBatch.games.map(({ igdbId }) => igdbId), [202, 207]);
  const yearBatch = gamesResult.parse(await action("recall.batch", { mode: "year", year: 2014 }));
  assert.deepEqual(yearBatch.games.map(({ igdbId }) => igdbId), [202, 206, 207, 208]);
  const favorites = gamesResult.parse(await action("recall.batch", { mode: "favorites" }));
  assert.deepEqual(favorites.games.map(({ igdbId }) => igdbId), [202, 207, 208, 209]);
  await assert.rejects(action("recall.batch", { mode: "genre" }), { code: "invalid_input" });
  await assert.rejects(action("recall.batch", { mode: "genre", genre: 'Platform"; limit 500;' }), { code: "invalid_input" });
  await assert.rejects(action("recall.batch", { mode: "year", year: 0 }), { code: "invalid_input" });

  for (const [igdbId, status] of [[202, "wishlist"], [206, "skipped"], [207, "played"]] as const) {
    await action("library.add", { igdbId, status, ...(status === "played" ? { userRating: 8 } : {}) });
  }
  assert.deepEqual(gamesResult.parse(await action("recall.batch", genre)).games, []);
  assert.deepEqual(await action("library.remove", { igdbId: 202 }), { removed: true });
  assert.deepEqual(gamesResult.parse(await action("recall.batch", genre)).games, [{ igdbId: 202 }]);
  assert.partialDeepStrictEqual(await action("taste.profile"), { favorites: [{ igdbId: 101 }, { igdbId: 207 }] });
});

test("game fit scores saved and unsaved games without using the target's own rating", async (t) => {
  const fixture = setup();
  t.after(() => fixture.store.close());
  await seed(fixture);
  const { action } = fixture;

  const result = await action("discovery.fit", { igdbId: 202 });
  assert.partialDeepStrictEqual(result, {
    game: { igdbId: 202 },
    reasons: [{ source: { id: 101, name: "Clock Garden", rating: 8 } }],
  });
  const similar = z.object({ similar: z.array(z.object({ igdbId: z.number() })) }).parse(result).similar;
  assert.deepEqual(similar.map(({ igdbId }) => igdbId), [207, 208, 209]);
  assert.partialDeepStrictEqual(await action("discovery.fit", { igdbId: 101 }), {
    game: { igdbId: 101 }, reasons: [], confidence: "low",
  });
  assert.partialDeepStrictEqual(await action("discovery.fit", { igdbId: 1000 }), {
    game: null, reasons: [], evidence: null, tasteScore: null, similar: [], message: "IGDB did not find this game.",
  });
});

test("an explicit IGDB link can explain a pick with no named taste overlaps", async (t) => {
  const linked = game(202, "Sport Game", { genres: ["Sport"], themes: [] });
  const { action, store } = setup(async (query) =>
    query === idQuery([101]) ? [hydratedFavorite] : [linked],
  );
  t.after(() => store.close());
  await action("library.add", { igdbId: 101, status: "played", userRating: 8 });
  assert.partialDeepStrictEqual(await action("discovery.get"), {
    ranked: [{
      id: 202,
      reasonMessage: null,
      reasons: [{ kind: "similarGames", source: { id: 101, name: "Clock Garden", rating: 8 } }],
    }],
  });
});

test("live candidates are filtered against library changes made while their request is pending", async (t) => {
  const { promise, resolve } = deferGames();
  const { action, store } = setup(() => promise);
  t.after(() => store.close());

  const batch = action("recall.batch", { mode: "year", year: 2014 });
  await action("library.add", { igdbId: 202, status: "played", userRating: 7 });
  resolve(pool);
  const result = gamesResult.parse(await batch);
  assert.ok(result.games.length > 0);
  assert.ok(!result.games.some(({ igdbId }) => igdbId === 202));
});

test("IGDB failure reports cached matches or a transparent empty result", async (t) => {
  const { store, action } = setup(async () => { throw new Error("IGDB failed"); });
  t.after(() => store.close());
  db.upsertGame(store, game(301, "Saved Metadata"));
  const cached = gamesResult.parse(await action("recall.batch", { mode: "year", year: 2014 }));
  assert.deepEqual(cached.games, [{ igdbId: 301 }]);
  assert.equal(cached.source, "cache");
  assert.match(cached.message ?? "", /Showing the games available/);

  const missing = gamesResult.parse(await action("recall.batch", { mode: "year", year: 2013 }));
  assert.deepEqual(missing.games, []);
  assert.equal(missing.source, "unavailable");
  assert.match(missing.message ?? "", /no matching games in the cache/);
});

test("the public catalog deduplicates reads, returns on deadline, and uses stale metadata during refresh", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const first = deferGames();
  const second = deferGames();
  let requests = 0;
  const catalog = createCatalog(() => (++requests === 1 ? first.promise : second.promise));

  const bounded = await catalog.read("query", now);
  assert.equal(bounded.source, "unavailable");
  const waiting = catalog.read("query", now + 200);
  first.resolve([game(99, "First response")]);
  assert.equal((await waiting).source, "live");
  assert.equal(requests, 1);
  assert.equal((await catalog.read("query", now)).source, "cache");
  assert.equal(catalog.find(99)?.name, "First response");

  now += 31 * 60_000;
  const stale = await catalog.read("query", now);
  assert.equal(stale.incomplete, true);
  assert.equal(stale.games[0]?.igdbId, 99);
  assert.equal((await catalog.read("query", now)).games[0]?.igdbId, 99);
  assert.equal(requests, 2);
  second.resolve([]);
});

test("ID queries use one bounded set of positive integer IDs", () => {
  assert.equal(idQuery([100, 2, 2, -1, 0, 0.1]), "where id = (2,100); limit 2;");
  assert.equal(idQuery([-1, 0]), null);
  assert.match(idQuery(Array.from({ length: 110 }, (_, index) => index + 1)) ?? "", /limit 100;$/);
});


test("Discover and Recall skip alternate editions of known games and deduplicate new editions", async (t) => {
  const variants = [
    game(301, "Alternate Clock Name", { metadata: { ...emptyMetadata, versionParentId: 101 } }),
    game(302, "Clock Garden: Game of the Year Edition"),
    game(308, "Clock Garden: Java Edition"),
    game(303, "Rejected Game Special Edition"),
    game(304, "Unseen Adventure: Deluxe Edition"),
    game(305, "Unseen Adventure"),
    game(306, "Clock Garden 5"),
    game(307, "Extra soundtrack", { metadata: { ...emptyMetadata, parentGameId: 101, gameType: "DLC Add-on" } }),
  ];
  const fixture = setup(async query => query.startsWith("where id = (101)") ? [hydratedFavorite] : variants);
  t.after(() => fixture.store.close());
  await seed(fixture);
  const discover = pickResult.parse(await fixture.action("discovery.get", { limit: 5 }));
  assert.deepEqual(discover.ranked.map(({ id }) => id).sort(), [305, 306]);
  assert.equal(discover.wildcard, null);
  const recall = gamesResult.parse(await fixture.action("recall.batch", { mode: "genre", genre: "Platform" }));
  assert.deepEqual(recall.games.map(({ igdbId }) => igdbId).sort(), [305, 306]);
});


test("cached picks remain saveable and move into the related library lane without IGDB", async (t) => {
  let online = true;
  const fixture = setup(undefined, () => online);
  t.after(() => fixture.store.close());
  await seed(fixture);
  const target = { igdbId: 101 };
  const initial = await fixture.action("discovery.fit", target);
  assert.partialDeepStrictEqual(initial, { similar: [{ igdbId: 202 }] });
  online = false;
  const saved = await fixture.action("library.add", { igdbId: 202, status: "wishlist" });
  assert.partialDeepStrictEqual(saved, { status: "wishlist", game: { igdbId: 202, developers: ["Studio Copper"] } });
  const fit = z.object({ relatedLibraryIds: z.array(z.number()), similar: z.array(z.object({ igdbId: z.number() })) })
    .parse(await fixture.action("discovery.fit", target));
  assert.ok(fit.relatedLibraryIds.includes(202));
  assert.ok(!fit.similar.some(({ igdbId }) => igdbId === 202));
});

test("Unrated still opens after restoring games whose snapshot has no timestamps, and Recall's hint names the favorite rating", async (t) => {
  const fixture = setup();
  t.after(() => fixture.store.close());
  const { action } = fixture;
  const empty = gamesResult.parse(await action("recall.batch", { mode: "favorites" }));
  assert.match(empty.message ?? "", new RegExp(`${FAVORITE_RATING} or higher`));

  await seed(fixture);
  const snapshot = {
    status: "played", userRating: null, notes: null, hoursPlayed: null,
    startedAt: null, completedAt: null, createdAt: null, updatedAt: null,
  };
  for (const igdbId of [206, 208]) {
    await action("library.add", { igdbId, status: "backlog" });
    await action("library.remove", { igdbId });
    await action("library.restore", { igdbId, snapshot: { ...snapshot, id: 900 + igdbId } });
  }
  const unrated = z.object({ entries: z.array(z.object({ game: z.object({ igdbId: z.number() }), updatedAt: z.string() })) })
    .parse(await action("recall.unrated", {}));
  assert.deepEqual(unrated.entries.map(({ game }) => game.igdbId).sort(), [204, 206, 208]);
});
