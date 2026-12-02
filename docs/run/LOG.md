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

## 01:20 · Discover, Recall and game details are wired

- Discover uses the same oneset action as scripts and agents. A live read on port 1370 returned six unlisted ranked games with rated-game reasons and a separate wildcard. Recall supports favorites, year and genre. Game details lead back into discovery through related titles and linked fit evidence.
- Added development port alignment, a load guard against editing an incomplete list, conditional field-scoped undo, exact remove/restore snapshots, and oneset live change handling. The new action regressions passed. The browser regression suite is being completed against a separate in-memory library.
- The first integrated capture passed viewport checks for all four routes at 2560px, 1600px and 390px. The capture script checked that the served labels and notes match the published seed before writing public files. The 12 design comps are also checked in.
- The enriched fixed-fold judge scored 0.776 AUC / 0.695 NDCG@10 against the same seed labels. Independent behavioral and visual reviews are in progress.
- A plain background shell launch was reaped after the command ended. The loopback app now runs in its own session with stdout in ignored `data/server-1370.log`; health stayed green in a separate command.
- Risk before removing obsolete frontend files: the live router now uses `web/src/backlogged/` only. Check import references, remove the disconnected Express-era UI and its unused dependencies, and run build and browser regressions. Git retains the old implementation in `main`.

## 01:26 · Candidate and test fixes

- The design review found alternate editions of already saved Hitman, GTA V, and The Witcher 3 in the initial Discover captures. Added IGDB version-parent matching, a narrow edition-title fallback, and a two-picks-per-franchise cap on ranked picks. The wildcard prefers a separate franchise when available. Reviews also prompted shorter featured titles, filled Want it buttons, and one reason per source game.
- Before refreshing cached metadata for the two new IGDB identifiers, took a second backup of the ignored working database. This changes game metadata only and needs no schema migration. The seed and personal tables are compared again afterward.
- The first seven-browser-test run verified a generated oneset CLI add and rate updating an open shelf through the event stream. A concurrent Vite rebuild produced transient 404s during a test-worker run, so Playwright now builds and serves a separate bundle in ignored `data/`.

## 01:34 · Review regressions and scale checks pass

- A second Sol review reproduced two problems. Cached picks needed an IGDB lookup to save, and related games selected by shared metadata disappeared after saving. Saves now use the same validated catalog cache. The fit action reports already saved related IDs, and the page moves cards into the shelf or rejected lane. Both cases passed browser and action tests.
- The finished first pass passed build and typecheck, 31 unit/action/judge tests, and all 9 Playwright checks. A second CLI backfill returned 189 updated and no misses. Independent real Discover reads returned six ranked games with named reasons, a distinct wildcard, and none of the previously duplicated alternate editions.
- The reviewed screens and the synthetic 546-game shelf were captured at 2560px, 1600px and 390px. The shelf automatically uses compact covers at scale. Each tier stays one row by default and opens the optional grid in pages of 36. Narrow screens put the nav at the bottom and give covers a full-width row under the tier label. Phone layout was checked in Chromium emulation.
- The [franchise-held-out judge](taste-robustness.md) produced byte-identical output twice. The live blend scored 0.728 AUC / 0.611 NDCG@10, compared with genre’s 0.620 / 0.519. There were zero known linked groups split across those folds. Keep the 0.30 public prior for now because halving it hurt the played-only comparison.

## 01:47 · Discovery variety and full live round trip

- A generated oneset CLI searched live IGDB, added Cocoon and rated it 8.5 on an isolated seed copy. The open browser shelf saw both changes without a reload, and the cover popover showed the same 8.5. The real shelf stayed at 189 games with its original personal fields.
- The first four live Discover picks now span four games or franchises, up from two groups in the first four. Alternate editions with Java or Bedrock suffixes are filtered even when IGDB omits a version parent. The wildcard prefers unfamiliar franchises and checks obvious sequel titles as a fallback. The sample after the change had six ranked picks plus a wildcard and named reasons on all seven. It took 2.749s cold and 0.203–0.217s warmed after the catalog filled.
- After two cards on a phone-width viewport, Discover puts the wildcard above the remaining picks. All four live routes and the 546-game fixture passed width and screenshot checks again. The revised notes and hours editor passed save and undo checks in the open dialog.
- The [ridge experiment](taste-experiments.md) reached 0.675 AUC / 0.520 NDCG@10 on the main franchise holdout. The existing blend scored 0.728 / 0.611. Kept the existing blend. The new offline script and tests reproduce both comparisons.
- Cleanup before replacing draft captures: the untracked `portfolio-*` and `compact-final-*` frames from this pass are superseded by `night-1-*` and `full-shelf-546-*`. Remove only those superseded local captures after checking their replacements.

