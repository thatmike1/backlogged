import type { DatabaseSync } from "node:sqlite";
import { createReadStream, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError } from "oneset";
import type { createDiscovery } from "../discovery/actions.js";
import type { createBackloggedRegistry } from "../src/actions.js";
import { upgradeAccounts } from "../src/db/accounts.js";
import { accountDoors } from "./account-doors.js";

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
  [".webmanifest", "application/manifest+json"],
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
  accounts: Parameters<typeof accountDoors>[1];
}) {
  const { source, fetchDiscovery, webRoot, accounts } = options;
  upgradeAccounts(store);
  const handle = accountDoors(store, { source, fetchDiscovery, ...accounts });
  return createWebServer(webRoot, async (req, res, path, rawPath) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "same-origin");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "frame-ancestors 'none'; base-uri 'none'");
    return handle(req, res, path, rawPath);
  });
}

export function createWebServer(
  webRoot = defaultWeb,
  handle: (req: IncomingMessage, res: ServerResponse, path: string, rawPath: string) => Promise<boolean>,
) {
  const web = resolve(webRoot);
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = decodeURIComponent(url.pathname);
      if (await handle(req, res, path, url.pathname)) return;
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
      else if (error instanceof ActionError) {
        res.writeHead(error.status, { ...error.headers, "content-type": "application/json" })
          .end(JSON.stringify({ error: { code: error.code, message: error.message } }));
      } else if (error instanceof URIError) res.writeHead(400).end();
      else res.writeHead(500).end();
    }
  });
}
