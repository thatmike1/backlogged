import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, m, useReducedMotion, type Variants } from 'motion/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { releaseYear, type Game } from './api';
import { CompareDeck, said, type DeckView, type Exit } from './compare-deck';
import { promoteLabel, StandingsStrip, usePromote } from './compare-standings';
import { CoverArt } from './cover';
import { ignoreShortcut } from './keys';
import { useLibraryIndex } from './library';
import { duration, ease } from './motion';
import { compareNextQuery, keys, standingsQuery, type Card, type Outcome } from './queries';
import { useRatingPanel } from './rating-popover';
import { notify } from './toast';
import { useTitle } from './use-title';
import './compare.css';

/** how long a new pair is on screen before an answer counts for it: long enough to have been seen */
const settle = 150;

// the swap: the picked card answers the click and lifts away, the other drops back, the next pair rises in
const side: Variants = {
  enter: (exit: Exit) => exit === 'undo' ? { opacity: 0, x: -28 } : exit === 'reset' ? { opacity: 0, scale: 0.97 } : { opacity: 0, y: 14, scale: 0.98 },
  shown: { opacity: 1, x: 0, y: 0, scale: 1, transition: { duration: duration.enter, ease: ease.out, delay: 0.1 } },
};
const leave = (self: 'left' | 'right') => (exit: Exit) => {
  const fast = { duration: 0.12, ease: ease.out };
  if (exit === self) {
    // the gold is --gold in style.css; Motion cannot animate to a CSS variable
    return { opacity: [1, 1, 0], scale: [1, 1.035, 1.02], y: [0, -6, -12], backgroundColor: '#ffe0a3', transition: { duration: 0.18, times: [0, 0.45, 1], ease: ease.out } };
  }
  if (exit === 'left' || exit === 'right') return { opacity: 0, scale: 0.96, y: 8, transition: fast };
  if (exit === 'undo') return { opacity: 0, x: 28, transition: fast };
  return { opacity: 0, scale: 0.98, transition: fast };
};
const sideVariants = {
  left: { ...side, leave: leave('left') } as Variants,
  right: { ...side, leave: leave('right') } as Variants,
};
const vsVariants: Variants = {
  enter: { opacity: 0 },
  shown: { opacity: 1, transition: { duration: duration.enter, ease: ease.out, delay: 0.1 } },
  leave: { opacity: 0, transition: { duration: 0.1 } },
};

