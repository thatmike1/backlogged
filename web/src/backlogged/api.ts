import { leave, sessionHeaders } from './session';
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

/** a refused or failed action call, with the server's status and error code when it sent one */
export class ActionFailure extends Error {
  constructor(message: string, readonly status: number, readonly code: string | undefined) {
    super(message);
    this.name = 'ActionFailure';
  }
}

/** the server's error code for a failed action call, such as `library_changed` */
export const failureCode = (error: unknown) => error instanceof ActionFailure ? error.code : undefined;

/** the fields a rating panel shows from a shelf entry, and the entry's id when it has one */
export type EntryFields = Pick<Entry, 'status' | 'userRating' | 'notes' | 'hoursPlayed' | 'progress'> & { id?: number };

export async function action<Result>(name: string, input: object = {}, signal?: AbortSignal): Promise<Result> {
  const response = await fetch(`/api/actions/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
    cache: 'no-store',
    body: JSON.stringify(input),
    signal,
  });
  if (response.status === 401) leave();
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || !('result' in data)) {
    throw new ActionFailure(data?.error?.message ?? 'Backlogged could not reach its local server.', response.status, data?.error?.code);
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
