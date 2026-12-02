import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import type { TastePick, TasteReason } from '../../../taste/index.mjs';
import { action, errorMessage, releaseYear, statusLabel, type Entry, type Game, type LibraryFields } from './api';
import { CoverArt } from './cover';
import './game-page.css';

interface GamePageProps {
  entries: Entry[];
  pending: ReadonlySet<number>;
  onRate: (game: Game, anchor: HTMLElement, forcedStatus?: 'played') => void;
  onChange: (game: Game, fields: Partial<LibraryFields> | null) => Promise<boolean>;
}

interface DetailedGame extends Game {
  developers?: string[];
  franchises?: string[];
}

type FitReason = Omit<TasteReason, 'kind'> & { kind: TasteReason['kind'] | 'similarGames' };

interface Fit {
  game: DetailedGame | null;
  reasons: FitReason[];
  cautions: FitReason[];
  confidence: TastePick<Game>['confidence'];
  similar: DetailedGame[];
  relatedLibraryIds: number[];
  message: string | null;
}

const reasonLabels: Record<TasteReason['kind'], string> = {
  genres: 'Genre',
  themes: 'Theme',
  keywords: 'Keyword',
  playerPerspectives: 'Perspective',
  gameModes: 'Mode',
  companies: 'Company',
  franchises: 'Franchise',
};

function ratingTier(rating: number | null | undefined) {
  if (rating == null) return { key: 'unrated', label: 'No rating yet' };
  if (rating >= 10) return { key: 'ten', label: 'The canon' };
  if (rating >= 9) return { key: 'nine', label: 'Would replay' };
  if (rating >= 8) return { key: 'eight', label: 'Glad I played' };
  if (rating >= 7) return { key: 'seven', label: 'Solid' };
  return { key: 'six', label: 'Below seven' };
}

function gamePath(id: number) {
  return `/game/${id}`;
}

function wasRejected(entry: Entry) {
  return entry.status === 'skipped' || entry.status === 'dropped';
}