function Side({ card, place, exit, onPick }: { card: Card; place: 'left' | 'right'; exit: Exit; onPick: () => void }) {
  const meta = [releaseYear(card.releaseDate), card.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ');
  return (
    <m.button type="button" className={`compare-side compare-${place}`} onClick={onPick} custom={exit} variants={sideVariants[place]}
      aria-label={`${card.name} was better`} aria-keyshortcuts={place === 'left' ? 'ArrowLeft' : 'ArrowRight'}>
      <span className="compare-cover"><CoverArt game={card} /></span>
      <span className="compare-title">
        <span className="compare-name" title={card.name}>{card.name}</span>
        <span className="compare-meta">{meta || '\u00a0'}</span>
      </span>
      <span className="compare-pick"><kbd aria-hidden="true">{place === 'left' ? '←' : '→'}</kbd> This one</span>
    </m.button>
  );
}

function useDeck() {
  const client = useQueryClient();
  const first = useQuery(compareNextQuery());
  const promote = usePromote();
  const [deck] = useState(() => new CompareDeck({
    info: message => notify.info(message),
    error: message => notify.error(message),
    recorded: () => void client.invalidateQueries({ queryKey: keys.standings }),
    // Compare never changes a rating: a 9 that keeps winning is offered a 10, and taking it is an ordinary save
    promote: offer => notify.offer(
      `${offer.name} keeps winning: ${offer.wins} of ${offer.wins + offer.losses} votes, now ${offer.calibrated.toFixed(1)} by your votes.`,
      promoteLabel, () => void promote(offer.igdbId)),
  }));
  const view = useSyncExternalStore(deck.subscribe, deck.getView);

  useEffect(() => {
    if (first.data) deck.start(first.data);
  }, [deck, first.data]);

  useEffect(() => {
    deck.open();
    return () => {
      // answers still on their way keep going out after the page closes; the next visit drops any cached pair
      // and asks the server once they are in, so it shows the server's word. with nothing pending, leave the pair
      // he was looking at in the cache, so coming back shows it at once; otherwise refetch
      const resume = deck.hasUnsent() ? null : deck.resumePoint();
      // an empty deck is never kept either: a game rated elsewhere meanwhile may have made a pair possible, and a
      // deck starts from what the cache holds
      if (deck.hasUnsent() || (resume && !resume.pair)) client.removeQueries({ queryKey: compareNextQuery().queryKey });
      else if (resume) client.setQueryData(compareNextQuery().queryKey, resume);
      else void client.invalidateQueries({ queryKey: compareNextQuery().queryKey });
      deck.dispose();
    };
  }, [client, deck]);

  // an answer counts only for a pair he has had a moment to see
  const reduce = useReducedMotion();
  useEffect(() => {
    if (!view.started) return;
    const timer = window.setTimeout(() => deck.seen(view.key), reduce ? 0 : settle);
    return () => window.clearTimeout(timer);
  }, [deck, view.key, view.started, reduce]);

  return { deck, view, first };
}

/** the line under the pair: what he just answered, and a way to say something about the winner */
function LastAnswer({ last }: { last: DeckView['last'] }) {
  const panel = useRatingPanel();
  const library = useLibraryIndex();
  if (!last) return <p className="compare-last" aria-live="polite" />;
  const winner = last.outcome === 'left' ? last.pair.left : last.outcome === 'right' ? last.pair.right : null;
  const game: Game | undefined = winner ? library.get(winner.igdbId)?.game ?? { summary: null, themes: [], similarGames: [], ...winner } : undefined;
  return (
    <p className="compare-last" aria-live="polite">
      <span><span className="compare-last-label">Last: </span>{said[last.outcome](last.pair)}.</span>
      {game && <button type="button" className="text-button compare-note" onClick={event => panel.open(game, event.currentTarget, { focus: 'notes' })}>
        Add a note on {game.name}
      </button>}
    </p>
  );
}

export function Compare() {
  useTitle('Compare');
  const { deck, view, first } = useDeck();
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const keyHandler = useRef<(event: KeyboardEvent) => void>();

  keyHandler.current = event => {
    if (ignoreShortcut(event, { ctrl: true })) return;
    const key = event.key.toLowerCase();
    let outcome: Outcome | 'undo' | undefined;
    if (event.ctrlKey) outcome = key === 'z' ? 'undo' : undefined;
    else if (key === 'u' || key === 'backspace') outcome = 'undo';
    else if (key === 'arrowleft') outcome = 'left';
    else if (key === 'arrowright') outcome = 'right';
    else if (key === '=' || key === 'e' || key === 'arrowdown') outcome = 'equal';
    else if (key === 's' || key === 'arrowup') outcome = 'skip';
    if (!outcome) return;
    event.preventDefault();
    if (outcome === 'undo') deck.undo();
    else deck.answer(outcome);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyHandler.current?.(event);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // the standings are small and quick: have them in hand before he opens the strip (loading them shows nothing)
  useEffect(() => {
    if (view.started) void client.prefetchQuery(standingsQuery());
  }, [client, view.started]);

  const { pair } = view;
  const toggle = () => {
    if (!open) void client.prefetchQuery(standingsQuery());
    setOpen(value => !value);
  };

  return (
    <main className="compare" id="main-content" data-strip={open ? 'open' : 'closed'}>
      <section className="compare-deck" aria-labelledby="compare-title">
        <div className="compare-stage">
          <header className="compare-head">
            <h1 id="compare-title">Compare</h1>
            <p>Which did you enjoy more? Votes nudge your ratings into the order you actually feel, without rewriting them. Close calls come first.</p>
          </header>
          <div className="compare-ring-slot" data-answerable={view.answerable || undefined}>
            {!view.started ? (
              first.isError
                ? <div className="compare-message"><p>Couldn’t find a matchup.</p><button type="button" className="press-button" onClick={() => void first.refetch()}>Try again</button></div>
                : <div className="compare-message" aria-busy="true"><p>Finding a close call…</p></div>
            ) : (
              <AnimatePresence initial={false} custom={view.exit}>
                {pair ? (
                  <m.div key={view.key} className="compare-ring" initial="enter" animate="shown" exit="leave" custom={view.exit}>
                    <Side card={pair.left} place="left" exit={view.exit} onPick={() => deck.answer('left')} />
                    <m.span className="compare-vs" aria-hidden="true" variants={vsVariants}>vs</m.span>
                    <Side card={pair.right} place="right" exit={view.exit} onPick={() => deck.answer('right')} />
                  </m.div>
                ) : (
                  <m.div key={view.key} className="compare-message" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                    <p role="status">{view.message}</p>
                  </m.div>
                )}
              </AnimatePresence>
            )}
          </div>
          <div className="compare-actions">
            <button className="press-button" type="button" disabled={!pair} aria-keyshortcuts="= E ArrowDown" onClick={() => deck.answer('equal')}>About equal <kbd aria-hidden="true">=</kbd></button>
            <button className="press-button" type="button" disabled={!pair} aria-keyshortcuts="S ArrowUp" onClick={() => deck.answer('skip')}>Can’t say, skip <kbd aria-hidden="true">S</kbd></button>
            <button className="press-button" type="button" disabled={!view.canUndo} aria-keyshortcuts="U Backspace Control+Z" onClick={() => deck.undo()}>Undo <kbd aria-hidden="true">U</kbd></button>
          </div>
          <LastAnswer last={view.last} />
          <p className="compare-progress">
            {view.started ? <>
              <b>{view.votes}</b> {view.votes === 1 ? 'vote' : 'votes'} across <b>{view.ratedGames}</b> {view.ratedGames === 1 ? 'game' : 'games'} you’ve played and rated
              {view.skips > 0 && <>, {view.skips} skipped</>}
            </> : ' '}
          </p>
        </div>
      </section>
      <StandingsStrip open={open} onToggle={toggle} />
    </main>
  );
}
