import { igdbGames } from "../src/services/igdb.js";
import { emptyMetadata, type GameData } from "../src/types/index.js";

export function publicGame({ metadata, ...game }: GameData) {
  return { ...game, ...emptyMetadata, ...metadata };
}

export type PublicGame = ReturnType<typeof publicGame>;
type Query = (query: string) => ReturnType<typeof igdbGames>;
type CatalogResult = { games: PublicGame[]; source: "live" | "cache" | "unavailable"; incomplete: boolean };
type CacheEntry = {
  games?: PublicGame[];
  validUntil: number;
  retryAfter: number;
  pending?: Promise<CatalogResult>;
};

const freshFor = 30 * 60_000;
const retryAfterFailure = 30_000;
const maxEntries = 64;
const responseBudget = 2_500;
const unavailable: CatalogResult = { games: [], source: "unavailable", incomplete: true };

export const catalogDeadline = () => Date.now() + responseBudget;
export const catalogQuery = (query: string) => igdbGames(query, catalogDeadline());

export function createCatalog(fetchGames: Query) {
  const cache = new Map<string, CacheEntry>();

  function fallback(entry: CacheEntry): CatalogResult {
    return entry.games ? { games: entry.games, source: "cache", incomplete: true } : unavailable;
  }

  return {
    find(id: number) {
      for (const entry of [...cache.values()].reverse()) {
        const game = entry.games?.find(({ igdbId }) => igdbId === id);
        if (game) return game;
      }
    },
    async read(query: string, deadline: number): Promise<CatalogResult> {
      let entry = cache.get(query);
      if (entry) {
        cache.delete(query);
      } else {
        for (const [key, value] of cache) {
          if (cache.size < maxEntries) break;
          if (!value.pending) cache.delete(key);
        }
        if (cache.size >= maxEntries) return unavailable;
        entry = { validUntil: 0, retryAfter: 0 };
      }
      cache.set(query, entry);
      const now = Date.now();
      if (entry.games && entry.validUntil > now) {
        return { games: entry.games, source: "cache", incomplete: false };
      }
      if (entry.retryAfter > now) return fallback(entry);
      const current = entry;
      current.pending ??= Promise.resolve().then(() => fetchGames(query)).then(
        (games): CatalogResult => {
          current.games = games.map(publicGame);
          current.validUntil = Date.now() + freshFor;
          return { games: current.games, source: "live", incomplete: false };
        },
        () => {
          current.retryAfter = Date.now() + retryAfterFailure;
          return fallback(current);
        },
      ).finally(() => { current.pending = undefined; });

      // stale results can serve immediately while their replacement is fetched.
      if (current.games) return fallback(current);
      if (Date.now() >= deadline) return unavailable;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          current.pending,
          new Promise<CatalogResult>((resolve) => {
            timeout = setTimeout(() => resolve(unavailable), deadline - Date.now());
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

export function uniqueGames(games: readonly PublicGame[]) {
  const byId = new Map<number, PublicGame>();
  for (const game of games) {
    if (!byId.has(game.igdbId)) byId.set(game.igdbId, game);
  }
  return [...byId.values()];
}

function quality() {
  // round to midnight so identical requests can reuse a pool throughout the day.
  const tomorrow = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400;
  return `game_type = 0 & version_parent = null & total_rating >= 75 & total_rating_count >= 30 & first_release_date < ${tomorrow}`;
}

function namesMatch(field: string, names: readonly string[], operator: "=" | "~" = "=") {
  // omit values which cannot safely be represented as APICalypse string literals.
  return [...new Set(names)].sort().filter((name) => name && !/["\\\x00-\x1f\x7f]/.test(name))
    .map((name) => `${field} ${operator} "${name}"`).join(" | ");
}

// discover only suggests games playable on PC, first released in or after the year the library chose; older games
// are left to Recall
export const PC_PLATFORM = "PC (Microsoft Windows)";
const pcPlatformId = 6;
export const DISCOVER_FROM_YEAR = 2000;
export const DISCOVER_EARLIEST_YEAR = 1970;
const yearStart = (year: number) => Date.UTC(year, 0, 1) / 1000;

export function discoverScope(fromYear: number) {
  return `platforms = (${pcPlatformId}) & first_release_date >= ${yearStart(fromYear)}`;
}

export function fitsDiscover(game: { platforms: readonly string[]; releaseDate: number | null }, fromYear: number) {
  return game.platforms.includes(PC_PLATFORM) && game.releaseDate !== null && game.releaseDate >= yearStart(fromYear);
}

function qualityQuery(where?: string, sort = "total_rating", scope?: string) {
  const filters = [where, scope].filter(Boolean).map((filter) => ` & (${filter})`).join("");
  return `where ${quality()}${filters}; sort ${sort} desc; limit 100;`;
}

export function idQuery(ids: readonly number[]) {
  const unique = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 100);
  if (!unique.length) return null;
  return `where id = (${unique.sort((a, b) => a - b).join(",")}); limit ${unique.length};`;
}

export function genreQuery(genres: readonly string[], scope?: string) {
  const where = namesMatch("genres.name", genres, "~");
  return where ? qualityQuery(where, undefined, scope) : null;
}

export function recentGenreQuery(genres: readonly string[], scope?: string) {
  const where = namesMatch("genres.name", genres, "~");
  const cutoff = Date.UTC(new Date().getUTCFullYear() - 3, 0, 1) / 1000;
  return where ? qualityQuery(`(${where}) & first_release_date >= ${cutoff}`, undefined, scope) : null;
}

export function yearQuery(year: number) {
  const start = Date.UTC(year, 0, 1) / 1000;
  const end = Date.UTC(year + 1, 0, 1) / 1000;
  return qualityQuery(`first_release_date >= ${start} & first_release_date < ${end}`, "total_rating_count");
}

export function varietyQuery(scope?: string) {
  return qualityQuery("total_rating_count < 1500", undefined, scope);
}

export function connectionsQuery(franchises: readonly string[], developers: readonly string[], scope?: string) {
  const franchise = namesMatch("franchises.name", franchises);
  const developer = namesMatch("involved_companies.company.name", developers);
  const where = [franchise, developer].filter(Boolean).join(" | ");
  return where ? qualityQuery(where, undefined, scope) : null;
}
