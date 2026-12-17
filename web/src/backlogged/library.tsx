// the shelf as one provider: every page reads entries and saves changes through these hooks,
// and every save reports itself as one toast with Undo.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query';
import { createClient } from 'oneset/client';
import {
  action, errorMessage, failureCode, progressLabel, statusLabel, type Entry, type EntryFields, type Game, type LibraryFields, type LibrarySnapshot,
} from './api';
import { compareNextQuery, keys, libraryQuery } from './queries';
import { notify } from './toast';
import { SessionEvents } from './session';

export const libraryKey = keys.library;

type Edit =
  /**
   * `opened` is the entry a panel opened with: the guard is its values for the fields sent, never the newer cache,
   * so a field changed elsewhere meanwhile is refused instead of overwritten. null: the game was not on the shelf
   */
  | { kind: 'save'; fields: Partial<LibraryFields>; expected?: Partial<LibrarySnapshot>; opened?: EntryFields | null }
  | { kind: 'remove'; expected?: Partial<LibrarySnapshot> }
  | { kind: 'restore'; snapshot: LibrarySnapshot };

const initialFields: LibrarySnapshot = {
  id: 0, status: 'backlog', userRating: null, progress: null, notes: null, hoursPlayed: null,
  startedAt: null, completedAt: null, createdAt: null, updatedAt: null,
};

// progress is only sent when the entry has it, so a server without the field still accepts the call
function snapshot(entry: Entry): LibrarySnapshot {
  const { id, status, userRating, progress, notes, hoursPlayed, startedAt, completedAt, createdAt, updatedAt } = entry;
  return {
    id, status, userRating, notes, hoursPlayed, startedAt, completedAt, createdAt, updatedAt,
    ...(progress !== undefined && { progress }),
  } as LibrarySnapshot;
}

function changedFields(entry: EntryFields, fields: Partial<LibraryFields>): Partial<LibraryFields> {
  return {
    ...(fields.status !== undefined && { status: entry.status }),
    ...(fields.userRating !== undefined && { userRating: entry.userRating }),
    ...(fields.progress !== undefined && { progress: entry.progress ?? null }),
    ...(fields.notes !== undefined && { notes: entry.notes }),
    ...(fields.hoursPlayed !== undefined && { hoursPlayed: entry.hoursPlayed }),
  };
}

type Phrase = (subject: string) => string;

/** what a save did, in words: "Rated Hades 8.5 and moved it to Played." */
export function describeChange(game: Game, before: EntryFields | undefined, fields: Partial<LibraryFields>): string {
  const parts: Phrase[] = [];
  const { userRating, status, progress, notes, hoursPlayed } = fields;
  if (userRating !== undefined && userRating !== (before?.userRating ?? null)) {
    parts.push(subject => userRating === null ? `cleared the rating on ${subject}` : `rated ${subject} ${userRating}`);
  }
  if (status !== undefined && status !== before?.status) {
    parts.push(subject => status === 'skipped' ? `marked ${subject} ${statusLabel.skipped.toLowerCase()}`
      : `${before ? 'moved' : 'added'} ${subject} to ${statusLabel[status]}`);
  }
  if (progress !== undefined && progress !== (before?.progress ?? null)) {
    parts.push(subject => progress === null ? `cleared how far you got in ${subject}` : `noted “${progressLabel[progress]}” for ${subject}`);
  }
  if (notes !== undefined && notes !== (before?.notes ?? null)) {
    parts.push(subject => notes === null ? `cleared the note on ${subject}` : `saved the note on ${subject}`);
  }
  if (hoursPlayed !== undefined && hoursPlayed !== (before?.hoursPlayed ?? null)) {
    parts.push(subject => hoursPlayed === null ? `cleared the hours on ${subject}`
      : `logged ${hoursPlayed} ${hoursPlayed === 1 ? 'hour' : 'hours'} on ${subject}`);
  }
  if (!parts.length) return `Nothing changed on ${game.name}.`;
  const said = parts.map((phrase, index) => phrase(index === 0 ? game.name : 'it'));
  const sentence = said.length === 1 ? said[0] : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
  return `${sentence[0].toUpperCase()}${sentence.slice(1)}.`;
}

