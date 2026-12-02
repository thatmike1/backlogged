// Recall's one deck. Both queues (games not on the shelf, shelf games without a score) feed it
// cards and quick answers; the deck draws the card stack, the inline rating panel, the progress
// bar, the log and the tier preview, and handles the keys.
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, m } from 'motion/react';
import { tierFor, tiers, type Entry, type Game } from './api';
import { Cover, CoverArt } from './cover';
import { ignoreShortcut } from './keys';
import { duration, ease, spring } from './motion';
import { RatingPanel, type RatingChanges, type RatingEntry, type RatingPanelApi, type RatingPanelHandle } from './rating-panel';
import { LeavingItem, LeavingSection } from './leaving-item';
import { useRatingPanel } from './rating-popover';
import { Skeleton, SkeletonText } from './skeleton';

export interface DeckCard {
  game: Game;
  /** his shelf entry, when the game is on the shelf */
  entry?: Entry;
  /** year, genres, platforms */
  meta: string;
  /** a line in bold under the meta: what is on the shelf now, or the question */
  status?: ReactNode;
  /** a quoted line: the suggestion's context, or his note */
  context?: string | null;
}

export interface QuickAnswer {
  /** one lowercase key */
  key: string;
  label: string;
  run: (panel: RatingPanelApi) => void;
}

export interface LogLine {
  game: Game;
  label: string;
  /** a tier key or a status, for the badge colour */
  tone: string;
}

export type DeckState =
  | { kind: 'ready' }
  /** nothing to show yet: the card's shape holds the place */
  | { kind: 'waiting' }
  | { kind: 'failed'; message: string; retry: () => void }
  /** no cards at all, with what to do about it */
  | { kind: 'empty'; children: ReactNode };

export interface DeckProps {
  queue: 'discover' | 'unrated';
  intro: string;
  /** what sits between the header and the progress bar (Recall's batch choices) */
  controls?: ReactNode;
  state: DeckState;
  /** the cards still to answer; the first is the one in front */
  cards: DeckCard[];
  progress: { label: string; done: number; total: number; segments: { id: number; tone: string }[]; summary: string };
  /** a quiet line above the card, such as the catalog's note on a batch */
  note?: string | null;
  /** shown in the card's place once every card is answered */
  finished: ReactNode;
  answers: (card: DeckCard) => QuickAnswer[];
  /** save the panel's fields for a card, made against `opened`; resolves to whether it saved, and the card leaves when it did */
  save: (card: DeckCard, changes: RatingChanges, opened: RatingEntry | null) => Promise<boolean>;
  /** a rating on this card means he played it (a backlog game in the unrated queue) */
  ratingMeansPlayed?: (card: DeckCard) => boolean;
  log: LogLine[];
  /** shelf entries for the tier preview */
  entries: Entry[];
  /** games answered in this deck, ringed in the preview */
  landed: ReadonlySet<number>;
}

// a card that failed to save comes back with his draft in it
const drafts = new Map<number, RatingChanges>();

export function RecallHeader({ queue, children }: { queue: 'discover' | 'unrated'; children: ReactNode }) {
  return <header className="recall-header">
    <h1 id="recall-title">Recall</h1>
    <nav className="recall-queues" aria-label="Recall queues">
      <Link to="/recall" aria-current={queue === 'discover' ? 'page' : undefined}>Discover</Link>
      <Link to="/recall?queue=unrated" aria-current={queue === 'unrated' ? 'page' : undefined}>Unrated</Link>
    </nav>
    <p>{children}</p>
  </header>;
}

