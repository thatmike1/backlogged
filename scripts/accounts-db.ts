import { resolve } from "node:path";
import { claimLibrary, migrateAccounts, restorePreAccounts } from "../src/db/accounts.js";
import { openExisting } from "../src/db/index.js";

const [command, file, value] = process.argv.slice(2);
if (!file || !["migrate", "claim", "undo"].includes(command) || (command !== "migrate" && !value)) {
  throw new Error("Usage: db:accounts -- migrate <database> | claim <database> <verified-name> | undo <snapshot> <new-database>");
}
if (command === "undo") {
  restorePreAccounts(file, value);
  console.info(`Restored ${value}. Point the previous release at that file.`);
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
