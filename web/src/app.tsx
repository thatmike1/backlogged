import { useEffect, type ReactNode } from 'react';
import { Link, Route, Routes, Navigate, RouterProvider, ScrollRestoration, createBrowserRouter } from 'react-router-dom';
import { QueryClientProvider, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { LazyMotion, MotionConfig } from 'motion/react';
import { errorMessage, type Game } from './backlogged/api';
import { Compare } from './backlogged/compare';
import { Discover } from './backlogged/discover';
import { Recall } from './backlogged/recall';
import { GamePage } from './backlogged/game-page';
import { LibraryProvider, useLibrary } from './backlogged/library';
import { prefetchPages } from './backlogged/queries';
import { ratingDemoRoute } from './backlogged/rating-dev';
import { RatingPanelHost, useRatingPanel } from './backlogged/rating-popover';
import { GameSearch } from './backlogged/search';
import { LibraryCounts, LoadingShell, MainNav, Wordmark } from './backlogged/shell';
import { Shelf } from './backlogged/shelf';
import { Toaster } from './backlogged/toast';
import { useTitle } from './backlogged/use-title';

type Rate = (game: Game, anchor: HTMLElement, forcedStatus?: 'played') => void;

function NotFound() {
  useTitle('Page not found');
  return <main id="main-content" className="empty-content"><h1>Page not found</h1><Link to="/">Go to Discover</Link></main>;
}

function AppShell() {
  const library = useLibrary();
  const client = useQueryClient();
  const panel = useRatingPanel();
  const { query } = library;
  // pages that still take `onRate` open the one rating panel through it
  const onRate: Rate = (game, anchor, forcedStatus) => panel.open(game, anchor, forcedStatus ? { initial: { status: forcedStatus } } : undefined);
  const ready = query.data !== undefined;

  // once the shelf is in, warm every page's first data while the browser is idle
  useEffect(() => {
    if (ready) return prefetchPages(client);
  }, [ready, client]);

  return <>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="top-bar">
      <Wordmark />
      <MainNav />
      <GameSearch onRate={onRate} />
      {ready && <LibraryCounts />}
    </header>
    {query.isPending ? <LoadingShell /> : query.isError && !query.data ? (
      <main id="main-content" className="empty-content"><h1>Can’t open the shelf</h1><p role="alert">{errorMessage(query.error)}</p><button className="press-button" type="button" onClick={() => void query.refetch()}>Try again</button></main>
    ) : <Routes>
      <Route path="/" element={<Discover onRate={onRate} />} />
      <Route path="/discover" element={<Navigate to="/" replace />} />
      <Route path="/shelf" element={<Shelf onRate={onRate} />} />
      <Route path="/game/:igdbId" element={<GamePage onRate={onRate} />} />
      <Route path="/recall" element={<Recall onRate={onRate} />} />
      <Route path="/compare" element={<Compare />} />
      {ratingDemoRoute}
      <Route path="*" element={<NotFound />} />
    </Routes>}
    <Toaster />
  </>;
}

// the one rating popover lives above the pages and writes through the library
function Panels({ children }: { children: ReactNode }) {
  const { entries, change } = useLibrary();
  return <RatingPanelHost entries={entries} change={change}>{children}</RatingPanelHost>;
}

function Root() {
  return <LibraryProvider>
    <Panels><AppShell /></Panels>
    {/* back and forward restore the window's scroll; a new navigation starts at the top */}
    <ScrollRestoration />
  </LibraryProvider>;
}

const loadMotion = () => import('./backlogged/motion-features').then(module => module.default);

const router = createBrowserRouter([{ path: '*', element: <Root /> }]);

export default function App({ client }: { client: QueryClient }) {
  return <QueryClientProvider client={client}>
    <MotionConfig reducedMotion="user">
      {/* pages animate with `m.*` from motion/react; the engine arrives in its own chunk */}
      <LazyMotion features={loadMotion} strict>
        <RouterProvider router={router} />
      </LazyMotion>
    </MotionConfig>
  </QueryClientProvider>;
}
