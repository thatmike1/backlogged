import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimLibrary, legacyOwner, migrateAccounts, personalTables, restorePreAccounts, upgradeAccounts } from "./accounts.js";
import { addToLibrary, getDb, getLibrarySetting, openExisting, setLibrarySetting, upsertGame } from "./index.js";
import { emptyMetadata } from "../types/index.js";

test("the seed migration preserves every row, reserves the shelf, and restores a legacy copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "backlogged-accounts-"));
  try {
    const path = join(dir, "seed-copy.db");
    copyFileSync(new URL("../../backlogged.db", import.meta.url), path);
    // the seed predates the drifted-not-dropped migration; a normal open prepares it, as the guard asks
    getDb(path).close();
    const db = openExisting(path);
    try {
      // the published seed has no votes, so add one alongside a category link
      db.exec(`
        CREATE TABLE IF NOT EXISTS comparisons (
          id INTEGER PRIMARY KEY AUTOINCREMENT, left_game_id INTEGER, right_game_id INTEGER, outcome TEXT, created_at TEXT
        );
        INSERT INTO comparisons VALUES (18, 1, 2, 'left', '2026-01-03');
        INSERT INTO game_categories SELECT 1, min(id) FROM categories;
        UPDATE sqlite_sequence SET seq = seq + 100 WHERE name = 'library';
      `);
      const tables = ["games", "library", "categories", "game_categories", "comparisons", "recommendation_log", "rating_shift", "migrations"];
      const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
      const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'library'").get();
      const snapshot = migrateAccounts(db, path)?.snapshot;
      assert.ok(snapshot);
      assert.equal(statSync(snapshot).mode & 0o777, 0o600);
      assert.equal(migrateAccounts(db, path), null);
      assert.deepEqual(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'library'").get(), seq);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      for (const [index, table] of tables.entries()) {
        const after = db.prepare(`SELECT * FROM ${table}`).all()
          .filter(row => table !== "migrations" || row.name !== "accounts-v1");
        assert.equal(after.length, before[index].length, table);
        for (const [rowIndex, expected] of before[index].entries()) {
          for (const [column, value] of Object.entries(expected)) {
            assert.equal(after[rowIndex][column], value, `${table} row ${rowIndex} / ${column}`);
          }
        }
      }
      assert.deepEqual(db.prepare("SELECT DISTINCT account_id FROM library").all().map(row => row.account_id), [legacyOwner]);

      const owner = db.prepare("INSERT INTO accounts (name, webauthn_user_id) VALUES ('owner', 'handle') RETURNING id").get()?.id;
      assert.equal(typeof owner, "number");
      assert.throws(() => claimLibrary(db, "owner"), /verified/);
      db.prepare("INSERT INTO passkeys VALUES ('credential', ?, X'01', 0)").run(Number(owner));
      db.prepare("INSERT INTO agent_keys VALUES (?, ?)").run(legacyOwner, "connector-hash");
      claimLibrary(db, "owner");
      assert.equal(db.prepare("SELECT account_id FROM agent_keys WHERE token_hash = ?").get("connector-hash")?.account_id, owner);
      assert.throws(() => claimLibrary(db, "owner"), /unclaimed/);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(db.prepare("SELECT DISTINCT account_id FROM library").all().map(row => row.account_id), [owner]);
      const undoPath = join(dir, "undo.db");
      restorePreAccounts(snapshot, undoPath);
      assert.throws(() => restorePreAccounts(snapshot, undoPath), /EEXIST/);
      const restored = openExisting(undoPath);
      try {
        assert.deepEqual(tables.map(table => restored.prepare(`SELECT * FROM ${table}`).all()), before);
        assert.deepEqual(restored.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'library'").get(), seq);
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the migration refuses a legacy library that skipped its rating migrations, and leaves it untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "backlogged-accounts-"));
  try {
    const path = join(dir, "legacy.db");
    const legacy = getDb(path);
    const id = upsertGame(legacy, {
      ...emptyMetadata, igdbId: 9001, name: "Synthetic Lantern", slug: "synthetic-lantern", summary: null, storyline: null,
      coverUrl: null, releaseDate: null, rating: null, ratingCount: null, genres: [], themes: [], platforms: [], gameModes: [], similarGames: [],
    });
    addToLibrary(legacy, id, "played", { userRating: 10 });
    // a file last written by the old single-library build: neither data migration has run on it
    legacy.exec("DELETE FROM migrations; DELETE FROM rating_shift;");
    legacy.close();

    const before = readFileSync(path);
    const db = openExisting(path);
    try {
      assert.throws(() => migrateAccounts(db, path), /rating-shift.*drifted-not-dropped[\s\S]*prepare/);
    } finally {
      db.close();
    }
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(readdirSync(dir), ["legacy.db"]);

    getDb(path).close();
    const prepared = openExisting(path);
    try {
      assert.ok(migrateAccounts(prepared, path)?.snapshot);
      assert.equal(prepared.prepare("SELECT user_rating FROM library").get()?.user_rating, 9);
    } finally {
      prepared.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an account database from before library settings gains the table on upgrade, keeping every row", () => {
  const dir = mkdtempSync(join(tmpdir(), "backlogged-accounts-"));
  try {
    const path = join(dir, "accounts.db");
    const store = getDb(path);
    migrateAccounts(store, null);
    const owner = Number(store.prepare("INSERT INTO accounts (name) VALUES ('synthetic')").run().lastInsertRowid);
    const id = upsertGame(store, {
      ...emptyMetadata, igdbId: 9003, name: "Synthetic Orchard", slug: "synthetic-orchard", summary: null, storyline: null,
      coverUrl: null, releaseDate: null, rating: null, ratingCount: null, genres: [], themes: [], platforms: [], gameModes: [], similarGames: [],
    });
    addToLibrary(store, id, "played", { userRating: 8, notes: "kept" }, owner);
    // the live release migrated before the table existed
    store.exec("DROP TABLE library_settings");
    store.close();

    const before = openExisting(path);
    const rows = (db: typeof before) => personalTables.filter(table => table !== "library_settings")
      .map(table => db.prepare(`SELECT * FROM ${table}`).all());
    const expected = rows(before);
    upgradeAccounts(before);
    upgradeAccounts(before);
    before.close();

    const after = openExisting(path);
    try {
      assert.deepEqual(rows(after), expected);
      setLibrarySetting(after, "discover_from_year", "2003", owner);
      setLibrarySetting(after, "discover_from_year", "2004", owner);
      assert.equal(getLibrarySetting(after, "discover_from_year", owner), "2004");
      assert.throws(() => setLibrarySetting(after, "discover_from_year", "2004", owner + 1), /FOREIGN KEY/);
      after.prepare("DELETE FROM accounts WHERE id = ?").run(owner);
      assert.equal(after.prepare("SELECT count(*) AS n FROM library_settings").get()?.n, 0);
    } finally {
      after.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
