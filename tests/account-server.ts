import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { createBackloggedServer } from "../server/app.js";

export async function serveAccounts(store: DatabaseSync, options: Omit<NonNullable<Parameters<typeof createBackloggedServer>[1]>, "accounts"> = {}) {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const url = `http://localhost:${(listener.address() as AddressInfo).port}`;
  const app = createBackloggedServer(store, { ...options, accounts: { origin: new URL(url) } });
  listener.on("request", (req, res) => app.emit("request", req, res));
  return {
    url,
    async close() {
      const closed = once(listener, "close");
      listener.close();
      listener.closeAllConnections();
      await closed;
    },
  };
}
