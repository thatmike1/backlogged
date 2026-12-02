import { useEffect, useRef, useState } from 'react';
import { action, errorMessage, releaseYear, statusLabel, type Entry, type Game, type LibraryFields, type Status } from './api';
import { CoverArt } from './cover';
import { RecallHeader, scores, TierPreview } from './recall';

interface UnratedProps {
  entries: Entry[];
  pending: ReadonlySet<number>;
  onChange: (game: Game, fields: Partial<LibraryFields>) => Promise<boolean>;
  onRate: (game: Game, anchor: HTMLElement) => void;
}
type Queued = Entry & { ask: 'rate' | 'clarify' };
interface Queue { entries: Queued[]; rate: number; clarify: number }

// "later" keeps a game out of this queue for a week on this browser
const laterKey = 'backlogged.unrated.later';
const week = 7 * 24 * 3600 * 1000;
function laterIds(): Set<number> {
  try {
    const stored = JSON.parse(localStorage.getItem(laterKey) ?? '{}') as Record<string, number>;
    return new Set(Object.entries(stored).filter(([, until]) => until > Date.now()).map(([id]) => Number(id)));
  } catch {
    return new Set();
  }
}
function putOff(id: number) {
  try {
    const stored = JSON.parse(localStorage.getItem(laterKey) ?? '{}') as Record<string, number>;
    const kept = Object.fromEntries(Object.entries(stored).filter(([, until]) => until > Date.now()));
    localStorage.setItem(laterKey, JSON.stringify({ ...kept, [id]: Date.now() + week }));
  } catch {
    // private mode: later lasts for this visit only
  }
}

// statuses that mean he played it, so a rating makes sense; the rest leave the queue without one
const playedStatuses: readonly Status[] = ['played', 'playing', 'dropped'];
const statusChoices = [
  { status: 'played', key: 'p', label: 'Played' },
  { status: 'playing', key: 'g', label: 'Playing' },
  { status: 'dropped', key: 'd', label: 'Dropped' },
  { status: 'backlog', key: 'b', label: 'Not played yet' },
  { status: 'skipped', key: 'x', label: 'Never for me' },
] satisfies { status: Status; key: string; label: string }[];

