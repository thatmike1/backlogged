// Compare's deck: the pair on screen, the answers he has given, and the votes on their way to the
// server. the server looks one answer ahead (`ahead[answer]` is the pair that follows each answer),
// so an answer shows the next pair at once and the vote is posted behind it. votes and undos go out
// strictly one at a time in the order he gave them, and an undo names the vote it takes back, so the
// server refuses instead of taking another tab's. anything the server answers that does not match
// what the page assumed resets the deck to the server's word and says so; nothing is retried, so a
// vote is never recorded twice. closing the page does not drop an answer: the deck keeps posting
// its queue (compare-outbox.ts), and a failure after that still reaches him as a toast.
import { action, errorMessage, failureCode } from './api';
import { track } from './compare-outbox';
import type { Ahead, CompareNext, CompareProgress, CompareUndo, CompareVote, Outcome, Pair, Promotion } from './queries';

/** how the previous pair left the screen, so the page can animate the swap */
export type Exit = Outcome | 'undo' | 'reset';

export interface DeckView {
  /** false until the first pair has come */
  started: boolean;
  pair: Pair | null;
  message: string | null;
  /** changes every time a different pair (or the empty message) takes the screen */
  key: number;
  exit: Exit;
  votes: number;
  skips: number;
  ratedGames: number;
  /** the answer he gave last and can take back, while it is still on the trail */
  last: { outcome: Outcome; pair: Pair } | null;
  canUndo: boolean;
  /** the pair on screen has been seen and takes an answer (one may still be held for its look-ahead) */
  answerable: boolean;
}

export interface DeckEvents {
  info: (message: string) => void;
  error: (message: string) => void;
  /** a vote or undo the server confirmed; the standings are out of date */
  recorded: () => void;
  /** a confirmed vote made a game rated 9 up keep winning enough to offer it a 10 */
  promote: (offer: Promotion) => void;
}

interface Shown {
  pair: Pair | null;
  /** undefined while the look-ahead for this pair is on its way */
  ahead: Ahead | null | undefined;
  message: string | null;
  key: number;
}

/** `id` is the server's id for the vote, once it has answered */
type Vote = { kind: 'vote'; pair: Pair; outcome: Outcome; showing: Pair | null; key: number; id?: number };
/** `vote` is the vote this undo takes back; null for an answer from an earlier visit, which only the server knows */
type Undo = { kind: 'undo'; expect: { pair: Pair; outcome: Outcome } | null; vote: Vote | null; key: number };
type Op = Vote | Undo;

export const noneLeft = 'No close calls left: every pair is answered, skipped or clearly apart. Rating more games opens new ones.';

export const said: Record<Outcome, (pair: Pair) => string> = {
  left: ({ left, right }) => `${left.name} over ${right.name}`,
  right: ({ left, right }) => `${right.name} over ${left.name}`,
  equal: ({ left, right }) => `${left.name} and ${right.name} about equal`,
  skip: ({ left, right }) => `skipped ${left.name} and ${right.name}`,
};

const ids = (pair: Pair) => [pair.left.igdbId, pair.right.igdbId] as [number, number];
const samePair = (a: Pair | null | undefined, b: Pair | null | undefined) =>
  !a || !b ? !a && !b : a.left.igdbId === b.left.igdbId && a.right.igdbId === b.right.igdbId;
const sameGames = (a: Pair, b: Pair) => samePair(a, b) || (a.left.igdbId === b.right.igdbId && a.right.igdbId === b.left.igdbId);

function delta(outcome: Outcome, sign: 1 | -1) {
  return outcome === 'skip' ? { votes: 0, skips: sign } : { votes: sign, skips: 0 };
}

// ---------- covers ----------

const coverTimeout = 2500;
const loadedCovers = new Set<string>();
const loadingCovers = new Map<string, Promise<void>>();
// the browser keeps a decoded image in memory only while something holds it, so the last few covers
// are held here; without this a cover preloaded a second ago can still arrive after its card
const heldCovers = new Map<string, HTMLImageElement>();
const heldLimit = 48;

function hold(url: string, image: HTMLImageElement) {
  heldCovers.delete(url);
  heldCovers.set(url, image);
  for (const old of heldCovers.keys()) {
    if (heldCovers.size <= heldLimit) break;
    heldCovers.delete(old);
    loadedCovers.delete(old);
  }
}

