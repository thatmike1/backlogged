// Recall: two queues on one deck. "Discover" deals games not on the shelf yet, in batches;
// "Unrated" (unrated.tsx) walks shelf games without a score. Both draw through recall-deck.tsx.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { action, errorMessage, releaseYear, statusAction, statusLabel, tierFor, tiers, type Status } from './api';
import { useLibrary } from './library';
import { firstRecallRequest, recallBatchQuery, type BatchRequest, type RecallGame, type Selection } from './queries';
import { Deck, type DeckCard, type DeckState, type LogLine, type QuickAnswer } from './recall-deck';
import type { RatingChanges, RatingEntry } from './rating-panel';
import { notify } from './toast';
import { UnratedDeck } from './unrated';
import { useTitle } from './use-title';
import './shelf.css';
import './recall.css';

const currentYear = new Date().getUTCFullYear();
const maxExclusions = 500;
const choices = [
  { mode: 'recommended', label: 'Suggested to you' },
  { mode: 'favorites', label: 'Near favorites' },
  { mode: 'year', label: 'By year' },
  { mode: 'genre', label: 'By genre' },
] satisfies { mode: Selection['mode']; label: string }[];

const favoritesRequest: BatchRequest = { selection: { mode: 'favorites' }, excludeIds: [] };

// the deck survives a trip to another page: the same batch, the same passes, the same place
const session = {
  request: firstRecallRequest,
  mode: 'recommended' as Selection['mode'],
  passed: new Set<number>() as ReadonlySet<number>,
  /** answers in the order he gave them, for the log and the progress bar */
  order: [] as number[],
};
// every game dealt this page session stays out of the next batches
const seenGames = new Set<number>();

type Response = 'played' | 'accepted' | 'rejected' | 'maybe_later';
function responseFor(status: Status | undefined): Response {
  if (status === 'skipped') return 'rejected';
  if (status === 'wishlist' || status === 'backlog') return 'accepted';
  return 'played';
}

export function Recall() {
  useTitle('Recall');
  const [params] = useSearchParams();
  return params.get('queue') === 'unrated' ? <UnratedDeck /> : <DiscoverDeck />;
}

