# Backlogged actions

The server listens on `http://127.0.0.1:1370`. Use `POST /api/actions/<name>` with `Content-Type: application/json` and the input object as the body. Responses are `{ "result": ... }` or `{ "error": { "code": "...", "message": "..." } }`. MCP replaces dots with underscores in action names, at `POST /mcp`.

| Action | Flat input | Result |
| --- | --- | --- |
| `library.list` | `{ status?, minRating?, maxRating?, search?, genres?, categories? }` | Library entries, each with `game` and `categories` (legacy shape) |
| `library.update` | `{ igdbId, status?, userRating?, notes?, hoursPlayed? }` | Updated library entry with game and categories |
| `library.add` | `{ igdbId, status?, userRating?, notes?, hoursPlayed? }` | Library entry with game and categories. New entries default to `backlog` |
| `library.remove` | `{ igdbId }` | `{ removed: boolean }` |
| `game.search` | `{ query, limit? }` | IGDB game records |
| `game.detail` | `{ igdbId }` | `{ game, library }`. `library` is null for games outside the library |
| `game.backfill` | `{ limit?, refresh? }` | oneset job. Read it with `job.get { id, wait? }` |
| `recommendation.log` | `{ igdbId, context? }` | `{ id }` |
| `recommendation.respond` | `{ id, response }` | Updated recommendation with game |
| `recommendation.history` | `{ limit? }` | Recommendations with game, newest first |

Library statuses are `backlog`, `playing`, `played`, `dropped`, `wishlist`, and `skipped`. Omit a field to preserve it on update. Send `null` to clear the rating, notes, or hours. Ratings run from 1 to 10. Hours are nonnegative. Release dates are Unix seconds. Metadata fields include `artworks`, `screenshots`, `keywords` and `playerPerspectives` as arrays, with art and screenshots returned as image URLs.

Other actions cover library statistics (`library.stats {}`), local title search (`game.local-search { query }`), IGDB discovery (`game.discover { type?, genre?, limit? }`), and category management (`category.list {}`, `category.create { name, description?, color? }`, `category.tag { igdbId, categoryId, enabled? }`).

IGDB game results include developer and franchise names and separate critic and community ratings when available. `game.backfill` returns `{ requested, updated, missing }` from the completed job. `missing` lists IDs IGDB did not return. By default backfill skips games that already have expanded metadata. Send `refresh: true` to fetch those again.

For taste actions, extend the registry with `createBackloggedRegistry(store, { extend: (store) => tasteActions(store) })`. All registered actions share HTTP, CLI, MCP, validation and change events.
