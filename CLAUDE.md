# Backlogged

For library requests, use the actions on the local server. [README.md](README.md) has the startup and MCP setup commands. [server/CONTRACT.md](server/CONTRACT.md) has action names, inputs and results.

- Read the library before suggesting games. Check recommendation history for earlier suggestions and outcomes. Treat skipped entries as games to exclude.
- Identify games by IGDB ID from search or library results. Confirm the match with Mike if duplicates, remasters or editions make it ambiguous.
- When Mike says he played a game, use `played` unless he supplies a different status. Preserve omitted ratings, notes and hours. Only log recommendations you actually made and outcomes Mike gave.
- For development, add shared actions in `src/actions.ts`. Register taste actions through `createBackloggedRegistry(store, { extend })`. The built React app and oneset routes share the loopback server in `server/index.ts`.
- Treat `backlogged.db` at the root as a seed. Use `data/backlogged.db` for normal runs and a disposable copy for write verification. Keep credentials, backups and runtime data local.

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
