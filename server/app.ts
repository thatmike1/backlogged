import type { DatabaseSync } from "node:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError } from "oneset";
import { doors } from "oneset/doors";
import { createDiscovery } from "../discovery/actions.js";
import { createBackloggedRegistry } from "../src/actions.js";
import { createComparison } from "../src/compare/actions.js";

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

/**
 * sign-in for a server that is reachable beyond loopback (a VPS behind a proxy). Without it the
 * doors stay as they are locally: loopback only, nobody signs in.
 * - publicUrl: the address the page is served at; its host and origin pass the doors' guard
 * - agentKey: sent by agents as `Authorization: Bearer <key>`
 * - pageKey: added by the proxy as `X-Backlogged-Page-Key` once its own sign-in let the browser through
 */
export interface Access {
  publicUrl?: string;
  agentKey?: string;
  pageKey?: string;
}

const digest = (value: string) => createHash("sha256").update(value).digest();
// hashing first gives equal lengths, so the comparison takes the same time for any key
const same = (given: string, key: string) => timingSafeEqual(digest(given), digest(key));

export function accessFromEnv(env: NodeJS.ProcessEnv = process.env): Access | undefined {
  const { BACKLOGGED_PUBLIC_URL: publicUrl, BACKLOGGED_AGENT_KEY: agentKey, BACKLOGGED_PAGE_KEY: pageKey } = env;
  if (!publicUrl && !agentKey && !pageKey) return undefined;
  for (const [name, key] of [["BACKLOGGED_AGENT_KEY", agentKey], ["BACKLOGGED_PAGE_KEY", pageKey]] as const) {
    if (key !== undefined && key.length < 32) throw new RangeError(`${name} must be at least 32 characters.`);
  }
  if (!agentKey && !pageKey) throw new RangeError("Set BACKLOGGED_AGENT_KEY or BACKLOGGED_PAGE_KEY with BACKLOGGED_PUBLIC_URL.");
  return { publicUrl, agentKey, pageKey };
}

function signIn({ agentKey, pageKey }: Access) {
  return (req: IncomingMessage) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (bearer) {
      if (agentKey && same(bearer, agentKey)) return "agent";
      throw new ActionError(401, "bad_key", "That key opens nothing here.");
    }
    const page = req.headers["x-backlogged-page-key"];
    if (pageKey && typeof page === "string" && same(page, pageKey)) return "page";
    throw new ActionError(401, "sign_in", "Send the agent key as a bearer token, or open the page and sign in.");
  };
}

export function createBackloggedServer(store: DatabaseSync, options: {
  source?: NonNullable<Parameters<typeof createBackloggedRegistry>[1]>["source"];
  fetchDiscovery?: Parameters<typeof createDiscovery>[1];
  webRoot?: string;
  access?: Access;
} = {}) {
  const { source, fetchDiscovery, webRoot = defaultWeb, access } = options;
  const publicUrl = access?.publicUrl ? new URL(access.publicUrl) : undefined;
  const web = resolve(webRoot);
  const discovery = createDiscovery(store, fetchDiscovery);
  const registry = createBackloggedRegistry(store, {
    source, cachedGame: discovery.findGame, extend: () => [...discovery.actions, ...createComparison(store)],
  });
  const handle = doors(registry, {
    name: "backlogged",
    instructions: "Read the personal game library with library_list. Use game_search and game_detail for IGDB IDs. Use discovery_get for new picks, taste_profile for favorite signals, recall_batch for games not on the shelf yet and recall_unrated for shelf games still missing a rating or a clear play status. comparison_next, comparison_vote and comparison_undo run Compare, which refines ratings from which-did-you-enjoy-more votes; comparison_standings shows the calibrated order. Check recommendation_history before logging agent suggestions. Change the library only on request.",
    when: "Use for the user's Backlogged game library, IGDB search, and game recommendations.",
    quiet: true,
    origins: [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://localhost:5174",
      "http://127.0.0.1:5174",
      ...(publicUrl ? [publicUrl.origin] : []),
    ],
    ...(publicUrl ? { hosts: [publicUrl.host] } : {}),
    ...(access ? { caller: signIn(access) } : {}),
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
