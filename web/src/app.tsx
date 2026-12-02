import { useState } from 'react';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { errorMessage, type Game } from './backlogged/api';
import { Compare } from './backlogged/compare';
import { Discover } from './backlogged/discover';
import { Recall } from './backlogged/recall';
import { GamePage } from './backlogged/game-page';
import { useLibrary } from './backlogged/library';
import { RateDialog, type RateTarget } from './backlogged/rate';
import { ratingDemoRoute } from './backlogged/rating-dev';
import { GameSearch } from './backlogged/search';
import { Shelf } from './backlogged/shelf';

const queryClient = new QueryClient();

type Rate = (game: Game, anchor: HTMLElement, forcedStatus?: 'played') => void;

function AppShell() {
  const library = useLibrary();
  const [target, setTarget] = useState<RateTarget>();
  const { entries, notice } = library;
  const entry = entries.find(item => item.game.igdbId === target?.game.igdbId);
  const onRate: Rate = (game, anchor, forcedStatus) => setTarget({ game, anchor, forcedStatus });
  const noticeActions = notice && <>
    <span>{notice.label}</span>
    {notice.undo && <button type="button" className="text-button" onClick={() => void notice.undo?.()}>Undo</button>}
    <button type="button" className="icon-button" aria-label="Dismiss message" onClick={library.dismiss}>×</button>
  </>;
  return <>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="top-bar">
      <Link to="/" className="wordmark" aria-label="Backlogged home">backlog<span>ged</span></Link>
      <nav className="main-nav" aria-label="Main">
        <NavLink to="/" end>Discover</NavLink>
        <NavLink to="/shelf">Shelf</NavLink>
        <NavLink to="/recall">Recall</NavLink>
        <NavLink to="/compare">Compare</NavLink>
      </nav>
      <GameSearch ready={library.data !== undefined} entries={entries} pending={library.pending} add={game => void library.change(game, { status: 'backlog' })} onRate={onRate} />
      {library.data && <div className="library-counts" aria-label="Library totals">
        <span><strong>{entries.filter(item => item.status === 'played').length}</strong> played</span>
        <span><strong>{entries.filter(item => item.status === 'backlog' || item.status === 'wishlist').length}</strong> waiting</span>
        <span><strong>{entries.filter(item => item.status === 'skipped').length}</strong> never</span>
      </div>}
    </header>
    {library.isPending ? <main id="main-content" className="empty-content" role="status">Opening your shelf…</main> : library.isError && !library.data ? (
      <main id="main-content" className="empty-content"><h1>Can’t open the shelf</h1><p role="alert">{errorMessage(library.error)}</p><button className="press-button" type="button" onClick={() => void library.refetch()}>Try again</button></main>
    ) : <Routes>
      <Route path="/" element={<Discover entries={entries} pending={library.pending} onChange={library.change} onRate={onRate} />} />
      <Route path="/discover" element={<Navigate to="/" replace />} />
      <Route path="/shelf" element={<Shelf entries={entries} onRate={onRate} />} />
      <Route path="/game/:igdbId" element={<GamePage entries={entries} pending={library.pending} onRate={onRate} onChange={library.change} />} />
      <Route path="/recall" element={<Recall entries={entries} pending={library.pending} onChange={library.change} onRate={onRate} />} />
      <Route path="/compare" element={<Compare />} />
      {ratingDemoRoute}
      <Route path="*" element={<main id="main-content" className="empty-content"><h1>Page not found</h1><Link to="/">Go to Discover</Link></main>} />
    </Routes>}
    {target && <RateDialog key={target.game.igdbId} target={target} entry={entry} forcedStatus={target.forcedStatus} pending={library.pending.has(target.game.igdbId)} onClose={() => setTarget(undefined)} onSave={fields => library.change(target.game, fields)} notice={notice?.gameId === target.game.igdbId && <div className="rate-notice" role={notice.error ? 'alert' : 'status'}>{noticeActions}</div>} />}
    {notice && !target && <div className="toast" role={notice.error ? 'alert' : 'status'}>{noticeActions}</div>}
  </>;
}

export default function App() {
  return <QueryClientProvider client={queryClient}><BrowserRouter><AppShell /></BrowserRouter></QueryClientProvider>;
}