function loadCover(url: string): Promise<void> {
  if (loadedCovers.has(url)) return Promise.resolve();
  let pending = loadingCovers.get(url);
  if (!pending) {
    pending = new Promise<void>(resolve => {
      const image = new Image();
      image.decoding = 'async';
      hold(url, image);
      const done = () => { loadedCovers.add(url); loadingCovers.delete(url); resolve(); };
      // a broken or slow cover never holds the deck for long: past the timeout the card shows without it
      const timer = window.setTimeout(done, coverTimeout);
      image.onload = image.onerror = () => {
        window.clearTimeout(timer);
        void image.decode().catch(() => undefined).finally(done);
      };
      image.src = url;
    });
    loadingCovers.set(url, pending);
  }
  return pending;
}

const coverUrls = (pair: Pair) => [pair.left.coverUrl, pair.right.coverUrl].filter((url): url is string => Boolean(url));

/** true when both covers of `pair` are in the browser, so its card can show without one popping in */
export const coversReady = (pair: Pair) => coverUrls(pair).every(url => loadedCovers.has(url));
/** keeps a cover that is on screen held, so a pair he goes back to with undo is still in memory */
export const keepCovers = (pair: Pair) => coverUrls(pair).forEach(url => { const image = heldCovers.get(url); if (image) hold(url, image); });
export const loadCovers = (pair: Pair) => Promise.all(coverUrls(pair).map(loadCover)).then(() => undefined);

// ---------- the deck ----------

type Post = <Result>(name: string, input: object) => Promise<Result>;

export class CompareDeck {
  private shown: Shown = { pair: null, ahead: undefined, message: null, key: 0 };
  private exit: Exit = 'reset';
  private started = false;
  /** answered pairs, newest last, each with the look-ahead it had; one per vote the server holds or will hold */
  private trail: { shown: Shown; outcome: Outcome; vote: Vote }[] = [];
  private queue: Op[] = [];
  private running = false;
  /** counts as of the last answer from the server */
  private server: CompareProgress = { votes: 0, skips: 0, ratedGames: 0 };
  /** an answer given before the pair's look-ahead (or the next pair's covers) arrived */
  private held: Outcome | null = null;
  /** the key of the pair he can see; an answer counts only for a pair he has seen */
  private visible = 0;
  /** the deck is waiting on the server's word (a reset, or an undo with nothing on the trail) */
  private waiting = false;
  private listeners = new Set<() => void>();
  private view: DeckView;
  private keyCounter = 0;
  /** the page has closed: the queue still goes out, but nothing is shown and only failures are said */
  private disposed = false;

