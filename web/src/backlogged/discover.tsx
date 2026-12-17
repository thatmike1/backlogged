import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, LayoutGroup, m } from 'motion/react';
import { action, CANON_RATING, errorMessage, releaseYear, tierFor } from './api';
import { CoverArt } from './cover';
import { GameLink } from './game-link';
import { useLibrary } from './library';
import { duration, ease, spring } from './motion';
import { PickActions, ReasonSentence } from './picks';
import { discoverSettingsQuery, picksQuery, wildcardQuery, type DiscoverSettings, type Pick } from './queries';
import { Skeleton } from './skeleton';
import { notify } from './toast';
import { useTitle } from './use-title';
import './discover.css';

/** how many picks Discover keeps on screen; the rest of the round waits to fill a gap */
const shown = 6;
const leadingCount = 4;
const canonTier = tierFor(CANON_RATING);

/**
 * the order he has seen this visit, kept outside the page so Back from a game lands on the same cards.
 * a refetch only fills gaps at the end; it never moves a card that is already on screen.
 */
const visit = { order: [] as number[], picks: new Map<number, Pick>(), passed: [] as number[] };

function forgetVisit() {
  visit.order = [];
  visit.picks.clear();
}

function useStablePicks(ranked: Pick[] | undefined, gone: (id: number) => boolean, skip: ReadonlySet<number>, round: number) {
  return useMemo(() => {
    void round;
    if (ranked) {
      // fresher words for a card already on screen, same place
      for (const pick of ranked) if (visit.picks.has(pick.id)) visit.picks.set(pick.id, pick);
      let room = shown - visit.order.filter(id => !gone(id)).length;
      for (const pick of ranked) {
        if (room <= 0) break;
        if (visit.picks.has(pick.id) || gone(pick.id) || skip.has(pick.id)) continue;
        visit.order.push(pick.id);
        visit.picks.set(pick.id, pick);
        room -= 1;
      }
    }
    // a pick he answered leaves; undo brings it back to the same place
    return visit.order.filter(id => !gone(id)).map(id => visit.picks.get(id)!);
  }, [ranked, gone, skip, round]);
}

const passOn = (passed: readonly number[], id: number) => [...passed.slice(-499), id];

const cardMotion = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: { duration: duration.panel, ease: ease.out } },
  exit: { opacity: 0, scale: 0.96, transition: { duration: duration.enter, ease: ease.out } },
  transition: { layout: spring },
};
const glide = { layout: 'position' as const, transition: { layout: spring } };

function PickBody({ pick, top = false }: { pick: Pick; top?: boolean }) {
  const { game, reasons, reasonMessage, tasteScore } = pick;
  const caution = pick.cautions?.[0];
  const year = releaseYear(game.releaseDate);
  return <>
    <GameLink className="discovery-cover" gameId={game.igdbId} aria-label={`Details for ${game.name}`} draggable={false}><CoverArt game={game} /></GameLink>
    <div className="discovery-pick-body">
      {top && <p className="pick-tag" title="Your ratings point here most strongly">Top match</p>}
      <h3><GameLink gameId={game.igdbId}>{game.name}</GameLink>{year && <span className="metadata">{year}</span>}</h3>
      {game.genres.length > 0 && <p className="metadata">{game.genres.slice(0, 3).join(' · ')}</p>}
      <div className="pick-reasons">
        {reasonMessage && <p className="pick-fit-note">{reasonMessage}</p>}
        {!reasonMessage && pick.confidence === 'low' && <p className="pick-fit-note">Loose match</p>}
        {tasteScore < 0 && caution ? <p><ReasonSentence reason={caution} /></p> : reasons.length > 0 && (
          <ul>{reasons.slice(0, 2).map(reason => <li key={`${reason.source.id}-${reason.kind}-${reason.feature}`}>
            <ReasonSentence reason={reason} />
          </li>)}</ul>
        )}
      </div>
      <PickActions game={game} className="pick-choices" />
    </div>
  </>;
}

