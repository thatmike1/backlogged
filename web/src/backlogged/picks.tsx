// the pieces a suggested game is made of, shared by Discover and the game page: the sentence that
// says why it is here, the chip for the shelf game behind that reason, and the three answers he can give.
import { isVibeRating, statusAction, statusHint, type Game } from './api';
import { GameLink } from './game-link';
import { useLibrary } from './library';
import { useRatingPanel } from './rating-popover';
import type { Reason } from './queries';
import './picks.css';

/** the words before the shelf game a reason points at: "From the Hitman franchise, like [Hitman 2]" */
export function reasonPhrase(reason: Pick<Reason, 'kind' | 'feature'>): string {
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
}

/** a game from his shelf inside a sentence: small cover, name, his rating; links to its page */
export function ShelfChip({ source }: { source: Reason['source'] }) {
  const { byId } = useLibrary();
  const entry = byId.get(source.id);
  const vibe = entry ? isVibeRating(entry) : false;
  return (
    <GameLink gameId={source.id} className="shelf-chip"
      aria-label={`${source.name}, your rating ${source.rating} out of 10${vibe ? ', a vibe rating' : ''}`}>
      {entry?.game.coverUrl && <img src={entry.game.coverUrl} alt="" loading="lazy" decoding="async" draggable={false} />}
      <span className="shelf-chip-name">{source.name}</span>
      <strong className={vibe ? 'shelf-chip-vibe' : undefined}>{source.rating}</strong>
    </GameLink>
  );
}

/** one reason as a sentence, chip included */
export function ReasonSentence({ reason }: { reason: Reason }) {
  return <>{reasonPhrase(reason)}{' '}<ShelfChip source={reason.source} /></>;
}

/**
 * Add to wishlist, Not for me, Played it. the first two save at once (with a toast and Undo);
 * Played it opens the rating panel already set to played. `onAct` runs first, for a page that
 * wants to know which pick he answered.
 */
export function PickActions({ game, onAct, className }: { game: Game; onAct?: (game: Game) => void; className?: string }) {
  const { pending, change } = useLibrary();
  const panel = useRatingPanel();
  const busy = pending.has(game.igdbId);
  const set = (status: 'wishlist' | 'skipped') => {
    onAct?.(game);
    void change(game, { status });
  };
  return (
    <div className={['pick-actions', className].filter(Boolean).join(' ')} role="group" aria-label={`Actions for ${game.name}`}>
      <button className="press-button primary-button" type="button" disabled={busy} title={statusHint.wishlist} onClick={() => set('wishlist')}>
        {statusAction.wishlist}
      </button>
      <button className="press-button" type="button" disabled={busy} title={statusHint.skipped} onClick={() => set('skipped')}>
        {statusAction.skipped}
      </button>
      <button className="text-button pick-played" type="button" disabled={busy} title="Rate it, and say how far you got"
        onClick={event => {
          onAct?.(game);
          panel.open(game, event.currentTarget, { initial: { status: 'played' } });
        }}>
        Played it
      </button>
    </div>
  );
}
