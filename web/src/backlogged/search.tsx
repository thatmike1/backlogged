import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, m } from 'motion/react';
import { errorMessage, releaseYear, statusLabel, type Entry, type Game } from './api';
import { CoverArt } from './cover';
import { GameLink } from './game-link';
import { ignoreShortcut } from './keys';
import { useLibrary } from './library';
import { popIn } from './motion';
import { searchQuery } from './queries';
import { Skeleton } from './skeleton';

interface SearchProps {
  onRate: (game: Game, anchor: HTMLElement) => void;
}

const shelfLimit = 5;
const placeholderRows = 3;

function ResultRow({ game, entry, action }: { game: Game; entry?: Entry; action: ReactNode }) {
  const details = [releaseYear(game.releaseDate), entry && statusLabel[entry.status], entry?.userRating != null && `rated ${entry.userRating}`].filter(Boolean).join(' · ');
  return <li>
    <CoverArt game={game} />
    <span>
      <GameLink gameId={game.igdbId} className="search-result-link"><strong>{game.name}</strong></GameLink>
      {details && <small>{details}</small>}
    </span>
    {action}
  </li>;
}

function PlaceholderRow() {
  return <li className="search-placeholder" aria-hidden="true">
    <Skeleton aspectRatio="3 / 4" radius={4} />
    <span><Skeleton width="70%" height="1em" /><Skeleton width="30%" height=".8em" /></span>
    <Skeleton width="3.4rem" height="34px" radius={8} />
  </li>;
}

export function GameSearch({ onRate }: SearchProps) {
  const { entries, byId, pending, change, query: library } = useLibrary();
  const ready = library.data !== undefined;
  const wrapper = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const phrase = value.trim();

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(phrase), 220);
    return () => window.clearTimeout(timer);
  }, [phrase]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || ignoreShortcut(event)) return;
      event.preventDefault();
      input.current?.focus();
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('keydown', shortcut);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      document.removeEventListener('keydown', shortcut);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, []);

  const results = useQuery({ ...searchQuery(query), enabled: open && query.length >= 2 });
  const expanded = open && phrase.length >= 2;
  const needle = phrase.toLocaleLowerCase();
  const onShelf = needle.length >= 2
    ? entries.filter(entry => entry.game.name.toLocaleLowerCase().includes(needle))
      .sort((a, b) => Number(b.game.name.toLocaleLowerCase().startsWith(needle)) - Number(a.game.name.toLocaleLowerCase().startsWith(needle))
        || (b.userRating ?? 0) - (a.userRating ?? 0))
      .slice(0, shelfLimit)
    : [];
  const shown = new Set(onShelf.map(entry => entry.game.igdbId));
  const fromIgdb = (results.data ?? []).filter(game => !shown.has(game.igdbId));
  // a result for an older query stays up, dimmed, until the new one lands
  const stale = query !== phrase || results.isPlaceholderData || (results.isFetching && !results.data);
  const waiting = !results.data && (query !== phrase || results.isPending);

  const rate = (game: Game) => (event: MouseEvent<HTMLButtonElement>) => onRate(game, event.currentTarget);
  const rateButton = (game: Game) => <button className="press-button" type="button" onClick={rate(game)}>Rate</button>;

  return (
    <div className="game-search" ref={wrapper} onBlur={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        input.current?.focus();
        setOpen(false);
      }
      if (event.key === 'ArrowDown' && event.target === input.current && expanded) {
        event.preventDefault();
        wrapper.current?.querySelector<HTMLElement>('.search-list a, .search-list button')?.focus();
      }
    }} onClick={event => {
      // following a result closes the list
      if (event.target instanceof Element && event.target.closest('.search-result-link')) setOpen(false);
    }}>
      <label className="search-control">
        <span className="sr-only">Add or find a game</span>
        <input ref={input} value={value} type="search" placeholder="Add or find a game…" aria-expanded={expanded} aria-controls="game-search-results" onFocus={() => setOpen(true)} onChange={event => {
          setValue(event.target.value);
          setOpen(true);
        }} />
        <kbd aria-hidden="true">/</kbd>
      </label>
      <AnimatePresence>
        {expanded && <m.div className="search-results" id="game-search-results" key="results" {...popIn}>
          {onShelf.length > 0 && <section aria-label="On your shelf">
            <h2 className="search-heading">On your shelf</h2>
            <ul className="search-list">
              {onShelf.map(entry => <ResultRow key={entry.game.igdbId} game={entry.game} entry={entry} action={rateButton(entry.game)} />)}
            </ul>
          </section>}
          <section aria-label="From IGDB" aria-busy={stale}>
            <h2 className="search-heading">From IGDB</h2>
            {results.isError && !results.data ? (
              <div className="search-error"><p role="alert">{errorMessage(results.error)}</p><button className="text-button" type="button" onClick={() => void results.refetch()}>Try again</button></div>
            ) : waiting ? (
              <ul className="search-list"><li className="sr-only" role="status">Searching IGDB…</li>{Array.from({ length: placeholderRows }, (_, index) => <PlaceholderRow key={index} />)}</ul>
            ) : !fromIgdb.length ? (
              <p className="search-empty" role="status">{results.data?.length ? 'Nothing more on IGDB.' : 'No games found on IGDB.'}</p>
            ) : (
              <ul className={`search-list${stale ? ' search-list-stale' : ''}`}>
                {fromIgdb.map(game => {
                  const entry = byId.get(game.igdbId);
                  return <ResultRow key={game.igdbId} game={game} entry={entry} action={entry ? rateButton(game)
                    : <button className="press-button" aria-label={`Add ${game.name}`} disabled={!ready || pending.has(game.igdbId)} onClick={() => void change(game, { status: 'backlog' })} type="button">Add</button>} />;
                })}
              </ul>
            )}
          </section>
        </m.div>}
      </AnimatePresence>
    </div>
  );
}
