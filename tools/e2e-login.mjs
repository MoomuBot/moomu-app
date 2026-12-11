// End to end checks for signing in without a platform (workers/edge/src/login.rs):
// email links and codes, passwords, two-factor with recovery codes, passkeys,
// and Settings > Sign-in & security. Run from e2e.mjs with the fake Twitch,
// which also stands in for the email outbox and Have I Been Pwned.
//
// Each run signs in as a new Twitch user with a new address, so a Worker
// that kept its storage from an earlier run starts from nothing too.
import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { BREACHED_PASSWORD, FAKE_PORT } from './fake-twitch.mjs';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** A minimal CBOR encoder: maps, byte and text strings, small integers. */
function cbor(value) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  };
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (value instanceof Map) {
    const parts = [head(5, value.size)];
    for (const [k, v] of value) parts.push(cbor(k), cbor(v));
    return Buffer.concat(parts);
  }
  throw new Error('cbor: unsupported ' + typeof value);
}

/** An authenticator in software: one P-256 passkey for `origin`. */
class SoftKey {
  constructor(origin) {
    this.origin = origin;
    this.rpHash = createHash('sha256').update(new URL(origin).hostname).digest();
    this.id = randomBytes(16);
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    this.jwk = publicKey.export({ format: 'jwk' });
    this.count = 0;
  }
  clientData(type, challenge) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
  }
  counter() {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(++this.count);
    return c;
  }
  /** navigator.credentials.create, as the browser hands it to the page. */
  create(options, flags = 0x45) {
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(this.jwk.x, 'base64url')], [-3, Buffer.from(this.jwk.y, 'base64url')]]));
    const idLen = Buffer.from([this.id.length >> 8, this.id.length & 255]);
    const authData = Buffer.concat([this.rpHash, Buffer.from([flags]), this.counter(), Buffer.alloc(16), idLen, this.id, cose]);
    const att = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64url(this.id),
      clientDataJSON: b64url(this.clientData('webauthn.create', options.challenge)),
      attestationObject: b64url(att),
    };
  }
  /** navigator.credentials.get. */
  get(options, userHandle, flags = 0x05) {
    const authData = Buffer.concat([this.rpHash, Buffer.from([flags]), this.counter()]);
    const clientData = this.clientData('webauthn.get', options.challenge);
    const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
    const signature = createSign('sha256').update(signed).sign(this.privateKey);
    return {
      id: b64url(this.id),
      clientDataJSON: b64url(clientData),
      authenticatorData: b64url(authData),
      signature: b64url(signature),
      userHandle: b64url(Buffer.from(userHandle)),
    };
  }
}

function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0;
  const out = [];
  for (const ch of text.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** The authenticator app's code for `secret` at `seconds`. */
function totp(secret, seconds = Date.now() / 1000) {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
  const mac = createHmac('sha1', base32Decode(secret)).update(step).digest();
  const offset = mac[mac.length - 1] & 15;
  const n = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, '0');
}

