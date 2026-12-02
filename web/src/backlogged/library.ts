import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { action, errorMessage, type Entry, type Game, type LibraryFields } from './api';

export const libraryKey = ['library'] as const;

interface Notice {
  label: string;
  error?: boolean;
  undo?: () => Promise<void>;
}

export function useLibrary() {
  const client = useQueryClient();
  const library = useQuery({
    queryKey: libraryKey,
    queryFn: ({ signal }) => action<Entry[]>('library.list', {}, signal),
    staleTime: 10_000,
    retry: 1,
  });
  const changing = useRef(new Set<number>());
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const [notice, setNotice] = useState<Notice>();

  function replace(id: number, entry: Entry | undefined) {
    client.setQueryData<Entry[]>(libraryKey, (entries = []) => {
      const index = entries.findIndex(item => item.game.igdbId === id);
      if (index < 0) return entry ? [...entries, entry] : entries;
      if (!entry) return entries.filter(item => item.game.igdbId !== id);
      return entries.map((item, position) => position === index ? entry : item);
    });
  }

  async function change(game: Game, fields: Partial<LibraryFields> | null, undone = false) {
    const id = game.igdbId;
    if (changing.current.has(id)) return;
    changing.current.add(id);
    setPending(new Set(changing.current));
    try {
      await client.cancelQueries({ queryKey: libraryKey });
      const before = client.getQueryData<Entry[]>(libraryKey)?.find(entry => entry.game.igdbId === id);
      const defaults: LibraryFields = { status: 'backlog', userRating: null, notes: null, hoursPlayed: null };
      const draft = fields && { ...defaults, ...before, ...fields, game };
      replace(id, draft ?? undefined);
      try {
        if (fields) {
          const result = await action<Entry>(before ? 'library.update' : 'library.add', { igdbId: id, ...fields });
          replace(id, result);
        } else {
          await action('library.remove', { igdbId: id });
        }
      } catch (error) {
        replace(id, before);
        throw error;
      }
      const undoFields = before ? {
        status: before.status, userRating: before.userRating, notes: before.notes, hoursPlayed: before.hoursPlayed,
      } : null;
      const label = undone ? `Undid the change to ${game.name}.` : `${fields ? 'Saved' : 'Removed'} ${game.name}.`;
      setNotice({ label, undo: undone ? undefined : () => change(game, undoFields, true) });
      void client.invalidateQueries({ queryKey: ['recommendations'] });
      void client.invalidateQueries({ queryKey: ['detail', id] });
      void client.invalidateQueries({ queryKey: ['recall'] });
    } catch (error) {
      setNotice({ label: errorMessage(error), error: true });
    } finally {
      changing.current.delete(id);
      setPending(new Set(changing.current));
    }
  }

  return { ...library, entries: library.data ?? [], change, pending, notice, dismiss: () => setNotice(undefined) };
}