function undoneLine(game: Game, inverse: Edit) {
  if (inverse.kind === 'restore') return `Undone: ${game.name} is back on your shelf.`;
  if (inverse.kind === 'remove') return `Undone: ${game.name} is off your shelf again.`;
  return `Undone: ${game.name} is back as it was.`;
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
  // the entry the change was made against: what the panel opened with, else the cache
  const base = edit.opened === undefined ? before : edit.opened ?? undefined;
  if (edit.opened === null || (!before && !edit.expected && edit.opened === undefined)) {
    const entry = await action<Entry>('library.add', { igdbId, ...edit.fields, ifAbsent: true });
    return { entry, inverse: { kind: 'remove', expected: snapshot(entry) } };
  }
  const id = base?.id ?? before?.id;
  const entry = await action<Entry>('library.update', {
    igdbId, ...edit.fields, expected: edit.expected ?? (base && { ...(id !== undefined && { id }), ...changedFields(base, edit.fields) }),
  });
  const inverse = base ? {
    kind: 'save' as const,
    fields: changedFields(base, edit.fields),
    expected: { id: entry.id, ...changedFields(entry, edit.fields) },
  } : undefined;
  return { entry, inverse };
}

function invalidateAfterChange(client: QueryClient, id: number) {
  void client.invalidateQueries({ queryKey: ['recommendations'] });
  void client.invalidateQueries({ queryKey: keys.detail(id) });
  void client.invalidateQueries({ queryKey: ['fit'] });
  // decks and the compare pair are snapshots per visit: mark them stale, never refetch under him
  void client.invalidateQueries({ queryKey: keys.recall, refetchType: 'none' });
  void client.invalidateQueries({ queryKey: keys.compare, refetchType: 'none' });
  // an inactive prefetched pair can be empty before a new account has rated two games
  client.removeQueries({ queryKey: compareNextQuery().queryKey, type: 'inactive' });
}

/** a second effect of the same answer, taken back by the same Undo once the shelf change is undone */
export interface ChangeAlso {
  undo: () => Promise<void>;
}

export interface Library {
  /** the library query itself, for its loading and error states */
  query: UseQueryResult<Entry[]>;
  entries: Entry[];
  /** entries by IGDB id, built once per library change */
  byId: ReadonlyMap<number, Entry>;
  /** IGDB ids with a save in flight */
  pending: ReadonlySet<number>;
  /**
   * save fields on a game (adding it when it is not on the shelf), or remove it with null; resolves to whether it
   * saved. `opened` is the entry a rating panel opened with (null: not on the shelf then); the save is refused when
   * a field it sends changed elsewhere since, and the shelf is refreshed before this resolves
   */
  change: (game: Game, fields: Partial<LibraryFields> | null, opened?: EntryFields | null, also?: ChangeAlso) => Promise<boolean>;
}