/** a pick that hasn't arrived, the same shape as one that has */
function PickSkeleton({ className = '' }: { className?: string }) {
  return <div className={`discovery-pick discovery-pick-skeleton ${className}`} aria-hidden="true">
    <span className="discovery-cover"><Skeleton aspectRatio="3 / 4" radius={7} /></span>
    <div className="discovery-pick-body">
      <Skeleton className="skeleton-title" width="72%" height="1.15em" />
      <Skeleton className="skeleton-meta" width="42%" height=".8em" />
      {/* a reason is a sentence and a game chip, and the row of choices ends in a link: both wrap on a narrow screen as the real ones do */}
      <span className="skeleton-reasons">
        {[0, 1].map(index => <span className="skeleton-reason" key={index}><Skeleton width="15.5em" height=".9em" /><Skeleton width="9.5em" height="1.3em" radius={6} /></span>)}
      </span>
      <span className="skeleton-actions">
        <Skeleton width="8.4rem" height={34} radius={8} /><Skeleton width="6.3rem" height={34} radius={8} /><Skeleton className="skeleton-played" width="4.2rem" height=".9em" />
      </span>
    </div>
  </div>;
}

function WaitingLink() {
  const { entries } = useLibrary();
  const waiting = entries.filter(entry => entry.status === 'backlog' || entry.status === 'wishlist');
  if (!waiting.length) return null;
  return <Link className="waiting-link" to="/shelf?status=waiting">
    <span className="waiting-sample" aria-hidden="true">{waiting.slice(0, 3).map(({ game }) => <CoverArt key={game.igdbId} game={game} />)}</span>
    <span className="waiting-text"><strong>{waiting.length}</strong> waiting on your shelf</span>
  </Link>;
}

const earliestYear = 1970;
const thisYear = new Date().getFullYear();

/**
 * the release year Discover starts from, saved for the library. a new year deals a fresh round, the way Refresh
 * picks does, and the toast's Undo puts the old year and its round back
 */
function DiscoverYear({ reload }: { reload: () => Promise<void> }) {
  const client = useQueryClient();
  const settings = useQuery(discoverSettingsQuery());
  const saved = settings.data?.fromYear;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = draft ?? (saved === undefined ? '' : String(saved));
  const year = Number(value);
  const valid = Number.isInteger(year) && year >= earliestYear && year <= thisYear;

  async function save(fromYear: number) {
    setSaving(true);
    try {
      const next = await action<DiscoverSettings>('discovery.configure', { fromYear });
      client.setQueryData(discoverSettingsQuery().queryKey, next);
      setDraft(null);
      await reload();
      return true;
    } finally {
      setSaving(false);
    }
  }

  async function choose() {
    if (saved === undefined || !valid || saving) return;
    if (year === saved) return setDraft(null);
    const before = saved;
    try {
      await save(year);
    } catch (error) {
      notify.error(`Couldn’t change the year Discover starts from. ${errorMessage(error)}`);
      return;
    }
    notify.saved(`Discover now suggests PC games released from ${year} on.`, async () => {
      try {
        await save(before);
        return `Undone: Discover is back to games from ${before} on.`;
      } catch (error) {
        notify.error(`Couldn’t put the year back to ${before}. ${errorMessage(error)}`);
        return false;
      }
    });
  }

  return <form className="field-form discovery-year" aria-busy={saving || undefined} onSubmit={event => {
    event.preventDefault();
    void choose();
  }}>
    <label>PC games released from
      {saved === undefined ? <Skeleton className="discovery-year-skeleton" width="7rem" height={36} radius={6} />
        : <input type="number" inputMode="numeric" min={earliestYear} max={thisYear} required value={value} disabled={saving}
          onChange={event => setDraft(event.target.value)} />}
    </label>
    <button type="submit" className="press-button" disabled={saved === undefined || saving || !valid || year === saved}>Update picks</button>
  </form>;
}

