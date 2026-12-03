import { z } from 'zod';

const sessionView = z.object({
  user: z.object({ name: z.string(), marker: z.string(), passkey: z.boolean().optional(), agentKey: z.boolean().optional() }).nullable(),
  demos: z.array(z.string()).optional(),
});

export type SessionView = z.infer<typeof sessionView>;
export type CurrentUser = NonNullable<SessionView['user']>;
const changeKey = 'backlogged.session.changed';
let marker: string | undefined;
let leaving = false;

export async function getSession() {
  const response = await fetch('/api/auth/session', { cache: 'no-store' });
  if (!response.ok) throw new Error('Can’t reach Backlogged.');
  return sessionView.parse(await response.json());
}

export function startSession(user: CurrentUser | null) {
  marker = user?.marker;
  window.addEventListener('storage', event => {
    if (event.key === changeKey) leave();
  });
  const verify = async () => {
    try {
      if ((await getSession()).user?.marker !== marker) leave();
    } catch {
      // a temporary connection error does not change the current identity
    }
  };
  window.addEventListener('focus', () => { void verify(); });
  window.addEventListener('pagehide', () => { conceal(); });
  window.addEventListener('pageshow', event => {
    if (event.persisted) leave();
  });
}

export function sessionHeaders() {
  return marker ? { 'X-Backlogged-Session': marker } : undefined;
}

// EventSource reconnects using the current cookie; pin every reconnect to this document's session.
export class SessionEvents extends EventSource {
  constructor(url: string, init?: EventSourceInit) {
    const endpoint = new URL(url, window.location.origin);
    if (marker) endpoint.searchParams.set('session', marker);
    super(endpoint, init);
  }
}

function conceal() {
  document.getElementById('root')?.setAttribute('hidden', '');
}

export function leave() {
  if (leaving) return;
  leaving = true;
  conceal();
  window.location.reload();
}

export function accountChanged() {
  try {
    localStorage.setItem(changeKey, crypto.randomUUID());
  } catch {
    // the session marker still guards delayed requests if storage is blocked
  }
  leaving = true;
  conceal();
  window.location.replace('/');
}

export async function authRequest(path: string, input: object = {}) {
  const response = await fetch('/api/auth/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
    body: JSON.stringify(input),
    cache: 'no-store',
  });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(data);
    if (response.status === 401 && marker) leave();
    throw new Error(error.success ? error.data.error.message : 'Backlogged couldn’t complete that request.');
  }
  return response;
}
