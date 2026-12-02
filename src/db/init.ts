import "dotenv/config";
import { getDb, transaction } from "./index.js";
import { defaultCategories } from "./schema.js";

const db = getDb();
try {
  const insert = db.prepare("INSERT OR IGNORE INTO categories (name, description, color) VALUES (?, ?, ?)");
  transaction(db, () => {
    for (const { name, description, color } of defaultCategories) insert.run(name, description, color);
  });
  console.info("Backlogged database initialized.");
} finally {
  db.close();
}
