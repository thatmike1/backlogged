import { useEffect, useRef, useState } from 'react';
import { action, errorMessage, releaseYear, type Entry, type Game, type LibraryFields } from './api';
import { CoverArt, CoverButton } from './cover';
import './recall.css';

interface RecallProps {
  entries: Entry[];
  pending: ReadonlySet<number>;
  onChange: (game: Game, fields: Partial<LibraryFields>) => Promise<boolean>;
  onRate: (game: Game, anchor: HTMLElement) => void;
}

type Selection = { mode: 'favorites' } | { mode: 'year'; year: number } | { mode: 'genre'; genre: string };
interface BatchRequest {
  selection: Selection;
  excludeIds: number[];
}
interface BatchResponse {
  games: Game[];
  message: string | null;
}
type BatchResult = { request: BatchRequest } & (
  { kind: 'loaded'; batch: BatchResponse } | { kind: 'failed'; message: string }
);

const currentYear = new Date().getUTCFullYear();
const maxExclusions = 500;
const scores = Array.from({ length: 10 }, (_, index) => index + 1);
const tiers = [
  { key: 'ten', score: 10, label: 'The canon' },
  { key: 'nine', score: 9, label: 'Would replay' },
  { key: 'eight', score: 8, label: 'Really good' },
  { key: 'seven', score: 7, label: 'Fine' },
  { key: 'six', score: 6, label: 'And below' },
];
const choices = [
  { mode: 'favorites', label: 'Near favorites' },
  { mode: 'year', label: 'By year' },
  { mode: 'genre', label: 'By genre' },
] satisfies { mode: Selection['mode']; label: string }[];

// keep exclusions across route visits in this page session.
const seenGames = new Set<number>();

function tierFor(score: number) {
  return tiers.find(tier => score >= tier.score)?.key ?? 'six';
}

function TierPreview({ entries, batchIds, onRate }: Pick<RecallProps, 'entries' | 'onRate'> & { batchIds: ReadonlySet<number> }) {
  const rated = entries.flatMap(entry => entry.status === 'played' && entry.userRating !== null
    ? [{ ...entry, userRating: entry.userRating }]
    : []);
  return (
    <section className="recall-landing" aria-labelledby="recall-landing-title">
      <header className="recall-landing-header">
        <h2 id="recall-landing-title">Where they land</h2>
        <p>Ringed covers joined your shelf in this batch.</p>
      </header>
      {tiers.map(tier => {
        const games = rated.filter(entry => tierFor(entry.userRating) === tier.key).sort((a, b) => (
          Number(batchIds.has(b.game.igdbId)) - Number(batchIds.has(a.game.igdbId))
          || b.userRating - a.userRating || a.game.name.localeCompare(b.game.name)
        ));
        const preview = games.slice(0, 24);
        return (
          <section className={`shelf-lane recall-tier lane-${tier.key}`} key={tier.key} aria-labelledby={`recall-tier-${tier.key}`}>
            <div className="shelf-lane-label">
              <span className="tier-number" aria-hidden="true">{tier.score}</span>
              <h3 id={`recall-tier-${tier.key}`}><span className="sr-only">Tier {tier.score}, </span>{tier.label}</h3>
              <span>{games.length} {games.length === 1 ? 'game' : 'games'}</span>
            </div>
            <ul className="recall-tier-covers">
              {preview.map(entry => {
                const isNew = batchIds.has(entry.game.igdbId);
                return <li key={entry.game.igdbId} className={isNew ? 'recall-tier-new' : undefined}>
                  <CoverButton entry={entry} onRate={onRate} />
                  {isNew && <span className="tape recall-new-label">this batch</span>}
                </li>;
              })}
              {games.length > preview.length && <li className="recall-tier-more">+{games.length - preview.length} more</li>}
            </ul>
          </section>
        );
      })}
    </section>
  );
}