export function Discover() {
  useTitle('Discover');
  const client = useQueryClient();
  const { byId: library } = useLibrary();
  const [passed, setPassed] = useState<number[]>(() => visit.passed);
  const [showSmallPicks, setShowSmallPicks] = useState(false);
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    visit.passed = passed;
  }, [passed]);

  const recommendations = useQuery(picksQuery());
  const wild = useQuery({ ...wildcardQuery(passed), placeholderData: keepPreviousData });
  const wildcard = wild.data ?? null;
  const dealing = wild.isPlaceholderData;

  const gone = useCallback((id: number) => library.has(id), [library]);
  // a wildcard, shown or passed, never turns up again among the picks
  const notPicks = useMemo(() => new Set(wildcard ? [...passed, wildcard.id] : passed), [passed, wildcard]);
  const picks = useStablePicks(recommendations.data?.ranked, gone, notPicks, round);
  const leading = picks.slice(0, leadingCount);
  const more = picks.slice(leadingCount);

  // the wildcard he answered (or one that turned up among the picks) makes way for the next
  const wildcardSpent = !!wildcard && (library.has(wildcard.id) || picks.some(pick => pick.id === wildcard.id));
  useEffect(() => {
    if (wildcard && wildcardSpent && !dealing) setPassed(previous => passOn(previous, wildcard.id));
  }, [wildcard, wildcardSpent, dealing]);
  // the next wildcard is ready before he asks for it
  useEffect(() => {
    if (wildcard && !dealing) void client.prefetchQuery(wildcardQuery(passOn(passed, wildcard.id)));
  }, [client, wildcard, dealing, passed]);

  // an error is said once, as a toast; the page keeps a way to try again
  useEffect(() => {
    if (recommendations.isError) notify.error(`Couldn’t find picks. ${errorMessage(recommendations.error)}`);
  }, [recommendations.isError, recommendations.error]);

  const fromCanon = leading.length > 0 && leading.every(pick => pick.tasteScore > 0 && (pick.reasons[0]?.source.rating ?? 0) >= CANON_RATING);
  const loading = recommendations.isPending;
  const failed = recommendations.isError && !recommendations.data;
  const wildcardLoading = wild.isPending || (dealing && wildcardSpent);
  const showWildcard = loading || wildcardLoading || (!!wildcard && !wildcardSpent) || dealing;
  const empty = !loading && !failed && !picks.length && !showWildcard;

  const refresh = async () => {
    setRefreshing(true);
    await recommendations.refetch();
    forgetVisit();
    setRound(value => value + 1);
    setRefreshing(false);
  };

  // a new year changes the whole pool: every round and wildcard so far came from the old one
  const reload = async () => {
    void client.invalidateQueries({ queryKey: ['recommendations'], refetchType: 'none' });
    void client.invalidateQueries({ queryKey: ['wildcard'] });
    await refresh();
  };

  return <main className="discover" id="main-content">
    <header className="discovery-header">
      <h1>Discover</h1>
      <DiscoverYear reload={reload} />
      <WaitingLink />
    </header>
    {failed && <section className="discovery-state">
      <button className="press-button" type="button" onClick={() => void recommendations.refetch()}>Try finding picks again</button>
    </section>}
    {empty && <section className="discovery-state">
      <p>{recommendations.data?.message ?? 'No new games in this round.'}</p>
      <button className="press-button" type="button" onClick={() => void refresh()}>Refresh picks</button>
      {!!passed.length && <button className="text-button" type="button" onClick={() => setPassed([])}>Show passed wildcards again</button>}
    </section>}
    <LayoutGroup>
      {(loading || leading.length > 0) && <section className={`discovery-lane ${fromCanon ? 'discovery-canon' : 'discovery-matches'}`} aria-labelledby="discover-leading" aria-busy={loading || undefined}>
        <div className="discovery-lane-label">
          {fromCanon && <span className="tier-number" aria-hidden="true">{canonTier.score}</span>}
          {loading ? <Skeleton className="skeleton-lane-label" width="7.5rem" height="1.2em" />
            : <h2 id="discover-leading">{fromCanon ? 'From your canon' : 'For your shelf'}</h2>}
        </div>
        <div className={`discovery-grid discovery-leading${showSmallPicks ? ' discovery-leading-expanded' : ''}`} id="discover-leading-picks">
          {loading ? Array.from({ length: leadingCount }, (_, index) => <PickSkeleton key={index} className={index === 0 ? 'discovery-pick-featured' : ''} />) : (
            <AnimatePresence mode="popLayout" initial={false}>
              {leading.map((pick, index) => (
                <m.article key={pick.id} layoutId={`pick-${pick.id}`} layout="position" {...cardMotion}
                  className={`discovery-pick${index === 0 ? ' discovery-pick-featured' : ''}`} aria-label={pick.game.name}>
                  <PickBody pick={pick} top={index === 0} />
                </m.article>
              ))}
            </AnimatePresence>
          )}
          {(loading || leading.length > 2) && <button className="text-button discovery-leading-toggle" type="button" disabled={loading} aria-expanded={showSmallPicks} aria-controls="discover-leading-picks" onClick={() => setShowSmallPicks(value => !value)}>
            {showSmallPicks ? 'Show fewer picks' : `Show ${loading ? leadingCount - 2 : leading.length - 2} more picks`}
          </button>}
        </div>
      </section>}
      {showWildcard && <m.section {...glide} className="discovery-lane discovery-wildcard" aria-labelledby="discover-wildcard" aria-busy={wildcardLoading || dealing || undefined}>
        <div className="discovery-lane-label"><span className="tier-number" aria-hidden="true">?</span><h2 id="discover-wildcard">Wildcard</h2></div>
        <div className="discovery-grid">
          <div className="wildcard-slot">
            <AnimatePresence mode="popLayout" initial={false}>
              {wildcardLoading || !wildcard ? <m.div key="waiting" {...cardMotion}><PickSkeleton className="discovery-pick-wildcard" /></m.div> : (
                <m.article key={wildcard.id} {...cardMotion} className={`discovery-pick discovery-pick-wildcard${dealing ? ' discovery-pick-dealing' : ''}`} aria-label={wildcard.game.name}>
                  <PickBody pick={wildcard} />
                </m.article>
              )}
            </AnimatePresence>
          </div>
          <div className="wildcard-deal">
            <p>A pick from outside the main lineup.</p>
            <button className="press-button" type="button" disabled={!wildcard || dealing || wildcardLoading} onClick={() => wildcard && setPassed(previous => passOn(previous, wildcard.id))}>Deal another wildcard</button>
          </div>
        </div>
      </m.section>}
      {more.length > 0 && <m.section {...glide} className="discovery-lane discovery-matches" aria-labelledby="discover-more">
        <div className="discovery-lane-label"><h2 id="discover-more">More picks</h2></div>
        <div className="discovery-grid">
          <AnimatePresence mode="popLayout" initial={false}>
            {more.map(pick => (
              <m.article key={pick.id} layoutId={`pick-${pick.id}`} layout="position" {...cardMotion} className="discovery-pick" aria-label={pick.game.name}>
                <PickBody pick={pick} />
              </m.article>
            ))}
          </AnimatePresence>
        </div>
      </m.section>}
      {(picks.length > 0 || (!!wildcard && !loading)) && <m.footer {...glide} className="discovery-footer">
        {recommendations.data?.message && <p>{recommendations.data.message}</p>}
        <button className="text-button" type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Refreshing…' : 'Refresh picks'}</button>
      </m.footer>}
    </LayoutGroup>
  </main>;
}
