# Discovery actions

Use the action envelope and HTTP/MCP paths from `server/CONTRACT.md`. All IDs in these actions are IGDB IDs. `Game` uses the flat public metadata returned by `game.search`.

| Action | Input | Result |
| --- | --- | --- |
| `discovery.get` | `{ limit?, excludeIds? }` | `{ ranked: Pick[], wildcard: Pick \| null, source, message }` |
| `discovery.settings` | `{}` | `{ fromYear }` |
| `discovery.configure` | `{ fromYear }` | `{ fromYear }` |
| `taste.profile` | `{}` | `{ libraryCount, ratedCount, favorites, topGenres, topThemes }` |
| `discovery.fit` | `{ igdbId }` | `{ game: Game \| null, reasons: Reason[], confidence, evidence, tasteScore, cautions: Reason[], similar: Game[], relatedLibraryIds: number[], source, message }` |
| `recall.batch` | `{ mode: 'genre', genre, limit?, excludeIds? }`, `{ mode: 'year', year, limit?, excludeIds? }`, `{ mode: 'favorites', limit?, excludeIds? }`, or `{ mode: 'recommended', limit?, excludeIds? }` | `{ games: Game[], source, message }`. Recommended mode returns unanswered `recommendation.log` entries for games not on the shelf, each game with `recommendation: { id, context }` |
| `recall.unrated` | `{ limit?, excludeIds? }` | `{ entries, rate, clarify }`: shelf games without a rating, played first, then playing, dropped and backlog. Each entry has `ask: 'rate' \| 'clarify'`. Wishlist and skipped games are left out |

A `Pick` has `{ id, game, score, tasteScore, qualityScore, confidence, evidence, reasons, cautions, kind, reasonMessage }`. `kind` is `ranked` or `wildcard`. `confidence` is `low` or `moderate`. `evidence` has `{ matchingGames, support, agreement }`. Each `Reason` has `{ text, kind, feature, source: { id, name, rating } }`. A reason with `kind: 'similarGames'` cites a direct IGDB link to a favorite. `reasonMessage` explains negative or sparse evidence and is `null` when the pick has supported positive reasons. Negative taste evidence can include rated-game cautions. A wildcard is a distinct pick and can be absent.

`source` is `live`, `cache`, `mixed`, or `unavailable`. `message` is a nullable user-facing string for missing metadata, no matches, or incomplete results. Game fit may cite a low rating as a caution when its overall taste evidence is negative. The related library IDs keep saved and rejected titles in their lanes. A fit without a game has `confidence: 'low'`, `evidence: null` and `tasteScore: null`.

`favorites` contains `{ igdbId, name, userRating, coverUrl }` for up to 12 played or playing games rated `FAVORITE_RATING` (7) or higher, from `src/scale.mjs`. `topGenres` and `topThemes` contain up to eight `{ name, count }` rows for those fields across all such games, including ones below the favorites display limit.

Discovery and Recall exclude saved games, historical recommendation rejects, and alternate editions of those games. Discover only offers games IGDB lists on PC (Microsoft Windows) and first released in or after the library's `fromYear` (`fitsDiscover` in `discovery/catalog.ts`). The year is 2000 until `discovery.configure` sets another whole year from 1970 to the current one, stored per library; Recall keeps console-only and older games, since it asks about games already played. Discover draws its first four picks from different known franchises when possible and allows up to two ranked picks per franchise overall. The wildcard prefers a series outside the ranked picks and rated favorites, using IGDB franchises and obvious sequel titles as signals. A cached candidate can be saved through `library.add` during an IGDB outage if its metadata is still in the running server’s cache. Pass `excludeIds` for cards you have already shown in a session. Save Recall swipes through `library.add` with `status: 'skipped'`, `'wishlist'`, or `'played'`, and an optional `userRating` for Played. For undo of a swipe that created an entry, call `library.remove` with that IGDB ID and use `expected` to avoid erasing a later edit. Swipes use the library entry as their source of truth.

`limit` defaults to 5 ranked picks for Discover and 12 cards for Recall. The maximum is 24. `excludeIds` holds up to 500 IDs. Recall's genre uses an IGDB genre name with case-insensitive matching. The year uses the first release date in UTC.

The app refits taste from the current library on every discovery request. Public candidate queries share a bounded in-process cache with a 30-minute freshness window. Actions wait up to 2.5 seconds for IGDB and use available query or SQLite metadata when a fetch is slow. One shared IGDB client spaces request starts by 270 ms and caps open requests at six within the server process. [IGDB rate limits](https://api-docs.igdb.com/#rate-limits)

Run synthetic action tests with `node_modules/.bin/tsx --test discovery/actions.test.ts`. Run `node_modules/.bin/tsx discovery/smoke.ts` from the repository root to verify the configured IGDB app and runtime database. The smoke opens SQLite read-only and prints counts, sources, and cold discovery timing.
