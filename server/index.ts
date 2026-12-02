import "dotenv/config";
import { getDb } from "../src/db/index.js";
import { createBackloggedServer } from "./app.js";

const port = Number(process.env.BACKLOGGED_PORT ?? 1370);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("Set a valid BACKLOGGED_PORT.");
const store = getDb();
const server = createBackloggedServer(store);
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    console.info(`Backlogged is listening at http://127.0.0.1:${address.port}/ (MCP at /mcp)`);
  }
});

function stop() {
  server.close(() => store.close());
  server.closeAllConnections();
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
