# Backlogged

## Library mode

Use the local oneset actions for Mike's game library. Open [README.md](README.md) if the server is down or MCP needs configuring. [The HTTP contract](server/CONTRACT.md) has the action inputs. The CLI accepts dotted names and MCP uses underscores.

1. Identify the game with `library_list` or `game_search`. Use the IGDB ID from the matching title. If two editions are plausible, confirm which one Mike meant.
2. Add with `library_add`, or edit a saved game with `library_update`. When Mike says he played it, use `played` and save the score, note, or hours he gave. Keep his note wording and omit fields he left alone. Check the returned entry.
3. Get new picks with `discovery_get`. Use its reason and source rating when explaining a pick. `taste_profile` summarizes the library signals and `recall_batch` deals unlisted games by favorites, year, or genre. Check `recommendation_history` before making a suggestion in chat, then use `recommendation_log` and `recommendation_respond` for picks you actually gave and outcomes Mike reported.

Normal use goes through the actions. Development uses an ignored working database under `data/` and an isolated copy for write checks. The root `backlogged.db` is the published seed. Keep new ratings, notes, backups, and credentials local.

## Issue Tracking with Beads (bd)

This project uses beads (`bd`) for issue tracking instead of markdown files. Use the local `bd` CLI directly via bash - never use MCP tools for beads operations.

### Why Beads

- dependency-aware issue tracking (issues chained like beads)
- persists across compaction cycles via git-backed JSONL
- agents can query ready work and orient themselves quickly
- automatically file issues for discovered work as you go

### Key Commands

```bash
bd list                     # list all issues
bd list --status open       # filter by status (open, in_progress, blocked, closed)
bd ready                    # show issues ready to work on (no blockers)
bd show <issue-id>          # show issue details
bd create "title" -t task   # create issue (-t: bug, feature, task, epic, chore)
bd update <id> --status in_progress
bd close <id> --reason "done"
bd dep add <id> <blocker-id>  # add dependency
bd stats                    # project statistics
```

### Workflow

1. **starting work**: run `bd ready` to find unblocked issues
2. **claim work**: `bd update <id> --status in_progress`
3. **discover related work**: create new issues with `bd create`, link with `bd dep add`
4. **complete work**: `bd close <id> --reason "description"`

### Priority Levels

- 0 = highest (critical)
- 1 = high
- 2 = medium (default)
- 3 = low
- 4 = lowest

### Database Location

- `.beads/` directory contains the SQLite database
- auto-syncs with `.beads/issues.jsonl` (committed to git)
- no manual export/import needed
