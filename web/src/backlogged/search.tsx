import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { action, errorMessage, releaseYear, statusLabel, type Entry, type Game } from './api';
import { CoverArt } from './cover';

interface SearchProps {
  ready: boolean;
  entries: Entry[];
  pending: ReadonlySet<number>;
  add: (game: Game) => void;
  onRate: (game: Game, anchor: HTMLElement) => void;
}

export function GameSearch({ ready, entries, pending, add, onRate }: SearchProps) {
  const wrapper = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const phrase = value.trim();

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(phrase), 240);
    return () => window.clearTimeout(timer);
  }, [phrase]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog[open]')) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable=true]')) return;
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

  const results = useQuery({
    queryKey: ['search', query],
    queryFn: ({ signal }) => action<Game[]>('game.search', { query, limit: 12 }, signal),
    enabled: open && query.length >= 2 && phrase === query,
    staleTime: 60_000,
    retry: false,
  });
  const listed = new Map(entries.map(entry => [entry.game.igdbId, entry.status]));
  const searching = query !== phrase || results.isFetching;
  const expanded = open && phrase.length >= 2;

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
        wrapper.current?.querySelector<HTMLElement>('.search-list button')?.focus();
      }
    }}>
      <label className="search-control">
        <span className="sr-only">Add or find a game</span>
        <input ref={input} value={value} type="search" placeholder="Add or find a game…" aria-expanded={expanded} aria-controls="game-search-results" onFocus={() => setOpen(true)} onChange={event => {
          setValue(event.target.value);
          setOpen(true);
        }} />
        <kbd aria-hidden="true">/</kbd>
      </label>
      {expanded && <div className="search-results" id="game-search-results">
        {searching ? <p role="status">Searching IGDB…</p> : results.isError ? (
          <div className="search-error"><p role="alert">{errorMessage(results.error)}</p><button className="text-button" type="button" onClick={() => void results.refetch()}>Try again</button></div>
        ) : !results.data?.length ? <p role="status">No games found.</p> : (
          <ul className="search-list">
            {results.data.map(game => {
              const status = listed.get(game.igdbId);
              return <li key={game.igdbId}>
                <CoverArt game={game} />
                <span><strong>{game.name}</strong><small>{[releaseYear(game.releaseDate), status && statusLabel[status]].filter(Boolean).join(' · ')}</small></span>
                {status ? <button className="press-button" onClick={event => onRate(game, event.currentTarget)} type="button">Rate</button> : <button className="press-button" aria-label={`Add ${game.name}`} disabled={!ready || pending.has(game.igdbId)} onClick={() => add(game)} type="button">Add</button>}
              </li>;
            })}
          </ul>
        )}
      </div>}
    </div>
  );
}
