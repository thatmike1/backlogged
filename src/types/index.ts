import { z } from "zod";

export const gameStatus = z.enum(["backlog", "playing", "played", "dropped", "wishlist", "skipped"]);
export type GameStatus = z.infer<typeof gameStatus>;

/** how far he got, beside the status; the steps are `progressSteps` in src/scale.mjs */
export const gameProgress = z.enum(["tried", "abandoned", "drifted", "finished", "replayed"]);
export type GameProgress = z.infer<typeof gameProgress>;

export const recommendationResponse = z.enum(["accepted", "rejected", "played", "maybe_later"]);
export type RecommendationResponse = z.infer<typeof recommendationResponse>;

export const gameMetadata = z.object({
  artworks: z.array(z.string()),
  screenshots: z.array(z.string()),
  keywords: z.array(z.string()),
  playerPerspectives: z.array(z.string()),
  developers: z.array(z.string()),
  gameType: z.string().nullable(),
  parentGameId: z.number().int().positive().nullable().default(null),
  versionParentId: z.number().int().positive().nullable().default(null),
  franchises: z.array(z.string()).default([]),
  criticRating: z.number().nullable().default(null),
  criticRatingCount: z.number().int().nullable().default(null),
  communityRating: z.number().nullable().default(null),
  communityRatingCount: z.number().int().nullable().default(null),
});
export type GameMetadata = z.infer<typeof gameMetadata>;
export const emptyMetadata: GameMetadata = {
  artworks: [],
  screenshots: [],
  keywords: [],
  playerPerspectives: [],
  developers: [],
  gameType: null,
  parentGameId: null,
  versionParentId: null,
  franchises: [],
  criticRating: null,
  criticRatingCount: null,
  communityRating: null,
  communityRatingCount: null,
};

/**
 * game data from IGDB (cached locally)
 */
export interface Game extends GameMetadata {
  id: number;
  igdbId: number;
  name: string;
  slug: string;
  summary: string | null;
  storyline: string | null;
  coverUrl: string | null;
  releaseDate: number | null;
  rating: number | null;
  ratingCount: number | null;
  genres: string[];
  themes: string[];
  platforms: string[];
  gameModes: string[];
  similarGames: number[];
  createdAt: string;
  updatedAt: string;
}

export type GameData = Omit<Game, "id" | "createdAt" | "updatedAt" | keyof GameMetadata> & {
  metadata?: GameMetadata;
};

/**
 * user's library entry for a game
 */
export interface LibraryEntry {
  id: number;
  gameId: number;
  status: GameStatus;
  userRating: number | null;
  notes: string | null;
  progress: GameProgress | null;
  hoursPlayed: number | null;
  completedAt: string | null;
  startedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * custom category/tag for organizing games
 */
export interface Category {
  id: number;
  name: string;
  description: string | null;
  color: string | null;
  createdAt: string;
}

/**
 * mapping between games and categories
 */
export interface GameCategory {
  gameId: number;
  categoryId: number;
}

/**
 * log of AI recommendations and user responses
 */
export interface RecommendationLog {
  id: number;
  gameId: number;
  recommendedAt: string;
  context: string | null;
  response: RecommendationResponse | null;
  respondedAt: string | null;
}

/**
 * library entry with full game data joined
 */
export interface LibraryEntryWithGame extends LibraryEntry {
  game: Game;
  categories: Category[];
}

/**
 * search filters for library queries
 */
export interface LibraryFilters {
  status?: GameStatus;
  minRating?: number;
  maxRating?: number;
  /** only vibe ratings: a score on a game he has not played (`isVibeRating` in src/scale.mjs) */
  vibe?: boolean;
  genres?: string[];
  categories?: string[];
  search?: string;
}
