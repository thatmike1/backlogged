import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { action, errorMessage, releaseYear, type Entry, type Game, type LibraryFields } from './api';
import { CoverArt } from './cover';
import './discover.css';

interface Reason {
  kind: string;
  feature: string;
  source: { id: number; name: string; rating: number };
}

interface Pick {
  id: number;
  game: Game;
  reasons: Reason[];
  cautions?: Reason[];
  confidence: 'low' | 'moderate';
  tasteScore: number;
  reasonMessage: string | null;
}

interface Picks {
  ranked: Pick[];
  wildcard: Pick | null;
  message: string | null;
}

interface DiscoverProps {
  entries: Entry[];
  pending: ReadonlySet<number>;
  onChange: (game: Game, fields: Partial<LibraryFields>) => Promise<boolean>;
  onRate: (game: Game, anchor: HTMLElement, forcedStatus?: 'played') => void;
}

function Reference({ reason, library }: { reason: Reason; library: ReadonlyMap<number, Entry> }) {
  const { id, name, rating } = reason.source;
  const cover = library.get(id)?.game.coverUrl;
  return <Link to={`/game/${id}`} className="reason-reference" aria-label={`${name}, your rating ${rating} out of 10`}>
    {cover && <img src={cover} alt="" loading="lazy" />}
    <span>{name}</span> <strong>{rating}</strong>
  </Link>;
}

function PickCard({ pick, library, pending, onChange, onRate, featured = false }: Omit<DiscoverProps, 'entries' | 'pending'> & {
  pick: Pick;
  library: ReadonlyMap<number, Entry>;
  pending: boolean;
  featured?: boolean;
}) {
  const { game, reasons, reasonMessage, tasteScore } = pick;
  const caution = pick.cautions?.[0];
  const phrase = (reason: Reason) => {
    switch (reason.kind) {
      case 'similarGames': return 'IGDB lists it alongside';
      case 'franchises': return `From the ${reason.feature} franchise, like`;
      case 'companies': return `Developed by ${reason.feature}, who also made`;
      case 'genres': return `Shares the ${reason.feature} genre with`;
      case 'themes': return `Shares the ${reason.feature} theme with`;
      case 'gameModes': return `${reason.feature} play, like`;
      case 'playerPerspectives': return `Shares the ${reason.feature} perspective with`;
      default: return `Tagged “${reason.feature}” in IGDB, like`;
    }
  };
  const year = releaseYear(game.releaseDate);
  return <article className={`discovery-pick${featured ? ' discovery-pick-featured' : ''}`} aria-label={game.name}>
    <Link className="discovery-cover" to={`/game/${game.igdbId}`} aria-label={`Details for ${game.name}`}><CoverArt game={game} /></Link>
    <div className="discovery-pick-body">
      <h3><Link to={`/game/${game.igdbId}`}>{game.name}</Link>{year && <span className="metadata">{year}</span>}</h3>
      {game.genres.length > 0 && <p className="metadata">{game.genres.slice(0, 3).join(' · ')}</p>}
      <div className="pick-reasons">
        {reasonMessage && <p className="pick-fit-note">{reasonMessage}</p>}
        {!reasonMessage && pick.confidence === 'low' && <p className="pick-fit-note">Loose match</p>}
        {tasteScore < 0 && caution ? <p>{phrase(caution)}{' '}<Reference reason={caution} library={library} /></p> : reasons.length > 0 && (
          <ul>{reasons.slice(0, 2).map(reason => <li key={`${reason.source.id}-${reason.kind}-${reason.feature}`}>
            {phrase(reason)}{' '}<Reference reason={reason} library={library} />
          </li>)}</ul>
        )}
      </div>
      <div className="pick-choices">
        <button className="press-button primary-button" type="button" disabled={pending} onClick={() => void onChange(game, { status: 'wishlist' })}>Want it</button>
        <button className="press-button" type="button" disabled={pending} onClick={() => void onChange(game, { status: 'skipped' })}>Not for me</button>
        <button className="text-button played-it" type="button" disabled={pending} onClick={event => onRate(game, event.currentTarget, 'played')}>Played it</button>
      </div>
    </div>
  </article>;
}

