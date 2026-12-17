import { chmodSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openExisting, transaction } from "./index.js";
import { snapshotBeside } from "./rating-shift.js";
import { additions, columnAdditions, schema } from "./schema.js";

const migration = "accounts-v1";
export const legacyOwner = 1;

export const personalTables = [
  "library", "categories", "game_categories", "comparisons", "recommendation_log", "rating_shift", "library_settings",
] as const;

const accountSchema = `
  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE COLLATE NOCASE,
    webauthn_user_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE INDEX sessions_owner ON sessions(account_id);
  CREATE TABLE agent_keys (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE
  );
`;

export function hasAccounts(db: DatabaseSync) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'accounts'").get());
}

// derives the new tables from the legacy definitions so their checks and defaults survive the rebuild
function scopedTable(table: typeof personalTables[number]) {
  const match = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(\\n([\\s\\S]+?)\\n\\);`).exec(schema + additions);
  if (!match) throw new Error(`Missing schema for ${table}.`);
  const columns = match[1]
    .replace("UNIQUE(game_id)", "UNIQUE(account_id, game_id)")
    .replace("name TEXT UNIQUE NOT NULL", "name TEXT NOT NULL")
    .replace("PRIMARY KEY (game_id, category_id)", `PRIMARY KEY (account_id, game_id, category_id),
      FOREIGN KEY (account_id, category_id) REFERENCES categories(account_id, id) ON DELETE CASCADE`)
    .replace("library_id INTEGER PRIMARY KEY", "library_id INTEGER NOT NULL")
    .replace("name TEXT PRIMARY KEY", "name TEXT NOT NULL");
  const extra = table === "categories" ? ", UNIQUE(account_id, name), UNIQUE(account_id, id)"
    : table === "rating_shift" ? ", PRIMARY KEY(account_id, library_id)"
    : table === "library_settings" ? ", PRIMARY KEY(account_id, name)" : "";
  return `CREATE TABLE ${table} (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ${columns}${extra}
  ); CREATE INDEX ${table}_account ON ${table}(account_id);`;
}

// data migrations a single-library open runs; an account library would freeze whatever scale the file is on
const legacyDataMigrations = ["rating-shift", "drifted-not-dropped"] as const;

function refuseUnpreparedLegacy(db: DatabaseSync) {
  const has = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name));
  if (!has("library")) return;
  const done = has("migrations")
    ? new Set(db.prepare("SELECT name FROM migrations").all().map(row => String(row.name)))
    : new Set<string>();
  const missing = legacyDataMigrations.filter(name => !done.has(name));
  if (missing.length) {
    throw new Error(`This library has not run ${missing.join(" and ")}, so its ratings are still on the old scale. `
      + "Nothing was changed. Run npm run db:accounts -- prepare <database> first, then migrate.");
  }
}

/** run offline on a runtime database. the reserved owner has no credentials until an operator binds it */
export function migrateAccounts(db: DatabaseSync, filename: string | null) {
  if (hasAccounts(db)) return null;
  return transaction(db, () => {
    if (hasAccounts(db)) return null;
    refuseUnpreparedLegacy(db);
    // under the writer lock a second, read-only connection can snapshot the exact committed state
    const source = filename ? openExisting(filename, { readOnly: true }) : null;
    let snapshot: string | null = null;
    try {
      if (source && filename) snapshot = snapshotBeside(source, filename, "accounts");
    } finally {
      source?.close();
    }
    db.exec(schema + additions + accountSchema);
    for (const { table, column, definition } of columnAdditions) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      }
    }
    const hasLibrary = personalTables.some(table => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
    if (hasLibrary) db.prepare("INSERT INTO accounts (id) VALUES (?)").run(legacyOwner);
    for (const table of personalTables) db.exec(`ALTER TABLE ${table} RENAME TO old_${table}`);
    for (const table of personalTables) {
      const columns = db.prepare(`PRAGMA table_info(old_${table})`).all()
        .map(row => `"${String(row.name).replaceAll('"', '""')}"`).join(", ");
      db.exec(scopedTable(table));
      db.prepare(`INSERT INTO ${table} (account_id, ${columns}) SELECT ?, ${columns} FROM old_${table}`).run(legacyOwner);
    }
    // keep the high-water marks even when the most recently allocated rows were removed
    for (const table of ["library", "categories", "comparisons", "recommendation_log"]) {
      const old = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(`old_${table}`);
      if (old && typeof old.seq === "number") {
        const changed = db.prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?").run(old.seq, table);
        if (!changed.changes) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, old.seq);
      }
    }
    for (const table of [...personalTables].reverse()) db.exec(`DROP TABLE old_${table}`);
    if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Accounts migration failed foreign key checks.");
    db.prepare("INSERT INTO migrations (name, state) VALUES (?, 'applied')").run(migration);
    return { snapshot };
  });
}

/**
 * add the personal tables introduced after an account database was migrated (library_settings, 17 Dec 2026).
 * idempotent, and it only creates empty tables, so the account server runs it on every start
 */
export function upgradeAccounts(db: DatabaseSync) {
  if (!hasAccounts(db)) return;
  const missing = () => personalTables.filter(table => !db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(table));
  if (!missing().length) return;
  transaction(db, () => {
    for (const table of missing()) db.exec(scopedTable(table));
  });
}

/** transfer only the reserved library to a verified, empty account named by the operator */
export function claimLibrary(db: DatabaseSync, name: string) {
  transaction(db, () => {
    const target = db.prepare(`
      SELECT a.id FROM accounts a JOIN passkeys p ON p.account_id = a.id WHERE a.name = ?
    `).get(name)?.id;
    const reserved = db.prepare("SELECT 1 FROM accounts WHERE id = ? AND name IS NULL").get(legacyOwner);
    if (!reserved || typeof target !== "number") throw new Error("Need an unclaimed shelf and a verified account.");
    if (personalTables.some(table => db.prepare(`SELECT 1 FROM ${table} WHERE account_id = ? LIMIT 1`).get(target))) {
      throw new Error("The verified account must have an empty library and history.");
    }
    db.exec("PRAGMA defer_foreign_keys = ON");
    for (const table of personalTables) {
      db.prepare(`UPDATE ${table} SET account_id = ? WHERE account_id = ?`).run(target, legacyOwner);
    }
    db.prepare("UPDATE agent_keys SET account_id = ? WHERE account_id = ?").run(target, legacyOwner);
    db.prepare("DELETE FROM accounts WHERE id = ?").run(legacyOwner);
  });
}

/** restore a pre-accounts snapshot to a new filename; the migrated file remains available for reconciliation */
export function restorePreAccounts(snapshot: string, destination: string) {
  const source = openExisting(snapshot, { readOnly: true });
  try {
    if (hasAccounts(source) || source.prepare("PRAGMA quick_check").get()?.quick_check !== "ok"
      || !source.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'library'").get()) {
      throw new Error("Supply a valid pre-accounts library snapshot.");
    }
    const scratch = mkdtempSync(join(dirname(resolve(destination)), ".restore-accounts-"));
    try {
      const temp = join(scratch, "restored.db");
      source.prepare("VACUUM INTO ?").run(temp);
      chmodSync(temp, 0o600);
      linkSync(temp, destination);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    source.close();
  }
}
