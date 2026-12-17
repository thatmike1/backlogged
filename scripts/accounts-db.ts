import { resolve } from "node:path";
import { claimLibrary, migrateAccounts, restorePreAccounts } from "../src/db/accounts.js";
import { getDb, openExisting } from "../src/db/index.js";

const [command, file, value] = process.argv.slice(2);
if (!file || !["prepare", "migrate", "claim", "undo"].includes(command) || (["claim", "undo"].includes(command) && !value)) {
  throw new Error("Usage: db:accounts -- prepare <database> | migrate <database> | claim <database> <verified-name> | undo <snapshot> <new-database>");
}
if (command === "undo") {
  restorePreAccounts(file, value);
  console.info(`Restored ${value}. Point the previous release at that file.`);
} else if (command === "prepare") {
  // a single-library open runs the legacy schema and rating migrations, each snapshotting the file first
  openExisting(file).close();
  getDb(file).close();
  console.info(`Prepared ${file}. Run migrate next.`);
} else {
  const db = openExisting(file);
  try {
    if (command === "claim") {
      claimLibrary(db, value);
      console.info(`Assigned the original library to ${value}.`);
    } else {
      console.info(migrateAccounts(db, resolve(file)) ?? "Already migrated.");
    }
  } finally {
    db.close();
  }
}
