import { ActionError } from "oneset";
import { z } from "zod";
import type { GameData } from "../types/index.js";

const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });
const nameList = z.array(z.object({ name: z.string() })).default([]);
const imageSchema = z.object({ image_id: z.string().regex(/^[a-zA-Z0-9_]+$/) });
const images = z.array(imageSchema).default([]);
const gamesSchema = z.array(z.object({
  id: z.number().int().positive(),
  name: z.string(),
  slug: z.string(),
  summary: z.string().optional(),
  storyline: z.string().optional(),
  cover: imageSchema.optional(),
  artworks: images,
  screenshots: images,
  first_release_date: z.number().int().optional(),
  total_rating: z.number().optional(),
  total_rating_count: z.number().int().optional(),
  aggregated_rating: z.number().optional(),
  aggregated_rating_count: z.number().int().optional(),
  rating: z.number().optional(),
  rating_count: z.number().int().optional(),
  franchises: nameList,
  genres: nameList,
  themes: nameList,
  platforms: nameList,
  game_modes: nameList,
  keywords: nameList,
  player_perspectives: nameList,
  game_type: z.object({ type: z.string() }).optional(),
  parent_game: z.number().int().positive().optional(),
  version_parent: z.number().int().positive().optional(),
  involved_companies: z.array(z.object({
    developer: z.boolean().optional(),
    company: z.object({ name: z.string() }).optional(),
  })).default([]),
  similar_games: z.array(z.number().int().positive()).default([]),
}));

const fields = `fields name, slug, summary, storyline, cover.image_id, first_release_date,
  total_rating, total_rating_count, genres.name, themes.name, platforms.name, game_modes.name,
  similar_games, artworks.image_id, screenshots.image_id, keywords.name, player_perspectives.name,
  game_type.type, parent_game, version_parent, involved_companies.developer, involved_companies.company.name, franchises.name,
  aggregated_rating, aggregated_rating_count, rating, rating_count;`;

function gameFromIgdb(game: z.infer<typeof gamesSchema.element>): GameData {
  const names = (items: { name: string }[]) => items.map(({ name }) => name);
  const image = (size: string, id: string) => `https://images.igdb.com/igdb/image/upload/t_${size}/${id}.jpg`;
  return {
    igdbId: game.id,
    name: game.name,
    slug: game.slug,
    summary: game.summary ?? null,
    storyline: game.storyline ?? null,
    coverUrl: game.cover ? image("cover_big", game.cover.image_id) : null,
    releaseDate: game.first_release_date ?? null,
    rating: game.total_rating ?? null,
    ratingCount: game.total_rating_count ?? null,
    genres: names(game.genres),
    themes: names(game.themes),
    platforms: names(game.platforms),
    gameModes: names(game.game_modes),
    similarGames: game.similar_games,
    metadata: {
      artworks: game.artworks.map(({ image_id }) => image("1080p", image_id)),
      screenshots: game.screenshots.map(({ image_id }) => image("screenshot_big", image_id)),
      keywords: names(game.keywords),
      playerPerspectives: names(game.player_perspectives),
      gameType: game.game_type?.type ?? null,
      parentGameId: game.parent_game ?? null,
      versionParentId: game.version_parent ?? null,
      franchises: names(game.franchises),
      criticRating: game.aggregated_rating ?? null,
      criticRatingCount: game.aggregated_rating_count ?? null,
      communityRating: game.rating ?? null,
      communityRatingCount: game.rating_count ?? null,
      developers: game.involved_companies.flatMap(({ developer, company }) =>
        developer && company ? [company.name] : [],
      ),
    },
  };
}

export const hasIgdbCredentials = () => Boolean(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET);

let token: { value: string; expiresAt: number } | undefined;
let authenticating: Promise<string> | undefined;

async function request(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new ActionError(502, "igdb_unavailable", "Could not reach Twitch or IGDB.");
  }
}

async function decode<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
  const payload: unknown = await response.json().catch(() => undefined);
  const result = schema.safeParse(payload);
  if (!result.success) throw new ActionError(502, "igdb_invalid_response", "IGDB or Twitch returned an unexpected response.");
  return result.data;
}

