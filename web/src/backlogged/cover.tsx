// one cover for the whole app. CoverArt is the bare image; Cover is the shelf piece (art, rating
// badge, note, title) as either a button that opens the rating panel or a link to the game's page.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isVibeRating, releaseYear, type Entry, type Game } from './api';
import { GameLink } from './game-link';

type ArtState = 'loading' | 'loaded' | 'cached';

/** the cover image, holding its 3:4 box while it loads and fading in once; a cached image shows at once */
export function CoverArt({ game }: { game: Pick<Game, 'name' | 'coverUrl'> }) {
  const image = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<ArtState>('loading');
  const url = game.coverUrl;
  useLayoutEffect(() => {
    const element = image.current;
    // before paint: an image the browser already has skips the fade
    setState(element?.complete && element.naturalWidth > 0 ? 'cached' : 'loading');
  }, [url]);
  if (!url) return <span className="cover-art cover-placeholder" aria-hidden="true">{game.name}</span>;
  return (
    <span className="cover-art" data-state={state}>
      <img ref={image} src={url} loading="lazy" decoding="async" alt="" draggable={false}
        onLoad={() => setState(previous => previous === 'cached' ? previous : 'loaded')} />
    </span>
  );
}

interface BadgeProps {
  rating: number;
  /** rated without having played it */
  vibe?: boolean;
  /** finished more than once */
  replayed?: boolean;
}

/** the round rating on a cover's corner, with a mark for a vibe rating and for a replayed game */
export function RatingBadge({ rating, vibe = false, replayed = false }: BadgeProps) {
  const className = ['cover-rating', Number.isInteger(rating) && 'cover-rating-whole', vibe && 'cover-rating-vibe'].filter(Boolean).join(' ');
  const hint = [vibe && 'a vibe rating, not played', replayed && 'finished more than once'].filter(Boolean).join(', ');
  return (
    <span className={className} title={hint ? hint[0].toUpperCase() + hint.slice(1) : undefined}>
      <span className="sr-only">Rated </span>
      <span className="cover-rating-number">{rating}</span>
      <span className="sr-only"> out of 10{hint && `, ${hint}`}</span>
      {vibe && <span className="cover-mark cover-mark-vibe" aria-hidden="true">~</span>}
      {replayed && <span className="cover-mark cover-mark-replayed" aria-hidden="true">↻</span>}
    </span>
  );
}

/** what a badge says about an entry, for aria-description on a cover button */
export function ratingDescription(entry: Pick<Entry, 'userRating' | 'status' | 'progress'>) {
  if (entry.userRating === null) return undefined;
  const vibe = isVibeRating(entry);
  return [`Rated ${entry.userRating} out of 10`, vibe && 'a vibe rating, not played', entry.progress === 'replayed' && 'finished more than once']
    .filter(Boolean).join(', ');
}

interface CoverProps {
  game: Game;
  /** his shelf entry, for the rating badge and the note */
  entry?: Entry;
  /** a word in place of the rating badge, like "Never" on a game he turned down */
  tag?: string;
  showYear?: boolean;
  /** given: the cover is a button that opens the rating panel; absent: a link to the game's page */
  onRate?: (game: Game, anchor: HTMLElement) => void;
  className?: string;
}

export function Cover({ game, entry, tag, showYear = false, onRate, className }: CoverProps) {
  const rating = entry?.userRating ?? null;
  const year = showYear ? releaseYear(game.releaseDate) : undefined;
  const body: ReactNode = <>
    <span className="cover-frame">
      <CoverArt game={game} />
      {tag ? <span className="cover-note">{tag}</span> : <>
        {rating !== null && <RatingBadge rating={rating} vibe={entry ? isVibeRating(entry) : false} replayed={entry?.progress === 'replayed'} />}
        {entry?.notes && <span className="cover-note" title={entry.notes}>{entry.notes}</span>}
      </>}
    </span>
    <span className="cover-title">{game.name}</span>
    {year && <span className="cover-year">{year}</span>}
  </>;
  const classes = (kind: string) => ['cover', kind, className].filter(Boolean).join(' ');
  if (onRate) {
    return (
      <button className={classes('cover-button')} type="button" aria-label={`Rate ${game.name}`}
        aria-description={entry ? ratingDescription(entry) : undefined} onClick={event => onRate(game, event.currentTarget)}>
        {body}
      </button>
    );
  }
  return <GameLink gameId={game.igdbId} className={classes('cover-link')}>{body}</GameLink>;
}

/** the shelf's cover: a button that opens the rating panel */
export function CoverButton({ entry, onRate }: { entry: Entry; onRate: (game: Game, anchor: HTMLElement) => void }) {
  return <Cover game={entry.game} entry={entry} onRate={onRate} showYear />;
}
