// puts every rating back up one point after the 2 Dec 2026 shift, checks the restored rows against the recorded
// originals and marks the database so the shift does not run again on the next open. stop the server first.
// usage: npm run db:undo-rating-shift [-- path/to/library.db]   (default: BACKLOGGED_DB, then data/backlogged.db)
// it opens the file as it is, never seeding, migrating or shifting it, and refuses unless the shift is applied there.
// the thresholds moved with the data, so revert that commit too (see README, "The rating scale").
import "dotenv/config";
import { openExisting } from "../src/db/index.js";
import { ratingShiftState, undoRatingShift } from "../src/db/rating-shift.js";

const path = process.argv[2] ?? process.env.BACKLOGGED_DB;

function describe(state: string | null, hasMarkers: boolean) {
  if (!hasMarkers) return "it has never been opened by this version, so it is still on the old scale and shifts on its next normal open";
  if (state === null) return "it is not shifted yet; it shifts on its next normal open";
  if (state === "born-shifted") return "it was created on the new scale, so there is nothing to put back";
  if (state === "undone") return "the shift was already undone";
  return `its shift marker reads "${state}"`;
}

let db;
try {
  db = openExisting(path);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
try {
  const hasMarkers = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'migrations'").get() !== undefined;
  const state = hasMarkers ? ratingShiftState(db) : null;
  if (state !== "shifted") {
    console.error(`Refusing to undo: ${db.location()} is not marked shifted (${describe(state, hasMarkers)}). Nothing was changed.`);
    process.exitCode = 1;
  } else {
    const { restored, editedSince, clamped, snapshot } = undoRatingShift(db, db.location());
    console.info(`Snapshot before undo: ${snapshot}`);
    console.info(`${restored} ratings still as the shift left them are back at their recorded originals.`);
    console.info(`${editedSince} ratings set on the new scale moved up one point${clamped ? `, ${clamped} of them capped at 10` : ""}.`);
    console.info("The shift is marked undone and will not run again. Revert the thresholds commit before restarting.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  db.close();
}
