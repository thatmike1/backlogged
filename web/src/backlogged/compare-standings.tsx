// "Where they stand": the calibrated order, folded into a strip at the deck's right edge (below it on
// a phone). opening it is the act of showing the scores, so it stays closed while he votes unless he
// asks; standings load when it opens, warm on hover, and keep the last list on screen while a vote
// refreshes them. rows that change rank slide to their new place.
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { m } from 'motion/react';
import { useCallback, useRef } from 'react';
import { useLibrary } from './library';
import { spring } from './motion';
import { keys, standingsQuery, type Standings } from './queries';
import { Skeleton } from './skeleton';

/** the words for the offer, the same in the toast, the strip and the everything app's compare tools */
export const promoteLabel = 'Promote to 10';

/**
 * rates a game 10, the one way Compare's offer is taken. Compare itself never changes a rating; this is an ordinary
 * library save, with its own toast and Undo. the latest library is read through a ref, so a toast that outlives the
 * page still saves
 */
export function usePromote() {
  const client = useQueryClient();
  const library = useLibrary();
  const latest = useRef(library);
  latest.current = library;
  return useCallback(async (igdbId: number) => {
    const entry = latest.current.byId.get(igdbId);
    if (!entry) return false;
    const saved = await latest.current.change(entry.game, { userRating: 10 });
    if (saved) void client.invalidateQueries({ queryKey: keys.standings });
    return saved;
  }, [client]);
}

const inert = (on: boolean) => (on ? { inert: '' } : {}) as object;

function Rows({ standings }: { standings: Standings }) {
  const promote = usePromote();
  const voted = standings.games.some(game => game.votes > 0);
  return (
    <ol className="compare-standings">
      {!voted && <li className="compare-empty">No votes yet, so every game sits at its own rating.</li>}
      {standings.games.map(game => {
        const delta = Math.round((game.calibrated - game.userRating) * 10) / 10;
        return (
          <m.li key={game.igdbId} layout="position" transition={spring} className={game.votes ? undefined : 'compare-unvoted'}>
            <span className="compare-rank">{game.rank}</span>
            {game.coverUrl ? <img src={game.coverUrl} alt="" loading="lazy" decoding="async" /> : <span aria-hidden="true" />}
            <span className="compare-standing-name">{game.name}</span>
            <span className="compare-scores">
              <s aria-label={`rated ${game.userRating}`}>{game.userRating}</s>
              <b aria-label={`calibrated ${game.calibrated.toFixed(1)}`}>{game.calibrated.toFixed(1)}</b>
              <i className={delta > 0 ? 'compare-up' : delta < 0 ? 'compare-down' : undefined}>
                {game.votes > 0 && delta !== 0 ? `${delta > 0 ? '+' : ''}${delta.toFixed(1)}` : ''}
              </i>
            </span>
            {game.promotable && game.userRating < 10 && (
              <span className="compare-promote">
                Keeps winning. <button type="button" className="text-button" onClick={() => void promote(game.igdbId)}>{promoteLabel}</button>
              </span>
            )}
          </m.li>
        );
      })}
    </ol>
  );
}

function Loading() {
  return (
    <ol className="compare-standings" aria-hidden="true">
      {Array.from({ length: 12 }, (_, index) => (
        <li key={index}>
          <Skeleton width="1.4em" height="0.9em" style={{ justifySelf: 'end' }} />
          <Skeleton width={26} aspectRatio="3 / 4" radius={3} />
          <Skeleton width={`${50 + ((index * 37) % 40)}%`} height="0.9em" />
          <Skeleton width="5.6em" height="1.3em" radius={999} />
        </li>
      ))}
    </ol>
  );
}

export function StandingsStrip({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const client = useQueryClient();
  const standings = useQuery({ ...standingsQuery(), enabled: open, placeholderData: keepPreviousData });
  const warm = () => void client.prefetchQuery(standingsQuery());
  const label = open ? 'Hide where they stand' : 'Show where they stand';
  return (
    <aside className="compare-strip" data-open={open || undefined} aria-labelledby="compare-standings-title">
      <button type="button" className="compare-strip-tab" aria-expanded={open} aria-controls="compare-standings-body"
        aria-label={label} title={label} onClick={onToggle} onPointerEnter={warm} onFocus={warm}>
        <span className="compare-strip-arrow" aria-hidden="true">‹</span>
        <span className="compare-strip-name" id="compare-standings-title">Where they stand</span>
        <span className="compare-strip-hint">Scores stay hidden while you vote</span>
      </button>
      <div className="compare-strip-body" id="compare-standings-body" {...inert(!open)}>
        <div className="compare-strip-inner">
          <p className="compare-strip-intro">Each game shows your own rating struck through, then where your votes put it on the same scale.</p>
          {standings.data ? <Rows standings={standings.data} /> : standings.isError
            ? <p className="compare-empty">Couldn’t load the standings. <button type="button" className="text-button" onClick={() => void standings.refetch()}>Try again</button></p>
            : <Loading />}
        </div>
      </div>
    </aside>
  );
}
