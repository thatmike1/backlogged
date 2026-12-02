// puts every rating back up one point after the 2 Dec 2026 shift, checks the untouched rows against the recorded
// originals and marks the database so the shift does not run again on the next open. stop the server first.
// usage: npm run db:undo-rating-shift [-- path/to/library.db]   (default: BACKLOGGED_DB, then data/backlogged.db)
// the thresholds moved with the data, so revert that commit too (see README, "The rating scale").
import "dotenv/config";
import { getDb } from "../src/db/index.js";
import { undoRatingShift } from "../src/db/rating-shift.js";

const path = process.argv[2] ?? process.env.BACKLOGGED_DB;
const db = getDb(path);
try {
  const { restored, editedSince, clamped, snapshot } = undoRatingShift(db, db.location());
  console.info(`Snapshot before undo: ${snapshot ?? "none (in-memory database)"}`);
  console.info(`${restored} ratings untouched since the shift are back at their recorded originals.`);
  console.info(`${editedSince} ratings saved since the shift moved up one point${clamped ? `, ${clamped} of them capped at 10` : ""}.`);
  console.info("The shift is marked undone and will not run again. Revert the thresholds commit before restarting.");
} finally {
  db.close();
}
