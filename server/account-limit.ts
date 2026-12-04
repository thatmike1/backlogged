import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { ActionError } from "oneset";

export function clientIp(req: IncomingMessage, trustedProxyIp: string | undefined) {
  const peer = req.socket.remoteAddress ?? "unknown";
  const forwarded = req.headers["x-forwarded-for"];
  return peer === trustedProxyIp && typeof forwarded === "string" && isIP(forwarded) ? forwarded : peer;
}

/** bounded in-process fixed windows; a full table rejects new keys until the next window */
export function makeLimit(limit: number, windowMs: number, capacity = 4096) {
  let reset = 0;
  const counters = new Map<string, number>();
  return (key: string) => {
    const now = Date.now();
    if (now >= reset) {
      counters.clear();
      reset = now + windowMs;
    }
    const count = counters.get(key) ?? 0;
    if (count >= limit || (count === 0 && counters.size >= capacity)) {
      throw new ActionError(429, "rate_limit", "Too many requests. Try again shortly.", {
        headers: { "retry-after": String(Math.ceil((reset - now) / 1000)) },
      });
    }
    counters.set(key, count + 1);
  };
}
