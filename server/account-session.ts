import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

export const sessionCookie = "backlogged_session";
export const sessionHeader = "x-backlogged-session";
const lifetime = 30 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;
export const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function cookie(req: IncomingMessage, name: string) {
  const part = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(name + "="));
  return part?.slice(name.length + 1);
}

export function setCookie(res: ServerResponse, name: string, value: string, seconds: number, secure: boolean, path = "/") {
  res.appendHeader("set-cookie", `${name}=${value}; Path=${path}; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`);
}

export function createSession(db: DatabaseSync, id: number, now = Date.now()) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hash(token), id, now + lifetime);
  return token;
}

export const sessionMarker = (token: string) => hash("browser-session:" + token);

export type BrowserSession = NonNullable<ReturnType<typeof readSession>>;

export function readSession(db: DatabaseSync, req: IncomingMessage) {
  const token = cookie(req, sessionCookie);
  if (!token || !tokenPattern.test(token)) return null;
  const tokenHash = hash(token);
  const row = db.prepare(`
    SELECT a.id, a.name, s.expires_at FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash, Date.now());
  if (typeof row?.id !== "number" || typeof row.name !== "string" || typeof row.expires_at !== "number") return null;
  return { id: row.id, name: row.name, tokenHash, expiresAt: row.expires_at, marker: sessionMarker(token) };
}

export function signIn(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, id: number, secure: boolean) {
  revokeSession(db, req);
  setCookie(res, sessionCookie, createSession(db, id), lifetime / 1000, secure);
}

export function revokeSession(db: DatabaseSync, req: IncomingMessage) {
  const token = cookie(req, sessionCookie);
  if (token && tokenPattern.test(token)) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(token));
}

export function readAgent(db: DatabaseSync, req: IncomingMessage) {
  const token = /^Bearer (bl_[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!token) return null;
  const tokenHash = hash(token);
  const id = db.prepare("SELECT account_id FROM agent_keys WHERE token_hash = ?").get(tokenHash)?.account_id;
  return typeof id === "number" ? { id, tokenHash } : null;
}
