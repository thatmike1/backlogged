# Backlogged accounts cutover on the VPS

Start after Mike's go. The first deployment keeps `games.thatmike1.dev` behind its existing owner gate while Mike registers his Backlogged passkey and claims his shelf. Opening registration to strangers is a separate switch.

The current `ccChat-general/projects/backlogged-vps/deploy.sh` targets the legacy service and restarts it with the shared keys. Use the steps below for the accounts branch. Keep the existing app directory, environment, database and Caddy route as the return path.

## Deploy privately

1. **Stage a clean release from `origin/accounts`.** On the desktop, check out the pushed commit and build it in a clean checkout. Use one Bash session for the commands in this step. The SSH calls create and populate a new release directory on the VPS.

   ```bash
   set -euo pipefail
   cd /mnt/ssdswag/backlogged-accounts
   git fetch origin accounts
   release=$(git rev-parse --verify origin/accounts)
   test "$(git rev-parse HEAD)" = "$release"
   test -z "$(git status --porcelain)"
   npm run build
   box=root@46.224.84.191
   app=/opt/backlogged-accounts/$release
   ssh "$box" "install -d -m 755 /opt/backlogged-accounts && mkdir -m 755 '$app'"
   git archive "$release" | ssh "$box" "tar -xf - -C '$app'"
   rsync -az web/dist/ "$box:$app/web/dist/"
   ssh "$box" "cd '$app' && npm ci --include=dev --no-audit --no-fund"
   printf 'release=%s\n' "$release"
   ```

2. **Stop the legacy writer, back up, migrate a separate database, and start accounts.** In the same desktop shell, run `ssh -t "$box" "env RELEASE=$release bash --noprofile --norc"`. Run the following in that root shell. This pauses Backlogged and its backup timer, writes a private SQLite backup, installs systemd drop-ins, starts the new release, and reloads Everything's connector with its own key. It leaves the legacy paths in place. If any command fails after stopping the writer, use the rollback below before retrying.

   ```bash
   set -euo pipefail
   umask 077
   [[ "$RELEASE" =~ ^[0-9a-f]{40}$ ]]
   app=/opt/backlogged-accounts/$RELEASE
   state=/var/lib/backlogged/accounts-$RELEASE
   legacy=/var/lib/backlogged/backlogged.db
   db=$state/backlogged.db
   test -x "$app/node_modules/.bin/tsx"
   test -s "$app/web/dist/index.html"
   test -s "$legacy"
   test ! -e "$state"
   test ! -e /etc/systemd/system/backlogged.service.d/80-accounts.conf
   test ! -e /etc/systemd/system/backlogged-backup.service.d/80-accounts.conf
   test ! -e /etc/systemd/system/pkm-connector.service.d/80-backlogged-accounts.conf
   test ! -e /etc/backlogged-connector-accounts.env
   caddy_ip=$(docker inspect -f '{{(index .NetworkSettings.Networks "messscribe_default").IPAddress}}' messscribe-caddy-1)
   /usr/bin/node -e 'if (require("node:net").isIP(process.argv[1]) !== 4) process.exit(1)' "$caddy_ip"

   systemctl stop backlogged-backup.timer backlogged-backup.service backlogged
   install -d -o backlogged -g backlogged -m 700 "$state" "$state/backups"
   runuser -u backlogged -- python3 - "$legacy" "$state/pre-cutover.db" <<'PY'
   import os, sqlite3, sys
   os.umask(0o077)
   with sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True) as source:
       with sqlite3.connect(sys.argv[2]) as target:
           source.backup(target)
           assert target.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
   PY
   cp -p "$state/pre-cutover.db" "$db"
   cd "$app"
   runuser -u backlogged -- ./node_modules/.bin/tsx scripts/accounts-db.ts migrate "$db"

   connector_key=$(/usr/bin/node -e 'console.log("bl_" + require("node:crypto").randomBytes(32).toString("base64url"))')
   printf '%s' "$connector_key" | runuser -u backlogged -- /usr/bin/node --input-type=module -e '
     import { readFileSync } from "node:fs";
     import { createHash } from "node:crypto";
     import { DatabaseSync } from "node:sqlite";
     const key = readFileSync(0, "utf8");
     const db = new DatabaseSync(process.argv[1]);
     const owner = db.prepare("SELECT id FROM accounts WHERE name IS NULL").get();
     if (!owner || !/^bl_[A-Za-z0-9_-]{43}$/.test(key)) throw new Error("Missing reserved account or connector key");
     db.prepare("INSERT INTO agent_keys VALUES (?, ?)").run(owner.id, createHash("sha256").update(key).digest("hex"));
     db.close();
   ' "$db"
   printf 'BACKLOGGED_AGENT_KEY=%s\n' "$connector_key" > /etc/backlogged-connector-accounts.env
   unset connector_key

   install -d -m 755 /etc/systemd/system/{backlogged,backlogged-backup}.service.d
   cat > /etc/systemd/system/backlogged.service.d/80-accounts.conf <<UNIT
   [Service]
   WorkingDirectory=$app
   ExecStart=
   ExecStart=$app/node_modules/.bin/tsx server/index.ts
   UnsetEnvironment=BACKLOGGED_AGENT_KEY BACKLOGGED_PAGE_KEY
   Environment=NODE_ENV=production
   Environment=BACKLOGGED_DB=$db
   Environment=BACKLOGGED_TRUSTED_PROXY_IP=$caddy_ip
   Environment=BACKLOGGED_AGENT_ACCESS=0
   Environment=BACKLOGGED_OWNER_CONNECTOR_IP=46.224.84.191
   UNIT
   cat > /etc/systemd/system/backlogged-backup.service.d/80-accounts.conf <<UNIT
   [Service]
   UMask=0077
   ExecStart=
   ExecStart=/usr/bin/node --no-warnings /opt/backlogged-deploy/backup.mjs $db $state/backups 30
   UNIT
   install -d -m 755 /etc/systemd/system/pkm-connector.service.d
   cat > /etc/systemd/system/pkm-connector.service.d/80-backlogged-accounts.conf <<UNIT
   [Service]
   EnvironmentFile=/etc/backlogged-connector-accounts.env
   UNIT
   systemctl daemon-reload
   systemctl start backlogged
   curl --retry 8 --retry-connrefused --retry-delay 1 -fsS -H 'Host: games.thatmike1.dev' http://172.18.0.1:8119/api/health
   systemctl start backlogged-backup.service
   systemctl start backlogged-backup.timer
   systemctl restart pkm-connector
   (cd /opt/pkm-connector && /usr/bin/node --env-file=/etc/backlogged-connector-accounts.env --input-type=module -e '
     import { createGames } from "./src/games.js";
     const shelf = await createGames({ key: process.env.BACKLOGGED_AGENT_KEY }).list({});
     if (shelf.count < 1) throw new Error("Everything could not read the reserved shelf");
     console.log("Everything game tools can read the reserved shelf.");
   ')
   ```

   The backend binds to the bridge, but the host rewrites the connector source address. The owner connector setting names the peer observed on the backend side of the TCP connection. Recheck both ends with `ss -nt 'sport = :8119 or dport = :8119'` while a local connection is open if routing changes.

   The accounts backup directory is owned by `backlogged`. The legacy backup unit failed on Dec 3 and 4 because its destination was root-owned. The first new backup must succeed before moving on.