export function Deck(props: DeckProps) {
  const { queue, intro, controls, state, cards, progress, note, finished, answers, save, ratingMeansPlayed, log, entries, landed } = props;
  const active = state.kind === 'ready' ? cards[0] : undefined;
  const panel = useRef<RatingPanelHandle>(null);
  // bumped by Esc: the panel starts over, so nothing he cancelled is left in it for a later Save
  const [cleared, setCleared] = useState(0);
  const quick = active ? answers(active) : [];

  // the quick answers and Enter work from anywhere on the page; digits and `.` are the panel's own
  const keys = useRef({ quick, panel });
  keys.current = { quick, panel };
  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (ignoreShortcut(event)) return;
      const key = event.key.toLowerCase();
      if (key === 'enter') {
        // Enter on a button, a link or inside the panel is that element's own
        if (event.target instanceof Element && event.target.closest('button, a, input, textarea, select, [role="slider"], form')) return;
        event.preventDefault();
        void keys.current.panel.current?.save();
        return;
      }
      const answer = keys.current.quick.find(item => item.key === key);
      if (!answer) return;
      event.preventDefault();
      const button = document.querySelector<HTMLButtonElement>(`[data-quick-answer="${answer.key}"]`);
      button?.click();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  async function saveCard(card: DeckCard, changes: RatingChanges, opened: RatingEntry | null) {
    const id = card.game.igdbId;
    drafts.delete(id);
    const saved = await save(card, changes, opened);
    if (!saved) drafts.set(id, changes);
    return saved;
  }

  const { done, total } = progress;
  return (
    <main className="recall" id="main-content">
      <section className="recall-deck" aria-labelledby="recall-title">
        <RecallHeader queue={queue}>{intro}</RecallHeader>
        {controls}
        <div className="recall-progress">
          <span className="recall-progress-count">{state.kind === 'ready' && total > 0 ? (active ? <><b>{Math.min(done + 1, total)}</b> of <b>{total}</b></> : <><b>{total}</b> done</>) : <b>&nbsp;</b>}</span>
          <div className="recall-progress-bar" role="progressbar" aria-label={progress.label} aria-valuenow={done} aria-valuemax={total || undefined}>
            <AnimatePresence initial={false}>
              {progress.segments.map(segment => (
                <m.span key={segment.id} className={`recall-progress-${segment.tone}`}
                  initial={{ width: 0 }} animate={{ width: `${100 / Math.max(total, 1)}%` }} exit={{ width: 0 }}
                  transition={{ duration: duration.panel, ease: ease.out }} />
              ))}
            </AnimatePresence>
          </div>
          <span className="recall-progress-summary">{state.kind === 'ready' ? progress.summary : ''}</span>
        </div>
        <p className="recall-note" role="status">{note}</p>

        <div className="recall-play">
          {state.kind === 'waiting' ? <CardSkeleton /> : state.kind === 'failed' ? (
            <div className="recall-state">
              <p>{state.message}</p>
              <button type="button" className="press-button" onClick={state.retry}>Try again</button>
            </div>
          ) : state.kind === 'empty' ? <div className="recall-state">{state.children}</div>
            : active ? <>
              <article className="recall-card" aria-labelledby="recall-game-title">
                <Stack cards={cards} />
                <div className="recall-card-text">
                  <AnimatePresence initial={false} mode="popLayout">
                    <m.div key={active.game.igdbId} className="recall-card-words"
                      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.08 } }}
                      transition={{ duration: duration.enter, ease: ease.out }}>
                      <h2 id="recall-game-title" title={active.game.name}>{active.game.name}</h2>
                      <p className="recall-game-meta">{active.meta}</p>
                      {active.status && <p className="recall-status">{active.status}</p>}
                      {active.context && <p className="recall-context" title={active.context}>{active.context}</p>}
                    </m.div>
                  </AnimatePresence>
                </div>
              </article>
              <RatingPanel
                // keyed by game: the next card opens a fresh draft, and so does Esc
                key={`${active.game.igdbId}-${cleared}`}
                ref={panel}
                className="recall-panel"
                game={active.game}
                entry={active.entry}
                initial={drafts.get(active.game.igdbId)}
                shortcuts="page"
                ratingMeansPlayed={ratingMeansPlayed?.(active) ?? false}
                onSave={(changes, opened) => saveCard(active, changes, opened)}
                // Esc wipes the draft: the saved one and the one in the panel
                onCancel={() => {
                  drafts.delete(active.game.igdbId);
                  setCleared(count => count + 1);
                }}
                extras={api => <div className="recall-answers" role="group" aria-label="Quick answers">
                  {quick.map(answer => (
                    <button key={answer.key} type="button" className="press-button" data-quick-answer={answer.key}
                      aria-keyshortcuts={answer.key.toUpperCase()} disabled={api.busy} onClick={() => answer.run(api)}>
                      {answer.label} <kbd aria-hidden="true">{answer.key.toUpperCase()}</kbd>
                    </button>
                  ))}
                </div>}
              />
            </> : <div className="recall-state">{finished}</div>}
        </div>

        <section className="recall-log" aria-labelledby="recall-log-title" hidden={!log.length}>
          <h2 id="recall-log-title">So far</h2>
          <ul>
            <AnimatePresence initial={false}>
              {log.map(line => (
                <LeavingItem key={line.game.igdbId} layout="position"
                  initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  transition={{ duration: duration.enter, ease: ease.out, layout: spring }}>
                  <CoverArt game={line.game} /><span>{line.game.name}</span><b className={`recall-log-${line.tone}`}>{line.label}</b>
                </LeavingItem>
              ))}
            </AnimatePresence>
          </ul>
        </section>
      </section>
      <TierPreview entries={entries} landed={landed} />
    </main>
  );
}