export function Recall({ entries, pending, onChange, onRate }: RecallProps) {
  const [mode, setMode] = useState<Selection['mode']>('favorites');
  const [year, setYear] = useState('2015');
  const [genre, setGenre] = useState('');
  const [request, setRequest] = useState<BatchRequest>(() => ({ selection: { mode: 'favorites' }, excludeIds: [...seenGames].slice(-maxExclusions) }));
  const [result, setResult] = useState<BatchResult>();
  const [passed, setPassed] = useState<ReadonlySet<number>>(() => new Set());
  const [halfFor, setHalfFor] = useState<number>();
  const [shortcuts, setShortcuts] = useState(true);
  const [saveError, setSaveError] = useState<string>();
  const saving = useRef(new Set<number>());

  useEffect(() => {
    const controller = new AbortController();
    const { selection, excludeIds } = request;
    void action<BatchResponse>('recall.batch', { ...selection, limit: 12, excludeIds }, controller.signal).then(batch => {
      if (controller.signal.aborted) return;
      const unique = new Map<number, Game>();
      for (const game of batch.games) {
        if (!seenGames.has(game.igdbId) && !unique.has(game.igdbId)) unique.set(game.igdbId, game);
      }
      setResult({ request, kind: 'loaded', batch: { ...batch, games: [...unique.values()] } });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ request, kind: 'failed', message: errorMessage(error) });
    });
    return () => controller.abort();
  }, [request]);

  const loading = request !== result?.request;
  const batch = result?.kind === 'loaded' ? result.batch : undefined;
  const games = batch?.games ?? [];
  const batchIds = new Set(games.map(game => game.igdbId));
  const byId = new Map(entries.map(entry => [entry.game.igdbId, entry]));
  const upcoming = games.filter(game => !passed.has(game.igdbId) && !byId.has(game.igdbId));
  const active = loading ? undefined : upcoming[0];
  const activeId = active?.igdbId;
  const half = activeId !== undefined && halfFor === activeId;
  const locked = activeId !== undefined && pending.has(activeId);
  const finished = games.flatMap(game => {
    const entry = byId.get(game.igdbId);
    if (entry?.status === 'played' && entry.userRating !== null) {
      return [{ game, label: String(entry.userRating), color: tierFor(entry.userRating) }];
    }
    if (entry) return [{ game, label: entry.status === 'wishlist' ? 'Want it' : entry.status === 'skipped' ? 'Not for me' : 'Saved', color: entry.status }];
    return passed.has(game.igdbId) ? [{ game, label: 'Haven’t played', color: 'passed' }] : [];
  });
  const ratedCount = games.filter(game => {
    const entry = byId.get(game.igdbId);
    return entry?.status === 'played' && entry.userRating !== null;
  }).length;
  const otherCount = finished.length - ratedCount;

  useEffect(() => {
    if (activeId !== undefined) seenGames.add(activeId);
  }, [activeId]);

  function load(selection: Selection) {
    const excludeIds = [...new Set([...seenGames, ...pending, ...saving.current])].slice(-maxExclusions);
    setRequest({ selection, excludeIds });
    setHalfFor(undefined);
    setSaveError(undefined);
  }

  function chooseMode(next: Selection['mode']) {
    setMode(next);
    if (next === 'favorites' && request.selection.mode !== 'favorites') load({ mode: 'favorites' });
  }

  function pass(game: Game) {
    if (pending.has(game.igdbId) || saving.current.has(game.igdbId)) return;
    seenGames.add(game.igdbId);
    setPassed(previous => new Set(previous).add(game.igdbId));
    setHalfFor(undefined);
    setSaveError(undefined);
  }

  async function save(game: Game, status: 'played' | 'wishlist' | 'skipped', userRating: number | null = null) {
    const id = game.igdbId;
    if (pending.has(id) || saving.current.has(id)) return;
    saving.current.add(id);
    seenGames.add(id);
    setHalfFor(undefined);
    setSaveError(undefined);
    try {
      await onChange(game, { status, userRating });
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      saving.current.delete(id);
    }
  }

  useEffect(() => {
    if (!active || locked || !shortcuts) return;
    const game = active;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
        || document.querySelector('dialog[open]')
        || (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, select, textarea')))) return;
      const key = event.key.toLowerCase();
      if (/^[0-9]$/.test(key)) {
        const value = Number(key) || 10;
        void save(game, 'played', value + (half && value < 10 ? 0.5 : 0));
      } else if (key === 'n') pass(game);
      else if (key === 'x') void save(game, 'skipped');
      else if (key === 'w') void save(game, 'wishlist');
      else if (key === '.') setHalfFor(half ? undefined : game.igdbId);
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <main className="recall" id="main-content">
      <section className="recall-deck" aria-labelledby="recall-title">
        <header>
          <h1 id="recall-title">Recall</h1>
          <p>Have you played these? Tap a number to rate the game and move to the next card.</p>
        </header>
        <div className="recall-batches" role="group" aria-label="Find a batch">
          {choices.map(choice => <button key={choice.mode} type="button" className="recall-batch-choice" aria-pressed={mode === choice.mode} onClick={() => chooseMode(choice.mode)}>{choice.label}</button>)}
          {mode === 'favorites' && <button className="recall-batch-choice" type="button" disabled={loading} onClick={() => load({ mode: 'favorites' })}>New batch</button>}
        </div>
        {mode !== 'favorites' && <form className="recall-batch-form" onSubmit={event => {
          event.preventDefault();
          if (mode === 'year') load({ mode, year: Number(year) });
          if (mode === 'genre' && genre.trim()) load({ mode, genre: genre.trim() });
        }}>
          {mode === 'year' ? <label>Release year <input type="number" min="1950" max={currentYear} required value={year} onChange={event => setYear(event.target.value)} /></label> :
            <label>Genre <input list="recall-genres" required maxLength={80} value={genre} onChange={event => setGenre(event.target.value)} placeholder="e.g. Platform" />
              <datalist id="recall-genres">
                {[...new Set(['Adventure', 'Platform', 'Puzzle', 'Role-playing (RPG)', 'Shooter', 'Strategy', ...entries.flatMap(entry => entry.game.genres)])].sort().map(name => <option key={name} value={name} />)}
              </datalist>
            </label>}
          <button type="submit" className="press-button">New batch</button>
        </form>}
        {loading ? <p className="recall-state" role="status">Finding games…</p> : result?.kind === 'failed' ? (
          <div className="recall-state">
            <p role="alert">{result.message}</p>
            <button type="button" className="press-button" onClick={() => load(request.selection)}>Try again</button>
          </div>
        ) : games.length ? <>
          <div className="recall-progress">
            <span>{active ? <><b>{finished.length + 1}</b> of <b>{games.length}</b></> : <><b>{games.length}</b> done</>}</span>
            <div className="recall-progress-bar" role="progressbar" aria-label="Batch progress" aria-valuenow={finished.length} aria-valuemax={games.length}>
              {finished.map(({ game, color }) => <span key={game.igdbId} className={`recall-progress-${color}`} style={{ width: `${100 / games.length}%` }} />)}
            </div>
            <span>{ratedCount} rated{otherCount > 0 && `, ${otherCount} other`}</span>
          </div>
          {batch?.message && <p className="recall-catalog-message" role="status">{batch.message}</p>}
          {active ? <>
            <article className="recall-card" aria-labelledby="recall-game-title">
              <div className="recall-stack" aria-hidden="true">
                {upcoming.slice(1, 3).reverse().map(queued => <span className="recall-stack-back" key={queued.igdbId}><CoverArt game={queued} /></span>)}
                <span className="recall-stack-front"><CoverArt game={active} /></span>
              </div>
              <div>
                <h2 id="recall-game-title" aria-live="polite">{active.name}</h2>
                <p className="recall-game-meta">{[releaseYear(active.releaseDate), active.genres.slice(0, 2).join(', '), active.platforms.slice(0, 3).join(', ')].filter(Boolean).join(' · ')}</p>
                <p className="recall-ask">Played it? How was it?</p>
              </div>
            </article>
            <div className="recall-controls">
              <div className="recall-scores" role="group" aria-label={`Rate ${active.name}`}>
                {scores.map(score => {
                  const value = half && score < 10 ? score + 0.5 : score;
                  const key = score === 10 ? '0' : String(score);
                  return <button key={score} className="press-button recall-score" type="button" disabled={locked} aria-label={`Rate ${value} out of 10`} aria-keyshortcuts={shortcuts ? key : undefined} onClick={() => void save(active, 'played', value)}>
                    {shortcuts && <kbd aria-hidden="true">{key}</kbd>}{value}
                  </button>;
                })}
              </div>
              <div className="recall-actions">
                <button className="press-button" type="button" disabled={locked} aria-keyshortcuts={shortcuts ? 'N' : undefined} onClick={() => pass(active)}>Haven’t played {shortcuts && <kbd aria-hidden="true">N</kbd>}</button>
                <button className="press-button" type="button" disabled={locked} aria-keyshortcuts={shortcuts ? 'X' : undefined} onClick={() => void save(active, 'skipped')}>Not for me {shortcuts && <kbd aria-hidden="true">X</kbd>}</button>
                <button className="press-button" type="button" disabled={locked} aria-keyshortcuts={shortcuts ? 'W' : undefined} onClick={() => void save(active, 'wishlist')}>Want it {shortcuts && <kbd aria-hidden="true">W</kbd>}</button>
                <button className="press-button recall-half" type="button" disabled={locked} aria-label="Add a half point to the next rating" aria-keyshortcuts={shortcuts ? '.' : undefined} aria-pressed={half} onClick={() => setHalfFor(half ? undefined : activeId)}>+½ {shortcuts && <kbd aria-hidden="true">.</kbd>}</button>
                <button className="text-button recall-shortcuts" type="button" aria-pressed={shortcuts} onClick={() => setShortcuts(previous => !previous)}>Keyboard shortcuts</button>
              </div>
              {saveError && <p role="alert">{saveError}</p>}
            </div>
          </> : <div className="recall-state">
            <p role="status">Batch complete.</p>
            <button type="button" className="press-button" onClick={() => { setMode(request.selection.mode); load(request.selection); }}>Another batch</button>
          </div>}
          {finished.length > 0 && <section className="recall-log" aria-labelledby="recall-log-title">
            <h2 id="recall-log-title">This batch so far</h2>
            <ul>{finished.map(({ game, label }) => <li key={game.igdbId}><CoverArt game={game} /><span>{game.name}</span><b>{label}</b></li>)}</ul>
          </section>}
        </> : <p className="recall-state" role="status">{batch?.message ?? 'No new games match this batch.'}</p>}
      </section>
      <TierPreview entries={entries} batchIds={batchIds} onRate={onRate} />
    </main>
  );
}
