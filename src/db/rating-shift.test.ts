import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { getDb, migrateSchema } from "./index.js";
import { schema } from "./schema.js";
import { ratingShiftState, snapshotBeside, undoRatingShift } from "./rating-shift.js";

const ratings = [10, 9.75, 9, 3, 1, null];

/** a database from before the shift: the first schema, no migrations table, ratings on the old scale */
function oldScaleFile(t: TestContext) {
  const data = fileURLToPath(new URL("../../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "rating-shift-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const path = join(scratch, "library.db");
  const db = new DatabaseSync(path);
  db.exec(schema.replace(/^\s*progress TEXT.*$/m, ""));
  ratings.forEach((rating, index) => {
    const gameId = Number(db.prepare("INSERT INTO games (igdb_id, name, slug) VALUES (?, ?, ?)")
      .run(100 + index, `Game ${index}`, `game-${index}`).lastInsertRowid);
    db.prepare("INSERT INTO library (game_id, status, user_rating, updated_at) VALUES (?, 'played', ?, ?)")
      .run(gameId, rating, `2025-0${index + 1}-01 12:00:00`);
  });
  db.close();
  return { scratch, path };
}

const rows = (db: DatabaseSync) =>
  db.prepare("SELECT id, user_rating, updated_at FROM library ORDER BY id").all().map((row) => ({ ...row }));

test("opening an old-scale file shifts every rating down one, once, with a snapshot and the originals", (t) => {
  const { scratch, path } = oldScaleFile(t);
  const before = new DatabaseSync(path, { readOnly: true });
  const original = rows(before);
  before.close();

  const db = getDb(path);
  t.after(() => db.close());
  assert.equal(ratingShiftState(db), "shifted");
  assert.deepEqual(rows(db).map(({ user_rating }) => user_rating), [9, 8.75, 8, 2, 1, null]);
  // a change of scale, not an edit
  assert.deepEqual(rows(db).map(({ updated_at }) => updated_at), original.map(({ updated_at }) => updated_at));
  assert.deepEqual(
    db.prepare("SELECT library_id, original_rating, original_updated_at FROM rating_shift ORDER BY library_id").all().map((row) => ({ ...row })),
    original.filter(({ user_rating }) => user_rating !== null)
      .map(({ id, user_rating, updated_at }) => ({ library_id: id, original_rating: user_rating, original_updated_at: updated_at })),
  );

  const snapshots = readdirSync(scratch).filter((file) => file.startsWith("library.pre-rating-shift-"));
  assert.equal(snapshots.length, 1);
  assert.equal(statSync(join(scratch, snapshots[0]!)).mode & 0o777, 0o600);
  const snapshot = new DatabaseSync(join(scratch, snapshots[0]!), { readOnly: true });
  t.after(() => snapshot.close());
  assert.deepEqual(rows(snapshot), original);

  // a second open does nothing
  const again = getDb(path);
  assert.deepEqual(rows(again).map(({ user_rating }) => user_rating), [9, 8.75, 8, 2, 1, null]);
  again.close();
  assert.equal(readdirSync(scratch).filter((file) => file.includes("rating-shift")).length, 1);
});

test("a fresh or in-memory database is born on the new scale", (t) => {
  const memory = getDb(":memory:");
  t.after(() => memory.close());
  assert.equal(ratingShiftState(memory), "born-shifted");
  const data = fileURLToPath(new URL("../../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "rating-shift-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const fresh = getDb(join(scratch, "new.db"));
  t.after(() => fresh.close());
  assert.equal(ratingShiftState(fresh), "born-shifted");
  fresh.prepare("INSERT INTO games (igdb_id, name, slug) VALUES (1, 'A', 'a')").run();
  fresh.prepare("INSERT INTO library (game_id, status, user_rating) VALUES (1, 'played', 10)").run();
  const reopened = getDb(join(scratch, "new.db"));
  assert.equal(reopened.prepare("SELECT user_rating FROM library").get()?.user_rating, 10);
  reopened.close();
});

test("the published seed is already on the new scale", () => {
  const seed = new DatabaseSync(fileURLToPath(new URL("../../backlogged.db", import.meta.url)), { readOnly: true });
  try {
    assert.equal(ratingShiftState(seed), "shifted");
    assert.equal(seed.prepare("SELECT max(user_rating) AS top FROM library").get()?.top, 9);
  } finally {
    seed.close();
  }
});

test("undo puts every rating back up one and the shift does not run again", (t) => {
  const { scratch, path } = oldScaleFile(t);
  const before = new DatabaseSync(path, { readOnly: true });
  const original = rows(before);
  before.close();

  const db = getDb(path);
  // after the shift he rates a new game 10 and edits another
  db.prepare("INSERT INTO games (igdb_id, name, slug) VALUES (999, 'New', 'new')").run();
  const newGame = db.prepare("SELECT id FROM games WHERE igdb_id = 999").get()?.id;
  db.prepare("INSERT INTO library (game_id, status, user_rating) VALUES (?, 'played', 10)").run(newGame!);
  db.prepare("UPDATE library SET user_rating = 7, updated_at = '2026-12-03 10:00:00' WHERE id = ?").run(original[2]!.id as number);

  const report = undoRatingShift(db, path);
  assert.equal(report.restored, 4);
  assert.equal(report.editedSince, 2);
  assert.equal(report.clamped, 1);
  assert.ok(report.snapshot && readdirSync(scratch).some((file) => file.startsWith("library.pre-rating-unshift-")));
  assert.equal(ratingShiftState(db), "undone");
  const after = rows(db);
  assert.deepEqual(after.slice(0, 6).map(({ user_rating }) => user_rating), [10, 9.75, 8, 3, 1, null]);
  assert.equal(after[6]!.user_rating, 10);
  assert.deepEqual(after.slice(0, 6).map(({ updated_at }, index) => index === 2 ? original[index]!.updated_at : updated_at),
    original.map(({ updated_at }) => updated_at));
  assert.throws(() => undoRatingShift(db, null), /Nothing to undo/);
  db.close();

  const reopened = getDb(path);
  t.after(() => reopened.close());
  assert.deepEqual(rows(reopened).map(({ user_rating }) => user_rating), [10, 9.75, 8, 3, 1, null, 10]);
});

const shiftedCopy = (t: TestContext, ratings: (number | null)[]) => {
  const data = fileURLToPath(new URL("../../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "rating-shift-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const path = join(scratch, "library.db");
  const old = new DatabaseSync(path);
  old.exec(schema.replace(/^\s*progress TEXT.*$/m, ""));
  ratings.forEach((rating, index) => {
    old.prepare("INSERT INTO games (igdb_id, name, slug) VALUES (?, ?, ?)").run(200 + index, `Game ${index}`, `game-${index}`);
    old.prepare("INSERT INTO library (game_id, status, user_rating, updated_at) VALUES (?, 'played', ?, '2025-01-01 12:00:00')")
      .run(index + 1, rating);
  });
  old.close();
  return { scratch, path };
};

test("undo judges each rating by its value, not by when the row was saved", (t) => {
  const { path } = shiftedCopy(t, [1, 1.5, 8, 5]);
  const db = getDb(path);
  t.after(() => db.close());
  assert.deepEqual(rows(db).map(({ user_rating }) => user_rating), [1, 1, 7, 4]);
  // notes and hours edited after the shift: the ratings are still exactly what the shift made of them
  db.prepare("UPDATE library SET notes = 'replayed the dlc', hours_played = 40, updated_at = '2026-12-04 09:00:00'").run();
  // and one rating set on the new scale, to the same row
  db.prepare("UPDATE library SET user_rating = 6, updated_at = '2026-12-04 09:00:00' WHERE id = 4").run();
  const report = undoRatingShift(db, null);
  assert.deepEqual(rows(db).map(({ user_rating }) => user_rating), [1, 1.5, 8, 7]);
  assert.equal(report.restored, 3);
  assert.equal(report.editedSince, 1);
});

test("two overlapping undo runs apply once: the marker is checked again under the write lock", (t) => {
  const { path } = shiftedCopy(t, [5, 8]);
  const first = getDb(path);
  t.after(() => first.close());
  first.prepare("UPDATE library SET user_rating = 3 WHERE id = 1").run();
  const second = new DatabaseSync(path);
  t.after(() => second.close());
  second.exec("PRAGMA busy_timeout = 5000");
  let raced = false;
  // the second run finishes between the first run's own check and its lock
  assert.throws(() => undoRatingShift(first, null, {
    beforeLock: () => {
      undoRatingShift(second, null);
      raced = true;
    },
  }), /Nothing to undo: the rating shift is undone/);
  assert.ok(raced);
  assert.deepEqual(rows(first).map(({ user_rating }) => user_rating), [4, 8]);
});

test("two processes opening an old file at once both start: the column check and ALTER TABLE share one lock", (t) => {
  const { path } = shiftedCopy(t, [5]);
  const competitor = new DatabaseSync(path);
  t.after(() => competitor.close());
  // the competitor does not wait, so a lock held by the first opener shows up as SQLITE_BUSY instead of a stall
  competitor.exec("PRAGMA busy_timeout = 0");
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  let blocked: unknown;
  migrateSchema(db, {
    checked: () => {
      try {
        competitor.exec("ALTER TABLE library ADD COLUMN progress TEXT");
      } catch (error) {
        blocked = error;
      }
    },
  });
  assert.match(String(blocked), /locked|busy/i);
  assert.ok(db.prepare("SELECT 1 FROM pragma_table_info('library') WHERE name = 'progress'").get());
  // the competitor, once it gets the lock, sees the column and opens cleanly
  getDb(path).close();
});

test("a new database is never seen without its born-on-the-new-scale mark, so a second opener cannot shift it", (t) => {
  const data = fileURLToPath(new URL("../../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "rating-shift-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const path = join(scratch, "new.db");
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const other = new DatabaseSync(path);
  t.after(() => other.close());
  let seen: unknown = "not checked";
  // a second opener looks while the first is still making the schema: it must not see a games table yet
  assert.equal(migrateSchema(db, { checked: () => { seen = other.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'games'").get(); } }), true);
  assert.equal(seen, undefined);
  assert.equal(ratingShiftState(other), "born-shifted");
});

test("two snapshots in the same millisecond get different names", (t) => {
  const { scratch, path } = shiftedCopy(t, [5]);
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00.000Z") });
  const one = snapshotBeside(db, path, "rating-shift");
  const two = snapshotBeside(db, path, "rating-shift");
  assert.notEqual(one, two);
  assert.equal(readdirSync(scratch).filter((file) => file.includes(".pre-rating-shift-2026-12-02T10-00-00-000Z")).length, 2);
});

const runUndo = (path: string) => spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../../scripts/undo-rating-shift.ts", import.meta.url)), path], {
  encoding: "utf8",
  env: { ...process.env, BACKLOGGED_DB: "" },
});

test("the rollback command refuses a database that was never shifted, leaves it byte for byte, and it still shifts later", (t) => {
  const { scratch, path } = shiftedCopy(t, [10, 1.5]);
  const before = readFileSync(path);
  const result = runUndo(path);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Refusing to undo: .* is not marked shifted \(it has never been opened by this version/);
  assert.ok(readFileSync(path).equals(before));
  assert.deepEqual(readdirSync(scratch), ["library.db"]);
  const db = getDb(path);
  t.after(() => db.close());
  assert.equal(ratingShiftState(db), "shifted");
  assert.deepEqual(rows(db).map(({ user_rating }) => user_rating), [9, 1]);
});

test("the rollback command undoes a shifted file and then refuses a second run", (t) => {
  const { path } = shiftedCopy(t, [10, 1.5]);
  getDb(path).close();
  const result = runUndo(path);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /2 ratings still as the shift left them/);
  const again = runUndo(path);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /the shift was already undone/);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => db.close());
  assert.deepEqual(rows(db).map(({ user_rating }) => user_rating), [10, 1.5]);
});

test("the rollback command never seeds or creates a database", (t) => {
  const data = fileURLToPath(new URL("../../data/", import.meta.url));
  mkdirSync(data, { recursive: true });
  const scratch = mkdtempSync(join(data, "rating-shift-"));
  t.after(() => rmSync(scratch, { recursive: true }));
  const result = runUndo(join(scratch, "missing.db"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No database at/);
  assert.deepEqual(readdirSync(scratch), []);
});
