import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { migrateAccounts, personalTables } from "../src/db/accounts.js";
import { getDb, upsertGame } from "../src/db/index.js";
import { emptyMetadata } from "../src/types/index.js";
import { serveAccounts } from "../tests/account-server.js";
import { createBackloggedServer } from "./app.js";
import { createSession, hash, sessionCookie, sessionHeader, sessionMarker } from "./account-session.js";

const gameIds = [101, 102, 103, 104];
const credentials = { "content-type": "application/json" };

test("account HTTP, stream, MCP and agent keys stay inside the authenticated library", async () => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const a = Number(store.prepare("INSERT INTO accounts (name) VALUES ('alice')").run().lastInsertRowid);
  const b = Number(store.prepare("INSERT INTO accounts (name) VALUES ('bob')").run().lastInsertRowid);
  const begin = (id: number) => {
    const token = createSession(store, id);
    return { cookie: `${sessionCookie}=${token}`, [sessionHeader]: sessionMarker(token) };
  };
  const alice = begin(a);
  const bob = begin(b);
  for (const id of gameIds) upsertGame(store, {
    ...emptyMetadata, igdbId: id, name: `Game ${id}`, slug: `game-${id}`, releaseDate: 1_000_000_000,
    summary: null, storyline: null, coverUrl: null, rating: 90, ratingCount: 400,
    genres: ["Puzzle"], themes: [], platforms: ["PC"], gameModes: [], similarGames: gameIds.filter(other => other !== id),
  });
  const server = await serveAccounts(store, { fetchDiscovery: async () => [] });
  const { url } = server;
  function post(path: string, input: object, headers: Record<string, string> = {}) {
    return fetch(url + path, { method: "POST", headers: { ...credentials, origin: url, ...headers }, body: JSON.stringify(input) });
  }
  function call(name: string, input: object = {}, headers = alice) {
    return post("/api/actions/" + name, input, headers);
  }
  async function result(response: Response, status = 200) {
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body.result;
  }
  try {
    assert.equal((await post("/api/actions/library.list", {})).status, 401);
    assert.equal((await post("/api/actions/library.list", {}, { ...alice, origin: "http://localhost:5000" })).status, 403);
    assert.equal((await post("/api/actions/library.list", {}, { ...bob, [sessionHeader]: alice[sessionHeader] })).status, 401);
    assert.equal((await post("/api/actions/library.list", { accountId: a }, bob)).status, 400);
    for (const path of ["/api/actions", "/api/openapi.json", "/api/actions/stream", "/skill/SKILL.md"]) {
      assert.equal((await fetch(url + path)).status, 401);
    }
    const session = await fetch(url + "/api/auth/session");
    assert.equal(session.headers.get("cache-control"), "no-store");
    assert.deepEqual(await session.json(), { user: null });
    assert.equal((await post("/api/auth/demo", { name: "alice" })).status, 404);

    const row = await result(await call("library.add", { igdbId: 101, status: "played", userRating: 9, notes: "Alice private", hoursPlayed: 12 }));
    await result(await call("library.add", { igdbId: 102, status: "played", userRating: 9 }));
    assert.deepEqual(await result(await call("library.list", {}, bob)), []);
    assert.equal((await result(await call("library.stats", {}, bob))).totalGames, 0);
    assert.equal((await result(await call("game.detail", { igdbId: 101 }, bob))).library, null);
    assert.equal((await call("library.update", { igdbId: 101, notes: "Bob wrote here" }, bob)).status, 404);
    assert.deepEqual(await result(await call("library.remove", { igdbId: 101 }, bob)), { removed: false });
    await result(await call("library.add", { igdbId: 101, status: "backlog", notes: "Bob private" }, bob));
    const ownRow = await result(await call("library.update", { igdbId: 101, status: "played", userRating: 8 }, bob));
    assert.notEqual(ownRow.id, row.id);
    assert.equal(ownRow.notes, "Bob private");
    assert.equal((await result(await call("library.list")))[0].notes === "Bob private", false);

    const { categoryId } = await result(await call("category.create", { name: "favorites" }));
    const bobCategory = await result(await call("category.create", { name: "favorites" }, bob));
    assert.notEqual(bobCategory.categoryId, categoryId);
    await result(await call("category.tag", { igdbId: 101, categoryId }));
    assert.equal((await call("category.tag", { igdbId: 101, categoryId }, bob)).status, 404);
    assert.deepEqual((await result(await call("category.list", {}, bob))).map(({ id }: { id: number }) => id), [bobCategory.categoryId]);
    assert.deepEqual((await result(await call("library.list", {}, bob)))[0].categories, []);

    const { id: vote } = await result(await call("comparison.vote", { left: 101, right: 102, outcome: "left" }));
    assert.equal((await call("comparison.undo", { id: vote }, bob)).status, 409);
    assert.equal((await call("comparison.vote", { left: 101, right: 102, outcome: "left" }, bob)).status, 404);
    const bobStandings = await result(await call("comparison.standings", {}, bob));
    assert.doesNotMatch(JSON.stringify(bobStandings), /Game 102/);

    const { id: rec } = await result(await call("recommendation.log", { igdbId: 103, context: "Alice only recommendation" }));
    assert.deepEqual(await result(await call("recommendation.history", {}, bob)), []);
    assert.equal((await call("recommendation.respond", { id: rec, response: "rejected" }, bob)).status, 404);
    assert.equal((await result(await call("recommendation.history")))[0].response, null);
    await result(await call("library.add", { igdbId: 104, status: "backlog" }));
    const personalized: [string, object][] = [
      ["taste.profile", {}], ["discovery.get", {}], ["recall.batch", { mode: "recommended" }],
      ["recall.unrated", {}], ["discovery.fit", { igdbId: 103 }], ["comparison.next", {}],
    ];
    for (const [name, input] of personalized) {
      const aliceData = await result(await call(name, input));
      const bobData = await result(await call(name, input, bob));
      assert.notDeepEqual(aliceData, bobData, name);
      assert.doesNotMatch(JSON.stringify(bobData), /Alice private|Alice only recommendation/);
    }

    assert.deepEqual(await result(await call("discovery.configure", { fromYear: 2005 })), { fromYear: 2005 });
    assert.deepEqual(await result(await call("discovery.settings", {}, bob)), { fromYear: 2000 });
    assert.deepEqual(await result(await call("discovery.settings")), { fromYear: 2005 });

    assert.equal((await call("game.backfill", {}, bob)).status, 404);
    assert.equal((await call("job.get", { id: "another-job" }, bob)).status, 404);
    const exportResponse = await post("/api/auth/export", {}, bob);
    assert.equal(exportResponse.headers.get("content-disposition"), 'attachment; filename="backlogged-export.json"');
    const exported = await exportResponse.text();
    assert.match(exported, /Bob private/);
    assert.doesNotMatch(exported, /Alice|token_hash|webauthn_user_id|passkeys/);

    const key = (await (await post("/api/auth/agent/create", {}, bob)).json()).key;
    assert.equal(typeof key, "string");
    const agent = { authorization: `Bearer ${key}` };
    const agentLibrary = await result(await post("/api/actions/library.list", {}, agent));
    assert.equal(agentLibrary[0].notes, "Bob private");
    const scratch = await mkdtemp(join(tmpdir(), "backlogged-cli-"));
    try {
      const cli = join(scratch, "backlogged.mjs");
      const source = await fetch(url + "/cli/backlogged.mjs");
      assert.equal(source.status, 200);
      await writeFile(cli, await source.text());
      const { stdout } = await promisify(execFile)(process.execPath, [cli, "library.list"], {
        env: { BACKLOGGED_KEY: key, BACKLOGGED_URL: url, XDG_CONFIG_HOME: scratch },
        timeout: 5000,
      });
      assert.match(stdout, /Bob private/);
      assert.doesNotMatch(stdout, /Alice private/);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    const mcp = await post("/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "library_list", arguments: {} },
    }, { ...agent, accept: "application/json, text/event-stream" });
    assert.equal(mcp.status, 200);
    const mcpText = await mcp.text();
    assert.match(mcpText, /Bob private/);
    assert.doesNotMatch(mcpText, /Alice private/);
    const mcpWrite = await post("/mcp", {
      jsonrpc: "2.0", id: 2, method: "tools/call", params: {
        name: "library_update", arguments: { igdbId: 101, notes: "Bob updated by agent" },
      },
    }, { ...agent, accept: "application/json, text/event-stream" });
    assert.match(await mcpWrite.text(), /Bob updated by agent/);
    assert.equal((await post("/api/auth/export", {}, agent)).status, 401);
    assert.equal((await post("/api/auth/agent/revoke", {}, bob)).status, 200);
    assert.equal((await post("/api/actions/library.list", {}, agent)).status, 401);

    const stream = await fetch(url + "/api/actions/stream", { headers: bob });
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    const text = new TextDecoder();
    await reader.read(); // opening comment
    await result(await call("library.update", { igdbId: 101, notes: "Alice still private" }));
    await result(await call("library.update", { igdbId: 101, notes: "Bob changed his game" }, bob));
    const packet = text.decode((await reader.read()).value);
    assert.equal(packet.match(/library.update/g)?.length, 1);
    // send a second own event as a sentinel: any first-account event would leave an extra unread packet
    await result(await call("category.create", { name: "sentinel" }, bob));
    assert.match(text.decode((await reader.read()).value), /category.create/);
    await reader.cancel();

    const remove = await result(await call("library.remove", { igdbId: 101, returnSnapshot: true }, bob));
    await result(await call("library.restore", { igdbId: 101, snapshot: { ...remove.snapshot, id: row.id } }, bob));
    const restored = await result(await call("library.list", {}, bob));
    assert.notEqual(restored[0].id, row.id);
    assert.equal((await result(await call("game.detail", { igdbId: 101 }))).library.notes, "Alice still private");

    const staleStream = await fetch(url + "/api/actions/stream?session=" + alice[sessionHeader], { headers: { cookie: bob.cookie } });
    assert.equal(staleStream.status, 401);
    let writeLimited = false;
    for (let i = 0; i < 95 && !writeLimited; i++) {
      const updated = await call("library.update", { igdbId: 101, notes: "Rate window" }, bob);
      writeLimited = updated.status === 429;
      await updated.text();
    }
    assert.ok(writeLimited);
    assert.equal((await call("library.update", { igdbId: 101, notes: "Alice still private" })).status, 200);

    const limitHeaders = { ...credentials, origin: url };
    let limited: Response | undefined;
    for (let i = 0; i < 45 && !limited; i++) {
      const attempt = await fetch(url + "/api/auth/login/options", { method: "POST", headers: { ...limitHeaders, "x-forwarded-for": `192.0.2.${i + 1}` }, body: "{}" });
      if (attempt.status === 429) limited = attempt;
      await attempt.text();
    }
    assert.ok(limited?.headers.get("retry-after"));
    assert.deepEqual(store.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    await server.close();
    store.close();
  }
});

