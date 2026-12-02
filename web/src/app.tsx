import { useState } from 'react';
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { action, errorMessage, releaseYear, statusLabel, type Entry, type Game } from './backlogged/api';
import { CoverArt } from './backlogged/cover';
import { useLibrary } from './backlogged/library';
import { RateDialog, type RateTarget } from './backlogged/rate';
import { GameSearch } from './backlogged/search';
import { Shelf } from './backlogged/shelf';

const queryClient = new QueryClient();

type Rate = (game: Game, anchor: HTMLElement) => void;

function Discover({ entries, onRate }: { entries: Entry[]; onRate: Rate }) {
  const waiting = entries.filter(entry => entry.status === 'backlog');
  return (
    <main id="main-content" className="discover">
      <header className="discover-header">
        <h1>Discover</h1>
        <Link className="press-button" to="/shelf">Open the shelf</Link>
      </header>
      <section className="waiting" aria-labelledby="waiting-heading">
        <h2 id="waiting-heading">From your backlog <small>{waiting.length}</small></h2>
        {waiting.length ? <ul className="waiting-list">
          {waiting.map(({ game, notes }) => <li key={game.igdbId}>
            <button type="button" className="feature-cover" aria-label={`Rate ${game.name}`} onClick={event => onRate(game, event.currentTarget)}><CoverArt game={game} /></button>
            <div className="waiting-info">
              <Link to={`/game/${game.igdbId}`}><h3>{game.name}</h3></Link>
              {game.releaseDate && <span className="metadata">{releaseYear(game.releaseDate)}</span>}
              {notes && <p className="tape">{notes}</p>}
            </div>
          </li>)}
        </ul> : <p>Games you add to your backlog show up here.</p>}
      </section>
    </main>
  );
}

function GamePage({ entryList, onRate, onRemove }: { entryList: Entry[]; onRate: Rate; onRemove: (game: Game) => void }) {
  const { igdbId } = useParams();
  const id = Number(igdbId);
  const cached = entryList.find(entry => entry.game.igdbId === id);
  const detail = useQuery({
    queryKey: ['detail', id],
    queryFn: ({ signal }) => action<{ game: Game; library: Entry | null }>('game.detail', { igdbId: id }, signal),
    enabled: Number.isSafeInteger(id) && id > 0,
    retry: false,
  });
  const game = detail.data?.game ?? cached?.game;
  if (!Number.isSafeInteger(id) || id < 1) return <main className="empty-content"><Link to="/shelf">Back to the shelf</Link><p>Game not found.</p></main>;
  if (!game) return <main className="empty-content"><Link to="/shelf">Back to the shelf</Link><p>{detail.isError ? errorMessage(detail.error) : 'Loading game…'}</p></main>;
  const year = releaseYear(game.releaseDate);
  return <main id="main-content" className="game-page">
    <Link to="/shelf" className="text-button">Back to the shelf</Link>
    <div className="game-detail">
      <button type="button" className="feature-cover" aria-label={`Rate ${game.name}`} onClick={event => onRate(game, event.currentTarget)}><CoverArt game={game} /></button>
      <div>
        <h1>{game.name}</h1>
        <p className="metadata">{[year, ...game.genres].filter(Boolean).join(' · ')}</p>
        {game.summary && <p className="summary">{game.summary}</p>}
        <div className="game-actions">
          <button type="button" className="press-button" onClick={event => onRate(game, event.currentTarget)}>{cached ? statusLabel[cached.status] : 'Add or rate'}</button>
          {cached?.userRating != null && <span className="game-score">{cached.userRating}/10</span>}
          {cached?.hoursPlayed != null && <span>{cached.hoursPlayed} hours played</span>}
          {cached && <button type="button" className="text-button" onClick={() => onRemove(game)}>Remove from shelf</button>}
        </div>
        {cached?.notes && <p className="tape">{cached.notes}</p>}
        {detail.isError && <p role="status">Additional details are temporarily unavailable.</p>}
      </div>
    </div>
  </main>;
}

function AppShell() {
  const library = useLibrary();
  const [target, setTarget] = useState<RateTarget>();
  const { entries, notice } = library;
  const entry = entries.find(item => item.game.igdbId === target?.game.igdbId);
  const onRate: Rate = (game, anchor) => setTarget({ game, anchor });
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
      </nav>
      <GameSearch entries={entries} pending={library.pending} add={game => void library.change(game, { status: 'backlog' })} onRate={onRate} />
      <div className="library-counts" aria-label="Library totals">
        <span><strong>{entries.filter(item => item.status === 'played').length}</strong> played</span>
        <span><strong>{entries.filter(item => item.status === 'backlog').length}</strong> waiting</span>
        <span><strong>{entries.filter(item => item.status === 'skipped').length}</strong> never</span>
      </div>
    </header>
    {library.isPending ? <main id="main-content" className="empty-content" role="status">Opening your shelf…</main> : library.isError && !library.data ? (
      <main id="main-content" className="empty-content"><h1>Can’t open the shelf</h1><p role="alert">{errorMessage(library.error)}</p><button className="press-button" type="button" onClick={() => void library.refetch()}>Try again</button></main>
    ) : <Routes>
      <Route path="/" element={<Discover entries={entries} onRate={onRate} />} />
      <Route path="/discover" element={<Navigate to="/" replace />} />
      <Route path="/shelf" element={<Shelf entries={entries} onRate={onRate} />} />
      <Route path="/game/:igdbId" element={<GamePage entryList={entries} onRate={onRate} onRemove={game => void library.change(game, null)} />} />
      <Route path="/recall" element={<main id="main-content" className="empty-content"><h1>Recall</h1><p>The Recall deck is being built.</p></main>} />
      <Route path="*" element={<main id="main-content" className="empty-content"><h1>Page not found</h1><Link to="/">Go to Discover</Link></main>} />
    </Routes>}
    {target && <RateDialog key={target.game.igdbId} target={target} entry={entry} pending={library.pending.has(target.game.igdbId)} onClose={() => setTarget(undefined)} onSave={fields => library.change(target.game, fields)} notice={notice && <div className="rate-notice" role={notice.error ? 'alert' : 'status'}>{noticeActions}</div>} />}
    {notice && !target && <div className="toast" role={notice.error ? 'alert' : 'status'}>{noticeActions}</div>}
  </>;
}

export default function App() {
  return <QueryClientProvider client={queryClient}><BrowserRouter><AppShell /></BrowserRouter></QueryClientProvider>;
}
