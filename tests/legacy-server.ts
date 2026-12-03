// fixture for the existing single-library browser and action regression tests
import type { DatabaseSync } from "node:sqlite";
import type { IncomingMessage } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { ActionError } from "oneset";
import { doors } from "oneset/doors";
import { createDiscovery } from "../discovery/actions.js";
import { createBackloggedRegistry } from "../src/actions.js";
import { createComparison } from "../src/compare/actions.js";
import { createWebServer } from "../server/app.js";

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

export function createLegacyServer(store: DatabaseSync, options: {
  source?: NonNullable<Parameters<typeof createBackloggedRegistry>[1]>["source"];
  fetchDiscovery?: Parameters<typeof createDiscovery>[1];
  webRoot?: string;
  access?: Access;
} = {}) {
  const { source, fetchDiscovery, webRoot, access } = options;
  const publicUrl = access?.publicUrl ? new URL(access.publicUrl) : undefined;
  const discovery = createDiscovery(store, fetchDiscovery);
  const registry = createBackloggedRegistry(store, {
    source, cachedGame: discovery.findGame, extend: () => [...discovery.actions, ...createComparison(store)],
  });
  const door = doors(registry, {
    name: "backlogged", quiet: true,
    ...(publicUrl ? { hosts: [publicUrl.host], origins: [publicUrl.origin] } : {}),
    ...(access ? { caller: signIn(access) } : {}),
  });
  return createWebServer(webRoot, async (req, res, path) => {
    if (path === "/api/auth/session" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"user":{"name":"Fixture","marker":"legacy"}}');
      return true;
    }
    return door(req, res);
  });
}
