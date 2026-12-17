import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { RATING_MAX, RATING_MIN } from "../scale.mjs";

/**
 * on 2 Dec 2026 every stored rating moved down one point: the old 10s are 9s, and a 10 is kept for a game that earns
 * it afterwards. this is a change of scale, not an edit, so `updated_at` stays as it was. it runs once per database,
 * on open, the way the pre-metadata migration does: a snapshot beside the file, then one transaction that records
 * every original in `rating_shift`, subtracts one (never below 1) and marks the database in `migrations`.
 * the thresholds that read the scale (NEUTRAL_RATING, FAVORITE_RATING, CANON_RATING in src/scale.mjs) moved with it.
 * scripts/undo-rating-shift.ts reverses it.
 */
export const RATING_SHIFT = "rating-shift";

type ShiftState = "shifted" | "born-shifted" | "undone";

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

export function ratingShiftState(db: DatabaseSync): ShiftState | null {
  const row = db.prepare("SELECT state FROM migrations WHERE name = ?").get(RATING_SHIFT);
  return (row?.state as ShiftState | undefined) ?? null;
}

/** a database created on the new scale never needs shifting */
export function markBornShifted(db: DatabaseSync) {
  db.prepare("INSERT OR IGNORE INTO migrations (name, state) VALUES (?, 'born-shifted')").run(RATING_SHIFT);
}

/**
 * a sibling snapshot `<name>.pre-<label>-<stamp>-<random>.db`, mode 600; sqlite copies committed pages from the
 * journal too. the random part keeps two openers in the same millisecond from colliding on one name
 */
export function snapshotBeside(db: DatabaseSync, filename: string, label: string) {
  const path = filename.replace(/\.db$/, "") + `.pre-${label}-${stamp()}-${randomUUID().slice(0, 8)}.db`;
  db.prepare("VACUUM INTO ?").run(path);
  chmodSync(path, 0o600);
  return path;
}

/**
 * shift a database that has not been shifted yet. `filename` is where to put the snapshot, or null for none
 * (an in-memory database). returns how many ratings moved, or null when the database was already marked.
 */
export function shiftRatings(db: DatabaseSync, filename: string | null): { shifted: number; snapshot: string | null } | null {
  if (ratingShiftState(db)) return null;
  const rated = Number(db.prepare("SELECT count(*) AS n FROM library WHERE user_rating IS NOT NULL").get()?.n ?? 0);
  // the snapshot is taken outside the transaction (VACUUM cannot run in one); a competing opener that wins the
  // race below leaves this snapshot behind as a harmless extra copy
  const snapshot = filename && rated > 0 ? snapshotBeside(db, filename, "rating-shift") : null;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (ratingShiftState(db)) {
      db.exec("ROLLBACK");
      return null;
    }
    const at = new Date().toISOString();
    db.prepare(`
      INSERT INTO rating_shift (library_id, game_id, original_rating, original_updated_at, shifted_at)
      SELECT id, game_id, user_rating, updated_at, ? FROM library WHERE user_rating IS NOT NULL
    `).run(at);
    // a raw update: nothing touches updated_at, because the games did not change, the scale did
    const shifted = Number(db.prepare("UPDATE library SET user_rating = max(?, user_rating - 1) WHERE user_rating IS NOT NULL")
      .run(RATING_MIN).changes);
    db.prepare("INSERT INTO migrations (name, state, applied_at) VALUES (?, 'shifted', ?)").run(RATING_SHIFT, at);
    db.exec("COMMIT");
    return { shifted, snapshot };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export type UndoReport = {
  restored: number;
  editedSince: number;
  clamped: number;
  snapshot: string | null;
};

const notShifted = (state: ShiftState | null) =>
  new Error(`Nothing to undo: the rating shift is ${state ?? "not applied"} in this database.`);

/**
 * put every rating back up one point. each rating is judged on its own value: one that still equals what the shift
 * made of its recorded original (the same game, the same row) goes back to that original exactly, which also undoes
 * the floor at 1 (an original 1.5 that became 1 returns to 1.5); any other rating was set on the new scale and moves
 * up one, capped at 10. `updated_at` plays no part, so a note or hours edit never changes how a rating comes back.
 * the marker is checked again under the write lock, so two overlapping runs cannot both apply. afterwards every
 * restored row is checked against its recorded original, and the database is marked undone so the shift never runs
 * again on open. the thresholds commit has to be reverted with it, or the code reads the old scale as the new.
 * `hooks.beforeLock` runs between the snapshot and the write lock; tests use it to stage a competing run.
 */
export function undoRatingShift(db: DatabaseSync, filename: string | null, hooks: { beforeLock?: () => void } = {}): UndoReport {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'accounts'").get()) {
    throw new Error("Restore the pre-accounts snapshot before undoing the historical rating shift.");
  }
  const state = ratingShiftState(db);
  if (state !== "shifted") throw notShifted(state);
  const snapshot = filename ? snapshotBeside(db, filename, "rating-unshift") : null;
  hooks.beforeLock?.();
  db.exec("BEGIN IMMEDIATE");
  try {
    const locked = ratingShiftState(db);
    if (locked !== "shifted") throw notShifted(locked);
    // as the shift left it: the same row and game, at exactly the value the shift made of its original
    const asShifted = new Set(db.prepare(`
      SELECT l.id FROM library l JOIN rating_shift s ON s.library_id = l.id
      WHERE l.game_id = s.game_id AND l.user_rating = max(?, s.original_rating - 1)
    `).all(RATING_MIN).map(({ id }) => id as number));
    const restore = db.prepare("UPDATE library SET user_rating = (SELECT original_rating FROM rating_shift WHERE library_id = ?) WHERE id = ?");
    const raise = db.prepare("UPDATE library SET user_rating = ? WHERE id = ?");
    let editedSince = 0;
    let clamped = 0;
    for (const { id, user_rating } of db.prepare("SELECT id, user_rating FROM library WHERE user_rating IS NOT NULL").all()) {
      const libraryId = id as number;
      if (asShifted.has(libraryId)) {
        restore.run(libraryId, libraryId);
        continue;
      }
      const raised = (user_rating as number) + 1;
      if (raised > RATING_MAX) clamped += 1;
      raise.run(Math.min(RATING_MAX, raised), libraryId);
      editedSince += 1;
    }
    const wrong = db.prepare(`
      SELECT l.id FROM library l JOIN rating_shift s ON s.library_id = l.id WHERE l.user_rating IS NOT s.original_rating
    `).all().filter(({ id }) => asShifted.has(id as number));
    if (wrong.length) throw new Error(`${wrong.length} ratings did not come back to their recorded originals.`);
    db.prepare("UPDATE migrations SET state = 'undone', applied_at = ? WHERE name = ?").run(new Date().toISOString(), RATING_SHIFT);
    db.exec("COMMIT");
    return { restored: asShifted.size, editedSince, clamped, snapshot };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
