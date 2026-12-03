import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { getDb } from "../src/db/index.js";
import { accessFromEnv, createLegacyServer } from "../tests/legacy-server.js";

const agentKey = "a".repeat(40);
const pageKey = "p".repeat(40);
const store = getDb(":memory:");
const server = createLegacyServer(store, {
  access: { publicUrl: "https://games.example.test", agentKey, pageKey },
});
let base = "";

before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  store.close();
});

function list(headers: Record<string, string>) {
  return fetch(`${base}/api/actions/library.list`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: "{}",
  });
}

test("the doors refuse a caller without a key", async () => {
  assert.equal((await list({})).status, 401);
  assert.equal((await list({ authorization: "Bearer " + "x".repeat(40) })).status, 401);
  assert.equal((await list({ "x-backlogged-page-key": "x".repeat(40) })).status, 401);
});

test("the agent key and the proxy's page key both open the doors", async () => {
  assert.equal((await list({ authorization: `Bearer ${agentKey}` })).status, 200);
  assert.equal((await list({ "x-backlogged-page-key": pageKey })).status, 200);
});

// fetch sends its own Host, so the guard is checked with node:http
function listAs(host: string, origin?: string) {
  return new Promise<number>((done, fail) => {
    const req = request(`${base}/api/actions/library.list`, {
      method: "POST",
      headers: { host, "content-type": "application/json", "x-backlogged-page-key": pageKey, ...(origin ? { origin } : {}) },
    }, (res) => { res.resume(); done(res.statusCode ?? 0); });
    req.on("error", fail);
    req.end("{}");
  });
}

test("the public host passes the guard, a foreign one does not", async () => {
  assert.equal(await listAs("games.example.test", "https://games.example.test"), 200);
  assert.notEqual(await listAs("evil.example.test"), 200);
  assert.notEqual(await listAs("games.example.test", "https://evil.example.test"), 200);
});

test("a short key or keys without a public url are refused at start", () => {
  assert.equal(accessFromEnv({}), undefined);
  assert.throws(() => accessFromEnv({ BACKLOGGED_AGENT_KEY: "short" }));
  assert.throws(() => accessFromEnv({ BACKLOGGED_PUBLIC_URL: "https://games.example.test" }));
});
