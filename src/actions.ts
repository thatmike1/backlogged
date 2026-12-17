import type { DatabaseSync } from "node:sqlite";
import { ActionError, createRegistry, defineAction } from "oneset";
import { z } from "zod";
import * as db from "./db/index.js";
import * as igdb from "./services/igdb.js";
import { emptyMetadata, gameProgress, gameStatus, recommendationResponse, type GameData } from "./types/index.js";

const igdbId = z.number().int().positive().describe("IGDB game ID");
const idInput = z.strictObject({ igdbId });
const rating = z.number().min(1).max(10);
const noteLimit = 20_000;
const libraryFields = z.strictObject({
  status: gameStatus,
  userRating: rating.nullable(),
  notes: z.string().max(noteLimit).nullable(),
  progress: gameProgress.nullable(),
  hoursPlayed: z.number().nonnegative().nullable(),
});
const libraryInput = idInput.extend(libraryFields.partial().shape);
const librarySnapshot = libraryFields.extend({
  // snapshots taken by clients from before the field carry no progress; it restores as null
  progress: gameProgress.nullable().optional(),
  id: z.number().int().positive(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
const expected = librarySnapshot.partial().optional();
const libraryChanged = () => new ActionError(409, "library_changed", "This game changed in another client. Refresh the shelf before editing it again.");

function checkExpected(entry: db.LibraryRowSnapshot | null, expectedEntry: z.infer<typeof expected>) {
  if (expectedEntry && (!entry || Object.entries(expectedEntry).some(([key, value]) =>
    entry[key as keyof db.LibraryRowSnapshot] !== value))) throw libraryChanged();
}
const query = z.string().trim().min(1).max(160);
const pageSize = z.number().int().positive().max(100).optional();

export type BackloggedAction = Parameters<typeof createRegistry>[0][number];
type MetadataSource = Pick<typeof igdb, "searchGames" | "getGameById" | "getGamesByIds">;

function forClient({ metadata, ...game }: GameData) {
  return { ...game, ...emptyMetadata, ...metadata };
}

export function createBackloggedRegistry(
  store: DatabaseSync,
  { extend, source = igdb, cachedGame, owner, catalogOnly, beforeAction }: {
    cachedGame?: (id: number) => GameData | undefined;
    owner?: number;
    catalogOnly?: boolean;
    beforeAction?: (action: BackloggedAction) => void;
    extend?: (store: DatabaseSync) => readonly BackloggedAction[];
    source?: MetadataSource;
  } = {},
) {
  async function findGame(id: number) {
    const cached = db.getGameByIgdbId(store, id) ?? cachedGame?.(id);
    if (cached) return cached;
    const remote = await source.getGameById(id);
    if (!remote) throw new ActionError(404, "game_not_found", "IGDB game not found.");
    return remote;
  }

  function libraryEntry(gameId: number) {
    const [entry] = db.getLibrary(store, { gameId, owner });
    if (!entry) throw new ActionError(404, "not_in_library", "Game is not in the library.");
    return entry;
  }

  let backfilling = false;
  return createRegistry([
    defineAction({
      name: "library.list",
      area: "library",
      summary: "Read the game library. Filter by status, rating range, vibe ratings, title, genres or category names.",
      mutates: false,
      input: z.strictObject({
        status: gameStatus.optional(),
        minRating: rating.optional(),
        maxRating: rating.optional(),
        vibe: z.boolean().optional().describe("true keeps only vibe ratings: scores on games he has not played"),
        genres: z.array(query).max(30).optional(),
        categories: z.array(query).max(30).optional(),
        search: query.optional(),
      }),
      run: (filters) => db.getLibrary(store, { filters, owner }),
    }),
    defineAction({
      name: "library.add",
      area: "library",
      summary: "Add an IGDB game to the library. Existing entries are returned as-is. Use library_update to edit one.",
      mutates: true,
      input: libraryInput.extend({ ifAbsent: z.boolean().optional() }),
      run: async ({ igdbId: gameId, status = "backlog", ifAbsent, ...fields }) => {
        const game = await findGame(gameId);
        return db.transaction(store, () => {
          const id = "id" in game ? game.id : db.upsertGame(store, game);
          if (ifAbsent && db.getLibraryEntry(store, id, owner)) throw libraryChanged();
          db.addToLibrary(store, id, status, fields, owner);
          return libraryEntry(id);
        });
      },
    }),
    defineAction({
      name: "library.update",
      area: "library",
      summary: "Edit a library entry. Omit fields to keep them. Null clears the user rating, notes, progress or hours.",
      mutates: true,
      input: libraryInput.extend({ expected }),
      run: ({ igdbId: gameId, expected: expectedEntry, ...updates }) => db.transaction(store, () => {
        const id = db.getGameByIgdbId(store, gameId)?.id;
        if (id === undefined) throw new ActionError(404, "not_in_library", "Game is not in the library.");
        checkExpected(db.getLibraryEntry(store, id, owner), expectedEntry);
        db.updateLibraryEntry(store, id, updates, owner);
        return libraryEntry(id);
      }),
    }),
    defineAction({
      name: "library.remove",
      area: "library",
      summary: "Remove an IGDB game from the library. Keeps cached metadata and recommendation history.",
      mutates: true,
      input: idInput.extend({ expected, returnSnapshot: z.boolean().optional() }),
      run: ({ igdbId: gameId, expected: expectedEntry, returnSnapshot }) => db.transaction(store, () => {
        const game = db.getGameByIgdbId(store, gameId);
        const entry = game ? db.getLibraryEntry(store, game.id, owner) : null;
        checkExpected(entry, expectedEntry);
        if (!entry || !game) return { removed: false };
        // only the old single-library build saved longer notes; Restore would refuse this snapshot
        if (returnSnapshot && (entry.notes?.length ?? 0) > noteLimit) {
          throw new ActionError(422, "note_too_long", "This game's note is over 20,000 characters, so removing it could not be undone. Shorten the note, then remove the game.");
        }
        db.removeFromLibrary(store, game.id, owner);
        const { gameId: _gameId, ...snapshot } = entry;
        return returnSnapshot ? { removed: true, snapshot } : { removed: true };
      }),
    }),
    defineAction({
      name: "library.restore",
      area: "library",
      summary: "Undo a library removal using the snapshot returned by library_remove. Refuses to replace an existing entry.",
      mutates: true,
      input: idInput.extend({ snapshot: librarySnapshot }),
      run: ({ igdbId: gameId, snapshot }) => db.transaction(store, () => {
        const game = db.getGameByIgdbId(store, gameId);
        if (!game || !db.restoreLibraryEntry(store, game.id, snapshot, owner)) throw libraryChanged();
        return libraryEntry(game.id);
      }),
    }),
    defineAction({
      name: "library.stats",
      area: "library",
      summary: "Count the library by status and report ratings, hours and top genres.",
      mutates: false,
      input: z.strictObject({}),
      run: () => {
        const { total, avg_rating, total_hours, ...byStatus } = db.getLibraryStats(store, owner);
        return {
          totalGames: total,
          byStatus,
          averageRating: avg_rating,
          totalHoursPlayed: total_hours ?? 0,
          topGenres: db.getTopGenres(store, undefined, owner),
        };
      },
    }),
    defineAction({
      name: "category.list",
      area: "categories",
      summary: "List library categories.",
      mutates: false,
      input: z.strictObject({}),
      run: () => db.getCategories(store, owner),
    }),
    defineAction({
      name: "category.create",
      area: "categories",
      summary: "Create a library category.",
      mutates: true,
      input: z.strictObject({
        name: query,
        description: z.string().max(500).optional(),
        color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
      }),
      run: ({ name, description, color }) => db.transaction(store, () => {
        if (db.getCategories(store, owner).some((category) => category.name === name)) {
          throw new ActionError(409, "category_exists", "Category already exists.");
        }
        return { categoryId: db.createCategory(store, name, description, color, owner) };
      }),
    }),
    defineAction({
      name: "category.tag",
      area: "categories",
      summary: "Set a category tag on a cached game. Pass enabled false to remove it.",
      mutates: true,
      input: idInput.extend({ categoryId: z.number().int().positive(), enabled: z.boolean().optional() }),
      run: ({ igdbId: gameId, categoryId, enabled = true }) => db.transaction(store, () => {
        const game = db.getGameByIgdbId(store, gameId);
        if (!game) throw new ActionError(404, "game_not_found", "Game has not been cached.");
        if (!db.getCategories(store, owner).some(({ id }) => id === categoryId)) {
          throw new ActionError(404, "category_not_found", "Category not found.");
        }
        const setTag = enabled ? db.addGameToCategory : db.removeGameFromCategory;
        setTag(store, game.id, categoryId, owner);
        return { categoryId, enabled };
      }),
    }),
    defineAction({
      name: "game.search",
      area: "games",
      summary: "Find games by title in IGDB. Take igdbId from the result to add or inspect a game.",
      mutates: false,
      input: z.strictObject({ query, limit: pageSize }),
      run: async ({ query, limit }) => (await source.searchGames(query, limit)).map(forClient),
    }),
    defineAction({
      name: "game.discover",
      area: "games",
      summary: "Find popular or recently released games on IGDB, or browse by genre.",
      mutates: false,
      input: z.strictObject({
        type: z.enum(["popular", "recent"]).optional(),
        genre: query.optional(),
        limit: pageSize,
      }),
      run: async ({ type, genre, limit }) => {
        if (catalogOnly) return db.searchGames(store, "")
          .filter(game => !genre || game.genres.some(value => value.toLowerCase() === genre.toLowerCase()))
          .sort((a, b) => type === "recent" ? (b.releaseDate ?? 0) - (a.releaseDate ?? 0) : (b.rating ?? 0) - (a.rating ?? 0))
          .slice(0, limit).map(forClient);
        if (genre) return (await igdb.getGamesByGenre(genre, limit)).map(forClient);
        const discover = type === "recent" ? igdb.getRecentGames : igdb.getPopularGames;
        return (await discover(limit)).map(forClient);
      },
    }),
    defineAction({
      name: "game.local-search",
      area: "games",
      summary: "Find games already cached in the local database by title.",
      mutates: false,
      input: z.strictObject({ query }),
      run: ({ query }) => db.searchGames(store, query),
    }),
    defineAction({
      name: "game.detail",
      area: "games",
      summary: "Read game details and its library entry, if present. Uses cached metadata for saved games.",
      mutates: false,
      input: idInput,
      run: async ({ igdbId: gameId }) => {
        const game = await findGame(gameId);
        return "id" in game
          ? { game, library: db.getLibrary(store, { gameId: game.id, owner })[0] ?? null }
          : { game: forClient(game), library: null };
      },
    }),
    defineAction({
      name: "game.backfill",
      area: "games",
      summary: "Fetch expanded IGDB metadata for library games in bulk. By default skip already enriched entries.",
      mutates: true,
      long: true,
      input: z.strictObject({ limit: z.number().int().min(1).max(2000).optional(), refresh: z.boolean().optional() }),
      run: async ({ limit = 500, refresh = false }) => {
        if (backfilling) throw new ActionError(409, "backfill_running", "A metadata backfill is already running.");
        backfilling = true;
        try {
          const ids = db.gamesForBackfill(store, limit, refresh, owner);
          const missing: number[] = [];
          let updated = 0;
          for (let offset = 0; offset < ids.length; offset += 40) {
            const batch = ids.slice(offset, offset + 40);
            const games = await source.getGamesByIds(batch);
            const returned = new Set(games.map(({ igdbId }) => igdbId));
            missing.push(...batch.filter((id) => !returned.has(id)));
            db.transaction(store, () => {
              for (const game of games) db.upsertGame(store, game);
            });
            updated += games.length;
          }
          return { requested: ids.length, updated, missing };
        } finally {
          backfilling = false;
        }
      },
    }),
    defineAction({
      name: "recommendation.log",
      area: "recommendations",
      summary: "Record a game recommendation and the reason it was suggested.",
      mutates: true,
      input: idInput.extend({ context: z.string().max(20_000).optional() }),
      run: async ({ igdbId: gameId, context }) => {
        const game = await findGame(gameId);
        return db.transaction(store, () => ({
          id: db.logRecommendation(store, "id" in game ? game.id : db.upsertGame(store, game), context, owner),
        }));
      },
    }),
    defineAction({
      name: "recommendation.respond",
      area: "recommendations",
      summary: "Record the user's response to a recommendation using the recommendation log ID. A null response reopens it.",
      mutates: true,
      input: z.strictObject({
        id: z.number().int().positive(),
        response: recommendationResponse.nullable(),
        // the response this replaces, so an undo cannot reopen an answer given elsewhere since
        expected: recommendationResponse.nullable().optional(),
      }),
      run: ({ id, response, expected: previous }) => db.transaction(store, () => {
        const current = db.getRecommendation(store, id, owner);
        if (!current) throw new ActionError(404, "recommendation_not_found", "Recommendation log entry not found.");
        if (previous !== undefined && current.response !== previous) {
          throw new ActionError(409, "recommendation_changed", "This suggestion was answered again elsewhere, so it was left as it is.");
        }
        db.updateRecommendationResponse(store, id, response, owner);
        return db.getRecommendation(store, id, owner)!;
      }),
    }),
    defineAction({
      name: "recommendation.history",
      area: "recommendations",
      summary: "Read recent game recommendations, their context and the user's responses.",
      mutates: false,
      input: z.strictObject({ limit: pageSize }),
      run: ({ limit }) => db.getRecentRecommendations(store, limit, owner),
    }),
    ...(extend?.(store) ?? []),
  ].filter(action => owner === undefined || action.name !== "game.backfill"), { allow: beforeAction });
}
