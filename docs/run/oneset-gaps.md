# oneset 0.2.0 in Backlogged

| Tried | Result | Wish |
| --- | --- | --- |
| Mount actions at `POST /api/action/<name>` with flat input | The built-in mount accepts flat JSON at `POST /api/actions/<name>`. The public `base` option changes the prefix for all doors. Backlogged uses the native route and `{ result }` envelope. | A configurable action path for apps with an existing HTTP contract. |
| Replace the original local Commander CLI with oneset | The server generated `/cli/backlogged.mjs`, which listed and called actions on a disposable instance. The package exports the server generator, and the CLI discovery flow starts from a running server. | A package entry point for locally installed app CLIs that use the same catalog and argument handling without a download. |
| Run metadata backfill through the downloadable CLI | `long: true` started a job and the CLI waited for its result. A direct HTTP caller has to handle the `202 { job }` envelope and ask `job.get` for the outcome. | Export a typed result and job decoder for apps building their own fetch wrapper. `oneset/client` already handles polling for users of the package browser client. |
| Use Vite's local API proxy alongside the mounted production UI | The loopback guard compares origins against the server's port. The production UI is same-origin. For development the server explicitly allows Vite on ports 5173 and 5174. | A documented example for a local development proxy that preserves the browser's Origin header. |
| Run `game.backfill --limit 2 --refresh` | Boolean fields use the same value-pair syntax as other fields. `--refresh true` works and `--refresh` reports a missing value. | Put a boolean example directly in generated action help. |
