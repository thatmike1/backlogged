# Backlogged

A private game library that learns from your ratings, skips, drops and wants. Discover suggests games with reasons from your shelf, and Recall deals short batches to rate.

## Run locally

Use Node 22.18 or newer. From the project root:

```sh
npm ci
npm run demo
```

Open [the demo](http://localhost:1374/). Choose Puzzlebird, Pitlane or Moonmoth, or create a blank account with a passkey. The catalog comes from the seed and the demo uses local title tiles for covers. Each run starts with the same invented data. Stop it with Ctrl+C. See the [accounts handoff](docs/accounts-demo.md) for what to try and what was checked.

For an ordinary account server, run `npm run build` then `npm start` and open [Backlogged](http://localhost:1370/). The server binds to `127.0.0.1` and creates a fresh account database at `data/accounts.db`. For Vite hot reload, `npm run dev` serves the page at `http://localhost:5173`. Both backends honor `BACKLOGGED_DB` and `BACKLOGGED_PORT`.

Add `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` to an ignored `.env` for live IGDB lookup. [Twitch setup](docs/api-setup.md#step-1-create-a-twitch-developer-account) covers registering an app and getting credentials. Reading and editing already saved games work without those keys. Add a second passkey in Account while you still have one available. Losing access to all of your passkeys means losing access to the account.

## Move a single-library database

Stop every writer before migrating a runtime copy. The command creates a private SQLite snapshot beside the file and keeps the original shelf reserved until the operator explicitly assigns it. It refuses, changing nothing, a library that has not yet run the rating shift and the drifted-not-dropped move. Prepare such a file first: `prepare` runs those migrations, each of which writes its own snapshot beside the file.

```sh
npm run db:accounts -- prepare path/to/runtime.db
npm run db:accounts -- migrate path/to/runtime.db
```

Start the account server with `BACKLOGGED_DB` pointing at the migrated file. Create a blank account with a passkey. After confirming the intended account name, stop the server again and assign the original shelf and its history.

```sh
npm run db:accounts -- claim path/to/runtime.db verified-account-name
```

To roll back, restore the snapshot to a new filename and point the previous release at that file. Keep the migrated file so you can reconcile later edits.

```sh
npm run db:accounts -- undo path/to/runtime.pre-accounts-….db path/to/restored.db
```

## The rating scale

On 2 Dec 2026 every stored rating moved down one point: the old 10s are 9s, and a 10 is kept for a game that earns it afterwards. The single-library server did this on open, once per database: it writes a sibling `*.pre-rating-shift-*.db` snapshot (mode 600), records every original rating in the `rating_shift` table, subtracts one (never below 1) and marks the database in `migrations`, all in one transaction. `updated_at` does not change. A new database is born on the new scale, and the committed seed is already shifted. Everything that reads the scale takes it from `src/scale.mjs`: the tiers and their labels, status words, the `progress` steps, and the thresholds `NEUTRAL_RATING`, `FAVORITE_RATING`, `CANON_RATING`, `LOVED_RATING` and `LOW_RATING`.

To undo it on a single-library database, stop the server and run `npm run db:undo-rating-shift -- path/to/library.db` (the default is `BACKLOGGED_DB`, then `data/backlogged.db`). The command opens the file as it is: it never creates, seeds, migrates or shifts a database, and it refuses (exit 1, file unchanged) unless the database is marked shifted, saying what it found instead. A database that was never shifted, such as a restored old backup, stays as it is and still shifts on its next normal open. Each rating is judged by its value, not by when its row was saved: a rating that still equals what the shift made of its recorded original goes back to that original exactly (an original 1.5 that became 1 returns to 1.5), and any other rating was set on the new scale and moves up one, capped at 10. A note or hours edit never changes how a rating comes back. It writes a `*.pre-rating-unshift-*.db` snapshot first, checks the shift marker again under the write lock so two overlapping runs cannot both apply, and marks the database undone, so the shift never runs again on it. The thresholds moved with the data, so undoing also means reverting the commit "taste, discovery and the evals read rating thresholds from the scale module", or setting the constants in `src/scale.mjs` back to the old scale: `NEUTRAL_RATING` 7.5, `FAVORITE_RATING` 8, `CANON_RATING` 10, `LOVED_RATING` 9, `LOW_RATING` 6. The tiers in the same file were drawn for the new scale too.

## Account server and agents

For a reverse proxy, set `BACKLOGGED_PUBLIC_URL` to the exact HTTPS origin and preserve its Host header. Keep the backend on loopback or a private network via `BACKLOGGED_HOST`. The hostname is the passkey relying-party ID. The old deployment-wide agent and proxy keys must be unset.

Set `BACKLOGGED_TRUSTED_PROXY_IP` to the exact socket IP of a proxy that overwrites incoming `X-Forwarded-For` with a single client IP. The rate limiters use the socket peer for all other requests. Recheck this setting if the proxy moves or changes its forwarding policy.

Agent keys and the MCP, CLI and setup routes are off by default. `BACKLOGGED_AGENT_ACCESS=1` enables per-account keys with library read/write access. The old shared key does not work with account mode.

On start the account server adds any personal table a newer release introduced (`library_settings`, which holds the year Discover starts from) to an existing account database. It only creates empty tables, never changes existing rows, and does nothing on a database that already has them. The release before it ignores the extra table, so rolling back needs no database step.

For the existing VPS, follow the [accounts cutover and rollback runbook](docs/accounts-cutover.md).

Create an agent key in Account and copy it when shown. Send it as `Authorization: Bearer <key>` to the HTTP or MCP door. Create a replacement to rotate it, or revoke it in Account. The [setup page](http://localhost:1370/setup) generates CLI and MCP configuration for the running origin. See the [action contract](server/CONTRACT.md) for inputs and behavior. The account server does not expose bulk metadata backfill.

## Verification

```sh
npm run build
npm test
npm run eval:taste
npm run test:e2e
```

The browser suite uses a separate build, in-memory libraries, synthetic IGDB responses and fresh loopback ports. Account tests use Chromium’s virtual passkey authenticator. With an installed Chromium binary, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its path. See the [taste evaluation](docs/run/taste-eval.md) for scores and limits. With a backfilled working database, `npm run eval:taste:robust` also checks held-out franchises.
