# Backlogged

A local React app for tracking games, browsing IGDB, and keeping a history of recommendations and their outcomes.

## Run locally

Use Node 22.18 or newer. From the project root:

```sh
npm ci
npm run build
npm start
```

Open [Backlogged](http://127.0.0.1:1370/). The server binds to `127.0.0.1`. For Vite hot reload, use `npm run dev` and open Vite's printed address. The default development proxy targets the API on port 1370.

The first run copies `backlogged.db` to the ignored `data/backlogged.db` if needed. The server opens an existing runtime copy in place and creates a sibling `*.pre-metadata-*.db` SQLite snapshot before adding the metadata table. Set `BACKLOGGED_DB` and `BACKLOGGED_PORT` when running against a separate database copy. Keep all working copies and backups out of Git.

Reading and editing cached games works offline. For IGDB search, new games and metadata backfills, add `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` to the ignored `.env`. [Twitch setup](docs/api-setup.md#step-1-create-a-twitch-developer-account) covers registering an app and getting credentials. Backlogged keeps OAuth tokens in memory and refreshes them as needed.

## CLI, HTTP and MCP

All three use the same validated actions. The running server's [setup page](http://127.0.0.1:1370/setup) generates the CLI and MCP setup commands. To use the CLI directly:

```sh
mkdir -p ~/.local/bin
curl -fsS http://127.0.0.1:1370/cli/backlogged.mjs -o ~/.local/bin/backlogged.mjs
node ~/.local/bin/backlogged.mjs actions
node ~/.local/bin/backlogged.mjs library.list --status played --min-rating 8
node ~/.local/bin/backlogged.mjs game.search --query Celeste
node ~/.local/bin/backlogged.mjs game.backfill
```

Backfill fetches expanded game metadata for library entries in batches and preserves personal fields. The CLI waits for the result. Add `--no-wait` to get the job ID immediately.

For an agent, use `http://127.0.0.1:1370/mcp` as a streamable HTTP MCP endpoint. Claude Code users can register it with:

```sh
claude mcp add --transport http backlogged http://127.0.0.1:1370/mcp
```

See the [HTTP contract](server/CONTRACT.md) for action names and inputs. The server publishes the complete catalog at [`/api/actions`](http://127.0.0.1:1370/api/actions) and the OpenAPI document at [`/api/openapi.json`](http://127.0.0.1:1370/api/openapi.json).

Run `npm test` for the action and migration checks. Run `npm run typecheck` for the TypeScript backend and `npm run build` for the backend check plus the React build.
