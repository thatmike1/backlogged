// every read the page makes, as TanStack Query options in one place. a page calls
// useQuery(fitQuery(id)); a hover calls prefetchGame(client, id); both share the key and the
// stale time, so a prefetch is never thrown away by the page that wanted it.
import { keepPreviousData, queryOptions, type QueryClient } from '@tanstack/react-query';
import type { TastePick, TasteReason } from '../../../taste/index.mjs';
import { action, type Entry, type Game } from './api';
import { settled } from './compare-outbox';
import { laterIds } from './later';

const second = 1000;
const minute = 60 * second;

// ---------- response shapes ----------

export interface Reason {
  kind: string;
  feature: string;
  source: { id: number; name: string; rating: number };
}

export interface Pick {
  id: number;
  game: Game;
  reasons: Reason[];
  cautions?: Reason[];
  confidence: 'low' | 'moderate';
  tasteScore: number;
  reasonMessage: string | null;
}

export interface Picks {
  ranked: Pick[];
  wildcard: Pick | null;
  message: string | null;
}

export interface DetailedGame extends Game {
  developers?: string[];
  franchises?: string[];
}

export type FitReason = Omit<TasteReason, 'kind'> & { kind: TasteReason['kind'] | 'similarGames' };

export interface Fit {
  game: DetailedGame | null;
  reasons: FitReason[];
  cautions: FitReason[];
  confidence: TastePick<Game>['confidence'];
  similar: DetailedGame[];
  relatedLibraryIds: number[];
  message: string | null;
}

export type Selection = { mode: 'recommended' } | { mode: 'favorites' } | { mode: 'year'; year: number } | { mode: 'genre'; genre: string };
export type RecallGame = Game & { recommendation?: { id: number; context: string | null } };
export interface BatchRequest {
  selection: Selection;
  excludeIds: number[];
}
export interface BatchResponse {
  games: RecallGame[];
  message: string | null;
}

export type Queued = Entry & { ask: 'rate' | 'clarify' };
export interface UnratedQueue { entries: Queued[]; rate: number; clarify: number }

export type Outcome = 'left' | 'right' | 'equal' | 'skip';
export type Card = Omit<Game, 'summary' | 'themes' | 'similarGames'>;
export interface Pair { left: Card; right: Card }
/** the pair that follows each answer to the current pair; null when the server has no look-ahead */
export type Ahead = Record<Outcome, Pair | null>;
export interface CompareProgress { votes: number; skips: number; ratedGames: number }
export interface CompareNext extends CompareProgress { pair: Pair | null; ahead?: Ahead | null; message: string | null }
/** a game rated 9 up that keeps winning in Compare, offered a promotion to 10 (`promotable` in src/compare/model.ts) */
export interface Promotion { igdbId: number; name: string; userRating: number; calibrated: number; wins: number; losses: number }
export interface CompareVote extends CompareNext { id: number; promote: Promotion | null }
export interface CompareUndo extends CompareProgress { undone: { id: number; outcome: Outcome; pair: Pair | null } | null; ahead?: Ahead | null }
export interface Standing {
  rank: number;
  igdbId: number;
  name: string;
  coverUrl: string | null;
  userRating: number;
  calibrated: number;
  votes: number;
  /** keeps winning: the strip offers to promote it to 10 */
  promotable: boolean;
}
export interface Standings extends CompareProgress { games: Standing[] }

// ---------- keys ----------

export const keys = {
  library: ['library'] as const,
  picks: (excludeIds: readonly number[]) => ['recommendations', excludeIds] as const,
  wildcard: (passed: readonly number[]) => ['wildcard', passed] as const,
  discoverSettings: ['discover-settings'] as const,
  detail: (id: number) => ['detail', id] as const,
  fit: (id: number) => ['fit', id] as const,
  recall: ['recall'] as const,
  recallBatch: (request: BatchRequest) => ['recall', 'batch', request] as const,
  unrated: (excludeIds: readonly number[]) => ['recall', 'unrated', excludeIds] as const,
  compare: ['compare'] as const,
  compareNext: (avoid?: readonly [number, number]) => ['compare', 'next', avoid ?? null] as const,
  standings: ['compare', 'standings'] as const,
  search: (query: string) => ['search', query] as const,
};


// ---------- options ----------

export const libraryQuery = () => queryOptions({
  queryKey: keys.library,
  queryFn: ({ signal }) => action<Entry[]>('library.list', {}, signal),
  staleTime: 30 * second,
  gcTime: Infinity,
  retry: 1,
  refetchOnWindowFocus: true,
});

/** picks per round. the wildcard is the best game left after these, so a longer round would starve it on a small shelf */
const picksPerRound = 6;

export const picksQuery = (excludeIds: readonly number[] = []) => queryOptions({
  queryKey: keys.picks(excludeIds),
  queryFn: ({ signal }) => action<Picks>('discovery.get', { limit: picksPerRound, excludeIds }, signal),
  staleTime: 5 * minute,
  retry: false,
});

/**
 * Discover's wildcard once he has passed `passed`: its own read, so dealing one never touches the picks.
 * a snapshot that a library change does not refetch, so the card on screen stays put; the first one
 * comes out of the first round of picks instead of a second request.
 */
