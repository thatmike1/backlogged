export const statuses = ['backlog', 'playing', 'played', 'dropped', 'wishlist', 'skipped'] as const;
export type Status = typeof statuses[number];

export const statusLabel: Record<Status, string> = {
  backlog: 'Backlog',
  playing: 'Playing',
  played: 'Played',
  dropped: 'Dropped',
  wishlist: 'Wishlist',
  skipped: 'Never for me',
};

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