function DiscoverDeck() {
  const client = useQueryClient();
  const { entries, byId, pending, change } = useLibrary();
  const [request, setRequestState] = useState(session.request);
  const [mode, setModeState] = useState(session.mode);
  const [passed, setPassedState] = useState(session.passed);
  const [order, setOrderState] = useState(session.order);
  const [year, setYear] = useState('2015');
  const [genre, setGenre] = useState('');
  const saving = useRef(new Set<number>());

  const setRequest = (next: BatchRequest) => { session.request = next; setRequestState(next); };
  const setMode = (next: Selection['mode']) => { session.mode = next; setModeState(next); };
  const pass = (id: number) => {
    session.passed = new Set(session.passed).add(id);
    setPassedState(session.passed);
  };
  const answered = (id: number) => {
    session.order = [...session.order.filter(item => item !== id), id];
    setOrderState(session.order);
  };

  // a deck is a snapshot: it never refetches under him; a new batch keeps the current card until it is in
  const query = useQuery({
    ...recallBatchQuery(request),
    placeholderData: keepPreviousData,
    refetchOnMount: false,
    refetchOnReconnect: false,
  });
  const batch = query.data;
  const switching = query.isPlaceholderData;
  const games = useMemo(() => {
    const unique = new Map<number, RecallGame>();
    for (const game of batch?.games ?? []) if (!unique.has(game.igdbId)) unique.set(game.igdbId, game);
    return [...unique.values()];
  }, [batch]);

  // the first visit opens on open suggestions; with none waiting it falls back to favorites, fetched alongside
  const opening = request === firstRecallRequest;
  useEffect(() => {
    if (opening) void client.prefetchQuery(recallBatchQuery(favoritesRequest));
  }, [opening, client]);
  const fallBack = opening && !switching && batch !== undefined && games.length === 0;
  useEffect(() => {
    if (!fallBack) return;
    session.mode = 'favorites';
    setModeState('favorites');
    session.request = favoritesRequest;
    setRequestState(favoritesRequest);
  }, [fallBack]);

  const upcoming = games.filter(game => !passed.has(game.igdbId) && !byId.has(game.igdbId));
  const activeId = upcoming[0]?.igdbId;
  useEffect(() => {
    if (activeId !== undefined) seenGames.add(activeId);
  }, [activeId]);

  const inBatch = new Set(games.map(game => game.igdbId));
  const finished = order.filter(id => inBatch.has(id) && (byId.has(id) || passed.has(id)));
  const log: LogLine[] = finished.map(id => {
    const game = games.find(item => item.igdbId === id)!;
    const entry = byId.get(id);
    if (!entry) return { game, label: 'Haven’t played', tone: 'passed' };
    if (entry.userRating !== null) return { game, label: String(entry.userRating), tone: tierFor(entry.userRating).key };
    return { game, label: statusLabel[entry.status], tone: entry.status };
  });
  const ratedCount = log.filter(line => tiersTone(line.tone)).length;
  const landedKey = finished.filter(id => byId.has(id)).join(',');
  const landed = useMemo(() => new Set(landedKey ? landedKey.split(',').map(Number) : []), [landedKey]);

  function load(selection: Selection) {
    const excludeIds = [...new Set([...seenGames, ...pending, ...saving.current])].slice(-maxExclusions);
    setRequest({ selection, excludeIds });
  }

  function chooseMode(next: Selection['mode']) {
    setMode(next);
    if ((next === 'favorites' || next === 'recommended') && request.selection.mode !== next) load({ mode: next });
  }

  // an answer to a logged suggestion closes it, so the Suggested queue only holds open ones
  function respond(game: RecallGame, response: Response): Promise<boolean> {
    if (!game.recommendation) return Promise.resolve(false);
    return action('recommendation.respond', { id: game.recommendation.id, response }).then(() => true, error => {
      notify.error(`Couldn’t close the suggestion for ${game.name}. ${errorMessage(error)}`);
      return false;
    });
  }

  // undoing the shelf change reopens the suggestion too, unless it was answered again elsewhere meanwhile
  function reopen(game: RecallGame, response: Response, closing: () => Promise<boolean> | undefined) {
    return async () => {
      if (!game.recommendation || !(await closing())) return;
      await action('recommendation.respond', { id: game.recommendation.id, response: null, expected: response })
        .catch(error => notify.error(`Couldn’t reopen the suggestion for ${game.name}. ${errorMessage(error)}`));
    };
  }

  async function save(card: DeckCard, changes: RatingChanges, opened: RatingEntry | null) {
    const game = card.game as RecallGame;
    const id = game.igdbId;
    if (pending.has(id) || saving.current.has(id)) return false;
    saving.current.add(id);
    seenGames.add(id);
    answered(id);
    try {
      const response = responseFor(changes.status);
      let closing: Promise<boolean> | undefined;
      const saved = await change(game, changes, opened, game.recommendation && { undo: reopen(game, response, () => closing) });
      if (saved) closing = respond(game, response);
      return saved;
    } finally {
      saving.current.delete(id);
    }
  }

  const cards: DeckCard[] = upcoming.map(game => ({
    game,
    meta: [releaseYear(game.releaseDate), game.genres.slice(0, 2).join(', '), game.platforms.slice(0, 3).join(', ')].filter(Boolean).join(' · '),
    context: game.recommendation?.context,
  }));

  const answers = (card: DeckCard): QuickAnswer[] => {
    const game = card.game as RecallGame;
    return [
      { key: 'n', label: 'Haven’t played', run: () => {
        seenGames.add(game.igdbId);
        answered(game.igdbId);
        pass(game.igdbId);
        void respond(game, 'maybe_later');
      } },
      { key: 'x', label: statusAction.skipped ?? statusLabel.skipped, run: api => void api.save({ status: 'skipped' }) },
      { key: 'w', label: statusAction.wishlist ?? statusLabel.wishlist, run: api => void api.save({ status: 'wishlist' }) },
    ];
  };

  const state: DeckState = !batch
    ? (query.isError ? { kind: 'failed', message: errorMessage(query.error), retry: () => void query.refetch() } : { kind: 'waiting' })
    : games.length === 0
      ? (fallBack ? { kind: 'waiting' } : { kind: 'empty', children: <p>{batch.message ?? 'No new games match this batch.'}</p> })
      : { kind: 'ready' };

  const controls = <div className="recall-batch">
    <div className="recall-batches" role="group" aria-label="Find a batch">
      {choices.map(choice => <button key={choice.mode} type="button" className="recall-batch-choice" aria-pressed={mode === choice.mode} onClick={() => chooseMode(choice.mode)}>{choice.label}</button>)}
      {(mode === 'favorites' || mode === 'recommended') && <button className="recall-batch-choice recall-batch-new" type="button" aria-busy={switching || undefined} disabled={switching} onClick={() => load({ mode })}>New batch</button>}
    </div>
    {(mode === 'year' || mode === 'genre') && <form className="recall-batch-form field-form" onSubmit={event => {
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
      <button type="submit" className="press-button" aria-busy={switching || undefined} disabled={switching}>New batch</button>
    </form>}
  </div>;

  return <Deck
    queue="discover"
    intro="Games not on your shelf yet. Played it? Rate it on the slider or with the number keys, say how far you got, and save. Suggestions you haven’t answered come first."
    controls={controls}
    state={state}
    cards={cards}
    progress={{
      label: 'Batch progress',
      done: finished.length,
      total: games.length,
      segments: finished.map((id, index) => ({ id, tone: log[index].tone })),
      summary: `${ratedCount} rated${finished.length > ratedCount ? `, ${finished.length - ratedCount} other` : ''}`,
    }}
    note={batch?.message && games.length ? batch.message : null}
    finished={<>
      <p>Batch complete.</p>
      <button type="button" className="press-button" disabled={switching} onClick={() => load(request.selection)}>Another batch</button>
    </>}
    answers={answers}
    save={save}
    log={[...log].reverse()}
    entries={entries}
    landed={landed}
  />;
}

const tiersTone = (tone: string) => tiers.some(tier => tier.key === tone);
