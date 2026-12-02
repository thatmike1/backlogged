import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { statusLabel, type Entry, type Game } from './api';
import { CoverButton } from './cover';
import { CoverRow } from './cover-row';
import { useEntries } from './library';
import { useTitle } from './use-title';
import './shelf.css';

const tiers = [
  { key: 'ten', score: '10', label: 'The canon', minimum: 10 },
  { key: 'nine', score: '9', label: 'Would replay', minimum: 9 },
  { key: 'eight', score: '8', label: 'Glad I played', minimum: 8 },
  { key: 'seven', score: '7', label: 'Solid', minimum: 7 },
  { key: 'six', score: '6', label: 'Below seven', minimum: 0 },
];

const gridPageSize = 36;

const shelves = ['backlog', 'playing', 'wishlist', 'played', 'dropped', 'skipped'] as const;
interface Lane {
  key: string;
  label: string;
  score?: string;
  games: Entry[];
}

function shelfLanes(entries: Entry[]): Lane[] {
  const rated = entries.filter(entry => entry.status === 'played' && entry.userRating !== null);
  return [
    ...tiers.map(({ key, score, label, minimum }, index) => ({
      key,
      score,
      label,
      games: rated.filter(({ userRating }) => userRating !== null
        && userRating >= minimum && (index === 0 || userRating < tiers[index - 1].minimum)),
    })),
    ...shelves.map(status => ({
      key: status,
      label: status === 'played' ? 'Unrated' : statusLabel[status],
      games: entries.filter(entry => entry.status === status && (status !== 'played' || entry.userRating === null)),
    })),
  ].filter(lane => lane.games.length > 0);
}

interface ShelfProps {
  onRate: (game: Game, anchor: HTMLElement) => void;
}

export function Shelf({ onRate }: ShelfProps) {
  useTitle('Shelf');
  const entries = useEntries();
  const [params, setParams] = useSearchParams();
  const selected = params.get('status');
  const filter = selected === 'waiting' ? selected : shelves.find(status => status === selected) ?? 'all';
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [gridLimit, setGridLimit] = useState(gridPageSize);
  const [density, setDensity] = useState<'regular' | 'compact'>();
  const compact = density ? density === 'compact' : entries.length >= 250;
  const phrase = search.trim().toLocaleLowerCase();
  const matches = entries.filter(entry => (filter === 'all' || filter === entry.status
    || (filter === 'waiting' && (entry.status === 'backlog' || entry.status === 'wishlist')))
    && entry.game.name.toLocaleLowerCase().includes(phrase));
  const lanes = shelfLanes([...matches].sort((a, b) =>
    (b.userRating ?? 0) - (a.userRating ?? 0) || a.game.name.localeCompare(b.game.name),
  ));

  return (
    <main className={`shelf${compact ? ' shelf-compact' : ''}`} id="main-content">
      <header className="shelf-header">
        <h1>Shelf <small>{matches.length} games</small></h1>
        <div className="shelf-controls">
          <label><span>Find on shelf</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <label><span>Status</span><select value={filter} onChange={event => setParams(event.target.value === 'all' ? {} : { status: event.target.value }, { replace: true })}>
            <option value="all">All games</option>
            <option value="waiting">Waiting to play</option>
            {shelves.map(status => <option key={status} value={status}>{statusLabel[status]}</option>)}
          </select></label>
          <button type="button" className="press-button shelf-density" aria-pressed={compact} onClick={() => setDensity(compact ? 'regular' : 'compact')}>Compact covers</button>
        </div>
      </header>
      {lanes.length === 0 && <p className="empty-content">{entries.length ? 'No games match those filters.' : 'Search IGDB to add your first game.'}</p>}
      {lanes.map(lane => {
        const isExpanded = expanded === lane.key;
        return (
          <section className={`shelf-lane lane-${lane.key}`} key={lane.key} aria-labelledby={`label-${lane.key}`}>
            <div className="shelf-lane-label">
              {lane.score && <span className="tier-number" aria-hidden="true">{lane.score}</span>}
              <h2 id={`label-${lane.key}`}>{lane.score && <span className="sr-only">Tier {lane.score}, </span>}{lane.label}</h2>
              <span>{lane.games.length} {lane.games.length === 1 ? 'game' : 'games'}</span>
              {lane.games.length > 4 && <button className="lane-toggle" type="button" aria-expanded={isExpanded} aria-controls={`games-${lane.key}`} onClick={() => { setExpanded(isExpanded ? undefined : lane.key); setGridLimit(gridPageSize); }}>{isExpanded ? 'Single row' : 'Show grid'}</button>}
            </div>
            <CoverRow className={`shelf-covers ${isExpanded ? 'shelf-covers-grid' : ''}`} wrap={isExpanded} id={`games-${lane.key}`} restoreId={`shelf-${lane.key}`}>
              {(isExpanded ? lane.games.slice(0, gridLimit) : lane.games).map(entry => <li key={entry.game.igdbId}><CoverButton entry={entry} onRate={onRate} /></li>)}
              {isExpanded && lane.games.length > gridLimit && <li className="shelf-grid-more"><button type="button" className="press-button" onClick={() => setGridLimit(limit => limit + gridPageSize)}>Show {Math.min(gridPageSize, lane.games.length - gridLimit)} more</button></li>}
            </CoverRow>
          </section>
        );
      })}
    </main>
  );
}