3. **Register and claim.** Mike opens [games.thatmike1.dev](https://games.thatmike1.dev/), signs through the existing owner gate and creates a Backlogged account. Confirm the exact name from Account, and leave the new shelf empty. In the VPS shell from step 2, replace the example argument below with that confirmed name. This brief stop gives the operator claim exclusive access. The claim requires a passkey on the named account and an empty shelf and history.

   ```bash
   systemctl stop backlogged-backup.timer backlogged-backup.service backlogged
   runuser -u backlogged -- ./node_modules/.bin/tsx scripts/accounts-db.ts claim "$db" 'confirmed-account-name'
   systemctl start backlogged
   systemctl start backlogged-backup.timer
   ```

   Reload and check one known rating, note, category, Compare result and an Account export. Sign out of Backlogged and sign in again with the new passkey. From a separate unsigned browser, check that the owner gate still redirects navigation and that direct requests for library data fail. Check the service journal and run `systemctl start backlogged-backup.service` once the clock has advanced beyond the previous backup's timestamp. The Everything connector uses the private bridge and its new key throughout enrollment and after claim. The claim transfers the key with the shelf. The public host strips bearer credentials and public agent features stay disabled.

## Open registration after a separate go

- Keep `BACKLOGGED_AGENT_ACCESS=0` for the first public release. The flag currently grants full library read/write access to the bearer. For a later opt-in, decide which tools and catalog fields to expose first, and keep the existing Everything connector on the private bridge.
- The [IGDB business FAQ](https://api-docs.igdb.com/#business-related-faq) encourages serving cached data to users and calls for permanent, visible attribution in its commercial partnership guidance. Account now links to IGDB. My reading is that free sign-ups alone do not trigger a commercial partnership. Before opening the existing catalog and cover display to strangers, ask IGDB to confirm this use, its refresh and removal expectations, and the intended coverage of its image terms. See section 2 of `ccChat-general/scratch/backlogged-public/report.md` for the distinction between IGDB's FAQ, Twitch's agreement, and artwork permissions. Ask about agent redistribution separately before exposing those tools.
- Keep the scheduled backup unit's limit of 30 copies. Set a deletion and restore policy before admitting other accounts. A snapshot can contain deleted accounts and old session or agent tokens. Any restore of a public database needs deletion reconciliation and credential review before serving it. The pre-cutover files are operator-only legacy data and need a separate removal date once the rollback window ends.
- The current Caddy listener is the DNS target and the Caddyfile has no upstream `trusted_proxies`. Caddy overwrites untrusted [`X-Forwarded-For` values](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults). The app only accepts a single IP from the configured Caddy socket peer. If Docker reassigns Caddy's IP, update the drop-in and restart Backlogged. If another proxy is added in front of Caddy, recheck the forwarding policy before reopening.
- To switch the site, save its current marked block privately, then replace only that site's body in `/opt/messscribe/Caddyfile` with the block below. Preserve the file inode because Docker mounts this file directly. Validate with `docker exec messscribe-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, then reload with `docker exec messscribe-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`. Restore the old block and reload if validation, reload or smoke checks fail. The existing `ccChat-general/projects/pkm-redo/gate/deploy/sites.py` and its deployment checks still manage this hostname. Update them to leave the public block alone and stop expecting an owner redirect at this host before making the public switch persistent.

   ```caddyfile
   games.thatmike1.dev {
       encode zstd gzip
       reverse_proxy 172.18.0.1:8119 {
           header_up -Authorization
           header_up -X-Backlogged-Page-Key
       }
       header X-Robots-Tag "noindex, nofollow"
   }
   ```

   Anonymous `GET /` and `GET /api/health` should return 200. Anonymous `GET /api/actions` should return 401, and `GET /setup` and `POST /mcp` should return 404. Verify Mike's new passkey still opens his shelf. Create and delete a disposable second account and verify it starts empty.

## Roll back to single-user

During the private cutover, Caddy still has its original owner gate. If public registration was opened, restore that site's saved gated block and validate/reload Caddy first. After public use, tell users the service is paused and preserve the accounts database so new edits can be recovered. The legacy server only understands Mike's pre-cutover data.

On the VPS as root, run these steps. They switch the service and backup target back to the original paths and repair the legacy backup directory's ownership.

```bash
set -euo pipefail
systemctl stop backlogged-backup.timer backlogged-backup.service backlogged
rm -f /etc/systemd/system/{backlogged,backlogged-backup}.service.d/80-accounts.conf
rm -f /etc/systemd/system/pkm-connector.service.d/80-backlogged-accounts.conf
rm -f /etc/backlogged-connector-accounts.env
install -d -o backlogged -g backlogged -m 700 /var/lib/backlogged/backups
systemctl daemon-reload
systemctl start backlogged
curl --retry 8 --retry-connrefused --retry-delay 1 -fsS http://172.18.0.1:8119/api/health
systemctl start backlogged-backup.service
systemctl start backlogged-backup.timer
systemctl restart pkm-connector
```

If the legacy path needs recovery, restore the verified `pre-cutover.db` to a new filename next to it, with mode 0600 and owner `backlogged`, and point the legacy service and backup unit at that filename with a drop-in. The migration's own `*.pre-accounts-*.db` also supports the [offline `undo` command](../README.md#move-a-single-library-database). Verify the gated shelf and the Everything connector with their original credentials. Keep the accounts DB and its backups private until any writes since the cutover are reconciled.

## Rehearsal record

On Dec 4 the local test used a fresh SQLite online backup streamed from a read-only VPS connection. Migrating and claiming with a fixture passkey preserved every original column value in 233 shelf entries (104 ratings, 150 nonempty notes), 102 Compare votes, five categories, zero category assignments, 23 recommendations, 102 historical ratings and the shared catalog. We spot-checked three recent ratings, notes, votes and categories. A separate undo restored all original rows, schema and sequences. SQLite integrity and foreign-key checks passed. The fixture passkey exercised the offline claim only.

A local Caddy 2.11.7 test ran the real proxy and accounts server. Rotating a forged forwarded address hit one client's limit, and another actual client address had its own budget. VPS passkey enrollment and the public route are checked at their respective cutovers.
