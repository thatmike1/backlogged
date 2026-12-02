import "dotenv/config";
import { getDb } from "../src/db/index.js";
import { accessFromEnv, createBackloggedServer } from "./app.js";

const port = Number(process.env.BACKLOGGED_PORT ?? 1370);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("Set a valid BACKLOGGED_PORT.");
// a server on another address (a docker bridge behind a proxy) needs keys; see Access in app.ts
const host = process.env.BACKLOGGED_HOST ?? "127.0.0.1";
const access = accessFromEnv();
if (host !== "127.0.0.1" && host !== "localhost" && !access) {
  throw new Error("Set BACKLOGGED_AGENT_KEY or BACKLOGGED_PAGE_KEY before binding beyond loopback.");
}
const store = getDb();
const server = createBackloggedServer(store, { access });
server.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    console.info(`Backlogged is listening at http://${host}:${address.port}/ (MCP at /mcp)`);
  }
});

function stop() {
  server.close(() => store.close());
  server.closeAllConnections();
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
