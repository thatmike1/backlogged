// Recall's unrated queue: shelf games without a score, played ones first. It feeds the same deck
// as the Discover queue (recall-deck.tsx); "Later" keeps a game out of it until his next visit.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { errorMessage, playedStatuses, releaseYear, statusAction, statusLabel, tierFor, type Entry } from './api';
import { laterIds, putOff } from './later';
import { useLibrary } from './library';
import { firstUnratedExcludes, unratedQuery } from './queries';
import { Deck, type DeckCard, type DeckState, type LogLine, type QuickAnswer } from './recall-deck';
import type { RatingChanges, RatingEntry } from './rating-panel';

type PutOff = 'later' | 'unplayed';

export function UnratedDeck() {
  const { entries, byId, pending, change } = useLibrary();
  // the same exclusions the idle prefetch used, so the first visit paints from the cache
  const [excludes] = useState(firstUnratedExcludes);
  const query = useQuery({ ...unratedQuery(excludes), refetchOnMount: false, refetchOnReconnect: false });
  const queue = query.data;
  const [later] = useState(laterIds);
  const [putOffs, setPutOffs] = useState<ReadonlyMap<number, PutOff>>(() => new Map());
  // games answered this visit, in order; they leave the queue even when the save left them unrated
  const [order, setOrder] = useState<number[]>([]);

  const answer = (id: number) => setOrder(previous => [...previous.filter(item => item !== id), id]);
  const unanswer = (id: number) => setOrder(previous => previous.filter(item => item !== id));
  const answeredIds = new Set(order);

  const live = (queue?.entries ?? []).flatMap(queued => {
    const entry = byId.get(queued.game.igdbId);
    return entry ? [entry] : [];
  });
  const isOpen = (entry: Entry) => entry.userRating === null && !later.has(entry.game.igdbId) && !answeredIds.has(entry.game.igdbId)
    && (playedStatuses.includes(entry.status) || entry.status === 'backlog');
  const open = live.filter(isOpen);
  const total = queue?.entries.length ?? 0;
  const done = live.filter(entry => !isOpen(entry));

  const lineFor = (entry: Entry): LogLine => {
    const put = putOffs.get(entry.game.igdbId);
    if (entry.userRating !== null) return { game: entry.game, label: String(entry.userRating), tone: tierFor(entry.userRating).key };
    if (put) return { game: entry.game, label: put === 'later' ? 'Later' : 'Not played yet', tone: 'passed' };
    return { game: entry.game, label: statusLabel[entry.status], tone: entry.status };
  };
  const log = order.flatMap(id => {
    const entry = byId.get(id);
    return entry ? [lineFor(entry)] : [];
  }).reverse();
  const landedKey = order.filter(id => byId.get(id)?.userRating != null).join(',');
  const landed = useMemo(() => new Set(landedKey ? landedKey.split(',').map(Number) : []), [landedKey]);

  async function save(card: DeckCard, changes: RatingChanges, opened: RatingEntry | null) {
    const id = card.game.igdbId;
    if (pending.has(id)) return false;
    answer(id);
    const saved = await change(card.game, changes, opened);
    if (!saved) unanswer(id);
    return saved;
  }

  function putAway(card: DeckCard, why: PutOff) {
    const id = card.game.igdbId;
    putOff(id);
    setPutOffs(previous => new Map(previous).set(id, why));
    answer(id);
  }

  const cards: DeckCard[] = open.map(entry => ({
    game: entry.game,
    entry,
    meta: [releaseYear(entry.game.releaseDate), entry.game.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · '),
    status: <>On your shelf as <b>{statusLabel[entry.status]}</b>{entry.hoursPlayed ? `, ${entry.hoursPlayed} h` : ''}. {playedStatuses.includes(entry.status) ? 'How was it?' : 'Did you play it?'}</>,
  }));

  const answers = (card: DeckCard): QuickAnswer[] => card.entry?.status === 'backlog' ? [
    { key: 'n', label: 'Haven’t played', run: () => putAway(card, 'unplayed') },
    { key: 'x', label: statusAction.skipped ?? statusLabel.skipped, run: api => void api.save({ status: 'skipped' }) },
    { key: 'l', label: 'Later', run: () => putAway(card, 'later') },
  ] : [
    { key: 'l', label: 'Later', run: () => putAway(card, 'later') },
  ];

  const state: DeckState = !queue
    ? (query.isError ? { kind: 'failed', message: errorMessage(query.error), retry: () => void query.refetch() } : { kind: 'waiting' })
    : total === 0 ? { kind: 'empty', children: <p>Every played game on your shelf has a score.</p> } : { kind: 'ready' };

  return <Deck
    queue="unrated"
    intro="Games on your shelf without a score. Played ones first: rate them, or say what really happened. Games you haven’t played never need a rating."
    state={state}
    cards={cards}
    progress={{
      label: 'Queue progress',
      done: done.length,
      total,
      segments: done.map(entry => ({ id: entry.game.igdbId, tone: lineFor(entry).tone })),
      summary: queue ? `${queue.rate} to rate, ${queue.clarify} to check` : '',
    }}
    finished={<p>Queue done. Games you put off come back on your next visit.</p>}
    answers={answers}
    save={save}
    ratingMeansPlayed={card => card.entry !== undefined && !playedStatuses.includes(card.entry.status)}
    log={log}
    entries={entries}
    landed={landed}
  />;
}
