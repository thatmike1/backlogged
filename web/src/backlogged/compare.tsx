import { useCallback, useEffect, useRef, useState } from 'react';
import { action, errorMessage, releaseYear, type Game } from './api';
import { CoverArt } from './cover';
import './compare.css';

type Outcome = 'left' | 'right' | 'equal' | 'skip';
type Card = Pick<Game, 'igdbId' | 'name' | 'coverUrl' | 'releaseDate' | 'genres' | 'platforms'>;
interface Pair { left: Card; right: Card }
interface Progress { votes: number; skips: number; ratedGames: number }
interface Next extends Progress { pair: Pair | null; message: string | null }
interface Undo extends Progress { undone: { outcome: Outcome; pair: Pair | null } | null }
interface Standing {
  rank: number;
  igdbId: number;
  name: string;
  coverUrl: string | null;
  userRating: number;
  calibrated: number;
  votes: number;
}
interface Standings extends Progress { games: Standing[] }

const said: Record<Outcome, (pair: Pair) => string> = {
  left: ({ left, right }) => `${left.name} over ${right.name}`,
  right: ({ left, right }) => `${right.name} over ${left.name}`,
  equal: ({ left, right }) => `${left.name} and ${right.name} level`,
  skip: ({ left, right }) => `skipped ${left.name} and ${right.name}`,
};