export function Discover({ entries, pending, onChange, onRate }: DiscoverProps) {
  const [wildcardsSeen, setWildcardsSeen] = useState<number[]>([]);
  const [showSmallPicks, setShowSmallPicks] = useState(false);
  const library = new Map(entries.map(entry => [entry.game.igdbId, entry]));
  const waiting = entries.filter(entry => entry.status === 'backlog' || entry.status === 'wishlist');
  const recommendations = useQuery({
    queryKey: ['recommendations', wildcardsSeen],
    queryFn: ({ signal }) => action<Picks>('discovery.get', { limit: 6, excludeIds: wildcardsSeen }, signal),
    staleTime: 30_000,
    retry: false,
  });
  const picks = recommendations.data?.ranked.filter(pick => !library.has(pick.id)) ?? [];
  const wildcard = recommendations.data?.wildcard;
  const leading = picks.slice(0, 4);
  const more = picks.slice(4);
  const fromTens = leading.length > 0 && leading.every(pick => pick.tasteScore > 0
    && pick.reasons[0]?.source.rating === 10);
  const showWildcard = wildcard && !library.has(wildcard.id);
  const knownElsewhere = !recommendations.isError && !recommendations.isPending && !picks.length && !showWildcard;
  const retry = () => void recommendations.refetch();
  const card = (pick: Pick, featured?: boolean) => <PickCard key={pick.id} pick={pick} library={library} pending={pending.has(pick.id)} onRate={onRate} onChange={onChange} featured={featured} />;

  return <main className="discover" id="main-content">
    <header className="discovery-header">
      <h1>Discover</h1>
      {!!waiting.length && <Link className="waiting-link" to="/shelf?status=waiting">
        <span className="waiting-sample" aria-hidden="true">{waiting.slice(0, 3).map(({ game }) => <CoverArt key={game.igdbId} game={game} />)}</span>
        <span><strong>{waiting.length}</strong> waiting on your shelf</span>
      </Link>}
    </header>
    {recommendations.isPending && <section className="discovery-state" role="status">Finding games from your ratings…</section>}
    {recommendations.isError && <section className="discovery-state">
      <p role="alert">{errorMessage(recommendations.error)}</p>
      <button className="press-button" type="button" onClick={retry}>Try again</button>
    </section>}
    {knownElsewhere && <section className="discovery-state">
      <p>{recommendations.data?.message ?? 'No new games in this round.'}</p>
      <button className="press-button" type="button" onClick={retry}>Refresh picks</button>
      {!!wildcardsSeen.length && <button className="text-button" type="button" onClick={() => setWildcardsSeen([])}>Show passed wildcards again</button>}
    </section>}
    {leading.length > 0 && <section className={`discovery-lane ${fromTens ? 'discovery-canon' : 'discovery-matches'}`} aria-labelledby="discover-leading">
      <div className="discovery-lane-label">
        {fromTens && <span className="tier-number" aria-hidden="true">10</span>}
        <h2 id="discover-leading">{fromTens ? 'From your 10s' : 'For your shelf'}</h2>
      </div>
      <div className={`discovery-grid discovery-leading${showSmallPicks ? ' discovery-leading-expanded' : ''}`} id="discover-leading-picks">
        {leading.map((pick, index) => card(pick, index === 0))}
        {leading.length > 2 && <button className="text-button discovery-leading-toggle" type="button" aria-expanded={showSmallPicks} aria-controls="discover-leading-picks" onClick={() => setShowSmallPicks(value => !value)}>
          {showSmallPicks ? 'Show fewer picks' : `Show ${leading.length - 2} more picks`}
        </button>}
      </div>
    </section>}
    {showWildcard && <section className="discovery-lane discovery-wildcard" aria-labelledby="discover-wildcard">
      <div className="discovery-lane-label"><span className="tier-number" aria-hidden="true">?</span><h2 id="discover-wildcard">Wildcard</h2></div>
      <div className="discovery-grid">
        {card(wildcard, true)}
        <div className="wildcard-deal"><p>A pick from outside the main lineup.</p><button className="press-button" type="button" disabled={recommendations.isFetching} onClick={() => setWildcardsSeen(previous => [...previous.slice(-499), wildcard.id])}>Deal another wildcard</button></div>
      </div>
    </section>}
    {more.length > 0 && <section className="discovery-lane discovery-matches" aria-labelledby="discover-more">
      <div className="discovery-lane-label"><h2 id="discover-more">More picks</h2></div>
      <div className="discovery-grid">{more.map(pick => card(pick))}</div>
    </section>}
    {(picks.length > 0 || showWildcard) && <footer className="discovery-footer">
      {recommendations.data?.message && <p>{recommendations.data.message}</p>}
      <button className="text-button" type="button" disabled={recommendations.isFetching} onClick={retry}>{recommendations.isFetching ? 'Refreshing…' : 'Refresh picks'}</button>
    </footer>}
  </main>;
}
