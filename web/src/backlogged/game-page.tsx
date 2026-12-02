import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { AnimatePresence, LayoutGroup, m } from 'motion/react';
import {
  errorMessage, isVibeRating, progressHint, progressLabel, releaseYear, statusLabel, tierFor,
  type Entry, type Game,
} from './api';
import { Cover, CoverArt } from './cover';
import { CoverRow } from './cover-row';
import { GameLink } from './game-link';
import { useLibrary } from './library';
import { duration, ease, spring } from './motion';
import { PickActions, ReasonSentence } from './picks';
import { detailQuery, fitQuery, type DetailedGame, type Fit } from './queries';
import { useRatingPanel } from './rating-popover';
import { Skeleton, SkeletonText } from './skeleton';
import { notify } from './toast';
import { useTitle } from './use-title';
import './game-page.css';

function wasRejected(entry: Entry) {
  return entry.status === 'skipped' || entry.status === 'dropped';
}

/** content that replaces its skeleton fades in where the skeleton was */
const arrive = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: duration.panel, ease: ease.out } },
  exit: { opacity: 0, transition: { duration: duration.enter, ease: ease.out } },
};
const glide = { layout: 'position' as const, transition: { layout: spring } };

function FitEvidence({ fit, isPending, isError, retry, rated }: {
  fit: Fit | undefined;
  isPending: boolean;
  isError: boolean;
  retry: () => void;
  rated: boolean;
}) {
  const reasons = fit?.reasons.map(reason => ({ reason, caution: false })) ?? [];
  const cautions = rated ? [] : (fit?.cautions ?? []).slice(0, 1).map(reason => ({ reason, caution: true }));
  const evidence = [...reasons, ...cautions];
  const heading = rated ? 'Related favorites' : reasons.length === 0 && cautions.length > 0 ? 'Where it differs' : 'Why it fits';
  // a rated game with nothing related shows no box; while that is unknown the box holds its place
  const hidden = rated && !!fit && !fit.reasons.length;
  const waiting = !fit && isPending;
  return (
    <AnimatePresence initial={false}>
      {!hidden && (
        <m.section key="fit" className="game-page-fit" aria-labelledby="fit-heading" aria-busy={waiting || undefined}
          exit={{ opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0, borderWidth: 0, transition: { duration: duration.panel, ease: ease.out } }}>
          <h2 id="fit-heading">{heading}</h2>
          <AnimatePresence mode="popLayout" initial={false}>
            {waiting ? <m.div key="waiting" {...arrive}><SkeletonText className="game-page-fit-skeleton" lines={5} /></m.div>
              : isError && !fit ? <m.p key="error" {...arrive}><button className="text-button" type="button" onClick={retry}>Try loading the fit again</button></m.p>
              : fit ? <m.div key="fit" {...arrive}>
                {evidence.length ? <>
                  {!rated && fit.confidence === 'low' && <p>Limited evidence from your shelf.</p>}
                  <ul>
                    {evidence.map(({ reason, caution }) => (
                      <li key={JSON.stringify([reason.kind, reason.feature, reason.source.id])}>
                        {caution && <strong>Possible mismatch. </strong>}
                        <ReasonSentence reason={reason} />
                      </li>
                    ))}
                  </ul>
                </> : <p>{fit.game ? 'There’s too little evidence from your shelf for a specific reason.' : 'Game metadata is unavailable for a fit check.'}</p>}
              </m.div> : null}
          </AnimatePresence>
        </m.section>
      )}
    </AnimatePresence>
  );
}

const marker = { saved: '✓', new: '+', rejected: '×' };