function FitEvidence({ fit, isPending, isError, retry, entries, rated }: {
  fit: Fit | undefined;
  isPending: boolean;
  isError: boolean;
  retry: () => void;
  entries: Map<number, Entry>;
  rated: boolean;
}) {
  if (rated && !fit?.reasons.length) return null;
  const reasons = fit?.reasons.map(reason => ({ reason, caution: false })) ?? [];
  const cautions = rated ? [] : (fit?.cautions ?? []).slice(0, 1).map(reason => ({ reason, caution: true }));
  const evidence = [...reasons, ...cautions];
  const heading = rated ? 'Related favorites' : reasons.length === 0 && cautions.length > 0 ? 'Where it differs' : 'Why it fits';
  return (
    <section className="game-page-fit" aria-labelledby="fit-heading">
      <h2 id="fit-heading">{heading}</h2>
      {!fit && isPending && <p role="status">Looking for connections to your shelf…</p>}
      {isError && <p role="status">Couldn’t load the fit. <button className="text-button" type="button" onClick={retry}>Try again</button></p>}
      {fit && (evidence.length ? (
        <>
          {!rated && fit.confidence === 'low' && <p>Limited evidence from your shelf.</p>}
          <ul>
            {evidence.map(({ reason: { kind, feature, source }, caution }) => {
              const coverUrl = entries.get(source.id)?.game.coverUrl;
              return (
                <li key={JSON.stringify([kind, feature, source.id])}>
                  {caution && <strong>Possible mismatch. </strong>}
                  {kind === 'similarGames' ? 'IGDB lists this as similar to' : `${reasonLabels[kind]} · ${feature}, shared with`}{' '}
                  <Link to={gamePath(source.id)} className="game-page-source">
                    {coverUrl && <img src={coverUrl} alt="" loading="lazy" decoding="async" />}
                    <span>{source.name}</span>
                    <strong><span className="sr-only">Your rating </span>{source.rating}<span className="sr-only"> out of 10</span></strong>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ) : <p>{fit.game ? 'There’s too little evidence from your shelf for a specific reason.' : 'Game metadata is unavailable for a fit check.'}</p>)}
    </section>
  );
}

function SimilarLane({ kind, title, count, actions, children }: {
  kind: 'saved' | 'new' | 'rejected';
  title: string;
  count: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const marker = { saved: '✓', new: '+', rejected: '×' };
  const id = `similar-${kind}`;
  return (
    <section className={`game-page-lane game-page-lane-${kind}`} aria-labelledby={id}>
      <header className="game-page-lane-label">
        <span aria-hidden="true">{marker[kind]}</span>
        <h3 id={id}>{title}</h3>
        <small>{count} {count === 1 ? 'game' : 'games'}</small>
        {actions}
      </header>
      {children}
    </section>
  );
}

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
      <ul className={`game-page-covers${expanded ? ' game-page-covers-expanded' : ''}`} id={listId} ref={list}>
        {visible.map(({ game, status, userRating }) => (
          <li key={game.igdbId}>
            <Link className="game-page-cover-link" to={gamePath(game.igdbId)}>
              <span className="cover-frame">
                <CoverArt game={game} />
                {status === 'skipped' || status === 'dropped' ? (
                  <span className="cover-note">{status === 'skipped' ? 'Never' : 'Dropped'}</span>
                ) : userRating != null && <span className="cover-rating"><span className="sr-only">Rated </span>{userRating}<span className="sr-only"> out of 10</span></span>}
              </span>
              <span className="cover-title">{game.name}</span>
            </Link>
          </li>
        ))}
      </ul>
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

function SimilarPick({ game, relationship, pending, onRate, onChange }: {
  game: Game;
  relationship: string;
  pending: boolean;
  onRate: GamePageProps['onRate'];
  onChange: GamePageProps['onChange'];
}) {
  const year = releaseYear(game.releaseDate);
  return (
    <li className="game-page-pick">
      <div>
        <h4>
          <Link to={gamePath(game.igdbId)}>
            <span className="game-page-pick-cover"><CoverArt game={game} /></span>
            {game.name}
          </Link>{' '}
          {year && <small>{year}</small>}
        </h4>
        {relationship && <p>{relationship}</p>}
        <div className="game-page-actions" role="group" aria-label={`Actions for ${game.name}`}>
          <button type="button" className="press-button game-page-want" disabled={pending} onClick={() => void onChange(game, { status: 'wishlist' })}>Want it</button>
          <button type="button" className="press-button" disabled={pending} onClick={() => void onChange(game, { status: 'skipped' })}>Not for me</button>
          <button type="button" className="text-button" disabled={pending} onClick={event => onRate(game, event.currentTarget, 'played')}>Played it</button>
        </div>
      </div>
    </li>
  );
}

export function GamePage({ entries, pending, onRate, onChange }: GamePageProps) {
  const { igdbId } = useParams();
  const id = Number(igdbId);
  const [recentRelated, setRecentRelated] = useState<number[]>([]);
  const valid = /^\d+$/.test(igdbId ?? '') && Number.isSafeInteger(id) && id > 0;
  const detail = useQuery({
    queryKey: ['detail', id],
    queryFn: ({ signal }) => action<{ game: DetailedGame }>('game.detail', { igdbId: id }, signal),
    enabled: valid,
    retry: false,
  });
  const fit = useQuery({
    queryKey: ['fit', id],
    queryFn: ({ signal }) => action<Fit>('discovery.fit', { igdbId: id }, signal),
    enabled: valid,
    retry: false,
  });

  useEffect(() => {
    window.scrollTo(0, 0);
    setRecentRelated([]);
  }, [id]);

  const library = new Map(entries.map(entry => [entry.game.igdbId, entry]));
  const entry = library.get(id);
  const fitGame = fit.data?.game;
  const game = detail.data?.game ?? fitGame ?? entry?.game;
  if (!valid || !game) {
    const loading = valid && (detail.isPending || fit.isPending);
    return (
      <main id="main-content" className="empty-content">
        <Link to="/shelf" className="text-button">Back to the shelf</Link>
        {loading ? <p role="status">Loading game…</p> : (
          <>
            <h1>{valid ? 'Couldn’t load the game' : 'Game not found'}</h1>
            {valid && <p role="alert">{detail.isError ? errorMessage(detail.error) : fit.data?.message ?? errorMessage(fit.error)}</p>}
            {valid && <button className="press-button" type="button" onClick={() => { void detail.refetch(); void fit.refetch(); }}>Try again</button>}
          </>
        )}
      </main>
    );
  }

  const tier = ratingTier(entry?.userRating);
  const year = releaseYear(game.releaseDate);
  const developers = detail.data?.game.developers?.length ? detail.data.game.developers : fitGame?.developers;
  const similarIds = new Set([...game.similarGames, ...(fitGame?.similarGames ?? [])]);
  similarIds.delete(id);
  const closeToTarget = new Set([...recentRelated, ...similarIds, ...(fit.data?.relatedLibraryIds ?? []), ...(fit.data?.similar.map(game => game.igdbId) ?? [])]);
  closeToTarget.delete(id);
  const known = [...closeToTarget].flatMap(similarId => {
    const match = library.get(similarId);
    return match ? [match] : [];
  });
  const saved = known.filter(item => !wasRejected(item));
  const rejected = known.filter(wasRejected);
  const newGames = fit.data?.similar.filter(candidate => candidate.igdbId !== id && !library.has(candidate.igdbId)) ?? [];
  const hasRelatedGames = saved.length + rejected.length + newGames.length > 0;
  const busy = pending.has(id);
  const remember = (game: Game) => setRecentRelated(previous => [game.igdbId, ...previous.filter(igdbId => igdbId !== game.igdbId)].slice(0, 12));
  const changeRelated: GamePageProps['onChange'] = (game, fields) => {
    remember(game);
    return onChange(game, fields);
  };
  const rateRelated: GamePageProps['onRate'] = (game, anchor, status) => {
    remember(game);
    onRate(game, anchor, status);
  };

  return (
    <main id="main-content" className="game-page-main">
      <section className={`game-page-hero lane-${tier.key}`} aria-labelledby="game-page-title">
        <div className="game-page-rating">
          {entry?.userRating != null && (
            <span className={`game-page-number${Number.isInteger(entry.userRating) ? '' : ' game-page-number-decimal'}`}>
              <span className="sr-only">Your rating </span>{entry.userRating}<span className="sr-only"> out of 10</span>
            </span>
          )}
          <strong>{tier.label}</strong>
          <p>{entry ? statusLabel[entry.status] : 'Off the shelf'}</p>
          {entry?.hoursPlayed != null && <p>{entry.hoursPlayed} {entry.hoursPlayed === 1 ? 'hour' : 'hours'} played</p>}
        </div>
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
            <button type="button" className="press-button" disabled={busy} onClick={event => onRate(game, event.currentTarget)}>{entry ? 'Edit shelf entry' : 'Add or rate'}</button>
            {entry && <button type="button" className="text-button" disabled={busy} onClick={() => void onChange(game, null)}>Remove from shelf</button>}
          </div>
        </div>
        <FitEvidence rated={entry?.userRating != null} fit={fit.data} isPending={fit.isPending} isError={fit.isError} retry={() => void fit.refetch()} entries={library} />
      </section>
      <section aria-labelledby="similar-heading">
        <header className="game-page-similar-header">
          <h2 id="similar-heading">Similar games</h2>
          {hasRelatedGames && <p>From IGDB’s similar games and shared metadata.</p>}
        </header>
        {saved.length > 0 && <SimilarCoverLane key={id} kind="saved" title="On your shelf" entries={saved} recent={recentRelated} />}
        {newGames.length > 0 && (
          <SimilarLane kind="new" title="New to you" count={newGames.length}>
            <ul className="game-page-picks">
              {newGames.map(candidate => <SimilarPick key={candidate.igdbId} game={candidate} relationship={connection(fitGame ?? game, candidate, similarIds)} pending={pending.has(candidate.igdbId)} onRate={rateRelated} onChange={changeRelated} />)}
            </ul>
          </SimilarLane>
        )}
        {rejected.length > 0 && <SimilarCoverLane key={-id} kind="rejected" title="You said no" entries={rejected} recent={recentRelated} />}
        {fit.isPending && <p className="game-page-similar-state" role="status">Looking for more related games…</p>}
        {fit.isError && <p className="game-page-similar-state" role="status">Couldn’t load more related games. <button className="text-button" type="button" onClick={() => void fit.refetch()}>Try again</button></p>}
        {fit.data && !newGames.length && <p className="game-page-similar-state">{!fit.data.similar.length && fit.data.message ? fit.data.message : 'No new related games to show.'}</p>}
        {fit.data?.message && fit.data.reasons.length > 0 && newGames.length > 0 && <p className="game-page-similar-state">{fit.data.message}</p>}
      </section>
    </main>
  );
}
