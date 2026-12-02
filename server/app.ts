import type { DatabaseSync } from "node:sqlite";
import { createReadStream, statSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { doors } from "oneset/doors";
import { createDiscovery } from "../discovery/actions.js";
import { createBackloggedRegistry } from "../src/actions.js";

const defaultWeb = fileURLToPath(new URL("../web/dist/", import.meta.url));
const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".ico", "image/x-icon"],
]);

function sendFile(res: ServerResponse, path: string, method: string | undefined): boolean {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  res.writeHead(200, {
    "content-type": types.get(extname(path)) ?? "application/octet-stream",
    "content-length": stat.size,
    "x-content-type-options": "nosniff",
  });
  if (method === "HEAD") res.end();
  else createReadStream(path).on("error", () => res.destroy()).pipe(res);
  return true;
}

export function createBackloggedServer(store: DatabaseSync, options: {
  source?: NonNullable<Parameters<typeof createBackloggedRegistry>[1]>["source"];
  fetchDiscovery?: Parameters<typeof createDiscovery>[1];
  webRoot?: string;
} = {}) {
  const { source, fetchDiscovery, webRoot = defaultWeb } = options;
  const web = resolve(webRoot);
  const discovery = createDiscovery(store, fetchDiscovery);
  const registry = createBackloggedRegistry(store, {
    source, cachedGame: discovery.findGame, extend: () => discovery.actions,
  });
  const handle = doors(registry, {
    name: "backlogged",
    instructions: "Read the personal game library with library_list. Use game_search and game_detail for IGDB IDs. Use discovery_get for new picks, taste_profile for favorite signals, and recall_batch for quick rating queues. Check recommendation_history before logging agent suggestions. Change the library only on request.",
    when: "Use for the user's Backlogged game library, IGDB search, and game recommendations.",
    quiet: true,
    origins: [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://localhost:5174",
      "http://127.0.0.1:5174",
    ],
  });

  return createServer(async (req, res) => {
    try {
      if (await handle(req, res)) return;
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = decodeURIComponent(url.pathname);
      if (path === "/api/health" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
        return;
      }
      if (path.startsWith("/api/") || !["GET", "HEAD"].includes(req.method ?? "")) {
        res.writeHead(404).end();
        return;
      }
      const candidate = resolve(web, "." + path);
      if ((candidate === web || candidate.startsWith(web + sep)) && !path.includes("\0")) {
        if (sendFile(res, candidate, req.method)) return;
        if (!extname(path) && sendFile(res, resolve(web, "index.html"), req.method)) return;
        if (path === "/") {
          res.writeHead(503, { "content-type": "text/plain; charset=utf-8" })
            .end("Build the React app with npm run build, then reload.");
          return;
        }
      }
      res.writeHead(404).end();
    } catch (error) {
      if (res.headersSent) res.destroy();
      else if (error instanceof URIError) res.writeHead(400).end();
      else res.writeHead(500).end();
    }
  });
}
