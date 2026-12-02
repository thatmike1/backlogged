import type { Entry, Game } from './api';
import { releaseYear } from './api';

export function CoverArt({ game }: { game: Game }) {
  return game.coverUrl ? (
    <img className="cover-art" src={game.coverUrl} loading="lazy" decoding="async" alt="" />
  ) : (
    <span className="cover-art cover-placeholder" aria-hidden="true">{game.name}</span>
  );
}

export function CoverButton({ entry, onRate }: { entry: Entry; onRate: (game: Game, anchor: HTMLElement) => void }) {
  const { game, userRating, notes } = entry;
  const year = releaseYear(game.releaseDate);
  return (
    <button className="cover-button" type="button" aria-label={`Rate ${game.name}`} aria-description={userRating === null ? undefined : `Rated ${userRating} out of 10`} onClick={event => onRate(game, event.currentTarget)}>
      <span className="cover-frame">
        <CoverArt game={game} />
        {userRating !== null && <span className={`cover-rating${Number.isInteger(userRating) ? ' cover-rating-whole' : ''}`}>{userRating}</span>}
        {notes && <span className="cover-note" title={notes}>{notes}</span>}
      </span>
      <span className="cover-title">{game.name}</span>
      {year && <span className="cover-year">{year}</span>}
    </button>
  );
}