export function UnratedDeck({ entries, pending, onChange, onRate }: UnratedProps) {
  const [queue, setQueue] = useState<Queue>();
  const [failure, setFailure] = useState<string>();
  const [later, setLater] = useState(laterIds);
  // games settled as unplayed this visit; they still match the server's backlog filter
  const [settled, setSettled] = useState<ReadonlySet<number>>(() => new Set());
  const [halfFor, setHalfFor] = useState<number>();
  const [saveError, setSaveError] = useState<string>();
  const touched = useRef(new Set<number>());

  useEffect(() => {
    const controller = new AbortController();
    void action<Queue>('recall.unrated', { limit: 60, excludeIds: [...later].slice(-500) }, controller.signal)
      .then(setQueue).catch(error => { if (!controller.signal.aborted) setFailure(errorMessage(error)); });
    return () => controller.abort();
    // the queue is a snapshot per visit; later only grows while it is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byId = new Map(entries.map(entry => [entry.game.igdbId, entry]));
  const live = (queue?.entries ?? []).flatMap(queued => {
    const entry = byId.get(queued.game.igdbId);
    return entry ? [{ ...entry, ask: playedStatuses.includes(entry.status) ? 'rate' as const : 'clarify' as const }] : [];
  });
  const open = live.filter(entry => entry.userRating === null && !later.has(entry.game.igdbId) && !settled.has(entry.game.igdbId)
    && (playedStatuses.includes(entry.status) || entry.status === 'backlog'));
  const active = open[0];
  const activeId = active?.game.igdbId;
  const half = activeId !== undefined && halfFor === activeId;
  const locked = activeId !== undefined && pending.has(activeId);
  const done = live.filter(entry => touched.current.has(entry.game.igdbId) && !open.includes(entry));

  async function change(entry: Entry, fields: Partial<LibraryFields>) {
    if (pending.has(entry.game.igdbId)) return false;
    touched.current.add(entry.game.igdbId);
    setHalfFor(undefined);
    setSaveError(undefined);
    try {
      return await onChange(entry.game, fields);
    } catch (error) {
      setSaveError(errorMessage(error));
      return false;
    }
  }

  function rate(entry: Entry, userRating: number) {
    // a rating means he played it: a backlog game becomes played, a playing or dropped one keeps its status
    void change(entry, playedStatuses.includes(entry.status) ? { userRating } : { userRating, status: 'played' });
  }

  async function setStatus(entry: Entry, status: Status) {
    if (status === entry.status && !playedStatuses.includes(status)) {
      setSettled(previous => new Set(previous).add(entry.game.igdbId));
      touched.current.add(entry.game.igdbId);
      return;
    }
    const saved = await change(entry, { status });
    if (saved && !playedStatuses.includes(status)) setSettled(previous => new Set(previous).add(entry.game.igdbId));
  }

  function deferActive(entry: Entry) {
    putOff(entry.game.igdbId);
    touched.current.add(entry.game.igdbId);
    setLater(previous => new Set(previous).add(entry.game.igdbId));
    setHalfFor(undefined);
  }

  useEffect(() => {
    if (!active || locked) return;
    const entry = active;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
        || document.querySelector('dialog[open]')
        || (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, select, textarea')))) return;
      const key = event.key.toLowerCase();
      const choice = statusChoices.find(item => item.key === key);
      if (/^[0-9]$/.test(key)) {
        const value = Number(key) || 10;
        rate(entry, value + (half && value < 10 ? 0.5 : 0));
      } else if (choice) void setStatus(entry, choice.status);
      else if (key === 'l') deferActive(entry);
      else if (key === '.') setHalfFor(half ? undefined : entry.game.igdbId);
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const total = (queue?.entries.length ?? 0);
  return (
    <main className="recall" id="main-content">
      <section className="recall-deck" aria-labelledby="recall-title">
        <RecallHeader queue="unrated">Games on your shelf without a score. Played ones first: rate them, or say what really happened. Games you haven’t played never need a rating.</RecallHeader>
        {!queue ? (failure ? <div className="recall-state"><p role="alert">{failure}</p></div> : <p className="recall-state" role="status">Reading your shelf…</p>) : total === 0 ? (
          <p className="recall-state" role="status">Every played game on your shelf has a score.</p>
        ) : <>
          <div className="recall-progress">
            <span>{active ? <><b>{total - open.length + 1}</b> of <b>{total}</b></> : <><b>{total}</b> done</>}</span>
            <div className="recall-progress-bar" role="progressbar" aria-label="Queue progress" aria-valuenow={total - open.length} aria-valuemax={total}>
              <span style={{ width: `${100 * (total - open.length) / total}%` }} />
            </div>
            <span>{queue.rate} to rate, {queue.clarify} to check</span>
          </div>
          {active ? <>
            <article className="recall-card" aria-labelledby="recall-game-title">
              <div className="recall-stack" aria-hidden="true">
                {open.slice(1, 3).reverse().map(queued => <span className="recall-stack-back" key={queued.game.igdbId}><CoverArt game={queued.game} /></span>)}
                <span className="recall-stack-front"><CoverArt game={active.game} /></span>
              </div>
              <div>
                <h2 id="recall-game-title" aria-live="polite">{active.game.name}</h2>
                <p className="recall-game-meta">{[releaseYear(active.game.releaseDate), active.game.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ')}</p>
                <p className="recall-status">On your shelf as <b>{statusLabel[active.status]}</b>{active.hoursPlayed ? `, ${active.hoursPlayed} h` : ''}</p>
                {active.notes && <p className="recall-context">{active.notes}</p>}
                <p className="recall-ask">{active.ask === 'rate' ? 'How was it?' : 'Did you play it?'}</p>
              </div>
            </article>
            <div className="recall-controls">
              <div className="recall-scores" role="group" aria-label={`Rate ${active.game.name}`}>
                {scores.map(score => {
                  const value = half && score < 10 ? score + 0.5 : score;
                  const key = score === 10 ? '0' : String(score);
                  return <button key={score} className="press-button recall-score" type="button" disabled={locked} aria-label={`Rate ${value} out of 10`} aria-keyshortcuts={key} onClick={() => rate(active, value)}>
                    <kbd aria-hidden="true">{key}</kbd>{value}
                  </button>;
                })}
              </div>
              <div className="recall-actions" role="group" aria-label="Play status">
                {statusChoices.map(choice => <button key={choice.status} className="press-button" type="button" disabled={locked} aria-pressed={active.status === choice.status} aria-keyshortcuts={choice.key.toUpperCase()} onClick={() => void setStatus(active, choice.status)}>
                  {choice.label} <kbd aria-hidden="true">{choice.key.toUpperCase()}</kbd>
                </button>)}
              </div>
              <div className="recall-actions">
                <button className="press-button recall-half" type="button" disabled={locked} aria-label="Add a half point to the next rating" aria-keyshortcuts="." aria-pressed={half} onClick={() => setHalfFor(half ? undefined : activeId)}>+½ <kbd aria-hidden="true">.</kbd></button>
                <button className="press-button" type="button" disabled={locked} aria-keyshortcuts="L" onClick={() => deferActive(active)}>Later <kbd aria-hidden="true">L</kbd></button>
              </div>
              {saveError && <p role="alert">{saveError}</p>}
            </div>
          </> : <div className="recall-state"><p role="status">Queue done. Games you put off come back in a week.</p></div>}
          {done.length > 0 && <section className="recall-log" aria-labelledby="recall-log-title">
            <h2 id="recall-log-title">This visit so far</h2>
            <ul>{done.map(entry => <li key={entry.game.igdbId}><CoverArt game={entry.game} /><span>{entry.game.name}</span>
              <b>{entry.userRating ?? (later.has(entry.game.igdbId) ? 'Later' : statusLabel[entry.status])}</b></li>)}</ul>
          </section>}
        </>}
      </section>
      <TierPreview entries={entries} batchIds={new Set(done.map(entry => entry.game.igdbId))} onRate={onRate} />
    </main>
  );
}
