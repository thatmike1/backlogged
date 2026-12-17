# Backlogged actions

The local origin is `http://localhost:1370`. Agent calls use `Authorization: Bearer <account key>`. Use `POST /api/actions/<name>` with `Content-Type: application/json` and the input object as the body. Responses are `{ "result": ... }` or `{ "error": { "code": "...", "message": "..." } }`. MCP replaces dots with underscores in action names, at `POST /mcp`.

| Action | Flat input | Result |
| --- | --- | --- |
| `library.list` | `{ status?, minRating?, maxRating?, vibe?, search?, genres?, categories? }` | Library entries, each with `game` and `categories` (legacy shape) |
| `library.update` | `{ igdbId, status?, userRating?, notes?, progress?, hoursPlayed?, expected? }` | Updated library entry with game and categories |
| `library.add` | `{ igdbId, status?, userRating?, notes?, progress?, hoursPlayed?, ifAbsent? }` | Library entry with game and categories. New entries default to `backlog` |
| `library.remove` | `{ igdbId, expected?, returnSnapshot? }` | `{ removed: boolean, snapshot? }` |
| `library.restore` | `{ igdbId, snapshot }` | Restored library entry with original dates and a fresh row ID |
| `game.search` | `{ query, limit? }` | IGDB game records |
| `game.detail` | `{ igdbId }` | `{ game, library }`. `library` is null for games outside the library |
| `recommendation.log` | `{ igdbId, context? }` | `{ id }` |
| `recommendation.respond` | `{ id, response, expected? }` | Updated recommendation with game. `response: null` reopens it; `expected` refuses with `409 recommendation_changed` unless the current response matches |
| `recommendation.history` | `{ limit? }` | Recommendations with game, newest first |

Library statuses are `backlog`, `playing`, `played`, `dropped`, `wishlist`, and `skipped`. `progress` says how far he got, beside the status: `tried`, `abandoned`, `drifted`, `finished`, `replayed`, or `null` when he hasn't said. The server stores it as given; the page pairs it with a status (`statusForProgress` in `src/scale.mjs`): `abandoned` goes with dropped, `drifted`, `finished` and `replayed` with played. Drifting off is not dropping, and the taste model reads a dropped game marked `drifted` by its rating alone, like a played one. Omit a field to preserve it on update. Send `null` to clear the rating, notes, progress, or hours. Ratings run from 1 to 10. `library.list` with `vibe: true` keeps only vibe ratings, scores on games whose status is not `played`, `playing` or `dropped`. Hours are nonnegative. Release dates are Unix seconds. Metadata fields include `artworks`, `screenshots`, `keywords` and `playerPerspectives` as arrays, with art and screenshots returned as image URLs.

Other actions cover library statistics (`library.stats {}`), local title search (`game.local-search { query }`), IGDB discovery (`game.discover { type?, genre?, limit? }`), and category management (`category.list {}`, `category.create { name, description?, color? }`, `category.tag { igdbId, categoryId, enabled? }`).

IGDB game results include developer and franchise names and separate critic and community ratings when available. The account server omits bulk metadata backfill and its job reader. The catalog and metadata are shared. Personal actions, comparison history, recommendations and change events are scoped to the authenticated account.

Compare refines ratings from "which did you enjoy more" votes, so it only takes games that are rated and played (status `played`, `playing` or `dropped`); vibe ratings stay out. The model is in [docs/compare-model.md](../docs/compare-model.md).

| Action | Flat input | Result |
| --- | --- | --- |
| `comparison.next` | `{ avoid?: [igdbId, igdbId] }` | `{ pair: { left, right } \| null, ahead, votes, skips, ratedGames, message }`. Cards carry no ratings |
| `comparison.vote` | `{ left, right, outcome, showing?: [igdbId, igdbId] }` with outcome `left`, `right`, `equal` or `skip` | `{ id, votes, skips, ratedGames, pair, ahead, message, promote }`. `promote` is `{ igdbId, name, userRating, calibrated, wins, losses }` when this vote made a game rated 9 up qualify for a promotion to 10 (docs/compare-model.md, "Promoting to 10"), else null; it never changes a rating. Both games need a rating (`404 not_rated`) and a played status (`409 not_played`) |
| `comparison.undo` | `{ id? }` | `{ undone: { id, outcome, pair } \| null, ahead, votes, skips, ratedGames }`. Removes the latest vote or skip; `ahead` belongs to `undone.pair`. With `id` (the `id` `comparison.vote` returned) it removes that vote only: when it is not the latest (another client voted since, or it is already undone), nothing is removed and the call fails with `409 not_latest_vote`. Without `id` it takes the latest vote in this account |
| `comparison.standings` | `{}` | `{ games: [{ rank, igdbId, name, userRating, calibrated, strength, uncertainty, votes, promotable }], ... }`. `promotable` marks a game that qualifies for a promotion to 10 |

Votes live in their own `comparisons` table; ratings are never rewritten by them.

`ahead` is `{ left, right, equal, skip }`: for each answer to `pair`, the pair (same card shape) that `comparison.next` with `avoid` set to `pair` returns after that answer is recorded, or `null` when nothing would be left. It is `null` when `pair` is. The page shows `ahead[answer]` the moment he answers and posts the vote with `showing` set to it; the vote returns that pair as `pair` while it is still a fair question (two different played, rated games, not the pair just answered, never skipped), otherwise the server's own next pair, and `ahead` for whichever it returns. Callers that ignore `ahead`, `showing` and the vote's `pair` work as before.

Discover, Recall, taste profile and game-fit inputs are in the [discovery contract](../discovery/CONTRACT.md). All registered actions share HTTP, CLI, MCP, validation and change events.

`library.add` accepts `ifAbsent: true` to refuse a duplicate. `library.update` and `library.remove` accept an optional `expected` block with field values to compare atomically before saving. For example, an update that undoes a rating can require the ID and the rating it is undoing while leaving notes alone. A conflict returns `409 library_changed`. The page's rating panel sends only the fields he changed, each guarded by the value it had when the panel opened, so a change made elsewhere meanwhile is never overwritten unseen. `library.remove` with `returnSnapshot: true` returns a snapshot for `library.restore`, which refuses to replace a newer entry. It refuses with `422 note_too_long`, removing nothing, a game whose note is over the 20,000-character limit, which only the old single-library build could save, since Restore could not put it back. A snapshot without `progress`, from a client older than the field, restores with `progress: null`.
