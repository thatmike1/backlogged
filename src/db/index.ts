import { chmodSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  Game,
  LibraryEntry,
  LibraryEntryWithGame,
  Category,
  RecommendationLog,
  GameStatus,
  GameProgress,
  RecommendationResponse,
  LibraryFilters,
} from "../types/index.js";
import { ownerFilter, ownerInsert } from "./owner.js";
import { additions, columnAdditions, schema } from "./schema.js";
import { markBornShifted, shiftRatings } from "./rating-shift.js";
import { isVibeRating } from "../scale.mjs";
import { emptyMetadata, gameMetadata, type GameData } from "../types/index.js";

const SEED_PATH = fileURLToPath(new URL("../../backlogged.db", import.meta.url));
const DB_PATH = fileURLToPath(new URL("../../data/backlogged.db", import.meta.url));
export const defaultDbPath = DB_PATH;

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getDb(path = process.env.BACKLOGGED_DB ?? DB_PATH): DatabaseSync {
  const filename = path === ":memory:" ? path : resolve(path);
  if (filename === SEED_PATH) throw new Error("Open a runtime copy of the seed database.");
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    if (filename === DB_PATH && !existsSync(filename)) {
      const temp = `${filename}.seed-${randomUUID()}.db`;
      try {
        copyFileSync(SEED_PATH, temp, constants.COPYFILE_EXCL);
        chmodSync(temp, 0o600);
        // link publishes the complete copy, and a competing initializer cannot overwrite it.
        linkSync(temp, filename);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      } finally {
        rmSync(temp, { force: true });
      }
    }
    const current = statSync(filename, { throwIfNoEntry: false });
    const seed = statSync(SEED_PATH);
    if (current?.dev === seed.dev && current.ino === seed.ino) {
      throw new Error("Open a runtime copy of the seed database.");
    }
  }

  const db = new DatabaseSync(filename);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const hasTable = (name: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name) !== undefined;
    if (hasTable("accounts")) throw new Error("Open an accounts database through the account server.");
    if (hasTable("games") && !hasTable("game_metadata") && filename !== ":memory:") {
      const backup = filename.replace(/\.db$/, "") + `.pre-metadata-${randomUUID()}.db`;
      // sqlite copies committed pages from both the main file and any journal.
      db.prepare("VACUUM INTO ?").run(backup);
      chmodSync(backup, 0o600);
    }
    // every check that decides a schema change is made again under one write lock, so two processes opening the
    // same file at once cannot both act on what they saw (a second ALTER TABLE fails on a duplicate column)
    const born = migrateSchema(db);
    // a new database is born on the new rating scale; an existing one moves down a point once (see rating-shift.ts)
    if (!born) shiftRatings(db, filename === ":memory:" ? null : filename);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * bring the schema up to date in one write transaction: the first schema on a new file, the added tables, and any
 * column a database lacks. returns true when this call created the database, which is then marked as born on the
 * new rating scale in the same transaction, so a second opener can never mistake it for an old one and shift it.
 * `hooks.checked` runs after the column check and before the ALTER TABLE; tests use it to stage a competing opener.
 */