function useLibraryState(): Library {
  const client = useQueryClient();
  const query = useQuery(libraryQuery());
  const changing = useRef(new Set<number>());
  const streamDirty = useRef(false);
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => createClient({ url: window.location.origin, EventSource: SessionEvents }).onChange(change => {
    if (change.action === 'discovery.configure') {
      // another client chose a new year: the next round uses it
      void client.invalidateQueries({ queryKey: keys.discoverSettings });
      void client.invalidateQueries({ queryKey: ['recommendations'], refetchType: 'none' });
      return;
    }
    if (change.action && !/^(library\.|recommendation\.|category\.|game\.backfill$)/.test(change.action)) return;
    if (changing.current.size) {
      streamDirty.current = true;
      return;
    }
    void client.invalidateQueries({ queryKey: libraryKey });
    void client.invalidateQueries({ queryKey: ['recommendations'] });
    void client.invalidateQueries({ queryKey: ['detail'] });
    void client.invalidateQueries({ queryKey: ['fit'] });
    // a change from another client leaves Recall and Compare stale the way his own does
    void client.invalidateQueries({ queryKey: keys.recall, refetchType: 'none' });
    void client.invalidateQueries({ queryKey: keys.compare, refetchType: 'none' });
    client.removeQueries({ queryKey: compareNextQuery().queryKey, type: 'inactive' });
  }), [client]);

  const apply = useCallback(async (game: Game, edit: Edit): Promise<{ ok: boolean; inverse?: Edit }> => {
    const id = game.igdbId;
    const replace = (entry: Entry | undefined) => client.setQueryData<Entry[]>(libraryKey, entries => {
      if (!entries) return undefined;
      const index = entries.findIndex(item => item.game.igdbId === id);
      if (index < 0) return entry ? [...entries, entry] : entries;
      if (!entry) return entries.filter(item => item.game.igdbId !== id);
      return entries.map((item, position) => position === index ? entry : item);
    });
    if (!client.getQueryData<Entry[]>(libraryKey) || changing.current.has(id)) return { ok: false };
    changing.current.add(id);
    setPending(new Set(changing.current));
    try {
      await client.cancelQueries({ queryKey: libraryKey });
      const before = client.getQueryData<Entry[]>(libraryKey)?.find(entry => entry.game.igdbId === id);
      const draft = edit.kind === 'save' ? { ...initialFields, ...before, ...edit.fields, game }
        : edit.kind === 'restore' ? { ...edit.snapshot, game } : undefined;
      replace(draft);
      const result = await save(game, before, edit).catch(error => {
        replace(before);
        throw error;
      });
      replace(result.entry);
      invalidateAfterChange(client, id);
      return { ok: true, inverse: result.inverse };
    } catch (error) {
      streamDirty.current = true;
      throw error;
    } finally {
      changing.current.delete(id);
      setPending(new Set(changing.current));
      if (!changing.current.size && streamDirty.current) {
        streamDirty.current = false;
        void client.invalidateQueries({ queryKey: libraryKey });
      }
    }
  }, [client]);

  const change = useCallback(async (game: Game, fields: Partial<LibraryFields> | null, opened?: EntryFields | null, also?: ChangeAlso) => {
    const before = client.getQueryData<Entry[]>(libraryKey)?.find(entry => entry.game.igdbId === game.igdbId);
    const message = fields ? describeChange(game, opened === undefined ? before : opened ?? undefined, fields) : `Removed ${game.name} from your shelf.`;
    try {
      const { ok, inverse } = await apply(game, fields ? { kind: 'save', fields, opened } : { kind: 'remove' });
      if (!ok) return false;
      notify.saved(message, inverse && (async () => {
        try {
          if (!(await apply(game, inverse)).ok) return false;
          await also?.undo();
          return undoneLine(game, inverse);
        } catch (error) {
          notify.error(`Couldn’t undo the change to ${game.name}. ${errorMessage(error)}`);
          return false;
        }
      }));
      return true;
    } catch (error) {
      if (failureCode(error) === 'library_changed' && fields) {
        notify.error(`${game.name} changed somewhere else while you had it open, so nothing was saved. Your draft is kept: check it and save again.`);
        // the caller keeps his draft against the newer entry, so have it in the cache before answering
        await client.refetchQueries({ queryKey: libraryKey }).catch(() => undefined);
        return false;
      }
      notify.error(`Couldn’t ${fields ? 'save' : 'remove'} ${game.name}. ${errorMessage(error)}`);
      return false;
    }
  }, [apply, client]);

  const entries = useMemo(() => query.data ?? [], [query.data]);
  const byId = useMemo(() => new Map(entries.map(entry => [entry.game.igdbId, entry])), [entries]);
  return useMemo(() => ({ query, entries, byId, pending, change }), [query, entries, byId, pending, change]);
}

const LibraryContext = createContext<Library | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  return <LibraryContext.Provider value={useLibraryState()}>{children}</LibraryContext.Provider>;
}

/** the whole library: entries, index, pending saves, change, and the query's state */
export function useLibrary(): Library {
  const library = useContext(LibraryContext);
  if (!library) throw new Error('useLibrary needs a LibraryProvider above it.');
  return library;
}

export const useEntries = () => useLibrary().entries;
export const useLibraryIndex = () => useLibrary().byId;
export const useEntry = (igdbId: number | undefined) => {
  const byId = useLibraryIndex();
  return igdbId === undefined ? undefined : byId.get(igdbId);
};
export const usePending = () => useLibrary().pending;
export const useChange = () => useLibrary().change;
