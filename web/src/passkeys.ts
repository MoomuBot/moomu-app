// Passkeys in the browser: turns the server's JSON options (base64url) into
// what navigator.credentials wants, and the answer back into JSON for
// workers/edge/src/login.rs.

type Json = Record<string, unknown>;

const toBytes = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const toText = (buf: ArrayBuffer | null | undefined) => {
  if (!buf) return '';
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const passkeysWork = () => typeof window !== 'undefined' && 'PublicKeyCredential' in window && !!navigator.credentials;

/** Whether the browser can offer passkeys in the email field's autofill. */
export async function autofillWorks(): Promise<boolean> {
  try {
    return passkeysWork() && !!(await PublicKeyCredential.isConditionalMediationAvailable?.());
  } catch {
    return false;
  }
}

const ids = (list: unknown) => (Array.isArray(list) ? list : []).map((c: Json) => ({ ...c, id: toBytes(String(c.id)) }));

/** Makes a new passkey from `options` (from passkeys/options). */
export async function createPasskey(options: Json): Promise<Json> {
  const user = options.user as Json;
  const cred = (await navigator.credentials.create({
    publicKey: {
      ...(options as object),
      challenge: toBytes(String(options.challenge)),
      user: { ...user, id: toBytes(String(user.id)) },
      excludeCredentials: ids(options.excludeCredentials),
    } as unknown as PublicKeyCredentialCreationOptions,
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No passkey was made.');
  const r = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    clientDataJSON: toText(r.clientDataJSON),
    attestationObject: toText(r.attestationObject),
    transports: r.getTransports?.() ?? [],
  };
}

/** Signs `options` (from passkey/options or confirm/passkey) with a passkey. */
export async function usePasskey(options: Json, signal?: AbortSignal, autofill = false): Promise<Json> {
  const cred = (await navigator.credentials.get({
    signal,
    mediation: autofill ? ('conditional' as CredentialMediationRequirement) : undefined,
    publicKey: {
      ...(options as object),
      challenge: toBytes(String(options.challenge)),
      allowCredentials: ids(options.allowCredentials),
    } as unknown as PublicKeyCredentialRequestOptions,
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No passkey was used.');
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    clientDataJSON: toText(r.clientDataJSON),
    authenticatorData: toText(r.authenticatorData),
    signature: toText(r.signature),
    userHandle: toText(r.userHandle),
  };
}

/** Plain words for the errors browsers give when a passkey prompt ends. */
export function passkeyError(e: unknown): string | null {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'AbortError') return null;
  if (name === 'NotAllowedError') return 'The passkey prompt was closed or timed out. Try again when you are ready.';
  if (name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (name === 'SecurityError') return 'Passkeys only work on moomu.live itself.';
  return e instanceof Error ? e.message : String(e);
}
