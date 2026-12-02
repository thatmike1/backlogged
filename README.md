# Backlogged

A local game library that learns from your ratings, skips, drops and wants. Discover suggests games with reasons from your shelf, and Recall deals short batches to rate.

## Run locally

Use Node 22.18 or newer. From the project root:

```sh
npm ci
npm run build
npm start
```

Open [Backlogged](http://127.0.0.1:1370/). The server binds to `127.0.0.1`. For Vite hot reload, use `npm run dev` and open Vite's printed address. The Vite proxy and API both honor `BACKLOGGED_PORT`. Set `BACKLOGGED_DB` and `BACKLOGGED_PORT` together when running a disposable development setup.

The first run copies `backlogged.db` to the ignored `data/backlogged.db` if needed. The server opens an existing runtime copy in place and creates a sibling `*.pre-metadata-*.db` SQLite snapshot before adding the metadata table. Set `BACKLOGGED_DB` and `BACKLOGGED_PORT` when running against a separate database copy. Keep all working copies and backups out of Git.

Reading and editing saved games works offline. A discovery pick still in the running server’s cache can also be saved without IGDB. For IGDB search, new games and metadata backfills, add `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` to the ignored `.env`. [Twitch setup](docs/api-setup.md#step-1-create-a-twitch-developer-account) covers registering an app and getting credentials. Backlogged keeps OAuth tokens in memory and refreshes them as needed.

## The rating scale

On 2 Dec 2026 every stored rating moved down one point: the old 10s are 9s, and a 10 is kept for a game that earns it afterwards. The server does this on open, once per database, like the metadata migration: it writes a sibling `*.pre-rating-shift-*.db` snapshot (mode 600), records every original rating in the `rating_shift` table, subtracts one (never below 1) and marks the database in `migrations`, all in one transaction. `updated_at` does not change. A new database is born on the new scale, and the committed seed is already shifted. Everything that reads the scale takes it from `src/scale.mjs`: the tiers and their labels, status words, the `progress` steps, and the thresholds `NEUTRAL_RATING`, `FAVORITE_RATING`, `CANON_RATING`, `LOVED_RATING` and `LOW_RATING`.

To undo it on one database, stop the server and run `npm run db:undo-rating-shift -- path/to/library.db` (the default is `BACKLOGGED_DB`, then `data/backlogged.db`). The command opens the file as it is: it never creates, seeds, migrates or shifts a database, and it refuses (exit 1, file unchanged) unless the database is marked shifted, saying what it found instead. A database that was never shifted, such as a restored old backup, stays as it is and still shifts on its next normal open. Each rating is judged by its value, not by when its row was saved: a rating that still equals what the shift made of its recorded original goes back to that original exactly (an original 1.5 that became 1 returns to 1.5), and any other rating was set on the new scale and moves up one, capped at 10. A note or hours edit never changes how a rating comes back. It writes a `*.pre-rating-unshift-*.db` snapshot first, checks the shift marker again under the write lock so two overlapping runs cannot both apply, and marks the database undone, so the shift never runs again on it. The thresholds moved with the data, so undoing also means reverting the commit "taste, discovery and the evals read rating thresholds from the scale module", or setting the constants in `src/scale.mjs` back to the old scale: `NEUTRAL_RATING` 7.5, `FAVORITE_RATING` 8, `CANON_RATING` 10, `LOVED_RATING` 9, `LOW_RATING` 6. The tiers in the same file were drawn for the new scale too.

## Run behind a proxy

Locally nothing signs in: the server and its doors answer on loopback only. To serve it from another address, such as a docker bridge behind a reverse proxy that does its own sign-in, set:

- `BACKLOGGED_HOST`: the address to bind, for example `172.18.0.1`
- `BACKLOGGED_PUBLIC_URL`: the page's public address, so its host and origin pass the doors' guard
- `BACKLOGGED_AGENT_KEY`: agents send it as `Authorization: Bearer <key>`
- `BACKLOGGED_PAGE_KEY`: the proxy adds it as `X-Backlogged-Page-Key` only after its own sign-in let the browser through, and strips any copy the client sent

Keys are at least 32 characters. The server refuses to bind beyond loopback without one.

## CLI, HTTP and MCP

All three use the same validated actions. The running server's [setup page](http://127.0.0.1:1370/setup) generates the CLI and MCP setup commands. To use the CLI directly:

```sh
mkdir -p ~/.local/bin
curl -fsS http://127.0.0.1:1370/cli/backlogged.mjs -o ~/.local/bin/backlogged.mjs
node ~/.local/bin/backlogged.mjs actions
node ~/.local/bin/backlogged.mjs library.list --status played --min-rating 8
node ~/.local/bin/backlogged.mjs game.search --query Celeste
node ~/.local/bin/backlogged.mjs discovery.get --limit 6
node ~/.local/bin/backlogged.mjs game.backfill
```

Backfill fetches expanded game metadata for library entries in batches and preserves personal fields. The CLI waits for the result. Add `--no-wait` to get the job ID immediately.

For an agent, use `http://127.0.0.1:1370/mcp` as a streamable HTTP MCP endpoint. Claude Code users can register it with:

```sh
claude mcp add --transport http backlogged http://127.0.0.1:1370/mcp
```

See the [HTTP contract](server/CONTRACT.md) for action names and inputs. The server publishes the complete catalog at [`/api/actions`](http://127.0.0.1:1370/api/actions) and the OpenAPI document at [`/api/openapi.json`](http://127.0.0.1:1370/api/openapi.json).

## Verification

```sh
npm run build
npm test
npm run eval:taste
npx playwright install chromium
npm run test:e2e
```

The browser suite uses a separate build, an in-memory library, synthetic IGDB responses and a fresh loopback port per test. With an installed Chromium binary, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its path. To capture the live app at the three design widths, run `npm run shots` with the app serving the published seed labels. Capture refuses a shelf with newer personal data. See the [taste evaluation](docs/run/taste-eval.md) for scores and limits. With a backfilled working database, `npm run eval:taste:robust` also checks held-out franchises.
