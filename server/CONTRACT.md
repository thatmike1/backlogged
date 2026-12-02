# Backlogged actions

The server listens on `http://127.0.0.1:1370`. Use `POST /api/actions/<name>` with `Content-Type: application/json` and the input object as the body. Responses are `{ "result": ... }` or `{ "error": { "code": "...", "message": "..." } }`. MCP replaces dots with underscores in action names, at `POST /mcp`.

| Action | Flat input | Result |
| --- | --- | --- |
| `library.list` | `{ status?, minRating?, maxRating?, vibe?, search?, genres?, categories? }` | Library entries, each with `game` and `categories` (legacy shape) |
| `library.update` | `{ igdbId, status?, userRating?, notes?, progress?, hoursPlayed?, expected? }` | Updated library entry with game and categories |
| `library.add` | `{ igdbId, status?, userRating?, notes?, progress?, hoursPlayed?, ifAbsent? }` | Library entry with game and categories. New entries default to `backlog` |
| `library.remove` | `{ igdbId, expected?, returnSnapshot? }` | `{ removed: boolean, snapshot? }` |
| `library.restore` | `{ igdbId, snapshot }` | Restored original library entry, including dates and ID |
| `game.search` | `{ query, limit? }` | IGDB game records |
| `game.detail` | `{ igdbId }` | `{ game, library }`. `library` is null for games outside the library |
| `game.backfill` | `{ limit?, refresh? }` | oneset job. Read it with `job.get { id, wait? }` |
| `recommendation.log` | `{ igdbId, context? }` | `{ id }` |
| `recommendation.respond` | `{ id, response }` | Updated recommendation with game |
| `recommendation.history` | `{ limit? }` | Recommendations with game, newest first |

Library statuses are `backlog`, `playing`, `played`, `dropped`, `wishlist`, and `skipped`. `progress` says how far he got, beside the status: `tried`, `abandoned`, `drifted`, `finished`, `replayed`, or `null` when he hasn't said. The server stores it as given; the page pairs it with a status (`statusForProgress` in `src/scale.mjs`). Omit a field to preserve it on update. Send `null` to clear the rating, notes, progress, or hours. Ratings run from 1 to 10. `library.list` with `vibe: true` keeps only vibe ratings, scores on games whose status is not `played`, `playing` or `dropped`. Hours are nonnegative. Release dates are Unix seconds. Metadata fields include `artworks`, `screenshots`, `keywords` and `playerPerspectives` as arrays, with art and screenshots returned as image URLs.

Other actions cover library statistics (`library.stats {}`), local title search (`game.local-search { query }`), IGDB discovery (`game.discover { type?, genre?, limit? }`), and category management (`category.list {}`, `category.create { name, description?, color? }`, `category.tag { igdbId, categoryId, enabled? }`).

IGDB game results include developer and franchise names and separate critic and community ratings when available. `game.backfill` returns `{ requested, updated, missing }` from the completed job. `missing` lists IDs IGDB did not return. By default backfill skips games that already have expanded metadata. Send `refresh: true` to fetch those again.

Compare refines ratings from "which did you enjoy more" votes. The model is in [docs/compare-model.md](../docs/compare-model.md).

| Action | Flat input | Result |
| --- | --- | --- |
| `comparison.next` | `{ avoid?: [igdbId, igdbId] }` | `{ pair: { left, right } \| null, votes, skips, ratedGames, message }`. Cards carry no ratings |
| `comparison.vote` | `{ left, right, outcome }` with outcome `left`, `right`, `equal` or `skip` | `{ id, votes, skips, ratedGames }`. Both games need a rating |
| `comparison.undo` | `{}` | `{ undone: { id, outcome, pair } \| null, votes, skips, ratedGames }`. Removes the latest vote or skip |
| `comparison.standings` | `{}` | `{ games: [{ rank, igdbId, name, userRating, calibrated, strength, uncertainty, votes }], ... }` |

Votes live in their own `comparisons` table; ratings are never rewritten by them.

Discover, Recall, taste profile and game-fit inputs are in the [discovery contract](../discovery/CONTRACT.md). All registered actions share HTTP, CLI, MCP, validation and change events.

`library.add` accepts `ifAbsent: true` to refuse a duplicate. `library.update` and `library.remove` accept an optional `expected` block with field values to compare atomically before saving. For example, an update that undoes a rating can require the ID and the rating it is undoing while leaving notes alone. A conflict returns `409 library_changed`. `library.remove` with `returnSnapshot: true` returns a snapshot for `library.restore`, which refuses to replace a newer entry. A snapshot without `progress`, from a client older than the field, restores with `progress: null`.