export async function loginChecks({ check, fake, signIn, cookieOf, BASE }) {
  const suffix = randomBytes(4).toString('hex');
  const user = { id: String(8_400_000 + randomBytes(2).readUInt16BE()), login: `keymaster${suffix}`, display_name: 'Keymaster', profile_image_url: '' };
  const email = `keymaster-${suffix}@example.com`;
  const password = 'plum harbor lantern 42';
  const outbox = async (to) => (await (await fetch(`http://localhost:${FAKE_PORT}/_test/outbox?to=${encodeURIComponent(to)}`)).json());
  const lastMail = async (to) => (await outbox(to)).at(-1);
  const codeIn = (mail) => mail.text.match(/^\d{6}$/m)?.[0];
  // A made-up address per run, so rate limits from an earlier run on the same
  // Worker don't carry over. (Cloudflare sets this header itself in production.)
  const ip = `10.${randomBytes(3).join('.')}`;
  const ORIGIN = { Origin: BASE, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip };

  let session;
  let accountId;
  const settings = (path, body, extra = {}) => fetch(`${BASE}/v1/account/sign-in${path}`, body === undefined
    ? { headers: { Cookie: `moomu_session=${session}`, 'CF-Connecting-IP': ip } }
    : { method: 'POST', headers: { ...ORIGIN, Cookie: `moomu_session=${session}`, ...extra }, body: JSON.stringify(body) });
  const login = (path, body, cookie = '') => fetch(`${BASE}/v1/login${path}`,
    { method: 'POST', headers: { ...ORIGIN, Cookie: cookie }, body: JSON.stringify(body) });

  await check('sign-in settings: a fresh Twitch sign-in starts with Twitch as its only way in', async () => {
    fake.state.as = user;
    try { session = cookieOf(await signIn(), 'moomu_session'); } finally { fake.state.as = null; }
    accountId = session.split('.')[0];
    const res = await settings('');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const st = await res.json();
    assert.equal(st.email, null);
    assert.equal(st.password, false);
    assert.equal(st.totp, false);
    assert.deepEqual(st.passkeys, []);
    assert.equal(st.methods, 1);
    assert.equal(st.emailReady, true);
    assert.ok(st.recentUntil > Date.now(), 'a fresh sign-in counts as recent');
    assert.equal((await fetch(`${BASE}/v1/account/sign-in`)).status, 401);
    // Changes must come from Moomu's own pages.
    const foreign = await fetch(`${BASE}/v1/account/sign-in/email`, { method: 'POST',
      headers: { Cookie: `moomu_session=${session}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }) });
    assert.equal(foreign.status, 403);
    assert.equal((await (await fetch(`${BASE}/v1/login/options`)).json()).email, true);
  });

  await check('a username and password work before email does, and a taken username is refused', async () => {
    const other = { id: String(8_500_000 + randomBytes(2).readUInt16BE()), login: `Pass.Word_${suffix}`, display_name: 'Pass Word', profile_image_url: '' };
    let second;
    fake.state.as = other;
    try { second = cookieOf(await signIn(), 'moomu_session'); } finally { fake.state.as = null; }
    const mine = (path, body) => fetch(`${BASE}/v1/account/sign-in${path}`, body === undefined
      ? { headers: { Cookie: `moomu_session=${second}`, 'CF-Connecting-IP': ip } }
      : { method: 'POST', headers: { ...ORIGIN, Cookie: `moomu_session=${second}` }, body: JSON.stringify(body) });
    const name = `pw-${suffix}`;
    // Its own address, so these tries don't use up the password limit that the
    // checks below count on.
    const ip2 = `10.${randomBytes(3).join('.')}`;
    const login = (path, body) => fetch(`${BASE}/v1/login${path}`,
      { method: 'POST', headers: { ...ORIGIN, 'CF-Connecting-IP': ip2 }, body: JSON.stringify(body) });
    assert.match(await (await mine('/password', { password })).text(), /Choose a username/);
    assert.match(await (await mine('/password', { username: 'a@b', password })).text(), /3 to 30/);
    assert.match(await (await mine('/password', { username: name, password: name })).text(), /other than your email address or username/);
    const set = await mine('/password', { username: ` ${name.toUpperCase()} `, password });
    assert.equal(set.status, 200);
    const st = await set.json();
    assert.equal(st.username, name, 'usernames are kept trimmed and lower-cased');
    assert.equal(st.password, true);
    assert.equal(st.email, null);
    assert.equal(st.methods, 2);
    // Someone else can't take it.
    assert.match(await (await settings('/username', { username: name })).text(), /taken/);

    const wrong = await login('/password', { login: name, password: 'not the password' });
    assert.equal(wrong.status, 401);
    const nobody = await login('/password', { login: `nobody-${suffix}`, password });
    assert.deepEqual(await wrong.json(), await nobody.json());
    const right = await login('/password', { login: name.toUpperCase(), password });
    assert.equal(right.status, 200);
    assert.match(cookieOf(right, 'moomu_session'), new RegExp(`^${second.split('.')[0]}\\.`));

    // A new username frees the old one, and the password stays.
    const renamed = await mine('/username', { username: `${name}-2` });
    assert.equal((await renamed.json()).username, `${name}-2`);
    assert.equal((await login('/password', { login: name, password })).status, 401);
    assert.equal((await login('/password', { login: `${name}-2`, password })).status, 200);
    assert.equal((await (await fetch(`${BASE}/v1/login/options`)).json()).password, true);
  });

  await check('an email address is added with a code sent to it', async () => {
    const start = await settings('/email', { email: `  ${email.toUpperCase()} ` });
    assert.equal(start.status, 200);
    const { requestId, email: shown } = await start.json();
    assert.equal(shown, email, 'addresses are kept trimmed and lower-cased');
    const mail = await lastMail(email);
    assert.equal(mail.from, 'noreply@moomu.live');
    const code = codeIn(mail);
    assert.match(code, /^\d{6}$/);
    assert.match(mail.html, /<p/);
    const wrong = await settings('/email/verify', { requestId, code: code === '000000' ? '111111' : '000000' });
    assert.equal(wrong.status, 400);
    const ok = await settings('/email/verify', { requestId, code });
    assert.equal(ok.status, 200);
    const st = await ok.json();
    assert.equal(st.email, email);
    assert.equal(st.methods, 2);
    assert.equal((await settings('/email/verify', { requestId, code })).status, 400, 'a code works once');
    assert.match((await lastMail(email)).text, /added to your Moomu account/);
  });

  await check('email sign-in: a link or a code, each once, and nothing says whether an address has an account', async () => {
    const sent = await login('/email', { email, next: '/app' });
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { sent: true });
    const requestCookie = cookieOf(sent, 'moomu_login');
    assert.match(requestCookie, /^[0-9a-f]{32}$/);
    const mail = await lastMail(email);
    const token = mail.text.match(/\/signin\?token=([0-9a-f]{64})/)[1];
    const code = codeIn(mail);
    assert.ok(mail.subject.includes(code));

    // The link signs in once.
    const viaLink = await login('/email/verify', { token });
    assert.equal(viaLink.status, 200);
    assert.deepEqual(await viaLink.json(), { next: '/app' });
    assert.match(cookieOf(viaLink, 'moomu_session'), new RegExp(`^${accountId}\\.[0-9a-f]{64}$`));
    assert.equal((await login('/email/verify', { token })).status, 400, 'a used link is refused');
    // The link used up the request, so its code is gone too.
    assert.equal((await login('/email/verify', { code }, `moomu_login=${requestCookie}`)).status, 400);

    // A code, with five tries.
    const again = await login('/email', { email });
    const cookie = `moomu_login=${cookieOf(again, 'moomu_login')}`;
    const code2 = codeIn(await lastMail(email));
    const bad = code2 === '123456' ? '654321' : '123456';
    assert.match(await (await login('/email/verify', { code: bad }, cookie)).text(), /isn't right/);
    const viaCode = await login('/email/verify', { code: code2 }, cookie);
    assert.equal(viaCode.status, 200);
    assert.ok(cookieOf(viaCode, 'moomu_session'));

    // An address with no account gets the same answer; its email says so.
    const stranger = `nobody-${suffix}@example.com`;
    const unknown = await login('/email', { email: stranger });
    assert.equal(unknown.status, 200);
    assert.deepEqual(await unknown.json(), { sent: true });
    assert.match((await lastMail(stranger)).text, /isn't on a Moomu account/);
    assert.equal((await login('/email', { email: 'not an address' })).status, 400);
    // Not from Moomu's pages: refused.
    const foreign = await fetch(`${BASE}/v1/login/email`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ email }) });
    assert.equal(foreign.status, 403);
  });

  await check('a password: breached and weak ones are refused, and sign-in errors never say which part was wrong', async () => {
    assert.match(await (await settings('/password', { password: 'short' })).text(), /at least 10/);
    assert.match(await (await settings('/password', { password: BREACHED_PASSWORD })).text(), /data breach/);
    const set = await settings('/password', { password });
    assert.equal(set.status, 200);
    assert.equal((await set.json()).password, true);
    assert.match((await lastMail(email)).text, /password was added/);

    const wrong = await login('/password', { email, password: 'not the password' });
    assert.equal(wrong.status, 401);
    const unknown = await login('/password', { email: `nobody-${suffix}@example.com`, password });
    assert.equal(unknown.status, 401);
    assert.deepEqual(await wrong.json(), await unknown.json());
    const right = await login('/password', { email: email.toUpperCase(), password, next: '/app/settings' });
    assert.equal(right.status, 200);
    assert.deepEqual(await right.json(), { next: '/app/settings' });
    assert.ok(cookieOf(right, 'moomu_session'));
    // Only Moomu's own pages as the next stop.
    const away = await login('/password', { email, password, next: 'https://evil.example/' });
    assert.deepEqual(await away.json(), { next: '/app' });
  });

  await check('passwords are rate limited per address', async () => {
    const target = `limited-${suffix}@example.com`;
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await login('/password', { email: target, password: 'wrong guess ' + i })).status);
    assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
  });

  let recovery;
  let totpSecret;
  await check('two-factor: an authenticator app, then every sign-in but a passkey asks for its code', async () => {
    const setup = await (await settings('/totp/setup', {})).json();
    assert.match(setup.secret, /^[A-Z2-7]{32}$/);
    assert.match(setup.uri, /^otpauth:\/\/totp\/Moomu%3A/);
    totpSecret = setup.secret;
    assert.equal((await settings('/totp/enable', { code: '000000' })).status, 400);
    const enabled = await settings('/totp/enable', { code: totp(totpSecret) });
    assert.equal(enabled.status, 200);
    const st = await enabled.json();
    assert.equal(st.totp, true);
    recovery = st.recoveryCodes;
    assert.equal(recovery.length, 10);
    assert.match(recovery[0], /^[a-z0-9]{5}-[a-z0-9]{5}$/);
    assert.equal(st.recoveryLeft, 10);

    // Password, then the code.
    const first = await login('/password', { email, password });
    assert.deepEqual(await first.json(), { twoFactor: true });
    assert.equal(cookieOf(first, 'moomu_session'), null, 'no session before the second step');
    const mfa = `moomu_mfa=${cookieOf(first, 'moomu_mfa')}`;
    assert.match(await (await login('/2fa', { code: totp(totpSecret) }, mfa)).text(), /isn't right/,
      'the code that turned it on cannot be used again');
    const done = await login('/2fa', { code: recovery[0].toUpperCase() }, mfa);
    assert.equal(done.status, 200);
    assert.deepEqual(await done.json(), { next: '/app' });
    assert.ok(cookieOf(done, 'moomu_session'));
    assert.equal((await login('/2fa', { code: recovery[1] }, mfa)).status, 400, 'the step is over');

    // A recovery code works once.
    const second = await login('/password', { email, password });
    const mfa2 = `moomu_mfa=${cookieOf(second, 'moomu_mfa')}`;
    assert.equal((await login('/2fa', { code: recovery[0] }, mfa2)).status, 400);
    assert.equal((await login('/2fa', { code: recovery[1] }, mfa2)).status, 200);
    assert.equal((await (await settings('')).json()).recoveryLeft, 8);
    assert.match((await lastMail(email)).text, /recovery code was used/);

    // Twitch sign-in asks too.
    fake.state.as = user;
    try {
      const twitch = await signIn();
      assert.equal(twitch.headers.get('location'), '/signin?step=2fa');
      assert.equal(cookieOf(twitch, 'moomu_session'), null);
      assert.ok(cookieOf(twitch, 'moomu_mfa'));
    } finally { fake.state.as = null; }
  });

  await check('passkeys: added with a device check, then sign in without the second step', async () => {
    const key = new SoftKey(BASE);
    const options = await (await settings('/passkeys/options', {})).json();
    assert.equal(options.rp.id, new URL(BASE).hostname);
    assert.equal(options.authenticatorSelection.userVerification, 'required');
    assert.deepEqual(options.pubKeyCredParams.map((p) => p.alg), [-7, -8, -257]);
    assert.equal(Buffer.from(options.user.id, 'base64url').toString(), accountId);
    // Without the PIN or fingerprint check: refused.
    assert.equal((await settings('/passkeys', key.create(options, 0x41))).status, 400);
    const options2 = await (await settings('/passkeys/options', {})).json();
    const added = await settings('/passkeys', key.create(options2), { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0 Safari/537.36' });
    assert.equal(added.status, 200);
    const st = await added.json();
    assert.equal(st.passkeys.length, 1);
    assert.equal(st.passkeys[0].name, 'Chrome on Mac');
    assert.equal(st.methods, 4, 'Twitch, the email link, the password and the passkey');

    const signInWithKey = async (answer) => {
      const opts = await login('/passkey/options', {});
      const cookie = `moomu_passkey=${cookieOf(opts, 'moomu_passkey')}`;
      const o = await opts.json();
      assert.deepEqual(o.allowCredentials, []);
      return [await login('/passkey', { ...answer(o), next: '/app' }, cookie), cookie, o];
    };
    const [res, cookie, o] = await signInWithKey((o) => key.get(o, accountId));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { next: '/app' }, 'no two-factor step for a passkey');
    assert.match(cookieOf(res, 'moomu_session'), new RegExp(`^${accountId}\\.`));
    // The challenge works once.
    assert.equal((await login('/passkey', key.get(o, accountId), cookie)).status, 400);
    // Another key's signature, or another account's handle: refused.
    const stranger = new SoftKey(BASE);
    stranger.id = key.id;
    const [forged] = await signInWithKey((o) => stranger.get(o, accountId));
    assert.equal(forged.status, 400);
    const [wrongHandle] = await signInWithKey((o) => key.get(o, 'f'.repeat(32)));
    assert.equal(wrongHandle.status, 400);

    // Renamed, then used to confirm a change.
    assert.equal((await settings('/passkeys/rename', { id: st.passkeys[0].id, name: '  Work laptop  ' })).status, 200);
    assert.equal((await (await settings('')).json()).passkeys[0].name, 'Work laptop');
    const confirmOptions = await (await settings('/confirm/passkey', {})).json();
    assert.deepEqual(confirmOptions.allowCredentials.map((c) => c.id), [st.passkeys[0].id]);
    const confirmed = await settings('/confirm', { method: 'passkey', ...key.get(confirmOptions, accountId) });
    assert.equal(confirmed.status, 200);
    assert.ok((await confirmed.json()).recentUntil > Date.now());
  });

  await check('confirming with a password or a code, and turning everything off again', async () => {
    assert.equal((await settings('/confirm', { method: 'password', password: 'nope nope nope' })).status, 400);
    assert.equal((await settings('/confirm', { method: 'password', password })).status, 200);
    const fresh = await (await settings('/recovery', {})).json();
    assert.equal(fresh.recoveryCodes.length, 10);
    assert.equal((await (await settings('')).json()).recoveryLeft, 10);

    let st = await (await settings('/totp/remove', {})).json();
    assert.equal(st.totp, false);
    assert.equal(st.recoveryLeft, 0);
    const pk = st.passkeys[0].id;
    st = await (await settings('/passkeys/remove', { id: pk })).json();
    assert.deepEqual(st.passkeys, []);
    st = await (await settings('/email/remove', {})).json();
    assert.equal(st.email, null);
    assert.equal(st.password, false, 'the password goes with its address');
    assert.equal(st.methods, 1);
    // The address no longer signs in.
    assert.equal((await login('/password', { email, password })).status, 401);
    // Three emails to one address per 15 minutes, whatever asked for them
    // (adding it counted too), so nobody can flood an inbox.
    assert.equal((await login('/email', { email })).status, 429);

    // Signing out everywhere else keeps this browser.
    const other = await login('/passkey/options', {});
    assert.equal(other.status, 200);
    assert.equal((await settings('/sessions/others/remove', {})).status, 200);
    assert.equal((await settings('')).status, 200);
  });
}
