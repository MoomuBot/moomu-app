// WebAuthn speaks bytes; the Worker speaks base64url JSON. These two helpers
// translate in both directions for signing in and for adding a passkey.

type Json = Record<string, unknown>;

const bytes = (s: string) => {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

const text = (buf?: ArrayBuffer | null) =>
  buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '';

const withIds = (list: unknown) => (Array.isArray(list) ? list : []).map((c: Json) => ({ ...c, id: bytes(String(c.id)) }));

export const canUsePasskeys = () => typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;

/** True where the browser can list passkeys among a field's suggestions. */
export async function canSuggestPasskeys() {
  try {
    return canUsePasskeys() && !!(await PublicKeyCredential.isConditionalMediationAvailable?.());
  } catch {
    return false;
  }
}

/** Answers the server's challenge with a passkey on this device. */
export async function answerWithPasskey(options: Json, signal?: AbortSignal, suggest = false): Promise<Json> {
  const cred = (await navigator.credentials.get({
    signal,
    mediation: suggest ? ('conditional' as CredentialMediationRequirement) : undefined,
    publicKey: { ...options, challenge: bytes(String(options.challenge)), allowCredentials: withIds(options.allowCredentials) } as unknown as PublicKeyCredentialRequestOptions,
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No passkey was picked.');
  const r = cred.response as AuthenticatorAssertionResponse;
  return { id: cred.id, clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature), userHandle: text(r.userHandle) };
}

/** Makes a passkey for the signed-in account. */
export async function makePasskey(options: Json): Promise<Json> {
  const user = options.user as Json;
  const cred = (await navigator.credentials.create({
    publicKey: { ...options, challenge: bytes(String(options.challenge)), user: { ...user, id: bytes(String(user.id)) }, excludeCredentials: withIds(options.excludeCredentials) } as unknown as PublicKeyCredentialCreationOptions,
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No passkey was made.');
  const r = cred.response as AuthenticatorAttestationResponse;
  return { id: cred.id, clientDataJSON: text(r.clientDataJSON), attestationObject: text(r.attestationObject), transports: r.getTransports?.() ?? [] };
}

/** What to tell someone when the browser's passkey prompt ends without one. Null means say nothing. */
export function passkeyTrouble(e: unknown): string | null {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'AbortError') return null;
  if (name === 'NotAllowedError') return 'No passkey was used. Try again whenever you like.';
  if (name === 'InvalidStateError') return 'This device already holds a passkey for your account.';
  if (name === 'SecurityError') return 'Passkeys only work on moomu.live.';
  return e instanceof Error ? e.message : String(e);
}