function SimilarLane({ kind, title, count, actions, children }: {
  kind: 'saved' | 'new' | 'rejected';
  title: string;
  count: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = `similar-${kind}`;
  return (
    <m.section {...glide} {...arrive} className={`game-page-lane game-page-lane-${kind}`} aria-labelledby={id}>
      <header className="game-page-lane-label">
        <span className="game-page-lane-marker" aria-hidden="true">{marker[kind]}</span>
        <h3 id={id}>{title}</h3>
        <small>{count} {count === 1 ? 'game' : 'games'}</small>
        {actions}
      </header>
      {children}
    </m.section>
  );
}

const coverMotion = {
  initial: { opacity: 0, scale: 0.9 },
  animate: { opacity: 1, scale: 1, transition: { duration: duration.panel, ease: ease.out } },
  exit: { opacity: 0, scale: 0.9, transition: { duration: duration.enter, ease: ease.out } },
  transition: { layout: spring },
};

function SimilarCoverLane({ entries, kind, title, recent }: {
  entries: Entry[]; kind: 'saved' | 'rejected'; title: string; recent: readonly number[];
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const first = entries[0]?.game.igdbId;
  const revealId = first && recent.includes(first) ? first : undefined;
  useLayoutEffect(() => {
    if (revealId !== undefined && list.current) list.current.scrollLeft = 0;
  }, [revealId]);
  const previewSize = 12;
  const visible = expanded ? entries : entries.slice(0, previewSize);
  const toggle = entries.length > previewSize && (
    <button className="text-button game-page-more-covers" type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(value => !value)}>
      {expanded ? 'Show fewer' : `Show ${entries.length - previewSize} more`}
    </button>
  );
  return (
    <SimilarLane kind={kind} title={title} count={entries.length} actions={toggle}>
      <CoverRow className={`game-page-covers${expanded ? ' game-page-covers-expanded' : ''}`} wrap={expanded} id={listId} ref={list} restoreId={`game-${kind}`}>
        <AnimatePresence mode="popLayout" initial={false}>
          {visible.map(entry => (
            <m.li key={entry.game.igdbId} layout="position" {...coverMotion}>
              <Cover game={entry.game} entry={entry} tag={wasRejected(entry) ? statusLabel[entry.status] : undefined} />
            </m.li>
          ))}
        </AnimatePresence>
      </CoverRow>
    </SimilarLane>
  );
}

function connection(target: DetailedGame, candidate: DetailedGame, similarIds: Set<number>) {
  if (similarIds.has(candidate.igdbId)) return 'Similar on IGDB';
  if (candidate.franchises?.some(name => target.franchises?.includes(name))) return 'Same franchise';
  if (candidate.developers?.some(name => target.developers?.includes(name))) return 'Shared developer';
  const genres = candidate.genres.filter(name => target.genres.includes(name));
  return genres.length ? `Shared genres · ${genres.join(', ')}` : candidate.genres.join(', ');
}

function SimilarPickBody({ game, relationship, onAct }: { game: Game; relationship: string; onAct: (game: Game) => void }) {
  const year = releaseYear(game.releaseDate);
  return (
    <div>
      <h4>
        <GameLink gameId={game.igdbId}>
          <span className="game-page-pick-cover"><CoverArt game={game} /></span>
          <span className="game-page-pick-name">{game.name}</span>
        </GameLink>{' '}
        {year && <small>{year}</small>}
      </h4>
      {relationship && <p>{relationship}</p>}
      <PickActions game={game} onAct={onAct} className="game-page-actions" />
    </div>
  );
}

/** the lanes below the hero, before the fit has said what goes in them */
function SimilarSkeleton() {
  return <div className="game-page-similar-skeleton" aria-hidden="true">
    <div className="game-page-lane game-page-lane-saved">
      <div className="game-page-lane-label"><span className="game-page-lane-marker">{marker.saved}</span><Skeleton width="6.5rem" height="1em" /></div>
      <ul className="cover-row game-page-covers">
        {Array.from({ length: 8 }, (_, index) => <li key={index}><Skeleton aspectRatio="3 / 4" radius={7} /><Skeleton className="skeleton-cover-title" width="80%" height=".75em" /></li>)}
      </ul>
    </div>
    <div className="game-page-lane game-page-lane-new">
      <div className="game-page-lane-label"><span className="game-page-lane-marker">{marker.new}</span><Skeleton width="5.5rem" height="1em" /></div>
      <ul className="game-page-picks">
        {Array.from({ length: 2 }, (_, index) => <li key={index} className="game-page-pick">
          <span className="game-page-pick-cover"><Skeleton aspectRatio="3 / 4" radius={7} /></span>
          <Skeleton width="65%" height="1.2em" />
          <Skeleton className="skeleton-relationship" width="40%" height=".85em" />
          <span className="skeleton-actions"><Skeleton width="8.4rem" height={34} radius={8} /><Skeleton width="6.3rem" height={34} radius={8} /></span>
        </li>)}
      </ul>
    </div>
  </div>;
}

/** the hero, before the game's detail is here: same grid, same sizes */
function HeroSkeleton() {
  return <main id="main-content" className="game-page-main" aria-busy="true">
    <section className="game-page-hero game-page-hero-skeleton" aria-label="Loading the game">
      <div className="game-page-rating"><Skeleton width="60%" height="1.15em" /><Skeleton width="40%" height="1em" /></div>
      <div className="game-page-hero-cover"><Skeleton aspectRatio="3 / 4" radius={12} /></div>
      <div className="game-page-info">
        <Skeleton className="skeleton-heading" width="min(100%, 26rem)" height="1em" />
        <Skeleton width="min(100%, 20rem)" height="1em" />
        <SkeletonText className="game-page-summary-skeleton" lines={4} />
      </div>
    </section>
    <section className="game-page-similar">
      <header className="game-page-similar-header"><h2>Similar games</h2><p>From IGDB’s similar games and shared metadata.</p></header>
      <SimilarSkeleton />
    </section>
  </main>;
}

/** where he stands on the game: rating, tier, a vibe mark, status, how far he got, hours */
function Standing({ entry, tier }: { entry: Entry | undefined; tier: string }) {
  const vibe = entry ? isVibeRating(entry) : false;
  const progress = entry?.progress ?? null;
  return (
    <div className="game-page-rating">
      {entry?.userRating != null && (
        <span className={`game-page-number${Number.isInteger(entry.userRating) ? '' : ' game-page-number-decimal'}${vibe ? ' game-page-number-vibe' : ''}`}>
          <span className="sr-only">Your rating </span>{entry.userRating}<span className="sr-only"> out of 10</span>
        </span>
      )}
      <strong>{tier}</strong>
      {vibe && <p className="game-page-vibe" title="Rated without playing it, so Compare leaves it out"><span aria-hidden="true">~</span> Vibe rating, not played</p>}
      <p>{entry ? statusLabel[entry.status] : 'Off the shelf'}</p>
      {progress && (
        <p className={`game-page-progress${progress === 'replayed' ? ' game-page-progress-replayed' : ''}`} title={progressHint[progress]}>
          {progress === 'replayed' && <span aria-hidden="true">↻ </span>}{progressLabel[progress]}
        </p>
      )}
      {entry?.hoursPlayed != null && <p>{entry.hoursPlayed} {entry.hoursPlayed === 1 ? 'hour' : 'hours'} played</p>}
    </div>
  );
}

export function GamePage() {
  const { igdbId } = useParams();
  // one page per game: lanes, skeletons and their motion start fresh when he follows a link to another
  return <GamePageFor key={igdbId} igdbId={igdbId} />;
}

function GamePageFor({ igdbId }: { igdbId: string | undefined }) {
  const id = Number(igdbId);
  const { byId: library, pending, change } = useLibrary();
  const panel = useRatingPanel();
  const [recentRelated, setRecentRelated] = useState<number[]>([]);
  const newOrder = useRef<number[]>([]);
  const valid = /^\d+$/.test(igdbId ?? '') && Number.isSafeInteger(id) && id > 0;
  const detail = useQuery({ ...detailQuery(id), enabled: valid });
  const fit = useQuery({ ...fitQuery(id), enabled: valid });

  // a failed read is said once, as a toast; the page keeps a way to try again in place
  useEffect(() => {
    if (fit.isError && !fit.data) notify.error(`Couldn’t load what this game has to do with your shelf. ${errorMessage(fit.error)}`);
  }, [fit.isError, fit.data, fit.error]);

  const entry = library.get(id);
  const fitGame = fit.data?.game;
  const game = detail.data?.game ?? fitGame ?? entry?.game;
  const loading = valid && !game && (detail.isPending || fit.isPending);
  useTitle(game?.name ?? (loading ? undefined : 'Game not found'));
  if (loading) return <HeroSkeleton />;
  if (!valid || !game) {
    return (
      <main id="main-content" className="empty-content">
        <Link to="/shelf" className="text-button">Back to the shelf</Link>
        <h1>{valid ? 'Couldn’t load the game' : 'Game not found'}</h1>
        {valid && <p>{detail.isError ? errorMessage(detail.error) : fit.data?.message ?? errorMessage(fit.error)}</p>}
        {valid && <button className="press-button" type="button" onClick={() => { void detail.refetch(); void fit.refetch(); }}>Try again</button>}
      </main>
    );
  }

  const tier = entry?.userRating != null ? tierFor(entry.userRating) : undefined;
  const year = releaseYear(game.releaseDate);
  const developers = detail.data?.game.developers?.length ? detail.data.game.developers : fitGame?.developers;
  const similarIds = new Set([...game.similarGames, ...(fitGame?.similarGames ?? [])]);
  similarIds.delete(id);
  // the lanes wait for the fit, so they land once instead of growing as the pieces come in
  const closeToTarget = new Set(fit.data ? [...recentRelated, ...similarIds, ...fit.data.relatedLibraryIds, ...fit.data.similar.map(game => game.igdbId)] : []);
  closeToTarget.delete(id);
  const known = [...closeToTarget].flatMap(similarId => {
    const match = library.get(similarId);
    return match ? [match] : [];
  });
  const saved = known.filter(item => !wasRejected(item));
  const rejected = known.filter(wasRejected);
  // new picks keep the order he first saw them in; a refetch after he answers one only adds at the end
  const unseen = fit.data?.similar.filter(candidate => candidate.igdbId !== id && !library.has(candidate.igdbId)) ?? [];
  for (const candidate of unseen) if (!newOrder.current.includes(candidate.igdbId)) newOrder.current.push(candidate.igdbId);
  const newGames = unseen.sort((a, b) => newOrder.current.indexOf(a.igdbId) - newOrder.current.indexOf(b.igdbId));
  const busy = pending.has(id);
  const remember = (game: Game) => setRecentRelated(previous => [game.igdbId, ...previous.filter(igdbId => igdbId !== game.igdbId)].slice(0, 12));
  const waitingForFit = !fit.data && fit.isPending;

  return (
    <main id="main-content" className="game-page-main">
      <section className={`game-page-hero lane-${tier?.key ?? 'unrated'}`} aria-labelledby="game-page-title">
        <Standing entry={entry} tier={tier?.label ?? 'No rating yet'} />
        <div className="game-page-hero-cover"><CoverArt game={game} /></div>
        <div className="game-page-info">
          <h1 id="game-page-title">{game.name}</h1>
          {(year || developers?.length || game.platforms.length > 0) ? (
            <p className="game-page-meta">
              {(year || developers?.length) ? <strong>{[year, developers?.join(', ')].filter(Boolean).join(' · ')}</strong> : null}
              {(year || developers?.length) && game.platforms.length > 0 ? ' · ' : null}
              {game.platforms.join(', ')}
            </p>
          ) : null}
          {game.genres.length > 0 && <ul className="game-page-genres" aria-label="Genres">{game.genres.map(genre => <li key={genre}>{genre}</li>)}</ul>}
          {entry?.notes && <p className="tape game-page-note">{entry.notes}</p>}
          {(game.summary || fitGame?.summary) && <p className="game-page-summary">{game.summary || fitGame?.summary}</p>}
          <div className="game-page-actions">
            <button type="button" className="press-button" disabled={busy} onClick={event => panel.open(game, event.currentTarget)}>{entry ? 'Edit shelf entry' : 'Add or rate'}</button>
            {entry && <button type="button" className="text-button" disabled={busy} onClick={() => void change(game, null)}>Remove from shelf</button>}
          </div>
        </div>
        <FitEvidence rated={entry?.userRating != null} fit={fit.data} isPending={fit.isPending} isError={fit.isError} retry={() => void fit.refetch()} />
      </section>
      <section className="game-page-similar" aria-labelledby="similar-heading" aria-busy={waitingForFit || undefined}>
        <header className="game-page-similar-header">
          <h2 id="similar-heading">Similar games</h2>
          <p>From IGDB’s similar games and shared metadata.</p>
        </header>
        <LayoutGroup>
          <AnimatePresence mode="popLayout" initial={false}>
            {waitingForFit && <m.div key="waiting" {...arrive}><SimilarSkeleton /></m.div>}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {saved.length > 0 && <SimilarCoverLane key={`saved-${id}`} kind="saved" title="On your shelf" entries={saved} recent={recentRelated} />}
            {newGames.length > 0 && (
              <SimilarLane key={`new-${id}`} kind="new" title="New to you" count={newGames.length}>
                <ul className="game-page-picks">
                  <AnimatePresence mode="popLayout" initial={false}>
                    {newGames.map(candidate => (
                      <m.li key={candidate.igdbId} className="game-page-pick" layout="position" {...coverMotion}>
                        <SimilarPickBody game={candidate} relationship={connection(fitGame ?? game, candidate, similarIds)} onAct={remember} />
                      </m.li>
                    ))}
                  </AnimatePresence>
                </ul>
              </SimilarLane>
            )}
            {rejected.length > 0 && <SimilarCoverLane key={`rejected-${id}`} kind="rejected" title="You said no" entries={rejected} recent={recentRelated} />}
          </AnimatePresence>
          {fit.isError && !fit.data && <p className="game-page-similar-state"><button className="text-button" type="button" onClick={() => void fit.refetch()}>Try loading similar games again</button></p>}
          {fit.data && !newGames.length && <m.p {...glide} className="game-page-similar-state">{!fit.data.similar.length && fit.data.message ? fit.data.message : 'No new related games to show.'}</m.p>}
          {fit.data?.message && fit.data.reasons.length > 0 && newGames.length > 0 && <m.p {...glide} className="game-page-similar-state">{fit.data.message}</m.p>}
        </LayoutGroup>
      </section>
    </main>
  );
}
