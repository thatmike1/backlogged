import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimLibrary, legacyOwner, migrateAccounts, restorePreAccounts } from "./accounts.js";
import { addToLibrary, getDb, openExisting, upsertGame } from "./index.js";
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
