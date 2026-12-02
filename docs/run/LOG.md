# Night 1

All times are Europe/Prague. The run is on `night-1` in the laptop checkout.

## 00:57 · Run started

- Reviewed the approved 1600px slice and the old app review. The live shelf will use one horizontal row per tier with an explicit grid toggle. Discover will be the landing page. The tier palette, hung DynaPuff scores, black note tape, and hard-shadow controls come from the slice.
- Started the oneset foundation, design comps, and offline taste model in parallel. The lead owns the first working shelf and rate flow.
- Opened [draft PR #2](https://github.com/thatmike1/backlogged/pull/2). T3 linked the PR. Its issue linker tried to look up the Bead ID on GitHub and could not resolve it. Milestone updates go directly to `ccChat-general-jwhj.39`.
- Seed object `911c03ac5981bececab0c314da69a9e004e835bd` matches the checked-out root DB. The ignored working copy matched it byte-for-byte before backend work began. Risk before database changes: back up the runtime copy and use additive migrations. All browser write checks will use a separate ignored copy.
- Public screenshots will use the already-published seed only or synthetic examples. The runtime DB, backups, logs, token cache, and new personal data stay local.

## 01:06 · First checkpoint

- The laptop serves the production React build at `http://127.0.0.1:1370/`. The shelf showed all 189 seed games. The new row layout scrolls horizontally per tier and can expand one tier at a time.
- Chromium against a separate seed copy verified opening Deathloop's cover rating, saving 8.5, reading it again after reload, changing Played to Playing and undoing it, and using `/` to find and add Cocoon from live IGDB, then undoing the add. The 2560px, 1600px and 390px shelf had no document overflow. [Popover](checkpoint-1.png) and [width checks](shots/) show the actual app.
- `npm run build` and the five action/migration tests passed. The generated oneset CLI backfilled 189 of 189 games on the live copy with no missing IDs. Read-only SQLite comparisons showed that all library, category, category membership and recommendation history rows still match the seed. The seed object hash is unchanged.
- The isolated action server and browser checks wrote only to ignored data. Local startup and build emit a `tsx` deprecation warning on Node 26 and an old Browserslist data warning. Neither stopped the checks.
- Next: integrate the offline model, candidate pool, Discover and Recall, then recheck the first checkpoint in a fresh Sol review.