function Side({ card, side, disabled, onPick }: { card: Card; side: 'left' | 'right'; disabled: boolean; onPick: () => void }) {
  const meta = [releaseYear(card.releaseDate), card.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ');
  return (
    <button type="button" className={`compare-side compare-${side}`} disabled={disabled} onClick={onPick}
      aria-label={`${card.name} was better`} aria-keyshortcuts={side === 'left' ? 'ArrowLeft' : 'ArrowRight'}>
      <span className="compare-cover"><CoverArt game={card as Game} /></span>
      <span className="compare-name">{card.name}</span>
      {meta && <span className="compare-meta">{meta}</span>}
      <span className="compare-pick"><kbd aria-hidden="true">{side === 'left' ? '←' : '→'}</kbd> This one</span>
    </button>
  );
}

function Movement({ standings }: { standings: Standings }) {
  const moved = standings.games.filter(game => game.votes > 0);
  return (
    <ol className="compare-standings">
      {standings.games.map(game => {
        const delta = Math.round((game.calibrated - game.userRating) * 10) / 10;
        return <li key={game.igdbId} className={game.votes ? undefined : 'compare-unvoted'}>
          <span className="compare-rank">{game.rank}</span>
          {game.coverUrl ? <img src={game.coverUrl} alt="" loading="lazy" /> : <span aria-hidden="true" />}
          <span className="compare-standing-name">{game.name}</span>
          <span className="compare-scores">
            <s aria-label={`rated ${game.userRating}`}>{game.userRating}</s>
            <b aria-label={`calibrated ${game.calibrated}`}>{game.calibrated.toFixed(1)}</b>
            {game.votes > 0 && delta !== 0 && <i className={delta > 0 ? 'compare-up' : 'compare-down'}>{delta > 0 ? '+' : ''}{delta.toFixed(1)}</i>}
          </span>
        </li>;
      })}
      {!moved.length && <li className="compare-empty">No votes yet, so every game sits at its own rating.</li>}
    </ol>
  );
}

export function Compare() {
  const [next, setNext] = useState<Next>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string>();
  const [reveal, setReveal] = useState(false);
  const [standings, setStandings] = useState<Standings>();
  const sessionVotes = useRef(0);

  const load = useCallback(async (avoid?: [number, number]) => {
    const result = await action<Next>('comparison.next', avoid ? { avoid } : {});
    setNext(result);
  }, []);

  useEffect(() => {
    void load().catch(failure => setError(errorMessage(failure)));
  }, [load]);

  useEffect(() => {
    if (!reveal) return;
    void action<Standings>('comparison.standings').then(setStandings).catch(failure => setError(errorMessage(failure)));
  }, [reveal, next?.votes]);

  const pair = next?.pair ?? null;

  async function vote(outcome: Outcome) {
    if (!pair || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await action('comparison.vote', { left: pair.left.igdbId, right: pair.right.igdbId, outcome });
      sessionVotes.current += 1;
      setLast(said[outcome](pair));
      await load([pair.left.igdbId, pair.right.igdbId]);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await action<Undo>('comparison.undo');
      if (!result.undone) {
        setLast(undefined);
        setError('Nothing to undo.');
      } else if (result.undone.pair) {
        sessionVotes.current = Math.max(0, sessionVotes.current - 1);
        setLast(`Took back: ${said[result.undone.outcome](result.undone.pair)}`);
        setNext(previous => ({ ...result, pair: result.undone!.pair, message: previous?.message ?? null }));
      } else {
        await load();
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey
        || document.querySelector('dialog[open]')
        || (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, select, textarea')))) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey ? key === 'z' : key === 'u' || key === 'backspace') void undo();
      else if (event.ctrlKey) return;
      else if (key === 'arrowleft') void vote('left');
      else if (key === 'arrowright') void vote('right');
      else if (key === '=' || key === 'e' || key === 'arrowdown') void vote('equal');
      else if (key === 's' || key === 'arrowup') void vote('skip');
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <main className="compare" id="main-content">
      <section className="compare-deck" aria-labelledby="compare-title">
        <header>
          <h1 id="compare-title">Compare</h1>
          <p>Which did you enjoy more? Your votes nudge the ratings into the order you actually feel, without rewriting them. Close calls come first.</p>
        </header>
        {!next ? (error ? <p role="alert">{error}</p> : <p className="recall-state" role="status">Finding a matchup…</p>) : pair ? <>
          <div className="compare-ring" aria-busy={busy}>
            <Side card={pair.left} side="left" disabled={busy} onPick={() => void vote('left')} />
            <span className="compare-vs" aria-hidden="true">vs</span>
            <Side card={pair.right} side="right" disabled={busy} onPick={() => void vote('right')} />
          </div>
          <div className="compare-actions">
            <button className="press-button" type="button" disabled={busy} aria-keyshortcuts="= E ArrowDown" onClick={() => void vote('equal')}>About equal <kbd aria-hidden="true">=</kbd></button>
            <button className="press-button" type="button" disabled={busy} aria-keyshortcuts="S ArrowUp" onClick={() => void vote('skip')}>Can’t say, skip <kbd aria-hidden="true">S</kbd></button>
            <button className="press-button" type="button" disabled={busy || next.votes + next.skips === 0} aria-keyshortcuts="U Backspace Control+Z" onClick={() => void undo()}>Undo <kbd aria-hidden="true">U</kbd></button>
          </div>
        </> : <p className="recall-state" role="status">{next.message}</p>}
        {next && <p className="compare-progress" role="status">
          {last && <span className="compare-last">{last}</span>}
          <span><b>{next.votes}</b> {next.votes === 1 ? 'vote' : 'votes'} across <b>{next.ratedGames}</b> rated games{sessionVotes.current > 0 && `, ${sessionVotes.current} this visit`}</span>
        </p>}
        {pair && error && <p role="alert">{error}</p>}
      </section>
      <section className="compare-panel" aria-labelledby="compare-standings-title">
        <header>
          <h2 id="compare-standings-title">Where they stand</h2>
          <button type="button" className="press-button" aria-expanded={reveal} onClick={() => setReveal(value => !value)}>{reveal ? 'Hide scores' : 'Show scores'}</button>
        </header>
        {!reveal ? <p className="compare-hidden">Scores stay hidden while you vote, so a number doesn’t decide for you. Each game shows its own rating struck through beside the calibrated one.</p>
          : standings ? <Movement standings={standings} /> : <p role="status">Loading…</p>}
      </section>
    </main>
  );
}