## 01:50 · Ranked order and conflicting evidence

- The ranking review reproduced two more issues: regrouping by 10s could undo the API’s diverse first four, and negative matches looked like positive picks. Discover now keeps the server order. A conflicting match shows its low-rated source when one is available, and weaker positive evidence is marked as a loose match.
- Build, 36 unit checks and 11 Playwright cases passed. The added browser case verifies the exact first four against the returned API order and checks the named low-rating reason on a negatively scored title. Both offline judges reproduced their earlier metrics and recorded the matching scorer digest.
- Refreshed the current screenshots at 2560px, 1600px and 390px. The next check is a clean install in an ignored directory. Remove just that scratch directory afterward.

## 01:55 · Clean checkout verified

- Installed dependencies in a clean archive from the pushed branch. Node 22.23.4 built it and passed 36 unit/action/judge checks and all 11 Chromium cases. Node 26.8.1 built the same clean archive and passed the 36 checks. Its credential-free test server copied the seed, reported healthy, served the React shelf, and returned 189 library rows. Removed the clean-install scratch directory after the run.
- The current `night-1` draft is up to date. The app remains on the laptop loopback address. The final visual review and live checks are due before the 09:00 handback.

## 08:04 · Morning review and visual fixes

- Port 1370 stayed healthy at checks around 02:53, 04:53 and 07:53. The live server process was still the same one at 07:53. SQLite returned `ok` from `PRAGMA quick_check`, metadata covered all 189 games, and the personal tables matched the published seed. The seed object matched `origin/main`.
- The morning live reads returned six ranked games, a distinct wildcard with named evidence, and eight unlisted cards each in the year, genre and favorites Recall modes. MCP advertised 22 actions. An isolated MCP round trip then searched live IGDB, added Cocoon and rated it, and both changes appeared on the open shelf through the event stream.
- The final Opus review confirmed the earlier design fixes and found that 103 saved matches buried the new picks on Dishonored’s detail page. The default saved and rejected strips now show up to 12 related covers, and expansion is explicit. Newly saved and rejected cards remain at the start of their strip. A Sol check reproduced a hidden new card when the strip had already been scrolled. The strip now returns to the start on that action. The same reproduction suite passed all six checks afterward. The live Dishonored page put the new lane at y=967 on a 1600×1000 viewport.
- Added a right-edge hint on horizontal shelf rows, corrected the theme reason wording, filled the available width on Discover’s second row at 1600, and warmed the catalog before refreshing captures. At 320×640, 390×512 and 390×844, touch emulation kept the bottom tabs and rating dialog in the viewport. Escape restored focus to the cover.
- The final changes passed build, typecheck, 36 unit/action/judge checks and 11 Playwright cases. The new app and 546-game fixture shots are current at 2560px, 1600px and 390px. Physical phone hardware was outside this run.

## 09:00 · Handoff verified

- At 09:00 CET the same loopback server was still running at `http://127.0.0.1:1370/`. Health returned OK, the library returned 189 games, and the working database passed SQLite `quick_check` with metadata on every game.
- Compared the working personal tables to the published seed again. Library entries, categories, links and recommendation history still match. Git reports no seed changes against `origin/main`, and `.env` and `data/` have no tracked files.
- The production build and the 36 unit/action/judge checks, 11 project browser cases and six focused review checks passed on the final code. The local app stays running. [Draft PR #2](https://github.com/thatmike1/backlogged/pull/2) is ready for Mike’s merge decision.
