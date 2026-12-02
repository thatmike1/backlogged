import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence, m } from 'motion/react';
import { isVibeRating, statusLabel, tierFor, tiers, type Entry, type Status } from './api';
import { CoverButton } from './cover';
import { CoverRow } from './cover-row';
import { useEntries } from './library';
import { duration, ease, spring } from './motion';
import { LeavingItem, LeavingSection } from './leaving-item';
import { useRatingPanel } from './rating-popover';
import { useTitle } from './use-title';
import './shelf.css';

const gridPageSize = 36;

const shelves = ['backlog', 'playing', 'wishlist', 'played', 'dropped', 'skipped'] as const satisfies readonly Status[];
type Filter = 'all' | 'waiting' | (typeof shelves)[number];

interface Lane {
  key: string;
  label: string;
  score?: string;
  games: Entry[];
}

/** the scale's tiers for rated played games, then a lane per status; empty lanes are left out */
function shelfLanes(entries: Entry[]): Lane[] {
  const tiered = (entry: Entry) => entry.status === 'played' && entry.userRating !== null;
  return [
    ...tiers.map(({ key, score, label }) => ({
      key,
      score,
      label,
      games: entries.filter(entry => tiered(entry) && tierFor(entry.userRating!).key === key),
    })),
    ...shelves.map(status => ({
      key: status,
      label: status === 'played' ? 'Unrated' : statusLabel[status],
      games: entries.filter(entry => entry.status === status && !tiered(entry)),
    })),
  ].filter(lane => lane.games.length > 0);
}

const laneMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: duration.enter, ease: ease.out, layout: spring },
};
// a cover leaving its lane shrinks away while the rest close the gap; one arriving grows in
const coverMotion = {
  initial: { opacity: 0, scale: 0.7 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.7 },
  transition: { ...spring, opacity: { duration: duration.enter, ease: ease.out } },
};

export function Shelf() {
  useTitle('Shelf');
  const entries = useEntries();
  const { open } = useRatingPanel();
  const [params, setParams] = useSearchParams();
  const selected = params.get('status');
  const filter: Filter = selected === 'waiting' ? selected : shelves.find(status => status === selected) ?? 'all';
  const vibe = params.get('vibe') === '1';
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [gridLimit, setGridLimit] = useState(gridPageSize);
  const [density, setDensity] = useState<'regular' | 'compact'>();
  const compact = density ? density === 'compact' : entries.length >= 250;
  const phrase = search.trim().toLocaleLowerCase();
  const vibeCount = entries.filter(isVibeRating).length;

  function setParam(name: 'status' | 'vibe', value: string | null) {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === null) next.delete(name);
      else next.set(name, value);
      return next;
    }, { replace: true });
  }

  const matches = entries.filter(entry => (filter === 'all' || filter === entry.status
    || (filter === 'waiting' && (entry.status === 'backlog' || entry.status === 'wishlist')))
    && (!vibe || isVibeRating(entry))
    && entry.game.name.toLocaleLowerCase().includes(phrase));
  const lanes = shelfLanes([...matches].sort((a, b) =>
    (b.userRating ?? 0) - (a.userRating ?? 0) || a.game.name.localeCompare(b.game.name),
  ));

  return (
    <main className={`shelf${compact ? ' shelf-compact' : ''}`} id="main-content">
      <header className="shelf-header">
        <h1>Shelf <small>{matches.length} {matches.length === 1 ? 'game' : 'games'}{vibe && ', vibe-rated'}</small></h1>
        <div className="shelf-controls">
          <label><span>Find on shelf</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <label><span>Status</span><select value={filter} onChange={event => setParam('status', event.target.value === 'all' ? null : event.target.value)}>
            <option value="all">All games</option>
            <option value="waiting">Waiting to play</option>
            {shelves.map(status => <option key={status} value={status}>{statusLabel[status]}</option>)}
          </select></label>
          <button type="button" className="press-button shelf-toggle shelf-vibe" aria-pressed={vibe}
            title="Scores you gave games you haven’t played" onClick={() => setParam('vibe', vibe ? null : '1')}>
            <span className="shelf-vibe-mark" aria-hidden="true">~</span> Vibe ratings <small>{vibeCount}</small>
          </button>
          <button type="button" className="press-button shelf-toggle shelf-density" aria-pressed={compact} onClick={() => setDensity(compact ? 'regular' : 'compact')}>Compact covers</button>
        </div>
      </header>
      <AnimatePresence initial={false} mode="popLayout">
        {lanes.length === 0 && <m.p key="empty" className="empty-content" {...laneMotion}>
          {!entries.length ? 'Search IGDB to add your first game.'
            : vibe && !vibeCount ? 'No vibe ratings yet. Rate a game you haven’t played and it shows up here.'
            : 'No games match those filters.'}
        </m.p>}
        {lanes.map(lane => {
          const isExpanded = expanded === lane.key;
          const shown = isExpanded ? lane.games.slice(0, gridLimit) : lane.games;
          return (
            <LeavingSection layout="position" className={`shelf-lane lane-${lane.key}`} key={lane.key} aria-labelledby={`label-${lane.key}`} {...laneMotion}>
              <div className="shelf-lane-label">
                {lane.score && <span className="tier-number" aria-hidden="true">{lane.score}</span>}
                <h2 id={`label-${lane.key}`}>{lane.score && <span className="sr-only">Tier {lane.score}, </span>}{lane.label}</h2>
                <span>{lane.games.length} {lane.games.length === 1 ? 'game' : 'games'}</span>
                {lane.games.length > 4 && <button className="lane-toggle" type="button" aria-expanded={isExpanded} aria-controls={`games-${lane.key}`} onClick={() => { setExpanded(isExpanded ? undefined : lane.key); setGridLimit(gridPageSize); }}>{isExpanded ? 'Single row' : 'Show grid'}</button>}
              </div>
              <CoverRow className={`shelf-covers ${isExpanded ? 'shelf-covers-grid' : ''}`} wrap={isExpanded} id={`games-${lane.key}`} restoreId={`shelf-${lane.key}`}>
                <AnimatePresence initial={false} mode="popLayout">
                  {shown.map(entry => <LeavingItem key={entry.game.igdbId} layout="position" {...coverMotion}><CoverButton entry={entry} onRate={open} /></LeavingItem>)}
                  {isExpanded && lane.games.length > gridLimit && <LeavingItem key="more" layout="position" className="shelf-grid-more" {...coverMotion}>
                    <button type="button" className="press-button" onClick={() => setGridLimit(limit => limit + gridPageSize)}>Show {Math.min(gridPageSize, lane.games.length - gridLimit)} more</button>
                  </LeavingItem>}
                </AnimatePresence>
              </CoverRow>
            </LeavingSection>
          );
        })}
      </AnimatePresence>
    </main>
  );
}
