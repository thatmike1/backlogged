import "dotenv/config";
import { existsSync } from "node:fs";
import { hasAccounts, migrateAccounts } from "../src/db/accounts.js";
import { getDb, openExisting } from "../src/db/index.js";
import { createBackloggedServer } from "./app.js";

const port = Number(process.env.BACKLOGGED_PORT ?? 1370);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("Set a valid BACKLOGGED_PORT.");
const host = process.env.BACKLOGGED_HOST ?? "127.0.0.1";
const origin = new URL(process.env.BACKLOGGED_PUBLIC_URL ?? `http://localhost:${port}`);
const local = host === "localhost" || host === "127.0.0.1";
if (origin.href !== origin.origin + "/" || (origin.protocol !== "https:" &&
  !(local && origin.protocol === "http:" && origin.hostname === "localhost"))) {
  throw new Error("Set BACKLOGGED_PUBLIC_URL to an HTTPS origin or use http://localhost for loopback.");
}
if (process.env.BACKLOGGED_PAGE_KEY || process.env.BACKLOGGED_AGENT_KEY) {
  throw new Error("Remove the old shared keys. Accounts use passkeys and individual agent keys.");
}
const file = process.env.BACKLOGGED_DB ?? "data/accounts.db";
const existing = existsSync(file);
const store = existing ? openExisting(file) : getDb(file);
if (!existing) migrateAccounts(store, null);
if (!hasAccounts(store)) {
  store.close();
  throw new Error("Run npm run db:accounts -- migrate <database> offline before starting a legacy library.");
}
const server = createBackloggedServer(store, { accounts: { origin } });
server.listen(port, host, () => {
  console.info(`Backlogged is listening at ${origin.origin}/ (MCP at /mcp)`);
});

function stop() {
  server.close(() => store.close());
  server.closeAllConnections();
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
