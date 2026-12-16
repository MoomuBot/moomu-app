// Talking to the moomu Worker (workers/edge). Every call is same-origin with
// the session cookie; a failed call throws Problem with the server's words.

export class Problem extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
  }
}

export async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': body instanceof Blob ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new Problem("We couldn't reach moomu. Check your connection and try again.", 0);
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* a plain text answer */
  }
  if (!res.ok) {
    const said = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
    const message = typeof said === 'string' && said ? said : typeof data === 'string' && data ? data : `Something went wrong (${res.status}).`;
    throw new Problem(message, res.status, data);
  }
  return data as T;
}

export type Platform = 'twitch' | 'kick' | 'youtube';

export const PLATFORM: Record<Platform, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };

export type Role = 'owner' | 'editor' | 'moderator' | 'viewer';

/** A platform account linked to the signed-in moomu account. */
export interface Identity { platform: string; id: string; login: string; displayName: string; avatar: string; scopes: string[] }

/** A channel this account can open: its own, or one it helps run. */
export interface ChannelRef { key: string; role: Role; name: string; login: string; avatar: string; profile?: PublicProfile }
export interface PublicProfile { handle: string; name: string; about: string; revision: number; renameAt: number }
export type ProfileUpdate = (key: string, profile: PublicProfile) => void;
export const channelAddress = (channel: ChannelRef) => channel.profile ? '@' + channel.profile.handle : '';

export interface Me { accountId: string; identities: Identity[]; channels: ChannelRef[] }

export interface SignInStep {
  next?: string;
  twoFactor?: boolean;
  sent?: boolean;
}

export const me = () => call<Me>('GET', '/v1/me');

/** Sign-in steps that don't go through a streaming platform (workers/edge/src/login.rs). */
export const login = <T = SignInStep>(step: string, body?: unknown) =>
  body === undefined ? call<T>('GET', `/v1/login/${step}`) : call<T>('POST', `/v1/login/${step}`, body);

/** Calls under /v1/channels/{key}/. */
export const channel = (key: string) => {
  const base = `/v1/channels/${encodeURIComponent(key)}`;
  // Several panels read the same settings when they mount together. Share
  // only requests in flight for this channel, never a response across writes.
  const pending = new Map<string, Promise<unknown>>();
  const write = <T>(path: string, body?: unknown) => {
    pending.clear();
    return call<T>('POST', `${base}/${path}`, body).finally(() => pending.clear());
  };
  return {
    get<T>(path: string): Promise<T> {
      const existing = pending.get(path);
      if (existing) return existing as Promise<T>;
      const request = call<T>('GET', `${base}/${path}`).finally(() => {
        if (pending.get(path) === request) pending.delete(path);
      });
      pending.set(path, request);
      return request;
    },
    post: write,
    upload: <T>(path: string, file: Blob) => write<T>(path, file),
    socket: () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}/ws`,
  };
};

// Connect.js owns its own authentication window. End its session at actual
// sign-out, without tying Moomu logout to the availability of a third party.
let endConnectSession: (() => Promise<void>) | undefined;
export function registerConnectLogout(logout: () => Promise<void>) {
  endConnectSession = logout;
}
export async function signOut() {
  const close = endConnectSession;
  endConnectSession = undefined;
  const stripe = close && Promise.resolve().then(close).catch(() => {});
  await call<unknown>('POST', '/auth/sign-out');
  if (stripe) await Promise.race([stripe, new Promise(resolve => setTimeout(resolve, 1200))]);
}