async function accessToken(): Promise<string> {
  if (token && token.expiresAt > Date.now()) return token.value;
  if (authenticating) return authenticating;
  const { TWITCH_CLIENT_ID: clientId, TWITCH_CLIENT_SECRET: clientSecret } = process.env;
  if (!clientId || !clientSecret) {
    throw new ActionError(503, "igdb_unconfigured", "Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET. See docs/api-setup.md.");
  }
  authenticating = (async () => {
    const response = await request("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
    });
    if (!response.ok) throw new ActionError(502, "igdb_auth_failed", `Twitch authorization failed (HTTP ${response.status}).`);
    const data = await decode(response, tokenSchema);
    token = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 - 60_000 };
    return token.value;
  })();
  try {
    return await authenticating;
  } finally {
    authenticating = undefined;
  }
}

let readyToStart = Promise.resolve();
let nextStart = 0;
const inFlight = new Set<Promise<void>>();

// the shared app is limited to four starts per second and eight open IGDB requests.
function scheduleIgdb<T>(run: () => Promise<T>, deadline: number): Promise<T> {
  const scheduled = readyToStart.then(async () => {
    if (inFlight.size >= 6) await Promise.race(inFlight);
    const now = Date.now();
    const start = Math.max(now, nextStart);
    if (start >= deadline) throw new ActionError(503, "igdb_busy", "IGDB is busy. Try again in a moment.");
    if (start > now) await new Promise<void>((resolve) => setTimeout(resolve, start - now));
    if (Date.now() >= deadline) throw new ActionError(503, "igdb_busy", "IGDB is busy. Try again in a moment.");
    nextStart = Date.now() + 270;
    const result = run();
    const finished = result.then(() => undefined, () => undefined).finally(() => { inFlight.delete(finished); });
    inFlight.add(finished);
    return { result };
  });
  readyToStart = scheduled.then(() => undefined, () => undefined);
  return scheduled.then(({ result }) => result);
}

async function requestGames(query: string, deadline: number, retryAuth = true): Promise<GameData[]> {
  const access = await accessToken();
  const games = await scheduleIgdb(async () => {
    const response = await request("https://api.igdb.com/v4/games", {
      method: "POST",
      headers: {
        "Client-ID": process.env.TWITCH_CLIENT_ID ?? "",
        Authorization: `Bearer ${access}`,
        "Content-Type": "text/plain",
        Accept: "application/json",
      },
      body: `${fields} ${query}`,
    });
    if (response.ok) return (await decode(response, gamesSchema)).map(gameFromIgdb);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 && retryAuth) return null;
    if (response.status === 429) throw new ActionError(429, "igdb_rate_limited", "IGDB is busy. Try again in a moment.");
    throw new ActionError(502, "igdb_request_failed", `IGDB returned HTTP ${response.status}.`);
  }, deadline);
  if (games) return games;
  if (token?.value === access) token = undefined;
  return requestGames(query, deadline, false);
}

// callers supply bounded, server-authored queries. never pass a raw action input here.
export function igdbGames(query: string, deadline = Date.now() + 20_000): Promise<GameData[]> {
  return requestGames(query, deadline);
}

export function searchGames(query: string, limit = 10) {
  // apicalypse uses double-quoted search literals.
  const title = query.replace(/["\\\x00-\x1f\x7f]/g, " ").trim();
  return title ? igdbGames(`search "${title}"; limit ${limit};`) : Promise.resolve([]);
}

export function getGamesByIds(ids: readonly number[]) {
  if (!ids.length) return Promise.resolve([]);
  if (ids.length > 100 || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new RangeError("Expected at most 100 positive IGDB IDs.");
  }
  return igdbGames(`where id = (${ids.join(",")}); limit ${ids.length};`);
}

export async function getGameById(igdbId: number): Promise<GameData | null> {
  return (await getGamesByIds([igdbId]))[0] ?? null;
}

export function getPopularGames(limit = 20) {
  return igdbGames(`where total_rating_count > 100 & game_type = 0; sort total_rating desc; limit ${limit};`);
}

export function getRecentGames(limit = 20) {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - 90 * 24 * 60 * 60;
  return igdbGames(`where first_release_date > ${cutoff} & first_release_date <= ${now} & total_rating_count > 10; sort first_release_date desc; limit ${limit};`);
}

export function getGamesByGenre(genre: string, limit = 20) {
  const name = genre.replace(/["\\\x00-\x1f\x7f]/g, " ").trim();
  return name ? igdbGames(`where genres.name ~ *"${name}"* & total_rating_count > 50; sort total_rating desc; limit ${limit};`) : Promise.resolve([]);
}