  constructor(private events: DeckEvents, private post: Post = action) {
    this.view = this.snapshot();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getView = () => this.view;

  /** the first pair, from the query layer */
  start(first: CompareNext) {
    if (this.started) return;
    this.started = true;
    this.server = progressOf(first);
    this.show({ pair: first.pair, ahead: first.pair ? first.ahead : null, message: first.message }, 'reset');
    this.visible = this.shown.key;
    this.emit();
  }

  /** the page has drawn pair `key`; answers to it count from now */
  seen(key: number) {
    if (key !== this.shown.key || this.visible === key) return;
    this.visible = key;
    this.emit();
    this.resume();
  }

  /** what to keep in the query cache when the page closes: the pair on screen, still unanswered */
  resumePoint(): CompareNext | null {
    if (!this.started || this.queue.length || this.waiting || this.shown.ahead === undefined) return null;
    return { pair: this.shown.pair, ahead: this.shown.ahead, message: this.shown.message, ...this.server };
  }

  /** true while answers he gave are not yet confirmed by the server, including one held for its look-ahead */
  hasUnsent() {
    return this.queue.length > 0 || this.held !== null;
  }

  /** the page is showing this deck (again: React's strict mode in dev closes and reopens a page once on mount) */
  open() {
    this.disposed = false;
  }

  /**
   * the page has closed. an answer held for its look-ahead goes into the queue as it is, and the queue keeps
   * going out in order; the next visit waits for it (compare-outbox.ts)
   */
  dispose() {
    if (this.held && this.shown.pair && this.visible === this.shown.key) {
      this.queue.push({ kind: 'vote', pair: this.shown.pair, outcome: this.held, showing: null, key: this.shown.key });
    }
    this.held = null;
    this.disposed = true;
    this.listeners.clear();
    void this.pump();
  }

  answer(outcome: Outcome) {
    const { pair, ahead, key } = this.shown;
    if (!this.started || this.waiting || !pair || this.visible !== key || this.held) return;
    if (ahead === undefined) {
      // the look-ahead is still on its way: hold the answer, nothing on screen changes
      this.held = outcome;
      return;
    }
    const next = ahead?.[outcome] ?? null;
    if (next && !coversReady(next)) {
      this.held = outcome;
      void loadCovers(next).then(() => this.resume());
      return;
    }
    const vote: Vote = { kind: 'vote', pair, outcome, showing: next, key };
    this.trail.push({ shown: this.shown, outcome, vote });
    this.show({ pair: next, ahead: undefined, message: next ? null : noneLeft }, outcome);
    vote.key = this.shown.key;
    this.enqueue(vote);
  }

  undo() {
    if (!this.started || this.waiting) return;
    this.held = null;
    const entry = this.trail.pop();
    if (entry) {
      // the answered pair and its look-ahead are still here: show it at once, take the vote back behind it
      this.show(entry.shown, 'undo');
      this.enqueue({ kind: 'undo', expect: { pair: entry.shown.pair!, outcome: entry.outcome }, vote: entry.vote, key: this.shown.key });
      this.events.info(`Took back: ${said[entry.outcome](entry.shown.pair!)}.`);
      return;
    }
    if (this.total() === 0) return;
    // an answer from an earlier visit: only the server knows its pair
    this.waiting = true;
    this.enqueue({ kind: 'undo', expect: null, vote: null, key: this.shown.key });
    this.emit();
  }

  // ---------- inside ----------

  private total() {
    const { votes, skips } = this.counts();
    return votes + skips;
  }

  private counts() {
    let { votes, skips } = this.server;
    for (const op of this.queue) {
      const change = op.kind === 'vote' ? delta(op.outcome, 1) : op.expect ? delta(op.expect.outcome, -1) : { votes: 0, skips: 0 };
      votes += change.votes;
      skips += change.skips;
    }
    return { votes, skips };
  }

  private show(next: Omit<Shown, 'key'>, exit: Exit) {
    const changed = !samePair(next.pair, this.shown.pair) || next.message !== this.shown.message || exit === 'undo';
    this.shown = { ...next, key: changed ? ++this.keyCounter : this.shown.key };
    if (changed) this.exit = exit;
    if (this.shown.pair) keepCovers(this.shown.pair);
    this.warm(this.shown.ahead);
    this.emit();
  }

  private warm(ahead: Ahead | null | undefined) {
    if (!ahead) return;
    for (const pair of Object.values(ahead)) if (pair) void loadCovers(pair);
  }

  private setAhead(ahead: Ahead | null | undefined) {
    this.shown = { ...this.shown, ahead: ahead ?? null };
    this.warm(ahead);
    this.resume();
  }

  /** a held answer goes through once its look-ahead and covers are in */
  private resume() {
    const outcome = this.held;
    if (!outcome || this.shown.ahead === undefined) return;
    const next = this.shown.ahead?.[outcome] ?? null;
    if (next && !coversReady(next)) {
      void loadCovers(next).then(() => this.resume());
      return;
    }
    this.held = null;
    this.answer(outcome);
  }

  private enqueue(op: Op) {
    this.queue.push(op);
    this.emit();
    void this.pump();
  }

  private pump() {
    if (this.running) return;
    this.running = true;
    track(this.drain().finally(() => { this.running = false; }));
  }

  /** posts the queue one op at a time, whether or not the page is still open */
  private async drain() {
    while (this.queue.length) {
      const op = this.queue[0]!;
      try {
        let result: CompareProgress;
        let promote: Promotion | null = null;
        if (op.kind === 'vote') {
          const voted = await this.post<CompareVote>('comparison.vote', {
            left: op.pair.left.igdbId, right: op.pair.right.igdbId, outcome: op.outcome,
            ...(op.showing ? { showing: ids(op.showing) } : {}),
          });
          op.id = voted.id;
          promote = voted.promote ?? null;
          result = voted;
        } else {
          // the vote it takes back went out first (the queue is in order), so its id is known
          if (op.vote && op.vote.id === undefined) throw new Error('The answer to take back was never recorded.');
          result = await this.post<CompareUndo>('comparison.undo', op.vote ? { id: op.vote.id } : {});
        }
        this.queue.shift();
        this.server = progressOf(result);
        this.events.recorded();
        if (promote) this.events.promote(promote);
        if (op.kind === 'vote') this.voted(op, result as CompareNext);
        else this.undone(op, result as CompareUndo);
      } catch (failure) {
        this.queue.shift();
        await this.failed(op, failure);
      }
      this.emit();
    }
  }

  private voted(op: Vote, result: CompareNext) {
    // the page has moved on (an undo is queued behind this vote, or the page closed): its look-ahead is no longer needed
    if (op.key !== this.shown.key || this.disposed) return;
    if (samePair(result.pair, op.showing)) return this.setAhead(result.pair ? result.ahead : null);
    if (!op.showing) {
      // the page guessed nothing was left; the server found another pair
      this.show({ pair: result.pair, ahead: result.pair ? result.ahead : null, message: result.message }, 'reset');
      return;
    }
    this.reset(result, `${op.showing.left.name} and ${op.showing.right.name} can’t be compared any more, so here is the next pair.`);
  }

  private undone(op: Undo, result: CompareUndo) {
    const back = result.undone;
    if (this.disposed) return;
    if (op.expect) {
      if (back?.pair && back.outcome === op.expect.outcome && sameGames(back.pair, op.expect.pair)) return;
      void this.refetch('The server took back a different answer than this page expected, so here is where things stand.');
      return;
    }
    this.waiting = false;
    if (!back) {
      this.events.info('Nothing to take back.');
      return;
    }
    if (!back.pair) {
      this.events.info(`Took back your last answer (one of its games is no longer compared).`);
      return;
    }
    this.events.info(`Took back: ${said[back.outcome](back.pair)}.`);
    this.show({ pair: back.pair, ahead: result.ahead ?? null, message: null }, 'undo');
  }

  private async failed(op: Op, failure: unknown) {
    const before = this.server.votes + this.server.skips;
    const dropped = this.queue.splice(0).length;
    const after = dropped ? ` ${dropped === 1 ? 'The answer after it was' : `The ${dropped} answers after it were`} not sent.` : '';
    const reason = errorMessage(failure).replace(/[.!?]?$/, '.');
    // with the page closed there is nothing to reset; the next visit asks the server afresh
    const truth = this.disposed ? null : await this.refetch();
    const stand = this.disposed ? ' Open Compare to see where things stand.' : ' Here is where things stand.';
    // a lost reply can hide a write that went through: the server's count tells which
    const landed = truth !== null && truth.votes + truth.skips === before + (op.kind === 'vote' ? 1 : -1);
    if (op.kind === 'vote') {
      const answer = said[op.outcome](op.pair);
      this.events.error(landed
        ? `The reply got lost, but the server did record ${answer}.${after}${stand}`
        : `Couldn’t record ${answer}: ${reason}${after}${stand}`);
    } else if (failureCode(failure) === 'not_latest_vote') {
      const answer = op.expect ? said[op.expect.outcome](op.expect.pair) : 'your last answer';
      this.events.error(`Couldn’t take back ${answer}: another tab or client answered after it, so nothing was taken back.${after}${stand}`);
    } else {
      this.events.error(landed
        ? `The reply got lost, but the server did take back your last answer.${after}${stand}`
        : `Couldn’t take back your last answer: ${reason}${after}${stand}`);
    }
  }

  /** start again from the server's own next pair, forgetting the trail */
  private async refetch(message?: string): Promise<CompareNext | null> {
    this.queue.splice(0);
    this.waiting = true;
    this.held = null;
    this.emit();
    try {
      const truth = await this.post<CompareNext>('comparison.next', {});
      this.reset(truth, message);
      return truth;
    } catch (failure) {
      this.events.error(`Couldn’t reach the server: ${errorMessage(failure)} Trying again in a moment.`);
      await new Promise(resolve => window.setTimeout(resolve, 4000));
      return this.disposed ? null : this.refetch();
    }
  }

  private reset(truth: CompareNext, message?: string) {
    this.queue.splice(0);
    this.trail = [];
    this.held = null;
    this.waiting = false;
    this.server = progressOf(truth);
    this.show({ pair: truth.pair, ahead: truth.pair ? truth.ahead : null, message: truth.message }, 'reset');
    if (message && !this.disposed) this.events.info(message);
  }

  private snapshot(): DeckView {
    const top = this.trail.at(-1);
    const counts = this.counts();
    return {
      started: this.started,
      pair: this.shown.pair,
      message: this.shown.message,
      key: this.shown.key,
      exit: this.exit,
      ...counts,
      ratedGames: this.server.ratedGames,
      last: top ? { outcome: top.outcome, pair: top.shown.pair! } : null,
      canUndo: !this.waiting && (this.trail.length > 0 || counts.votes + counts.skips > 0),
      answerable: this.started && !this.waiting && this.shown.pair !== null && this.visible === this.shown.key,
    };
  }

  private emit() {
    if (this.disposed) return;
    this.view = this.snapshot();
    for (const listener of this.listeners) listener();
  }
}

function progressOf(result: CompareProgress): CompareProgress {
  return { votes: result.votes, skips: result.skips, ratedGames: result.ratedGames };
}
