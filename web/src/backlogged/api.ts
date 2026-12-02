import type { Progress, Status } from '../../../src/scale.mjs';

// the scale's words and types live in src/scale.mjs, shared with the server and the taste model.
// pages import them from here; never write a status, tier or rating threshold by hand.
export {
  CANON_RATING, FAVORITE_RATING, RATING_MAX, RATING_MIN, RATING_STEP,
  hasPlayed, isVibeRating, playedStatuses, progressHint, progressLabel, progressSteps,
  statusAction, statusForProgress, statusHint, statusLabel, statuses, tierFor, tiers,
} from '../../../src/scale.mjs';
export type { Progress, Status, Tier, TierKey } from '../../../src/scale.mjs';

export interface Game {
  igdbId: number;
  name: string;
  summary: string | null;
  coverUrl: string | null;
  releaseDate: number | null;
  genres: string[];
  themes: string[];
  platforms: string[];
  similarGames: number[];
}

export interface LibraryFields {
  status: Status;
  userRating: number | null;
  /** how far he got; absent on entries from a server that predates the field */
  progress: Progress | null;
  notes: string | null;
  hoursPlayed: number | null;
}

export interface LibrarySnapshot extends LibraryFields {
  id: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Entry extends LibrarySnapshot {
  game: Game;
}

export async function action<Result>(name: string, input: object = {}, signal?: AbortSignal): Promise<Result> {
  const response = await fetch(`/api/actions/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || !('result' in data)) {
    throw new Error(data?.error?.message ?? 'Backlogged could not reach its local server.');
  }
  return data.result;
}

export function releaseYear(seconds: number | null): number | undefined {
  if (!seconds) return undefined;
  const year = new Date(seconds * 1000).getUTCFullYear();
  return Number.isFinite(year) ? year : undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