export function migrateSchema(db: DatabaseSync, hooks: { checked?: () => void } = {}): boolean {
  return transaction(db, () => {
    const hasTable = (name: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name) !== undefined;
    const born = !hasTable("games") || db.location() === null;
    if (!hasTable("game_metadata")) db.exec(schema);
    db.exec(additions);
    for (const { table, column, definition } of columnAdditions) {
      const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
      hooks.checked?.();
      if (!columns.some(({ name }) => name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
    }
    if (born) markBornShifted(db);
    driftedNotDropped(db);
    return born;
  });
}

/**
 * "drifted off" used to file a game as dropped, which the taste model reads as mildly negative; since 3 Dec 2026 it
 * files it as played. this moves the games marked that way before, once: a dropped status he picks by hand
 * afterwards stays. like the rating shift it leaves updated_at alone, since the rule moved, not the game
 */
function driftedNotDropped(db: DatabaseSync) {
  const first = db.prepare("INSERT OR IGNORE INTO migrations (name, state) VALUES ('drifted-not-dropped', 'applied')").run();
  if (first.changes === 0) return;
  db.prepare("UPDATE library SET status = 'played' WHERE status = 'dropped' AND progress = 'drifted'").run();
}

/**
 * open an existing database file as it is: no seeding, no schema changes, no rating shift. for maintenance commands
 * that must see the file's real state (scripts/undo-rating-shift.ts). throws when the file does not exist or is
 * the published seed.
 */
export function openExisting(path = process.env.BACKLOGGED_DB ?? DB_PATH, options?: { readOnly?: boolean }): DatabaseSync {
  const filename = resolve(path);
  const current = statSync(filename, { throwIfNoEntry: false });
  if (!current?.isFile()) throw new Error(`No database at ${filename}.`);
  const seed = statSync(SEED_PATH);
  if (filename === SEED_PATH || (current.dev === seed.dev && current.ino === seed.ino)) {
    throw new Error("That is the published seed, not a library. Open a runtime copy.");
  }
  const db = new DatabaseSync(filename, options ?? {});
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/**
 * convert row from database to Game type
 */
function rowToGame(row: Record<string, unknown>): Game {
  const metadata = gameMetadata.safeParse(
    typeof row.metadata === "string" ? JSON.parse(row.metadata) : undefined,
  );
  return {
    ...emptyMetadata,
    ...(metadata.success ? metadata.data : {}),
    id: row.id as number,
    igdbId: row.igdb_id as number,
    name: row.name as string,
    slug: row.slug as string,
    summary: row.summary as string | null,
    storyline: row.storyline as string | null,
    coverUrl: row.cover_url as string | null,
    releaseDate: row.release_date as number | null,
    rating: row.rating as number | null,
    ratingCount: row.rating_count as number | null,
    genres: JSON.parse((row.genres as string) || "[]"),
    themes: JSON.parse((row.themes as string) || "[]"),
    platforms: JSON.parse((row.platforms as string) || "[]"),
    gameModes: JSON.parse((row.game_modes as string) || "[]"),
    similarGames: JSON.parse((row.similar_games as string) || "[]"),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/**
 * convert row to LibraryEntry type
 */
function rowToLibraryEntry(row: Record<string, unknown>): LibraryEntry {
  return {
    id: row.id as number,
    gameId: row.game_id as number,
    status: row.status as GameStatus,
    userRating: row.user_rating as number | null,
    notes: row.notes as string | null,
    progress: (row.progress ?? null) as GameProgress | null,
    hoursPlayed: row.hours_played as number | null,
    completedAt: row.completed_at as string | null,
    startedAt: row.started_at as string | null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

// ============================================
// GAME OPERATIONS
// ============================================

/**
 * insert or update a game from IGDB data
 */
export function upsertGame(
  db: DatabaseSync,
  game: GameData,
): number {
  const stmt = db.prepare(`
    INSERT INTO games (igdb_id, name, slug, summary, storyline, cover_url, release_date, rating, rating_count, genres, themes, platforms, game_modes, similar_games)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(igdb_id) DO UPDATE SET
      name = excluded.name,
      slug = excluded.slug,
      summary = excluded.summary,
      storyline = excluded.storyline,
      cover_url = excluded.cover_url,
      release_date = excluded.release_date,
      rating = excluded.rating,
      rating_count = excluded.rating_count,
      genres = excluded.genres,
      themes = excluded.themes,
      platforms = excluded.platforms,
      game_modes = excluded.game_modes,
      similar_games = excluded.similar_games,
      updated_at = CURRENT_TIMESTAMP
  `);

  stmt.run(
    game.igdbId,
    game.name,
    game.slug,
    game.summary,
    game.storyline,
    game.coverUrl,
    game.releaseDate,
    game.rating,
    game.ratingCount,
    JSON.stringify(game.genres),
    JSON.stringify(game.themes),
    JSON.stringify(game.platforms),
    JSON.stringify(game.gameModes),
    JSON.stringify(game.similarGames),
  );

  // get the id of the inserted/updated game
  const idStmt = db.prepare("SELECT id FROM games WHERE igdb_id = ?");
  const id = idStmt.get(game.igdbId)?.id;
  if (typeof id !== "number") throw new Error("Game was not saved.");
  if (game.metadata) {
    db.prepare(`
      INSERT INTO game_metadata (game_id, payload) VALUES (?, ?)
      ON CONFLICT(game_id) DO UPDATE SET payload = excluded.payload
    `).run(id, JSON.stringify(game.metadata));
  }
  return id;
}

const gameQuery = `
  SELECT g.*, m.payload AS metadata
  FROM games g LEFT JOIN game_metadata m ON m.game_id = g.id
`;

/**
 * get a game by internal id
 */
export function getGameById(db: DatabaseSync, id: number): Game | null {
  const stmt = db.prepare(gameQuery + " WHERE g.id = ?");
  const row = stmt.get(id) as Record<string, unknown> | undefined;
  return row ? rowToGame(row) : null;
}

/**
 * get a game by IGDB id
 */
export function getGameByIgdbId(
  db: DatabaseSync,
  igdbId: number,
): Game | null {
  const stmt = db.prepare(gameQuery + " WHERE g.igdb_id = ?");
  const row = stmt.get(igdbId) as Record<string, unknown> | undefined;
  return row ? rowToGame(row) : null;
}

/**
 * search games by name
 */
export function searchGames(db: DatabaseSync, query: string): Game[] {
  const stmt = db.prepare(
    gameQuery + " WHERE instr(lower(g.name), lower(?)) > 0 ORDER BY g.name LIMIT 50",
  );
  const rows = stmt.all(query) as Record<string, unknown>[];
  return rows.map(rowToGame);
}

// ============================================
// LIBRARY OPERATIONS
// ============================================

/**
 * add a game to the library
 */
export function addToLibrary(
  db: DatabaseSync,
  gameId: number,
  status: GameStatus,
  options?: Partial<Pick<LibraryEntry, "userRating" | "notes" | "progress" | "hoursPlayed">>,
  owner?: number,
): number {
  const scope = ownerInsert(owner);
  const row = db.prepare(`
    INSERT INTO library (${scope.column}game_id, status, user_rating, notes, progress, hours_played)
    VALUES (${scope.value}?, ?, ?, ?, ?, ?)
    ON CONFLICT(${scope.column}game_id) DO NOTHING
    RETURNING id
  `).get(gameId, status, options?.userRating ?? null, options?.notes ?? null, options?.progress ?? null,
    options?.hoursPlayed ?? null);
  const id = row?.id ?? getLibraryEntry(db, gameId, owner)?.id;
  if (typeof id !== "number") throw new Error("Library entry was not saved.");
  return id;
}

/**
 * update library entry
 */
export function updateLibraryEntry(
  db: DatabaseSync,
  gameId: number,
  updates: Partial<
    Pick<
      LibraryEntry,
      | "status"
      | "userRating"
      | "notes"
      | "progress"
      | "hoursPlayed"
      | "completedAt"
      | "startedAt"
    >
  >,
  owner?: number,
): void {
  const fields: string[] = [];
  const values: SQLInputValue[] = [];

  if (updates.status !== undefined) {
    fields.push("status = ?");
    values.push(updates.status);
  }
  if (updates.userRating !== undefined) {
    fields.push("user_rating = ?");
    values.push(updates.userRating);
  }
  if (updates.notes !== undefined) {
    fields.push("notes = ?");
    values.push(updates.notes);
  }
  if (updates.progress !== undefined) {
    fields.push("progress = ?");
    values.push(updates.progress);
  }
  if (updates.hoursPlayed !== undefined) {
    fields.push("hours_played = ?");
    values.push(updates.hoursPlayed);
  }
  if (updates.completedAt !== undefined) {
    fields.push("completed_at = ?");
    values.push(updates.completedAt);
  }
  if (updates.startedAt !== undefined) {
    fields.push("started_at = ?");
    values.push(updates.startedAt);
  }

  if (fields.length === 0) return;

  fields.push("updated_at = CURRENT_TIMESTAMP");
  values.push(gameId);

  const stmt = db.prepare(
    `UPDATE library SET ${fields.join(", ")} WHERE game_id = ? AND ${ownerFilter(owner)}`,
  );
  stmt.run(...values);
}

/**
 * remove a game from library
 */
export function removeFromLibrary(db: DatabaseSync, gameId: number, owner?: number): boolean {
  const stmt = db.prepare(`DELETE FROM library WHERE game_id = ? AND ${ownerFilter(owner)}`);
  return Number(stmt.run(gameId).changes) > 0;
}

export type LibraryRowSnapshot = Omit<LibraryEntry, "gameId" | "createdAt" | "updatedAt" | "progress"> & {
  /** absent in snapshots from clients older than the field; restored as null */
  progress?: GameProgress | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export function restoreLibraryEntry(db: DatabaseSync, gameId: number, entry: LibraryRowSnapshot, owner?: number): boolean {
  const scope = ownerInsert(owner);
  // a client-supplied row id must not probe or occupy another account’s ids
  const restored = db.prepare(`
    INSERT INTO library (${scope.column}id, game_id, status, user_rating, notes, progress, hours_played, started_at, completed_at, created_at, updated_at)
    VALUES (${scope.value}?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, CURRENT_TIMESTAMP), coalesce(?, CURRENT_TIMESTAMP))
    ON CONFLICT DO NOTHING
  `).run(owner === undefined ? entry.id : null, gameId, entry.status, entry.userRating, entry.notes, entry.progress ?? null, entry.hoursPlayed,
    entry.startedAt, entry.completedAt, entry.createdAt, entry.updatedAt);
  return Number(restored.changes) > 0;
}

/**
 * get library entry for a game
 */
export function getLibraryEntry(
  db: DatabaseSync,
  gameId: number,
  owner?: number,
): LibraryEntry | null {
  const stmt = db.prepare(`SELECT * FROM library WHERE game_id = ? AND ${ownerFilter(owner)}`);
  const row = stmt.get(gameId) as Record<string, unknown> | undefined;
  return row ? rowToLibraryEntry(row) : null;
}

/**
 * get all library entries with game data
 */
export function getLibrary(
  db: DatabaseSync,
  { filters, gameId, owner }: { filters?: LibraryFilters; gameId?: number; owner?: number } = {},
): LibraryEntryWithGame[] {
  let query = `
    SELECT g.*, l.*, g.id AS game_row_id,
           g.created_at AS game_created_at, g.updated_at AS game_updated_at,
           m.payload AS metadata
    FROM library l
    JOIN games g ON l.game_id = g.id
    LEFT JOIN game_metadata m ON m.game_id = g.id
    WHERE ${ownerFilter(owner, "l")}
  `;
  const params: SQLInputValue[] = [];

  if (gameId !== undefined) {
    query += " AND l.game_id = ?";
    params.push(gameId);
  }
  if (filters?.status) {
    query += " AND l.status = ?";
    params.push(filters.status);
  }
  if (filters?.minRating !== undefined) {
    query += " AND l.user_rating >= ?";
    params.push(filters.minRating);
  }
  if (filters?.maxRating !== undefined) {
    query += " AND l.user_rating <= ?";
    params.push(filters.maxRating);
  }
  if (filters?.search) {
    query += " AND instr(lower(g.name), lower(?)) > 0";
    params.push(filters.search);
  }

  query += " ORDER BY l.updated_at DESC, l.id DESC";
  const categoriesByGame = new Map<number, Category[]>();
  for (const row of db.prepare(`
    SELECT gc.game_id, c.* FROM categories c
    JOIN game_categories gc ON c.id = gc.category_id
    WHERE ${ownerFilter(owner, "c")} AND ${ownerFilter(owner, "gc")}
    ORDER BY c.name
  `).all()) {
    if (typeof row.game_id !== "number") continue;
    const categories = categoriesByGame.get(row.game_id) ?? [];
    categories.push(rowToCategory(row));
    categoriesByGame.set(row.game_id, categories);
  }

  return db.prepare(query).all(...params).map((row) => {
    const entry = rowToLibraryEntry(row);
    return {
      ...entry,
      game: rowToGame({
        ...row,
        id: row.game_row_id,
        created_at: row.game_created_at,
        updated_at: row.game_updated_at,
      }),
      categories: categoriesByGame.get(entry.gameId) ?? [],
    };
  }).filter(({ game, categories, status, userRating }) =>
    (!filters?.vibe || isVibeRating({ status, userRating })) &&
    (!filters?.genres?.length || filters.genres.some((genre) => game.genres.includes(genre))) &&
    (!filters?.categories?.length || filters.categories.some((name) => categories.some((category) => category.name === name)))
  );
}

/**
 * raw stats from database
 */
export interface RawLibraryStats {
  total: number;
  played: number;
  playing: number;
  backlog: number;
  dropped: number;
  wishlist: number;
  skipped: number;
  avg_rating: number | null;
  total_hours: number | null;
}

/**
 * get library stats
 */
export function getLibraryStats(db: DatabaseSync, owner?: number): RawLibraryStats {
  const stmt = db.prepare(`
    SELECT
      COUNT(*) as total,
      COUNT(CASE WHEN status = 'played' THEN 1 END) as played,
      COUNT(CASE WHEN status = 'playing' THEN 1 END) as playing,
      COUNT(CASE WHEN status = 'backlog' THEN 1 END) as backlog,
      COUNT(CASE WHEN status = 'dropped' THEN 1 END) as dropped,
      COUNT(CASE WHEN status = 'wishlist' THEN 1 END) as wishlist,
      COUNT(CASE WHEN status = 'skipped' THEN 1 END) as skipped,
      AVG(user_rating) as avg_rating,
      SUM(hours_played) as total_hours
    FROM library WHERE ${ownerFilter(owner)}
  `);
  return stmt.get() as unknown as RawLibraryStats;
}

/**
 * get top genres from library
 */
export function getTopGenres(
  db: DatabaseSync,
  limit: number = 10,
  owner?: number,
): Array<{ genre: string; count: number }> {
  const stmt = db.prepare(`
    SELECT g.genres
    FROM library l
    JOIN games g ON l.game_id = g.id
    WHERE g.genres IS NOT NULL AND g.genres != '[]' AND ${ownerFilter(owner, 'l')}
  `);

  const rows = stmt.all() as Array<{ genres: string }>;

  // parse genres and count
  const genreCounts: Record<string, number> = {};
  for (const row of rows) {
    try {
      const genres = JSON.parse(row.genres) as string[];
      for (const genre of genres) {
        genreCounts[genre] = (genreCounts[genre] || 0) + 1;
      }
    } catch {
      // skip invalid json
    }
  }

  // sort by count and return top N
  return Object.entries(genreCounts)
    .map(([genre, count]) => ({ genre, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

// ============================================
// CATEGORY OPERATIONS
// ============================================

/**
 * create a category
 */
export function createCategory(
  db: DatabaseSync,
  name: string,
  description?: string,
  color?: string,
  owner?: number,
): number {
  const scope = ownerInsert(owner);
  const stmt = db.prepare(
    `INSERT INTO categories (${scope.column}name, description, color) VALUES (${scope.value}?, ?, ?)`,
  );
  const result = stmt.run(name, description ?? null, color ?? null);
  return result.lastInsertRowid as number;
}

/**
 * get all categories
 */
function rowToCategory(row: Record<string, unknown>): Category {
  return {
    id: row.id as number,
    name: row.name as string,
    description: row.description as string | null,
    color: row.color as string | null,
    createdAt: row.created_at as string,
  };
}

export function getCategories(db: DatabaseSync, owner?: number): Category[] {
  const stmt = db.prepare(`SELECT * FROM categories WHERE ${ownerFilter(owner)} ORDER BY name`);
  return stmt.all().map(rowToCategory);
}

/**
 * add game to category
 */
export function addGameToCategory(
  db: DatabaseSync,
  gameId: number,
  categoryId: number,
  owner?: number,
): void {
  const scope = ownerInsert(owner);
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO game_categories (${scope.column}game_id, category_id) VALUES (${scope.value}?, ?)`,
  );
  stmt.run(gameId, categoryId);
}

/**
 * remove game from category
 */
export function removeGameFromCategory(
  db: DatabaseSync,
  gameId: number,
  categoryId: number,
  owner?: number,
): void {
  const stmt = db.prepare(
    `DELETE FROM game_categories WHERE game_id = ? AND category_id = ? AND ${ownerFilter(owner)}`,
  );
  stmt.run(gameId, categoryId);
}

// ============================================
// RECOMMENDATION LOG OPERATIONS
// ============================================

/**
 * log a recommendation
 */
export function logRecommendation(
  db: DatabaseSync,
  gameId: number,
  context?: string,
  owner?: number,
): number {
  const scope = ownerInsert(owner);
  const stmt = db.prepare(
    `INSERT INTO recommendation_log (${scope.column}game_id, context) VALUES (${scope.value}?, ?)`,
  );
  const result = stmt.run(gameId, context ?? null);
  return result.lastInsertRowid as number;
}

/**
 * update recommendation response
 */
export function updateRecommendationResponse(
  db: DatabaseSync,
  logId: number,
  response: RecommendationResponse | null,
  owner?: number,
): void {
  const stmt = db.prepare(
    `UPDATE recommendation_log SET response = ?1, responded_at = CASE WHEN ?1 IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END
     WHERE id = ?2 AND ${ownerFilter(owner)}`,
  );
  stmt.run(response, logId);
}

/**
 * get recommendation history for a game
 */
export function getRecommendationHistory(
  db: DatabaseSync,
  gameId: number,
  owner?: number,
): RecommendationLog[] {
  const stmt = db.prepare(
    `SELECT * FROM recommendation_log WHERE game_id = ? AND ${ownerFilter(owner)} ORDER BY recommended_at DESC`,
  );
  return stmt.all(gameId).map(rowToRecommendation);
}

/**
 * get recent recommendations
 */
export function getRecentRecommendations(
  db: DatabaseSync,
  limit = 20,
  owner?: number,
): Array<RecommendationLog & { game: Game }> {
  return db.prepare(recommendationQuery + ` WHERE ${ownerFilter(owner, "r")} ORDER BY r.recommended_at DESC, r.id DESC LIMIT ?`)
    .all(limit).map(recommendationWithGame);
}

const recommendationQuery = `
  SELECT g.*, r.*, g.id AS game_row_id, m.payload AS metadata
  FROM recommendation_log r
  JOIN games g ON r.game_id = g.id
  LEFT JOIN game_metadata m ON m.game_id = g.id
`;

function rowToRecommendation(row: Record<string, unknown>): RecommendationLog {
  return {
    id: row.id as number,
    gameId: row.game_id as number,
    recommendedAt: row.recommended_at as string,
    context: row.context as string | null,
    response: row.response as RecommendationResponse | null,
    respondedAt: row.responded_at as string | null,
  };
}

function recommendationWithGame(row: Record<string, unknown>) {
  return { ...rowToRecommendation(row), game: rowToGame({ ...row, id: row.game_row_id }) };
}

export function getRecommendation(db: DatabaseSync, id: number, owner?: number) {
  const row = db.prepare(recommendationQuery + ` WHERE r.id = ? AND ${ownerFilter(owner, "r")}`).get(id);
  return row ? recommendationWithGame(row) : null;
}

export function gamesForBackfill(db: DatabaseSync, limit: number, refresh: boolean, owner?: number): number[] {
  return db.prepare(`
    SELECT g.igdb_id
    FROM library l JOIN games g ON g.id = l.game_id
    LEFT JOIN game_metadata m ON m.game_id = g.id
    WHERE (? = 1 OR m.game_id IS NULL) AND ${ownerFilter(owner, "l")}
    ORDER BY CASE l.status WHEN 'played' THEN 0 WHEN 'playing' THEN 1 WHEN 'backlog' THEN 2 WHEN 'skipped' THEN 4 ELSE 3 END,
             l.user_rating DESC, g.id
    LIMIT ?
  `).all(Number(refresh), limit).flatMap(({ igdb_id }) => typeof igdb_id === "number" ? [igdb_id] : []);
}

/**
 * get games that were rejected (to avoid recommending again)
 */
/** a library preference by name, or null when the library never set it */
export function getLibrarySetting(db: DatabaseSync, name: string, owner?: number): string | null {
  const row = db.prepare(`SELECT value FROM library_settings WHERE name = ? AND ${ownerFilter(owner)}`).get(name);
  return typeof row?.value === "string" ? row.value : null;
}

export function setLibrarySetting(db: DatabaseSync, name: string, value: string, owner?: number) {
  const scope = ownerInsert(owner);
  db.prepare(`
    INSERT INTO library_settings (${scope.column}name, value) VALUES (${scope.value}?, ?)
    ON CONFLICT DO UPDATE SET value = excluded.value
  `).run(name, value);
}

export function getRejectedGameIds(db: DatabaseSync, owner?: number): number[] {
  const stmt = db.prepare(
    `SELECT DISTINCT game_id FROM recommendation_log WHERE response = 'rejected' AND ${ownerFilter(owner)}`,
  );
  const rows = stmt.all() as Array<{ game_id: number }>;
  return rows.map((r) => r.game_id);
}
