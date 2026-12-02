import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createClient } from 'oneset/client';
import { action, errorMessage, type Entry, type Game, type LibraryFields, type LibrarySnapshot } from './api';

export const libraryKey = ['library'] as const;

interface Notice {
  gameId: number;
  label: string;
  error?: boolean;
  undo?: () => Promise<boolean>;
}

type Edit =
  | { kind: 'save'; fields: Partial<LibraryFields>; expected?: Partial<LibrarySnapshot> }
  | { kind: 'remove'; expected?: Partial<LibrarySnapshot> }
  | { kind: 'restore'; snapshot: LibrarySnapshot };

const initialFields: LibrarySnapshot = {
  id: 0, status: 'backlog', userRating: null, notes: null, hoursPlayed: null,
  startedAt: null, completedAt: null, createdAt: null, updatedAt: null,
};

function snapshot(entry: Entry): LibrarySnapshot {
  const { id, status, userRating, notes, hoursPlayed, startedAt, completedAt, createdAt, updatedAt } = entry;
  return { id, status, userRating, notes, hoursPlayed, startedAt, completedAt, createdAt, updatedAt };
}

function changedFields(entry: Entry, fields: Partial<LibraryFields>): Partial<LibraryFields> {
  return {
    ...(fields.status !== undefined && { status: entry.status }),
    ...(fields.userRating !== undefined && { userRating: entry.userRating }),
    ...(fields.notes !== undefined && { notes: entry.notes }),
    ...(fields.hoursPlayed !== undefined && { hoursPlayed: entry.hoursPlayed }),
  };
}

async function save(game: Game, before: Entry | undefined, edit: Edit): Promise<{ entry?: Entry; inverse?: Edit }> {
  const igdbId = game.igdbId;
  if (edit.kind === 'remove') {
    const result = await action<{ removed: boolean; snapshot?: LibrarySnapshot }>('library.remove', {
      igdbId, expected: edit.expected ?? (before && { id: before.id }), returnSnapshot: true,
    });
    return { inverse: result.snapshot ? { kind: 'restore', snapshot: result.snapshot } : undefined };
  }
  if (edit.kind === 'restore') {
    return { entry: await action<Entry>('library.restore', { igdbId, snapshot: edit.snapshot }) };
  }
  if (!before && !edit.expected) {
    const entry = await action<Entry>('library.add', { igdbId, ...edit.fields, ifAbsent: true });
    return { entry, inverse: { kind: 'remove', expected: snapshot(entry) } };
  }
  const entry = await action<Entry>('library.update', {
    igdbId, ...edit.fields, expected: edit.expected ?? (before && { id: before.id, ...changedFields(before, edit.fields) }),
  });
  const inverse = before ? {
    kind: 'save' as const,
    fields: changedFields(before, edit.fields),
    expected: { id: entry.id, ...changedFields(entry, edit.fields) },
  } : undefined;
  return { entry, inverse };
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
  const streamDirty = useRef(false);
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const [notice, setNotice] = useState<Notice>();

  useEffect(() => createClient({ url: window.location.origin }).onChange(change => {
    if (change.action && !/^(library\.|recommendation\.|category\.|game\.backfill$)/.test(change.action)) return;
    if (changing.current.size) {
      streamDirty.current = true;
      return;
    }
    void client.invalidateQueries({ queryKey: libraryKey });
    void client.invalidateQueries({ queryKey: ['recommendations'] });
    void client.invalidateQueries({ queryKey: ['detail'] });
    void client.invalidateQueries({ queryKey: ['fit'] });
  }), [client]);

  function replace(id: number, entry: Entry | undefined) {
    client.setQueryData<Entry[]>(libraryKey, entries => {
      if (!entries) return undefined;
      const index = entries.findIndex(item => item.game.igdbId === id);
      if (index < 0) return entry ? [...entries, entry] : entries;
      if (!entry) return entries.filter(item => item.game.igdbId !== id);
      return entries.map((item, position) => position === index ? entry : item);
    });
  }

  async function apply(game: Game, edit: Edit, undone = false) {
    const id = game.igdbId;
    if (!client.getQueryData<Entry[]>(libraryKey) || changing.current.has(id)) return false;
    changing.current.add(id);
    setPending(new Set(changing.current));
    try {
      await client.cancelQueries({ queryKey: libraryKey });
      const before = client.getQueryData<Entry[]>(libraryKey)?.find(entry => entry.game.igdbId === id);
      const draft = edit.kind === 'save' ? { ...initialFields, ...before, ...edit.fields, game }
        : edit.kind === 'restore' ? { ...edit.snapshot, game } : undefined;
      replace(id, draft);
      const result = await save(game, before, edit).catch(error => {
        replace(id, before);
        throw error;
      });
      replace(id, result.entry);
      const label = undone ? `Undid the change to ${game.name}.` : `${edit.kind === 'remove' ? 'Removed' : 'Saved'} ${game.name}.`;
      const inverse = result.inverse;
      setNotice({ gameId: id, label, undo: undone || !inverse ? undefined : () => apply(game, inverse, true) });
      void client.invalidateQueries({ queryKey: ['recommendations'] });
      void client.invalidateQueries({ queryKey: ['detail', id] });
      void client.invalidateQueries({ queryKey: ['fit'] });
      return true;
    } catch (error) {
      streamDirty.current = true;
      setNotice({ gameId: id, label: errorMessage(error), error: true });
      return false;
    } finally {
      changing.current.delete(id);
      setPending(new Set(changing.current));
      if (!changing.current.size && streamDirty.current) {
        streamDirty.current = false;
        void client.invalidateQueries({ queryKey: libraryKey });
      }
    }
  }

  return {
    ...library, entries: library.data ?? [], pending, notice, dismiss: () => setNotice(undefined),
    change: (game: Game, fields: Partial<LibraryFields> | null) => apply(game, fields ? { kind: 'save', fields } : { kind: 'remove' }),
  };
}
