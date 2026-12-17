import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { ActionError } from "oneset";
import { createGuard } from "oneset/doors";
import { z } from "zod";
import { transaction } from "../src/db/index.js";
import { exportAccount } from "./account-export.js";
import { clientIp, makeLimit } from "./account-limit.js";
import {
  cookie, hash, readSession, revokeSession, sessionCookie, sessionHeader, setCookie, signIn,
} from "./account-session.js";

const challengeCookie = "backlogged_challenge";
const challengePath = "/api/auth";
const challengeSeconds = 300;
const token = () => randomBytes(32).toString("base64url");
const nameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/, "Use 3–32 letters, digits, dots, dashes or underscores.");
const credential = z.object({
  id: z.string(), rawId: z.string(), type: z.literal("public-key"),
  clientExtensionResults: z.object({}),
});
const registration = credential.extend({
  response: z.object({ clientDataJSON: z.string(), attestationObject: z.string() }),
});
const authentication = credential.extend({
  response: z.object({
    clientDataJSON: z.string(), authenticatorData: z.string(), signature: z.string(), userHandle: z.string().optional(),
  }),
});

type Prompt =
  | { kind: "register"; challenge: string; name: string; userHandle: string }
  | { kind: "add"; challenge: string; accountId: number; session: string }
  | { kind: "login"; challenge: string }
  | { kind: "authorize"; challenge: string; accountId: number; session: string }
  | { kind: "delete"; challenge: string; accountId: number; session: string };
type Pending = Prompt & { expiresAt: number };

export interface AccountOptions {
  origin: URL;
  trustedProxyIp?: string;
  agentAccess?: boolean;
  demo?: ReadonlyMap<string, number>;
}

export function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(data));
}

const invalid = () => new ActionError(400, "passkey_failed", "The passkey could not be verified. Start again.");
const signedOut = () => new ActionError(401, "sign_in", "Sign in to continue.");
const unavailable = () => new ActionError(409, "name_taken", "That name is taken. Pick another.");

