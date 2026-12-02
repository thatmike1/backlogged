// keeps the library (and the first round of picks) in IndexedDB, so a return visit paints at once
// and revalidates quietly. library.list is about 1 MB of JSON, past what localStorage takes safely.
// every step fails silently: a broken or full store only costs the instant first paint.
import { dehydrate, hydrate, type QueryClient } from '@tanstack/react-query';
import { persistedRoots } from './queries';

const databaseName = 'backlogged';
const storeName = 'cache';
const recordKey = 'queries';
// bump when a persisted response changes shape, so an old copy is dropped instead of rendered
const version = 2;
const maxAge = 14 * 24 * 3600 * 1000;

interface Saved {
  version: number;
  savedAt: number;
  state: ReturnType<typeof dehydrate>;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let database: Promise<IDBDatabase> | undefined;
function db() {
  database ??= open();
  return database;
}

async function read(): Promise<Saved | undefined> {
  const store = (await db()).transaction(storeName).objectStore(storeName);
  return new Promise((resolve, reject) => {
    const request = store.get(recordKey);
    request.onsuccess = () => resolve(request.result as Saved | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function write(saved: Saved) {
  const store = (await db()).transaction(storeName, 'readwrite').objectStore(storeName);
  store.put(saved, recordKey);
}

/** fills the client from the last visit; gives up after `timeout` ms so a slow store never holds the page */
export async function restoreCache(client: QueryClient, timeout = 500) {
  try {
    const saved = await Promise.race([read(), new Promise<undefined>(resolve => setTimeout(resolve, timeout))]);
    if (saved?.version === version && Date.now() - saved.savedAt < maxAge) hydrate(client, saved.state);
  } catch {
    // no IndexedDB (private mode, blocked): start cold
  }
}

/** writes the persisted queries after each change, at most once a second */
export function persistCache(client: QueryClient) {
  let timer: number | undefined;
  const save = () => {
    timer = undefined;
    const state = dehydrate(client, {
      shouldDehydrateQuery: query => query.state.status === 'success'
        && persistedRoots.has(String(query.queryKey[0]))
        // only the first round of picks; later rounds depend on wildcards seen this visit
        && (query.queryKey[0] !== 'recommendations' || (query.queryKey[1] as unknown[]).length === 0),
    });
    void write({ version, savedAt: Date.now(), state }).catch(() => {});
  };
  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    if (!persistedRoots.has(String(event.query.queryKey[0]))) return;
    timer ??= window.setTimeout(save, 1000);
  });
  return () => {
    unsubscribe();
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
