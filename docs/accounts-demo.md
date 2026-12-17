# Backlogged accounts demo

**Run `npm run demo` from this checkout, then open [http://localhost:1374/](http://localhost:1374/).** Use the exact hostname for passkeys. The demo accounts are **Puzzlebird** (puzzles), **Pitlane** (racing and shooters), and **Moonmoth** (platformers). Choose one to enter in one click, or choose **Create an account** for an empty shelf with a real localhost passkey. Switch shelves from **Account → Sign out**. Ctrl+C stops the demo. Demo shelves and new demo accounts reset on restart.

## What changed

- `882079f` adds account ownership to the library, categories, links, Compare votes, recommendation history and historical ratings. The catalog stays shared. The offline migration snapshots the database, preserves the original rows and IDs, and sets aside the existing shelf for a verified owner. The operator assigns it explicitly by name after the intended owner registers. Undo restores the snapshot to a fresh filename, keeping the migrated file for reconciliation.
- `71ae9c5` adds passkey registration, sign-in, additional passkeys, export and passkey-confirmed deletion. Passkey verification follows Font Tinder’s one-time challenge and hashed-session pattern, using SimpleWebAuthn. HTTP, CLI, MCP and change streams route by the signed-in account. Each account can issue, replace and revoke one bearer key. Authenticated requests have body and rate limits. Bulk metadata backfill and its job reader are absent from the account server.
- The same commit adds the signed-out page, Account settings and the SVG used by the favicon and app manifest. Cached personal data and deferred Recall items live for one signed-in document. The browser removes the old unscoped IndexedDB cache and clears the old “later” list. A session marker ties delayed writes and stream reconnects to the account that opened the page. A library edit also drops a stale prefetched Compare pair, so an account can Compare immediately after rating its first games.
- The demo commit adds the loopback runner and these instructions. It copies catalog columns from a temporary copy of the seed into memory. The runner invents the accounts, notes, hours, scores and votes. It uses local fonts and title tiles, so it needs neither an IGDB key nor a connection to an image host.

## Does it work

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed. |
| `npm test` | 101 passed. The account tests exercise reads and writes across HTTP, generated CLI, MCP and the change stream, including stale session markers, same-game edits, cross-account IDs, export, erasure cascades, revocation and rate limits. The migration test compares row values on a copy of the published seed, checks the reserved owner and foreign keys, claims the shelf, and restores a separate legacy copy. |
| `npm run build` | Passed. Vite printed a bundle-size advisory and dependency annotation warnings. |
| `npm run test:e2e` | 27 passed in the installed Chromium. The new flow enrolled two virtual passkeys in the same browser, added and rated games, showed personalized Discover results, recorded a Compare vote, and cleared the first shelf from a second open tab on sign-out. The second account signed in to an empty shelf, rated the same game independently, exported its own rating and deleted itself. Its key stopped working. The first passkey still opened the first shelf with both original ratings. |
| `npm run demo` | Started at `http://localhost:1374/`. All three demo buttons worked with outbound browser requests blocked. They produced different Discover lists, recommended and unrated Recall entries, and Compare pairs. The local process was stopped after verification. |
| Signed-out, sign-up and Shelf | Inspected screenshots at 1440 × 940 and 390 × 844. They use the existing Backlogged typography, controls and shelf lanes. I shortened the search placeholder so it fits alongside Account on the phone-width header. |
| Production demo access | A separate local production start with a migrated seed copy and a test demo environment flag returned 404 for demo sign-in, 401 for a signed-out action catalog, and no demo profiles in its session response. The demo entry point itself refused `NODE_ENV=production`. |

The checks used seed copies or invented test fixtures. Physical-device passkeys, installation from the web manifest, real IGDB requests, a large concurrent audience and the actual production proxy and database remain untested. No deployment was made.

## What Mike decides

Review in this order.

1. **Isolation and migration.** Trace the account ID from the credential through the dispatch, SQL, stream and browser session changes. Check the operator-only claim and the snapshot rollback on a representative backup before a cutover. The migrated primary database erases deleted accounts and their credentials, sessions and keys. Decide how deployments expire older snapshots and honor deletions after a restore.
2. **Auth and demo separation.** Verify that the normal server cannot receive the demo account map, and that localhost demo sessions cannot become public sessions. Review passkey verification, the session marker on Compare’s delayed writes, credential rechecks on stream delivery, and the passkey-confirmed delete path. The UI offers a second passkey. Loss of every passkey has no recovery path.
3. **Agent and server load.** The bearer key grants full library read/write access. Decide if the first public version should enable it or expose a smaller tool list. Check the production proxy’s peer limits and large-library Compare latency. Current limits are in-process and use the socket peer, so a proxy can group all its users into one budget.
4. **Public name and catalog.** Choose the public hostname before issuing passkeys because changing the relying-party hostname can require new credentials. Check the intended public catalog and cover use before opening sign-ups. The demo uses no provider connection.

### Name inventory

- User-facing name and marks live in `web/index.html`, `web/src/backlogged/{shell,account}.tsx`, `web/src/backlogged/{use-title,session,api}.ts`, `web/src/main.tsx`, and the filenames and manifest labels in `web/public/`. Also check export filenames and auth relying-party labels in `server/account-auth.ts`, server/demo output, and generated setup, CLI, skill and MCP metadata in `server/account-doors.ts`.
- For a full internal rename, check workspace names in the three `package.json` files and lockfile, the `web/src/backlogged/` directory and its imports, `BACKLOGGED_*` environment names and npm scripts, the session and challenge cookies and session header, old-cache cleanup keys, seed/runtime paths, temp-file prefixes, test and evaluation scripts, and docs and design fixture generators. Consider compatibility for old cookie and IndexedDB cleanup, scripts pointing to existing files, and generated CLI credentials under the old config directory. `git grep -ni backlogged` and `git ls-files` catch the textual and filename references.
- Outside this checkout, the local deployment recipe names the service and backup units, paths and current domain under `projects/backlogged-vps/`. The Everything connector names the integration in `projects/pkm-redo/connector/src/{games,server}.js`. DNS, proxy routes, public links and anything consuming the old agent configuration also need a cutover decision.

## Where things are

The branch is `accounts`, based on `main` at `3015f23`. Start with [server/account-doors.ts](../server/account-doors.ts), [src/db/accounts.ts](../src/db/accounts.ts), [web session handling](../web/src/backlogged/session.ts), and [the browser test](../tests/e2e/accounts.spec.ts). [README.md](../README.md) has the migration, claim and rollback commands. [server/demo.ts](../server/demo.ts) holds the three demo shelves.