export function createAuth(db: DatabaseSync, { origin, demo, trustedProxyIp, agentAccess }: AccountOptions, onDelete: (id: number) => void) {
  if (demo && (process.env.NODE_ENV === "production" || origin.origin !== "http://localhost:1374")) {
    throw new Error("Demo sign-in requires the dedicated localhost demo.");
  }
  const secure = origin.protocol === "https:";
  const expected = { expectedOrigin: origin.origin, expectedRPID: origin.hostname, requireUserVerification: true };
  const prompts = new Map<string, Pending>();
  const signupLimit = makeLimit(12, 60 * 60 * 1000);
  const attemptLimit = makeLimit(40, 60 * 1000);
  const globalLimit = makeLimit(300, 60 * 1000);
  const accountLimit = makeLimit(40, 60 * 1000);
  const guard = createGuard({ maxBody: 64 * 1024 });

  function issue(res: ServerResponse, prompt: Prompt) {
    const now = Date.now();
    for (const [id, value] of prompts) {
      if (value.expiresAt > now && prompts.size < 4096) break;
      prompts.delete(id);
    }
    const id = token();
    prompts.set(id, { ...prompt, expiresAt: now + challengeSeconds * 1000 });
    setCookie(res, challengeCookie, id, challengeSeconds, secure, challengePath);
  }

  function take(req: IncomingMessage, res: ServerResponse) {
    const id = cookie(req, challengeCookie) ?? "";
    const pending = prompts.get(id);
    prompts.delete(id);
    setCookie(res, challengeCookie, "", 0, secure, challengePath);
    if (!pending || pending.expiresAt <= Date.now()) throw invalid();
    return pending;
  }

  function holder(req: IncomingMessage) {
    const session = readSession(db, req);
    if (!session || session.marker !== req.headers[sessionHeader]) throw signedOut();
    return session;
  }

  function credentialIds(id: number) {
    return db.prepare("SELECT id FROM passkeys WHERE account_id = ?").all(id).flatMap(row =>
      typeof row.id === "string" ? [{ id: row.id }] : []);
  }

  function requireSame(req: IncomingMessage, pending: Extract<Prompt, { kind: "add" | "delete" | "authorize" }>) {
    const session = holder(req);
    if (pending.accountId !== session.id || pending.session !== session.tokenHash) throw invalid();
    return session;
  }

  function registrationOptions(name: string, handle: string, excludeCredentials: { id: string }[]) {
    return generateRegistrationOptions({
      rpName: "Backlogged", rpID: origin.hostname, userName: name, userDisplayName: name,
      userID: new Uint8Array(Buffer.from(handle, "base64url")), attestationType: "none", excludeCredentials,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
  }

  return async (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (req.method === "GET" && path === "/api/auth/session") {
      const session = readSession(db, req);
      const agentKey = session && agentAccess
        ? !!db.prepare("SELECT 1 FROM agent_keys WHERE account_id = ?").get(session.id) : undefined;
      return sendJson(res, 200, {
        user: session && { name: session.name, marker: session.marker, passkey: credentialIds(session.id).length > 0, agentKey },
        ...(demo ? { demos: [...demo.keys()] } : {}),
      });
    }
    if (!demo && path === "/api/auth/demo") throw new ActionError(404, "not_found", "Page not found.");
    if (req.method !== "POST") throw new ActionError(405, "method_not_allowed", "Use POST.");
    if (req.headers.origin !== origin.origin) throw new ActionError(403, "foreign_origin", "Open the app and try again.");
    globalLimit("auth");
    const peer = clientIp(req, trustedProxyIp);
    attemptLimit(peer);
    const input = z.record(z.string(), z.unknown()).safeParse(await guard.readJson(req));
    if (!input.success) throw new ActionError(400, "invalid_body", "Send a JSON object.");
    const body = input.data;

    switch (path) {
      case "/api/auth/register/options": {
        signupLimit(peer);
        const name = nameSchema.safeParse(body.name);
        if (!name.success) throw new ActionError(400, "invalid_name", name.error.issues[0]?.message ?? "Choose a name.");
        if (db.prepare("SELECT 1 FROM accounts WHERE name = ?").get(name.data)) throw unavailable();
        const options = await registrationOptions(name.data, token(), []);
        issue(res, { kind: "register", challenge: options.challenge, name: name.data, userHandle: options.user.id });
        return sendJson(res, 200, options);
      }
      case "/api/auth/register/verify":
      case "/api/auth/passkey/verify": {
        const pending = take(req, res);
        const kind = path === "/api/auth/register/verify" ? "register" : "add";
        if (pending.kind !== kind) throw invalid();
        if (pending.kind === "add") requireSame(req, pending);
        const parsed = registration.safeParse(body.response);
        if (!parsed.success) throw invalid();
        const result = await verifyRegistrationResponse({
          response: parsed.data, expectedChallenge: pending.challenge, ...expected,
        }).catch(() => { throw invalid(); });
        if (!result.verified || !result.registrationInfo) throw invalid();
        const { id, publicKey, counter } = result.registrationInfo.credential;
        const accountId = transaction(db, () => {
          if (db.prepare("SELECT 1 FROM passkeys WHERE id = ?").get(id)) throw invalid();
          if (pending.kind === "add") {
            const session = requireSame(req, pending);
            if (credentialIds(session.id).length >= 5) throw new ActionError(409, "passkey_limit", "This account already has five passkeys.");
            db.prepare("INSERT INTO passkeys VALUES (?, ?, ?, ?)").run(id, session.id, publicKey, counter);
            return session.id;
          }
          if (db.prepare("SELECT 1 FROM accounts WHERE name = ?").get(pending.name)) throw unavailable();
          const account = Number(db.prepare("INSERT INTO accounts (name, webauthn_user_id) VALUES (?, ?)")
            .run(pending.name, pending.userHandle).lastInsertRowid);
          db.prepare("INSERT INTO passkeys VALUES (?, ?, ?, ?)").run(id, account, publicKey, counter);
          return account;
        });
        if (pending.kind === "register") signIn(db, req, res, accountId, secure);
        return sendJson(res, 200, { ok: true });
      }
      case "/api/auth/login/options":
      case "/api/auth/delete/options":
      case "/api/auth/passkey/options": {
        const kind = path === "/api/auth/delete/options" ? "delete" : path === "/api/auth/passkey/options" ? "authorize" : "login";
        const session = kind !== "login" ? holder(req) : null;
        const existing = session ? credentialIds(session.id) : undefined;
        if (existing?.length === 0) throw new ActionError(409, "demo_account", "Demo accounts reset when the demo stops.");
        const options = await generateAuthenticationOptions({
          rpID: origin.hostname, userVerification: "required", allowCredentials: existing,
        });
        issue(res, session && kind !== "login"
          ? { kind, challenge: options.challenge, accountId: session.id, session: session.tokenHash }
          : { kind: "login", challenge: options.challenge });
        return sendJson(res, 200, options);
      }
      case "/api/auth/login/verify":
      case "/api/auth/delete/verify":
      case "/api/auth/passkey/authorize": {
        const pending = take(req, res);
        const kind = path === "/api/auth/delete/verify" ? "delete" : path === "/api/auth/passkey/authorize" ? "authorize" : "login";
        if (pending.kind !== kind) throw invalid();
        const parsed = authentication.safeParse(body.response);
        if (!parsed.success) throw invalid();
        const response = parsed.data;
        const row = db.prepare(`
          SELECT p.account_id, p.public_key, p.counter, a.webauthn_user_id FROM passkeys p
          JOIN accounts a ON a.id = p.account_id WHERE p.id = ?
        `).get(response.id);
        if (typeof row?.account_id !== "number" || !(row.public_key instanceof Uint8Array)
          || typeof row.counter !== "number" || (response.response.userHandle && response.response.userHandle !== row.webauthn_user_id)) {
          throw invalid();
        }
        const { account_id: accountId, counter } = row;
        if (pending.kind !== "login" && requireSame(req, pending).id !== accountId) throw invalid();
        const result = await verifyAuthenticationResponse({
          response, expectedChallenge: pending.challenge, ...expected,
          credential: { id: response.id, publicKey: new Uint8Array(row.public_key), counter },
        }).catch(() => { throw invalid(); });
        if (!result.verified) throw invalid();
        transaction(db, () => {
          // a concurrent assertion or deletion invalidates the credential read before verification
          const changed = db.prepare("UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?")
            .run(result.authenticationInfo.newCounter, response.id, counter);
          if (!changed.changes) throw invalid();
          if (pending.kind === "delete") {
            requireSame(req, pending);
            db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);
          } else if (pending.kind === "login") {
            signIn(db, req, res, accountId, secure);
          } else {
            requireSame(req, pending);
          }
        });
        if (pending.kind === "delete") {
          onDelete(accountId);
          setCookie(res, sessionCookie, "", 0, secure);
        }
        if (pending.kind === "authorize") {
          const session = requireSame(req, pending);
          const handle = row.webauthn_user_id;
          if (typeof handle !== "string") throw invalid();
          const existing = credentialIds(session.id);
          if (existing.length >= 5) throw new ActionError(409, "passkey_limit", "This account already has five passkeys.");
          const options = await registrationOptions(session.name, handle, existing);
          issue(res, { kind: "add", challenge: options.challenge, accountId, session: session.tokenHash });
          return sendJson(res, 200, options);
        }
        return sendJson(res, 200, { ok: true });
      }
      case "/api/auth/logout":
        holder(req);
        revokeSession(db, req);
        setCookie(res, sessionCookie, "", 0, secure);
        return sendJson(res, 200, { ok: true });
      case "/api/auth/export": {
        const session = holder(req);
        accountLimit(String(session.id));
        res.setHeader("content-disposition", 'attachment; filename="backlogged-export.json"');
        return sendJson(res, 200, exportAccount(db, session.id));
      }
      case "/api/auth/agent/create":
      case "/api/auth/agent/revoke": {
        if (!agentAccess) throw new ActionError(404, "not_found", "Page not found.");
        const session = holder(req);
        accountLimit(String(session.id));
        if (path.endsWith("/revoke")) {
          db.prepare("DELETE FROM agent_keys WHERE account_id = ?").run(session.id);
          return sendJson(res, 200, { ok: true });
        }
        const key = "bl_" + token();
        db.prepare(`
          INSERT INTO agent_keys VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET token_hash = excluded.token_hash
        `).run(session.id, hash(key));
        return sendJson(res, 200, { key });
      }
      case "/api/auth/demo": {
        const account = typeof body.name === "string" ? demo?.get(body.name) : undefined;
        if (!account) throw new ActionError(404, "not_found", "Demo account not found.");
        signIn(db, req, res, account, secure);
        return sendJson(res, 200, { ok: true });
      }
      default:
        throw new ActionError(404, "not_found", "Page not found.");
    }
  };
}
