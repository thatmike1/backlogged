import type { DatabaseSync } from "node:sqlite";
import { personalTables } from "../src/db/accounts.js";

export function exportAccount(db: DatabaseSync, id: number) {
  const account = db.prepare("SELECT name, created_at FROM accounts WHERE id = ?").get(id);
  const records = Object.fromEntries(personalTables.map(table => [
    table, db.prepare(`SELECT * FROM ${table} WHERE account_id = ?`).all(id)
      .map(({ account_id: _owner, ...row }) => row),
  ]));
  const gameIds = new Set<number>();
  for (const rows of Object.values(records)) {
    for (const row of rows) {
      for (const key of ["game_id", "left_game_id", "right_game_id"]) {
        const value = row[key];
        if (typeof value === "number") gameIds.add(value);
      }
    }
  }
  const game = db.prepare("SELECT id, igdb_id, name FROM games WHERE id = ?");
  return { version: 1, account, ...records, games: [...gameIds].map(gameId => game.get(gameId)).filter(Boolean) };
}
