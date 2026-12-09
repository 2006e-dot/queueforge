import type { Overview } from '@queueforge/shared';

export interface Session {
  accessToken: string;
  user: { id: string; email: string };
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

let token = '';
let refreshing: Promise<Session | null> | undefined;
let onSession: (session: Session | null) => void = () => {};

export function subscribeSession(listener: typeof onSession) {
  onSession = listener;
}

function applySession(session: Session | null) {
  token = session?.accessToken ?? '';
  onSession(session);
  return session;
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const json = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, json?.error ?? 'The request could not be completed');
  return json as T;
}

export function refreshSession() {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (response) => response.status === 401 ? null : read<Session>(response))
    .then(applySession)
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

export interface AuthInput { email: string; password: string; secretKey?: string }
export type AuthResult = Session & { secretKey?: string };

/**
 * Signs up, signs in or resets the password. When the server issues a new secret key, the session is
 * returned but not applied yet, so the page can show the key once before entering the workspace.
 */
export async function authenticate(mode: 'signup' | 'login' | 'reset-password', input: AuthInput) {
  const response = await fetch('/api/auth/' + mode, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result = await read<AuthResult>(response);
  if (!result.secretKey) applySession(result);
  return result;
}

export function enterSession(session: Session) {
  applySession({ accessToken: session.accessToken, user: session.user });
}

export async function signOut() {
  const response = await fetch('/api/auth/logout', { method: 'POST' });
  await read<void>(response);
  applySession(null);
}

async function authorized(path: string, options: RequestInit = {}) {
  function send() {
    return fetch(path, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: 'Bearer ' + token,
      },
    });
  }
  const response = await send();
  if (response.status !== 401 || options.signal?.aborted) return response;
  const session = await refreshSession();
  return session ? send() : response;
}

export async function api<T>(path: string, options?: RequestInit) {
  return read<T>(await authorized('/api' + path, options));
}

export const json = (method: string, value: unknown): RequestInit => ({
  method, body: JSON.stringify(value),
});

export async function readOverviewEvents(
  path: string,
  signal: AbortSignal,
  onOpen: () => void,
  onOverview: (overview: Overview) => void,
) {
  const response = await authorized('/api' + path, { signal });
  if (!response.ok || !response.body) throw new ApiError(response.status, 'Live updates are unavailable');
  onOpen();

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (event.startsWith('event: overview\ndata: ')) {
          onOverview(JSON.parse(event.slice('event: overview\ndata: '.length)) as Overview);
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
