import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ActionError, createRegistry } from "oneset";
import { doors, type DoorsHandler } from "oneset/doors";
import { createDiscovery } from "../discovery/actions.js";
import { catalogQuery, createCatalog } from "../discovery/catalog.js";
import { createBackloggedRegistry } from "../src/actions.js";
import { createComparison } from "../src/compare/actions.js";
import { hasAccounts } from "../src/db/accounts.js";
import { createAuth, type AccountOptions } from "./account-auth.js";
import { clientIp, makeLimit } from "./account-limit.js";
import { readAgent, readSession, sessionHeader } from "./account-session.js";

interface DoorOptions extends AccountOptions {
  source?: NonNullable<Parameters<typeof createBackloggedRegistry>[1]>["source"];
  fetchDiscovery?: Parameters<typeof createDiscovery>[1];
  catalogOnly?: boolean;
  ownerConnector?: { peer: string; host: string };
}

const agentPaths = new Set(["/api/openapi.json", "/mcp", "/cli/backlogged.mjs", "/skill/SKILL.md", "/actions.js", "/setup"]);

export function accountDoors(store: DatabaseSync, options: DoorOptions) {
  if (!hasAccounts(store)) throw new Error("Run the accounts migration before starting this database.");
  store.exec("PRAGMA secure_delete = ON");
  const { origin, source, fetchDiscovery, catalogOnly, trustedProxyIp, agentAccess, ownerConnector } = options;
  const staticMount = doors(createRegistry([]), {
    name: "backlogged", url: origin.origin, quiet: true, origins: [origin.origin], hosts: [origin.host],
    caller: () => { throw new ActionError(401, "sign_in", "Sign in to continue."); },
  });
  const sharedCatalog = createCatalog(fetchDiscovery ?? catalogQuery);
  const accountBudget = makeLimit(240, 60_000);
  const writeBudget = makeLimit(90, 60_000);
  const compareBudget = makeLimit(36, 60_000);
  const peerBudget = makeLimit(600, 60_000);
  const totalBudget = makeLimit(4000, 60_000);
  const handlers = new Map<number, DoorsHandler>();
  const streams = new Map<number, Set<ServerResponse>>();
  const auth = createAuth(store, options, id => {
    for (const stream of streams.get(id) ?? []) stream.end();
    handlers.delete(id);
  });

  function fromConnector(req: IncomingMessage, path: string) {
    return ownerConnector !== undefined && req.socket.remoteAddress === ownerConnector.peer
      && req.headers.host === ownerConnector.host && req.headers.origin === undefined
      && req.method === "POST" && path.startsWith("/api/actions/") && path !== "/api/actions/stream";
  }

  function principal(req: IncomingMessage) {
    if (req.headers.authorization !== undefined) {
      return agentAccess || fromConnector(req, req.url ?? "") ? readAgent(store, req) : null;
    }
    const session = readSession(store, req);
    if (!session) return null;
    // a queued write in an old tab must fail if the shared cookie has switched accounts
    if (req.method === "POST" && (req.headers.origin !== origin.origin || req.headers[sessionHeader] !== session.marker)) return null;
    if (req.method === "GET" && req.url?.startsWith("/api/actions/stream")) {
      const expected = req.headers[sessionHeader] ?? new URL(req.url, origin).searchParams.get("session");
      if (expected !== session.marker) return null;
    }
    return session;
  }

  type Principal = NonNullable<ReturnType<typeof principal>>;

  function handler(id: number) {
    const cached = handlers.get(id);
    handlers.delete(id);
    if (cached) {
      handlers.set(id, cached);
      return cached;
    }
    const discovery = createDiscovery(store, fetchDiscovery, id, sharedCatalog);
    const registry = createBackloggedRegistry(store, {
      source, owner: id, catalogOnly, cachedGame: discovery.findGame,
      beforeAction: action => {
        if (action.mutates) writeBudget(String(id));
        if (action.name.startsWith("comparison.")) compareBudget(String(id));
      },
      extend: () => [...discovery.actions, ...createComparison(store, Math.random, id)],
    });
    const mount = doors(registry, {
      // the largest valid request is an update carrying a 20,000-character note twice (the new one and the one it
      // replaces, as its conflict guard), at up to 6 JSON bytes a character
      name: "backlogged", url: origin.origin, quiet: true, maxBody: 256 * 1024,
      origins: [origin.origin], hosts: [origin.host, ...(ownerConnector ? [ownerConnector.host] : [])],
      instructions: "Read and update the signed-in account's game library. Change the library only on request.",
      caller: req => {
        const caller = principal(req);
        if (!caller || caller.id !== id) throw new ActionError(401, "sign_in", "Sign in to continue.");
        return caller;
      },
      hears: (_change, subscriber: Principal) => {
        const row = "marker" in subscriber
          ? store.prepare("SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?").get(subscriber.tokenHash, Date.now())
          : store.prepare("SELECT 1 FROM agent_keys WHERE token_hash = ?").get(subscriber.tokenHash);
        return Boolean(row);
      },
    });
    // a stream's registry must remain the one receiving writes. bound the idle registry cache.
    handlers.set(id, mount);
    if (handlers.size > 128) {
      const idle = [...handlers.keys()].find(key => key !== id && !streams.has(key));
      if (idle !== undefined) handlers.delete(idle);
    }
    return mount;
  }

  return async (req: IncomingMessage, res: ServerResponse, path: string, rawPath: string) => {
    if (!fromConnector(req, rawPath) &&
      (req.headers.host !== origin.host || (req.headers.origin !== undefined && req.headers.origin !== origin.origin))) {
      throw new ActionError(403, "foreign_origin", "Open the app at its configured address.");
    }
    if (path.startsWith("/api/auth/")) {
      await auth(req, res, path);
      return true;
    }
    if (agentPaths.has(rawPath) && !agentAccess) throw new ActionError(404, "not_found", "Page not found.");
    if (!rawPath.startsWith("/api/actions/") && rawPath !== "/api/actions" && !agentPaths.has(rawPath)) return false;
    // the CLI and its installation page are static. schema and action responses require a principal.
    const publicFile = ["/cli/backlogged.mjs", "/actions.js", "/setup"].includes(rawPath) && req.method === "GET";
    const caller = principal(req);
    if (!caller && !publicFile) throw new ActionError(401, "sign_in", "Sign in or send an account's agent key.");
    totalBudget("doors");
    peerBudget(clientIp(req, trustedProxyIp));
    if (caller) accountBudget(String(caller.id));
    if (!caller) {
      // these three static routes never call the registry; the empty registry has no actions or jobs
      return staticMount(req, res);
    }
    const mount = handler(caller.id);
    if (rawPath === "/api/actions/stream" && req.method === "GET") {
      const active = streams.get(caller.id) ?? new Set();
      if (active.size >= 4 || (streams.size >= 100 && !streams.has(caller.id))) {
        throw new ActionError(429, "stream_limit", "Too many open change streams.");
      }
      active.add(res);
      streams.set(caller.id, active);
      const timer = setInterval(() => {
        if (principal(req)?.tokenHash !== caller.tokenHash) res.end();
      }, 10_000);
      res.once("close", () => {
        clearInterval(timer);
        active.delete(res);
        if (!active.size) streams.delete(caller.id);
      });
    }
    return mount(req, res);
  };
}