// the front card and two behind it; the next one comes forward from the stack
const poses = [
  { x: '0%', y: '0%', rotate: 0, scale: 1, filter: 'saturate(1) brightness(1)' },
  { x: '3%', y: '0%', rotate: 2, scale: 0.99, filter: 'saturate(0.8) brightness(0.98)' },
  { x: '6%', y: '0%', rotate: 5, scale: 0.98, filter: 'saturate(0.58) brightness(0.94)' },
];

function Stack({ cards }: { cards: DeckCard[] }) {
  return (
    <div className="recall-stack" aria-hidden="true">
      <AnimatePresence initial={false}>
        {cards.slice(0, 3).map((card, index) => (
          <m.span key={card.game.igdbId} className={index === 0 ? 'recall-stack-front' : 'recall-stack-back'}
            style={{ zIndex: 3 - index }}
            initial={{ ...poses[2], opacity: 0 }}
            animate={{ ...poses[index], opacity: 1 }}
            exit={{ x: '26%', y: '-4%', rotate: 9, opacity: 0, zIndex: 5, transition: { duration: duration.enter, ease: ease.out } }}
            transition={spring}>
            <CoverArt game={card.game} />
          </m.span>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** the card and the panel's shape, for a first visit the prefetch did not reach in time */
function CardSkeleton() {
  return <>
    <div className="recall-card recall-card-skeleton" aria-hidden="true">
      <div className="recall-stack"><Skeleton aspectRatio="3 / 4" radius={10} style={{ width: '100%' }} /></div>
      <div className="recall-card-text">
        <Skeleton width="80%" height="2rem" />
        <SkeletonText lines={2} />
      </div>
    </div>
    <div className="recall-panel-skeleton" aria-hidden="true">
      <div className="recall-panel-skeleton-rating">
        <Skeleton width="70px" height="56px" radius={12} />
        <Skeleton height="14px" radius={99} style={{ width: '100%' }} />
        <Skeleton height="34px" radius={99} style={{ width: '100%' }} />
        <Skeleton height="34px" radius={99} style={{ width: '82%' }} />
      </div>
      <Skeleton height="9.5rem" radius={8} style={{ width: '100%' }} />
    </div>
  </>;
}

/** the shelf's tiers as the deck fills them; games answered here are ringed and arrive with motion */
export const TierPreview = memo(function TierPreview({ entries, landed }: { entries: Entry[]; landed: ReadonlySet<number> }) {
  const { open } = useRatingPanel();
  const rated = entries.filter((entry): entry is Entry & { userRating: number } => entry.status === 'played' && entry.userRating !== null);
  const lanes = tiers.map(tier => {
    const games = rated.filter(entry => tierFor(entry.userRating).key === tier.key).sort((a, b) => (
      Number(landed.has(b.game.igdbId)) - Number(landed.has(a.game.igdbId))
      || b.userRating - a.userRating || a.game.name.localeCompare(b.game.name)
    ));
    return { tier, games };
  }).filter(lane => lane.games.length > 0);
  return (
    <section className="recall-landing" aria-labelledby="recall-landing-title">
      <header className="recall-landing-header">
        <h2 id="recall-landing-title">Where they land</h2>
        <p>Ringed covers joined your shelf from this deck.</p>
      </header>
      <AnimatePresence initial={false}>
        {lanes.map(({ tier, games }) => {
          const preview = games.slice(0, 24);
          return (
            <LeavingSection layout="position" className={`shelf-lane recall-tier lane-${tier.key}`} key={tier.key} aria-labelledby={`recall-tier-${tier.key}`}
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: duration.enter, layout: spring }}>
              <div className="shelf-lane-label">
                <span className="tier-number" aria-hidden="true">{tier.score}</span>
                <h3 id={`recall-tier-${tier.key}`}><span className="sr-only">Tier {tier.score}, </span>{tier.label}</h3>
                <span>{games.length} {games.length === 1 ? 'game' : 'games'}</span>
              </div>
              <ul className="recall-tier-covers">
                <AnimatePresence initial={false} mode="popLayout">
                  {preview.map(entry => {
                    const isNew = landed.has(entry.game.igdbId);
                    return <LeavingItem key={entry.game.igdbId} layout="position" className={isNew ? 'recall-tier-new' : undefined}
                      initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ ...spring, opacity: { duration: duration.enter } }}>
                      <Cover game={entry.game} entry={entry} onRate={open} />
                      {isNew && <span className="tape recall-new-label">just now</span>}
                    </LeavingItem>;
                  })}
                  {games.length > preview.length && <LeavingItem key="more" layout="position" className="recall-tier-more">+{games.length - preview.length} more</LeavingItem>}
                </AnimatePresence>
              </ul>
            </LeavingSection>
          );
        })}
      </AnimatePresence>
    </section>
  );
});
