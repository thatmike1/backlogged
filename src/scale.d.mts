export type Status = 'backlog' | 'playing' | 'played' | 'dropped' | 'wishlist' | 'skipped';
export type Progress = 'tried' | 'abandoned' | 'drifted' | 'finished' | 'replayed';
export type TierKey = 'ten' | 'nine' | 'eight' | 'seven' | 'six' | 'low';
export interface Tier {
  key: TierKey;
  /** the number the tier is shown under */
  score: string;
  /** the lowest rating in the tier */
  floor: number;
  label: string;
}

export const RATING_MIN: 1;
export const RATING_MAX: 10;
export const RATING_STEP: 0.5;
export const tiers: readonly Tier[];
export function tierFor(rating: number): Tier;

export const NEUTRAL_RATING: number;
export const FAVORITE_RATING: number;
export const CANON_RATING: number;
export const LOVED_RATING: number;
export const LOW_RATING: number;

export const statuses: readonly Status[];
export const statusLabel: Readonly<Record<Status, string>>;
export const statusHint: Readonly<Record<Status, string>>;
export const statusAction: Readonly<Partial<Record<Status, string>>>;
export const playedStatuses: readonly Status[];
export function hasPlayed(status: Status | null | undefined): boolean;
export function isVibeRating(entry: { status: Status; userRating: number | null }): boolean;

export const progressSteps: readonly Progress[];
export const progressLabel: Readonly<Record<Progress, string>>;
export const progressHint: Readonly<Record<Progress, string>>;
export function statusForProgress(progress: Progress, status: Status | null | undefined): Status;
