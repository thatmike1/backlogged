# backlogged web: the shared pieces

Read this before building a page. Every piece below lives in `src/backlogged/`. A page uses these and does not make its own version.

## Toasts: `toast.tsx`

```ts
import { notify } from './toast';
notify.saved('Rated Hades 8.5.', async () => (await undoIt()) ? 'Undone: Hades is back as it was.' : false);
notify.info('No close calls left.');
notify.error('Couldn’t record the vote. Server said no.');
```

Toasts leave by themselves, pause while hovered, and stack. Undo replaces the same toast with the line your callback returns, with no further Undo. Say what actually happened, never just "Saved". Library saves already toast through `useLibrary().change`, so do not toast a save a second time. No page keeps an inline status line or an error `<p>` of its own. `<Toaster />` is mounted once in `app.tsx`.

## Data: `queries.ts`

Every read is a query-options factory: `libraryQuery`, `picksQuery(excludeIds)`, `wildcardQuery(passed)` (Discover's wildcard, a snapshot a library change never refetches), `detailQuery(id)`, `fitQuery(id)`, `recallBatchQuery(request)`, `unratedQuery(excludeIds)`, `compareNextQuery(avoid?)`, `standingsQuery()`, `searchQuery(q)`. The response types live there too.

```ts
const fit = useQuery(fitQuery(id));                      // a page
const batch = useQuery({ ...recallBatchQuery(request), placeholderData: keepPreviousData });
void client.prefetchQuery(compareNextQuery([a, b]));     // warm the next thing
```

The page and the prefetch share the key and stale time, so a prefetch is never thrown away. To convert a hand-rolled `useEffect` + `AbortController` + state load: delete all three and call `useQuery(factory(input))`. Keep the input in state, and the key follows it.

- `prefetchGame(client, id)`: a game page's detail and fit. `GameLink` calls it for you.
- `prefetchRoute(client, path)`: a page's first data. The nav calls it on hover.
- `prefetchPages(client)`: every page's first data, plus detail and fit for Discover's first picks, once the library is in and the browser is idle. `app.tsx` calls it.
- `prefetchPickPages(client)`: call it again after the picks change, since a cold fit takes about a second.
- Recall's first visit must ask for `firstRecallRequest`, and Unrated's for `unratedQuery(firstUnratedExcludes())`, or the idle prefetch misses.
- A library save refetches picks, the game's detail and every fit. It marks Recall and Compare stale without refetching them under him (`invalidateAfterChange` in `library.tsx`).

The page checks its session before mounting the data providers. Cache, Recall “later” flags, and Compare’s queued answers live in that signed-in document. Account changes reload the document, and requests from a replaced document carry its old session marker so the server can refuse them.

## The library: `library.tsx`

```ts
const { entries, byId, pending, change, query } = useLibrary();
const entry = useEntry(id);  // also: useEntries(), useLibraryIndex(), usePending(), useChange()
await change(game, { userRating: 8.5, status: 'played' });  // null removes the game; resolves to whether it saved
```

A rating panel passes a third argument, the entry it opened with (`null` when the game was not on the shelf): `change(game, fields, opened)`. The panel sends only the fields he changed from that entry, and the library guards each with its opening value, so a field changed elsewhere meanwhile is refused (`409 library_changed`, said in a toast) instead of overwritten, and a field he did not touch is never sent. After a refusal the panel keeps his draft and moves it onto the newer entry once the shelf has it, so a second Save is his deliberate choice. Callers without a panel leave `opened` off and are guarded by the cached entry, as before. When one answer also changes something besides the shelf, pass a fourth argument, `{ undo }`: the toast's Undo runs it after putting the shelf back, so one Undo takes back the whole answer (Recall reopens a suggestion this way).

Compare's answers outlive the page: `compare-deck.ts` keeps posting its queue (votes, undos, and an answer still held for its look-ahead) after the route closes, and `compareNextQuery` waits for that queue (`compare-outbox.ts`) before it asks the server, so the next visit shows the server's word. An undo names the vote it takes back, so the server refuses (`409 not_latest_vote`) rather than taking another client's.

Do not build `new Map(entries…)` in a page; `byId` is built once per change. Statuses, tiers, progress steps and their words come from `api.ts`, which re-exports `src/scale.mjs`. Never hard-code a status label, tier label or rating threshold.

## Links and covers: `game-link.tsx`, `cover.tsx`, `cover-row.tsx`

- `<GameLink gameId={id}>…</GameLink>` is the only way to link to `/game/:id`. It prefetches on a 90 ms hover, on focus and on touch start.
- `<CoverArt game={game} />` is the bare image. It holds its 3:4 box, fades in once loaded, and shows a cached image with no fade.
- `<Cover game={game} entry={entry} onRate={onRate} />` is a button that opens the rating panel. Leave `onRate` off and it is a `GameLink` to the game's page. `tag="Dropped"` replaces the rating badge, and `showYear` adds the year.
- `RatingBadge` marks a vibe rating (dashed, `~`) and a game finished more than once (`↻`), each with a text alternative.
- `<CoverRow restoreId="shelf-ten" className="…">{<li>…</li>}</CoverRow>` is the one horizontal row. It drags with the mouse with inertia, never opens a cover at the end of a drag, and shows a grab cursor and the right-edge fade only when it overflows. `restoreId` brings its scroll position back on Back. `wrap` turns it into a wrapped grid. The page sets gap, padding and item width.

## Picks: `picks.tsx`

A suggested game on Discover and on the game page uses `PickActions` (Add to wishlist, Not for me, Played it, which opens the rating panel set to played), `ReasonSentence` for why it is there, and `ShelfChip` for a shelf game named inside a sentence.

## Keys: `keys.ts`

```ts
if (ignoreShortcut(event)) return;               // typing, a panel open, or Alt/Meta/Ctrl held
if (ignoreShortcut(event, { ctrl: true })) return; // the page handles Ctrl+Z itself
```

A panel counts as open when any `dialog[open]` or any element with `data-shortcut-scope` is in the page. The non-modal rating panel sets that attribute while it is open.

## Skeleton: `skeleton.tsx`

`<Skeleton width="12rem" height="1em" />`, `<Skeleton aspectRatio="3 / 4" radius={7} />`, `<SkeletonText lines={3} />`. Give it the real thing's size so nothing shifts when the data lands. It stays invisible for the first 150 ms, then sweeps quietly. Use it only where prefetching cannot cover the wait.

## Motion: `style.css` tokens, `motion.ts`

CSS transitions do hover and press. Motion (`m.*` from `motion/react`, inside the app's `LazyMotion`, so plain `motion.*` throws) does layout: things entering, leaving and closing a gap.

- CSS: `--ease-out`, `--ease-in-out`, `--ease-drawer`, `--duration-press` (120 ms), `--duration-hover` (160 ms), `--duration-enter` (220 ms), `--duration-panel` (280 ms). `--lift` and `--sink` are how far a pressable moves; they are zero under reduced motion. Gate hover movement behind `@media (hover: hover) and (pointer: fine)`.
- TS: `ease`, `duration`, `spring` and `popIn` in `motion.ts` mirror the CSS. Change both together.
- `MotionConfig reducedMotion="user"` is set at the root.
- An offset shadow belongs only where a press moves into it: `.press-button` lifts on hover and sinks into its shadow on press. `.primary-button` is the ink variant of the same thing.

## Page titles and scroll

`useTitle('Shelf')` sets the tab title. `<ScrollRestoration />` in `app.tsx` restores the window's scroll on Back and Forward and starts a new navigation at the top, so pages never call `scrollTo`.

## CSS ownership

`style.css` holds tokens, base, shell, buttons, covers, cover row, skeleton, toasts and the lane tier colours (`.lane-ten` to `.lane-low`, `.tier-number`). Each page owns its own file: `shelf.css`, `discover.css`, `game-page.css`, `recall.css`, `compare.css`. Recall's tier preview borrows `.shelf-lane` from `shelf.css`.
