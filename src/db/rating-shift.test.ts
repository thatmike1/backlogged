import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { getDb } from "./index.js";
import { schema } from "./schema.js";
import { ratingShiftState, undoRatingShift } from "./rating-shift.js";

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
