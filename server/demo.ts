import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackloggedServer } from "./app.js";
import { migrateAccounts } from "../src/db/accounts.js";
import { addToLibrary, getDb, getGameByIgdbId, logRecommendation, searchGames } from "../src/db/index.js";

const profiles = [
  { name: "Puzzlebird", games: [
    ["Portal 2", 9.5, "The co-op chambers were the best part."], ["The Talos Principle", 9],
    ["Outer Wilds", 9], ["Portal", 8.5], ["Tunic", 8.5], ["Inscryption", 8], ["Unravel Two", null],
  ], pick: "The Stanley Parable" },
  { name: "Pitlane", games: [
    ["Forza Horizon 5", 9.5, "I keep coming back for the dirt races."], ["Forza Horizon 4", 9],
    ["Burnout Paradise", 9], ["Titanfall 2", 8.5], ["Sunset Overdrive", 8],
    ["Need for Speed: Unbound", 8.5], ["Rage 2", null],
  ], pick: "Mad Max" },
  { name: "Moonmoth", games: [
    ["Hollow Knight", 9.5, "I got lost in Deepnest twice."], ["Celeste", 9.5],
    ["Ori and the Will of the Wisps", 9], ["Dead Cells", 9], ["Cuphead", 8.5],
    ["Psychonauts 2", 8], ["Little Nightmares", null],
  ], pick: "Spiritfarer" },
] as const;

if (process.env.NODE_ENV === "production") throw new Error("The demo only runs in development.");
const store = getDb(":memory:");
migrateAccounts(store, null);

const scratch = mkdtempSync(join(tmpdir(), "backlogged-demo-"));
try {
  const copy = join(scratch, "seed.db");
  copyFileSync(new URL("../backlogged.db", import.meta.url), copy);
  store.prepare("ATTACH DATABASE ? AS seed").run(copy);
  // copy only public catalog columns. covers fall back to local title tiles.
  const columns = "id, igdb_id, name, slug, summary, storyline, release_date, rating, rating_count, genres, themes, platforms, game_modes, similar_games";
  store.exec(`INSERT INTO games (${columns}) SELECT ${columns} FROM seed.games; DETACH DATABASE seed;`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

function gameId(name: string) {
  const id = store.prepare("SELECT id FROM games WHERE name = ?").get(name)?.id;
  if (typeof id !== "number") throw new Error(`The seed does not contain ${name}.`);
  return id;
}

const demo = new Map<string, number>();
for (const { name, games, pick } of profiles) {
  const account = Number(store.prepare("INSERT INTO accounts (name) VALUES (?)").run(name).lastInsertRowid);
  demo.set(name, account);
  for (const [title, userRating, notes] of games) {
    addToLibrary(store, gameId(title), "played", { userRating, notes, hoursPlayed: userRating === null ? 2 : 12 }, account);
  }
  store.prepare("INSERT INTO comparisons (account_id, left_game_id, right_game_id, outcome) VALUES (?, ?, ?, 'left')")
    .run(account, gameId(games[0][0]), gameId(games[1][0]));
  logRecommendation(store, gameId(pick), `A pick for ${name}'s demo library.`, account);
}

const origin = new URL("http://localhost:1374");
const server = createBackloggedServer(store, {
  accounts: { origin, agentAccess: true, demo, catalogOnly: true },
  source: {
    searchGames: async (query, limit) => searchGames(store, query).slice(0, limit),
    getGameById: async id => getGameByIgdbId(store, id),
    getGamesByIds: async ids => ids.flatMap(id => getGameByIgdbId(store, id) ?? []),
  },
  fetchDiscovery: async () => [],
});
server.listen(1374, "127.0.0.1", () => console.info(`Backlogged demo at ${origin.origin}/`));
function stop() {
  server.close(() => store.close());
  server.closeAllConnections();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