export const wildcardQuery = (passed: readonly number[] = []) => queryOptions({
  queryKey: keys.wildcard(passed),
  queryFn: async ({ client, signal }) => passed.length
    ? (await action<Picks>('discovery.get', { limit: picksPerRound, excludeIds: passed }, signal)).wildcard
    : (await client.ensureQueryData(picksQuery())).wildcard,
  staleTime: Infinity,
  retry: false,
});

/** the library's Discover preferences: PC games first released in or after `fromYear` */
export interface DiscoverSettings {
  fromYear: number;
}

export const discoverSettingsQuery = () => queryOptions({
  queryKey: keys.discoverSettings,
  queryFn: ({ signal }) => action<DiscoverSettings>('discovery.settings', {}, signal),
  staleTime: Infinity,
  retry: false,
});

export const detailQuery = (id: number) => queryOptions({
  queryKey: keys.detail(id),
  queryFn: ({ signal }) => action<{ game: DetailedGame }>('game.detail', { igdbId: id }, signal),
  staleTime: 60 * minute,
  retry: false,
});

export const fitQuery = (id: number) => queryOptions({
  queryKey: keys.fit(id),
  queryFn: ({ signal }) => action<Fit>('discovery.fit', { igdbId: id }, signal),
  staleTime: 5 * minute,
  retry: false,
});

export const recallBatchQuery = (request: BatchRequest) => queryOptions({
  queryKey: keys.recallBatch(request),
  queryFn: ({ signal }) => action<BatchResponse>('recall.batch', { ...request.selection, limit: 12, excludeIds: request.excludeIds }, signal),
  staleTime: 5 * minute,
  retry: false,
});

export const unratedQuery = (excludeIds: readonly number[]) => queryOptions({
  queryKey: keys.unrated(excludeIds),
  queryFn: ({ signal }) => action<UnratedQueue>('recall.unrated', { limit: 60, excludeIds }, signal),
  staleTime: 30 * second,
  retry: false,
});

export const compareNextQuery = (avoid?: readonly [number, number]) => queryOptions({
  queryKey: keys.compareNext(avoid),
  // answers from a visit that just ended go out first, so the pair and the counts include them
  queryFn: async ({ signal }) => {
    await settled();
    return action<CompareNext>('comparison.next', avoid ? { avoid } : {}, signal);
  },
  staleTime: minute,
  retry: false,
});

export const standingsQuery = () => queryOptions({
  queryKey: keys.standings,
  queryFn: ({ signal }) => action<Standings>('comparison.standings', {}, signal),
  staleTime: 30 * second,
  retry: false,
});

export const searchQuery = (query: string) => queryOptions({
  queryKey: keys.search(query),
  queryFn: ({ signal }) => action<Game[]>('game.search', { query, limit: 12 }, signal),
  staleTime: 5 * minute,
  retry: false,
  // the previous results stay on screen while the next query loads
  placeholderData: keepPreviousData,
});

// ---------- prefetch ----------

/** what the first visit to Recall asks for; the page must use the same request for the prefetch to count */
export const firstRecallRequest: BatchRequest = { selection: { mode: 'recommended' }, excludeIds: [] };

/** the unrated queue as the page opens it: games put off for later stay out */
export const firstUnratedExcludes = () => [...laterIds()].slice(-500);

/** a game's page: its detail and the fit sections below the hero */
export function prefetchGame(client: QueryClient, id: number) {
  void client.prefetchQuery(detailQuery(id));
  void client.prefetchQuery(fitQuery(id));
}

/** the first data of a page, by path ("/", "/shelf", "/recall", "/recall?queue=unrated", "/compare") */
export function prefetchRoute(client: QueryClient, path: string) {
  const [pathname, search = ''] = path.split('?');
  if (pathname === '/') {
    void client.prefetchQuery(picksQuery());
    void client.prefetchQuery(wildcardQuery());
    void client.prefetchQuery(discoverSettingsQuery());
  }
  if (pathname === '/recall') {
    if (new URLSearchParams(search).get('queue') === 'unrated') void client.prefetchQuery(unratedQuery(firstUnratedExcludes()));
    else void client.prefetchQuery(recallBatchQuery(firstRecallRequest));
  }
  if (pathname === '/compare') void client.prefetchQuery(compareNextQuery());
}

/**
 * the game pages behind Discover's first picks. a cold fit takes about a second, longer than a hover
 * lasts, so these are warmed ahead, two at a time to keep the server's IGDB lookups polite.
 */
export async function prefetchPickPages(client: QueryClient, limit = 7) {
  const picks = await client.fetchQuery(picksQuery()).catch(() => undefined);
  if (!picks) return;
  const ids = [...picks.ranked, ...(picks.wildcard ? [picks.wildcard] : [])].slice(0, limit).map(pick => pick.id);
  const next = async (): Promise<void> => {
    const id = ids.shift();
    if (id === undefined) return;
    await Promise.allSettled([client.prefetchQuery(detailQuery(id)), client.prefetchQuery(fitQuery(id))]);
    return next();
  };
  await Promise.all([next(), next()]);
}

/** every page's first data, once the browser is idle, so switching tabs paints at once */
export function prefetchPages(client: QueryClient) {
  const run = () => {
    for (const path of ['/', '/recall', '/recall?queue=unrated', '/compare']) prefetchRoute(client, path);
    void prefetchPickPages(client);
  };
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(run, { timeout: 3000 });
    return () => window.cancelIdleCallback(handle);
  }
  const timer = window.setTimeout(run, 600);
  return () => window.clearTimeout(timer);
}
