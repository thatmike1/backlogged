import { ownerFilter } from "../src/db/owner.js";
import type { DatabaseSync } from "node:sqlite";
import { defineAction } from "oneset";
import { z } from "zod";
import type { BackloggedAction } from "../src/actions.js";
import * as db from "../src/db/index.js";
import { knownGames, uniqueEditions } from "./editions.js";
import { gameMetadata, type Game, type GameData, type LibraryEntryWithGame } from "../src/types/index.js";
import { fitTaste, qualityPrior, rankGames, type TastePick, type TasteReason } from "../taste/index.mjs";
import { FAVORITE_RATING } from "../src/scale.mjs";
import {
  catalogDeadline, catalogQuery, connectionsQuery, createCatalog, DISCOVER_EARLIEST_YEAR, DISCOVER_FROM_YEAR, discoverScope,
  fitsDiscover, genreQuery, idQuery, recentGenreQuery,
  uniqueGames, varietyQuery, yearQuery,
  type PublicGame,
} from "./catalog.js";

const gameId = z.number().int().positive();
const discoverYear = z.number().int().min(DISCOVER_EARLIEST_YEAR).refine(year => year <= new Date().getUTCFullYear(), "Pick a year no later than this one.");
const selection = {
  limit: z.number().int().min(1).max(24).optional(),
  excludeIds: z.array(gameId).max(500).optional(),
};
const recallInput = z.strictObject({
  ...selection,
  mode: z.enum(["genre", "year", "favorites", "recommended"]),
  genre: z.string().trim().min(1).max(80)
    .refine((value) => !/["\\\x00-\x1f\x7f]/.test(value), "Use a genre name without quotes or control characters.").optional(),
  year: z.number().int().min(1950).max(new Date().getUTCFullYear()).optional(),
}).refine(({ mode, genre, year }) =>
  (mode === "genre") === (genre !== undefined) && (mode === "year") === (year !== undefined),
  "Provide genre for genre mode or year for year mode. Favorites and recommended take neither.",
);

const key = (name: string) => name.trim().normalize("NFKC").toLowerCase();
const byQuality = (a: PublicGame, b: PublicGame) => qualityPrior(b) - qualityPrior(a) || a.igdbId - b.igdbId;
const hasConnections = (game: PublicGame) => game.franchises.length > 0 || game.developers.length > 0;
const sparseReason = "Your library has little evidence for a specific reason to pick this game.";

function publicFromDb({ id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...game }: Game): PublicGame {
  return game;
}

function favoriteGames(entries: { game: PublicGame; status: LibraryEntryWithGame["status"]; userRating: number | null }[]) {
  return entries.flatMap(({ game, status, userRating }) =>
    (status === "played" || status === "playing") && userRating !== null && userRating >= FAVORITE_RATING
      ? [{ game, userRating }]
      : [],
  ).sort((a, b) => b.userRating - a.userRating || a.game.igdbId - b.game.igdbId);
}

function favoriteAnchors(entries: LibraryEntryWithGame[], count = 12) {
  const ordered = favoriteGames(entries).sort((a, b) => b.userRating - a.userRating
    || (b.game.releaseDate ?? 0) - (a.game.releaseDate ?? 0) || a.game.igdbId - b.game.igdbId);
  const seen = new Set<string>();
  const diverse: PublicGame[] = [];
  const reserve: PublicGame[] = [];
  for (const { game } of ordered) {
    const group = game.franchises.length ? game.franchises.map(name => `series:${key(name)}`)
      : game.developers.map(name => `studio:${key(name)}`);
    if (group.some(name => seen.has(name))) {
      reserve.push(game);
    } else {
      for (const name of group) seen.add(name);
      diverse.push(game);
    }
  }
  return [...diverse, ...reserve].slice(0, count);
}

function topFeatures(games: readonly PublicGame[], field: "genres" | "themes" | "franchises" | "developers") {
  const counts = new Map<string, { name: string; count: number }>();
  for (const game of games) {
    for (const [normalized, name] of new Map(game[field].map((name) => [key(name), name]))) {
      if (!normalized) continue;
      const feature = counts.get(normalized);
      if (feature) feature.count++;
      else counts.set(normalized, { name, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function relatedGames(games: readonly PublicGame[]) {
  const direct = new Set(games.flatMap((game) => game.similarGames));
  const genreKeys = new Set(games.flatMap((game) => game.genres.map(key)));
  const franchiseKeys = new Set(games.flatMap((game) => game.franchises.map(key)));
  const developerKeys = new Set(games.flatMap((game) => game.developers.map(key)));
  return (game: PublicGame) => {
    if (direct.has(game.igdbId)) return 3;
    if (game.franchises.some((name) => franchiseKeys.has(key(name)))
      || game.developers.some((name) => developerKeys.has(key(name)))) return 2;
    return game.genres.some((name) => genreKeys.has(key(name))) ? 1 : 0;
  };
}

function relatedQueries(games: readonly PublicGame[], scope?: string) {
  // take the first few links from each favorite before taking more from any one game.
  const ids = new Set<number>();
  const rowLength = Math.max(0, ...games.map((game) => game.similarGames.length));
  for (let index = 0; index < rowLength && ids.size < 100; index++) {
    for (const game of games) {
      const id = game.similarGames[index];
      if (id !== undefined) ids.add(id);
    }
  }
  const names = (field: "genres" | "franchises" | "developers", count: number) =>
    topFeatures(games, field).slice(0, count).map(({ name }) => name);
  return [
    idQuery([...ids]),
    connectionsQuery(names("franchises", 8), names("developers", 8), scope),
    genreQuery(names("genres", 2), scope),
  ];
}

type Favorite = { game: PublicGame; userRating: number };
type DiscoveryReason = TasteReason | (Omit<TasteReason, "kind"> & { kind: "similarGames" });

function reasonsFor(pick: TastePick<PublicGame>, favorites: readonly Favorite[]): DiscoveryReason[] {
  const priority = (reason: TasteReason) => reason.kind === "franchises" ? 0 : reason.kind === "companies" ? 1 : 2;
  if (pick.reasons.length) return [...pick.reasons].sort((a, b) => priority(a) - priority(b));
  const similar = favorites.find(({ game }) =>
    game.igdbId !== pick.id && (game.similarGames.includes(pick.id) || pick.game.similarGames.includes(game.igdbId)),
  );
  if (!similar) return [];
  const { game: { igdbId, name }, userRating } = similar;
  return [{
    text: `IGDB lists this as similar to ${name} (your rating: ${userRating}/10)`,
    kind: "similarGames",
    feature: "IGDB similar games",
    source: { id: igdbId, name, rating: userRating },
  }];
}

function presentPick(pick: TastePick<PublicGame>, kind: "ranked" | "wildcard", favorites: readonly Favorite[]) {
  const reasons = reasonsFor(pick, favorites);
  return {
    ...pick,
    kind,
    reasons,
    reasonMessage: pick.tasteScore < 0 ? "Some of your ratings point against this pick." : reasons.length ? null : sparseReason,
  };
}

function poolStatus(live: boolean, cached: boolean) {
  if (live && cached) return "mixed";
  if (live) return "live";
  return cached ? "cache" : "unavailable";
}

export function createDiscovery(store: DatabaseSync, fetchGames = catalogQuery, owner?: number, catalog = createCatalog(fetchGames)) {

  function discoverFromYear() {
    const stored = discoverYear.safeParse(Number(db.getLibrarySetting(store, "discover_from_year", owner)));
    return stored.success ? stored.data : DISCOVER_FROM_YEAR;
  }

  function exclusions(library: LibraryEntryWithGame[], extra: readonly number[] = []) {
    const rejected = db.getRejectedGameIds(store, owner).flatMap(gameId => db.getGameById(store, gameId) ?? []);
    // an excluded wildcard or Recall card should also suppress its other editions.
    const session = extra.flatMap(igdbId => catalog.find(igdbId) ?? db.getGameByIgdbId(store, igdbId) ?? []);
    return knownGames([...library.map(({ game }) => game), ...rejected, ...session], extra);
  }

  function localCandidates() {
    return store.prepare(`
      SELECT g.igdb_id FROM games AS g
      LEFT JOIN library AS l ON l.game_id = g.id AND ${ownerFilter(owner, "l")}
      WHERE l.id IS NULL
      ORDER BY g.rating DESC, g.id
      LIMIT 200
    `).all().flatMap(({ igdb_id }) => {
      if (typeof igdb_id !== "number") return [];
      const game = db.getGameByIgdbId(store, igdb_id);
      return game ? [publicFromDb(game)] : [];
    });
  }

  async function getPool(queries: (string | null)[], deadline: number) {
    const batches = await Promise.all(queries.flatMap((query) => query ? [catalog.read(query, deadline)] : []));
    return {
      live: batches.some(({ source }) => source === "live"),
      cached: batches.some(({ source }) => source === "cache"),
      incomplete: batches.some(({ incomplete }) => incomplete),
      games: uniqueGames(batches.flatMap(({ games }) => games)),
    };
  }

  function withPublicMetadata({ game, userRating, status, progress }: LibraryEntryWithGame) {
    return {
      game: hasConnections(game) ? publicFromDb(game) : catalog.find(game.igdbId) ?? publicFromDb(game),
      userRating,
      status,
      progress,
    };
  }

  async function getFavorites(deadline: number) {
    const saved = favoriteAnchors(db.getLibrary(store, { owner }));
    const missingIds = saved.filter((game) => !hasConnections(game) && !catalog.find(game.igdbId))
      .map(({ igdbId }) => igdbId);
    const enrichment = await getPool([idQuery(missingIds)], deadline);
    return {
      games: saved.map((game) => hasConnections(game) ? game : catalog.find(game.igdbId) ?? game),
      incomplete: enrichment.incomplete,
    };
  }

  function candidates(
    pool: Awaited<ReturnType<typeof getPool>>,
    matches: (game: PublicGame) => boolean,
    localMatches = matches,
  ) {
    const games = pool.games.filter(matches);
    const remoteIds = new Set(games.map(({ igdbId }) => igdbId));
    const local = localCandidates().filter((game) => localMatches(game) && !remoteIds.has(game.igdbId));
    return {
      games: uniqueEditions([...games, ...local]),
      source: poolStatus(pool.live, pool.cached || local.length > 0),
    };
  }

  function message(incomplete: boolean, hasGames: boolean, empty: string) {
    if (incomplete) {
      return hasGames
        ? "IGDB did not finish loading. Showing the games available so far."
        : "IGDB did not finish loading and there are no matching games in the cache.";
    }
    return hasGames ? null : empty;
  }

  // suggestions logged for Mike (by an agent or an import) that he has not answered and that are not on the shelf
  function pendingRecommendations() {
    const seen = new Set<number>();
    return store.prepare(`
      SELECT r.id, r.context, r.game_id FROM recommendation_log r
      LEFT JOIN library l ON l.game_id = r.game_id AND ${ownerFilter(owner, "l")}
      WHERE ${ownerFilter(owner, "r")} AND r.response IS NULL AND l.id IS NULL
      ORDER BY r.recommended_at DESC, r.id DESC
    `).all().flatMap((row) => {
      const game = typeof row.game_id === "number" && !seen.has(row.game_id) ? db.getGameById(store, row.game_id) : null;
      if (!game) return [];
      seen.add(game.id);
      return [{ game: catalog.find(game.igdbId) ?? publicFromDb(game), recommendation: { id: row.id as number, context: row.context as string | null } }];
    });
  }

  const actions: readonly BackloggedAction[] = [
    defineAction({
      name: "discovery.get",
      area: "discovery",
      summary: "Rank new games against the current library and offer a distinct wildcard.",
      mutates: false,
      input: z.strictObject(selection),
      run: async ({ limit = 5, excludeIds }) => {
        const fromYear = discoverFromYear();
        const scope = discoverScope(fromYear);
        const deadline = catalogDeadline();
        // start variety while loading the public details of favorites.
        const loadingFavorites = getFavorites(deadline);
        const variety = getPool([varietyQuery(scope)], deadline);
        const favorites = await loadingFavorites;
        const favoriteGenres = topFeatures(favorites.games, "genres").slice(0, 2).map(({ name }) => name);
        const related = await getPool([...relatedQueries(favorites.games, scope), recentGenreQuery(favoriteGenres, scope)], deadline);
        const broad = await variety;
        const relation = relatedGames(favorites.games);
        const pool = {
          live: related.live || broad.live,
          cached: related.cached || broad.cached,
          incomplete: favorites.incomplete || related.incomplete || broad.incomplete,
          games: uniqueGames([...related.games.filter((game) => relation(game) > 0), ...broad.games]),
        };
        const library = db.getLibrary(store, { owner });
        const excluded = exclusions(library, excludeIds);
        const eligible = (game: PublicGame) => fitsDiscover(game, fromYear) && !excluded(game);
        const { games, source } = candidates(pool, eligible, (game) =>
          eligible(game) && (relation(game) > 0 || qualityPrior(game) > 0),
        );
        const tasteEntries = library.map(withPublicMetadata);
        const currentFavorites = favoriteGames(tasteEntries);
        const ranked = rankGames(fitTaste(tasteEntries), games, {
          limit, maxPerFranchise: 2, freshFranchisesFirst: 4, includeCautions: true,
        });
        return {
          ranked: ranked.ranked.map((pick) => presentPick(pick, "ranked", currentFavorites)),
          wildcard: ranked.wildcard ? presentPick(ranked.wildcard, "wildcard", currentFavorites) : null,
          source,
          message: message(pool.incomplete, ranked.ranked.length > 0, "No new games found in the current discovery pool."),
        };
      },
    }),
    defineAction({
      name: "discovery.settings",
      area: "discovery",
      summary: `Read the release year Discover starts from. Discover only offers PC games first released in or after it; ${DISCOVER_FROM_YEAR} until changed.`,
      mutates: false,
      input: z.strictObject({}),
      run: () => ({ fromYear: discoverFromYear() }),
    }),
    defineAction({
      name: "discovery.configure",
      area: "discovery",
      summary: "Set the release year Discover starts from, for this library. Recall is not affected.",
      mutates: true,
      input: z.strictObject({ fromYear: discoverYear }),
      run: ({ fromYear }) => {
        db.setLibrarySetting(store, "discover_from_year", String(fromYear), owner);
        return { fromYear };
      },
    }),
    defineAction({
      name: "taste.profile",
      area: "discovery",
      summary: "Summarize rated games and the genres and themes shared by favorites.",
      mutates: false,
      input: z.strictObject({}),
      run: () => {
        const library = db.getLibrary(store, { owner });
        const favorites = favoriteGames(library);
        const games = favorites.map(({ game }) => game);
        return {
          libraryCount: library.length,
          ratedCount: library.filter(({ userRating }) => userRating !== null).length,
          favorites: favorites.slice(0, 12).map(({ game: { igdbId, name, coverUrl }, userRating }) =>
            ({ igdbId, name, coverUrl, userRating })),
          topGenres: topFeatures(games, "genres").slice(0, 8),
          topThemes: topFeatures(games, "themes").slice(0, 8),
        };
      },
    }),
    defineAction({
      name: "discovery.fit",
      area: "discovery",
      summary: "Explain how a game fits the library and find other games related to it.",
      mutates: false,
      input: z.strictObject({ igdbId: gameId }),
      run: async ({ igdbId }) => {
        const deadline = catalogDeadline();
        const stored = db.getGameByIgdbId(store, igdbId);
        const local = stored ? publicFromDb(stored) : undefined;
        const cached = catalog.find(igdbId) ?? (local && hasConnections(local) ? local : undefined);
        const lookup = cached ? null : await getPool([idQuery([igdbId])], deadline);
        const game = cached ?? lookup?.games.find((candidate) => candidate.igdbId === igdbId) ?? local;
        if (!game) {
          return {
            game: null, reasons: [], cautions: [], confidence: "low", evidence: null, tasteScore: null, similar: [], relatedLibraryIds: [],
            source: poolStatus(lookup?.live ?? false, lookup?.cached ?? false),
            message: message(lookup?.incomplete ?? false, false, "IGDB did not find this game."),
          };
        }

        const relation = relatedGames([game]);
        const pool = await getPool(relatedQueries([game]), deadline);
        const library = db.getLibrary(store, { owner });
        const withoutTarget = library.filter(({ game }) => game.igdbId !== igdbId).map(withPublicMetadata);
        const [fit] = rankGames(fitTaste(withoutTarget), [game], { limit: 1, includeCautions: true }).ranked;
        const reasons = reasonsFor(fit, favoriteGames(withoutTarget));
        const excluded = exclusions(library, [igdbId]);
        const { games, source } = candidates(pool, (candidate) =>
          !excluded(candidate) && relation(candidate) > 0,
        );
        const similar = games.sort((a, b) => relation(b) - relation(a) || byQuality(a, b)).slice(0, 6);
        const relatedLibraryIds = library.map(({ game }) => game).filter(game => game.igdbId !== igdbId && relation(game) > 0)
          .sort((a, b) => relation(b) - relation(a) || byQuality(a, b)).map(game => game.igdbId);
        return {
          game,
          reasons,
          cautions: fit.cautions ?? [],
          confidence: fit.confidence,
          evidence: fit.evidence,
          tasteScore: fit.tasteScore,
          similar,
          relatedLibraryIds,
          source: poolStatus(source === "live" || source === "mixed" || (lookup?.live ?? false),
            source === "cache" || source === "mixed" || Boolean(cached) || (lookup?.live ? false : Boolean(local))
              || (lookup?.cached ?? false)),
          message: message(pool.incomplete || (lookup?.incomplete ?? false), similar.length > 0, "No other matching games were found.")
            ?? (reasons.length ? null : sparseReason),
        };
      },
    }),
    defineAction({
      name: "recall.batch",
      area: "discovery",
      summary: "Find games to recall by genre, release year, or connection to a favorite.",
      mutates: false,
      input: recallInput,
      run: async (input) => {
        const { limit = 12, excludeIds, genre, year } = input;
        if (input.mode === "recommended") {
          const library = db.getLibrary(store, { owner });
          const excluded = exclusions(library, excludeIds);
          const games = pendingRecommendations().filter(({ game }) => !excluded(game));
          return {
            games: games.slice(0, limit).map(({ game, recommendation }) => ({ ...game, recommendation })),
            source: "cache",
            message: games.length ? null : "No open recommendations. Every suggestion has an answer.",
          };
        }
        const deadline = catalogDeadline();
        const favorites = input.mode === "favorites" ? await getFavorites(deadline) : { games: [], incomplete: false };
        const queries = genre ? [genreQuery([genre])] : year ? [yearQuery(year)] : relatedQueries(favorites.games);
        const pool = await getPool(queries, deadline);
        const library = db.getLibrary(store, { owner });
        const excluded = exclusions(library, excludeIds);
        const relation = relatedGames(favorites.games);
        const genreKey = genre ? key(genre) : null;
        const matches = (game: PublicGame) => {
          if (excluded(game)) return false;
          if (genreKey) return game.genres.some((name) => key(name) === genreKey);
          if (year) return game.releaseDate !== null && game.releaseDate !== 0
            && new Date(game.releaseDate * 1000).getUTCFullYear() === year;
          return relation(game) > 0;
        };
        const { games, source } = candidates(pool, matches);
        games.sort((a, b) => relation(b) - relation(a) || byQuality(a, b));
        const empty = input.mode === "favorites" && !favorites.games.length
          ? `Rate a played or playing game ${FAVORITE_RATING} or higher to recall games connected to your favorites.`
          : "No new games match this Recall selection.";
        return {
          games: games.slice(0, limit),
          source,
          message: message(pool.incomplete || favorites.incomplete, games.length > 0, empty),
        };
      },
    }),
    defineAction({
      name: "recall.unrated",
      area: "discovery",
      summary: "Shelf games without a rating: played but unrated first (to rate), then playing and dropped, then backlog games whose play status may need clarifying. Wishlist and never-for-me games are left out; unplayed games never need a rating.",
      mutates: false,
      input: z.strictObject({ ...selection, limit: z.number().int().min(1).max(200).optional() }),
      run: ({ limit = 60, excludeIds = [] }) => {
        const skip = new Set(excludeIds);
        const order = { played: 0, playing: 1, dropped: 2, backlog: 3 } as Partial<Record<LibraryEntryWithGame["status"], number>>;
        const queue = db.getLibrary(store, { owner }).filter(({ userRating, status, game }) =>
          userRating === null && order[status] !== undefined && !skip.has(game.igdbId))
          .sort((a, b) => order[a.status]! - order[b.status]! || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || b.id - a.id);
        const counts = { rate: 0, clarify: 0 };
        for (const { status } of queue) counts[status === "backlog" ? "clarify" : "rate"]++;
        return {
          entries: queue.slice(0, limit).map((entry) => ({ ...entry, ask: entry.status === "backlog" ? "clarify" : "rate" })),
          ...counts,
        };
      },
    }),
  ];
  return {
    actions,
    findGame(igdbId: number): GameData | undefined {
      const game = catalog.find(igdbId);
      if (game) return { ...game, metadata: gameMetadata.parse(game) };
    },
  };
}