test("erasing an account cascades all personal records while leaving the catalog and another account", () => {
  const db = getDb(":memory:");
  try {
    migrateAccounts(db, null);
    db.exec(`
      INSERT INTO accounts (id, name) VALUES (10, 'first'), (20, 'second');
      INSERT INTO games (id, igdb_id, slug, name) VALUES (1, 101, 'one', 'One'), (2, 102, 'two', 'Two');
      INSERT INTO library (account_id, id, game_id, status) VALUES (10, 5, 1, 'played'), (20, 6, 1, 'played');
      INSERT INTO categories (account_id, id, name) VALUES (10, 7, 'tag');
      INSERT INTO game_categories VALUES (10, 1, 7);
      INSERT INTO comparisons (account_id, left_game_id, right_game_id, outcome) VALUES (10, 1, 2, 'left');
      INSERT INTO recommendation_log (account_id, game_id, context) VALUES (10, 1, 'private');
      INSERT INTO rating_shift VALUES (10, 99, 2, 9.5, 'then', 'later');
      INSERT INTO passkeys VALUES ('one', 10, X'01', 0);
      INSERT INTO sessions VALUES ('hash', 10, 10000000);
      INSERT INTO agent_keys VALUES (10, 'hash');
      DELETE FROM accounts WHERE id = 10;
    `);
    for (const table of [...personalTables, "passkeys", "sessions", "agent_keys"]) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE account_id = 10`).get()?.n, 0, table);
    }
    assert.equal(db.prepare("SELECT count(*) AS n FROM library WHERE account_id = 20").get()?.n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM games").get()?.n, 2);
  } finally {
    db.close();
  }
});

test("auth budgets use Caddy's single client IP and fall back for invalid values", async () => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const server = await serveAccounts(store, {}, { trustedProxyIp: "127.0.0.1" });
  async function attempt(forwarded: string) {
    const response = await fetch(server.url + "/api/auth/login/options", {
      method: "POST",
      headers: { ...credentials, origin: server.url, "x-forwarded-for": forwarded },
      body: "{}",
    });
    await response.text();
    return response.status;
  }
  try {
    for (let i = 0; i < 40; i++) assert.equal(await attempt("192.0.2.1"), 200);
    assert.equal(await attempt("192.0.2.1"), 429);
    assert.equal(await attempt("2001:db8::1"), 200);
    for (let i = 0; i < 40; i++) assert.equal(await attempt("192.0.2.1, 192.0.2.2"), 200);
    assert.equal(await attempt("not-an-ip"), 429);
  } finally {
    await server.close();
    store.close();
  }
});

test("disabling agents hides key settings and blocks doors and existing keys", async () => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const account = Number(store.prepare("INSERT INTO accounts (name) VALUES ('owner')").run().lastInsertRowid);
  const token = createSession(store, account);
  const key = "bl_existing-key";
  store.prepare("INSERT INTO agent_keys VALUES (?, ?)").run(account, hash(key));
  const server = await serveAccounts(store, {}, {});
  const session = { cookie: `${sessionCookie}=${token}`, [sessionHeader]: sessionMarker(token) };
  function post(path: string, headers: Record<string, string>) {
    return fetch(server.url + path, {
      method: "POST", headers: { ...credentials, origin: server.url, ...headers }, body: "{}",
    });
  }
  try {
    const view = await fetch(server.url + "/api/auth/session", { headers: session });
    assert.equal((await view.json()).user.agentKey, undefined);
    for (const path of ["/setup", "/cli/backlogged.mjs", "/skill/SKILL.md", "/actions.js", "/api/openapi.json"]) {
      assert.equal((await fetch(server.url + path, { headers: session })).status, 404);
    }
    assert.equal((await post("/mcp", session)).status, 404);
    assert.equal((await post("/api/auth/agent/create", session)).status, 404);
    assert.equal((await post("/api/auth/agent/revoke", session)).status, 404);
    assert.equal((await post("/api/actions/library.stats", { authorization: `Bearer ${key}` })).status, 401);
    assert.equal((await post("/api/actions/library.stats", session)).status, 200);
  } finally {
    await server.close();
    store.close();
  }
});

test("the private connector can use its key without enabling browser or public agents", async () => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const account = Number(store.prepare("INSERT INTO accounts (name) VALUES ('owner')").run().lastInsertRowid);
  const key = "bl_" + "a".repeat(43);
  store.prepare("INSERT INTO agent_keys VALUES (?, ?)").run(account, hash(key));
  const port = 0;
  const server = createBackloggedServer(store, {
    accounts: { origin: new URL("https://games.example"), ownerConnector: { peer: "127.0.0.1", host: "bridge.example" } },
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const connectorPort = address.port;
  function post(path: string, host: string, extra: Record<string, string> = {}) {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request({
        hostname: "127.0.0.1", port: connectorPort, path, method: "POST",
        headers: { ...credentials, host, authorization: `Bearer ${key}`, ...extra },
      }, response => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      });
      req.on("error", reject);
      req.end("{}");
    });
  }
  try {
    assert.equal(await post("/api/actions/library.stats", "bridge.example"), 200);
    assert.equal(await post("/api/actions/library.stats", "games.example"), 401);
    assert.equal(await post("/api/actions/library.stats", "bridge.example", { origin: "https://games.example" }), 403);
    assert.equal(await post("/mcp", "bridge.example"), 403);
    assert.equal(await post("/mcp", "games.example"), 404);
  } finally {
    server.close();
    server.closeAllConnections();
    store.close();
  }
});

test("a long note can be edited and a removed game restored through the account doors", async () => {
  const store = getDb(":memory:");
  migrateAccounts(store, null);
  const account = Number(store.prepare("INSERT INTO accounts (name) VALUES ('noter')").run().lastInsertRowid);
  const token = createSession(store, account);
  const headers = { cookie: `${sessionCookie}=${token}`, [sessionHeader]: sessionMarker(token) };
  for (const id of [201, 202, 203]) upsertGame(store, {
    ...emptyMetadata, igdbId: id, name: `Note Game ${id}`, slug: `note-game-${id}`, releaseDate: null,
    summary: null, storyline: null, coverUrl: null, rating: null, ratingCount: null,
    genres: [], themes: [], platforms: [], gameModes: [], similarGames: [],
  });
  const server = await serveAccounts(store, { fetchDiscovery: async () => [] });
  const call = (name: string, input: object) => fetch(`${server.url}/api/actions/${name}`, {
    method: "POST", headers: { ...credentials, origin: server.url, ...headers }, body: JSON.stringify(input),
  });
  try {
    // the rating panel sends the replacement and, as its conflict guard, the note it opened with
    const long = "a".repeat(17_000);
    const added = await (await call("library.add", { igdbId: 201, status: "played", notes: long })).json();
    const edited = await call("library.update", {
      igdbId: 201, notes: long.slice(0, -1) + "b", expected: { id: added.result.id, notes: long },
    });
    assert.equal(edited.status, 200, await edited.clone().text());

    // the longest valid note in two-byte characters still round-trips through Remove and Undo
    const wide = "ř".repeat(20_000);
    await call("library.add", { igdbId: 202, status: "played", notes: wide });
    const removed = (await (await call("library.remove", { igdbId: 202, returnSnapshot: true })).json()).result;
    const restored = await call("library.restore", { igdbId: 202, snapshot: removed.snapshot });
    assert.equal(restored.status, 200, await restored.clone().text());

    // a note longer than the editor allows can only come from the old single-library build. Remove refuses rather
    // than delete a game its own Undo could not put back
    const gameId = store.prepare("SELECT id FROM games WHERE igdb_id = 203").get()?.id;
    store.prepare("INSERT INTO library (account_id, game_id, status, notes) VALUES (?, ?, 'played', ?)")
      .run(account, Number(gameId), "c".repeat(20_001));
    const refused = await call("library.remove", { igdbId: 203, returnSnapshot: true });
    assert.equal(refused.status, 422);
    assert.match((await refused.json()).error.message, /note.*20,000/);
    assert.ok(store.prepare("SELECT 1 FROM library WHERE game_id = ?").get(Number(gameId)));
  } finally {
    await server.close();
  }
});
