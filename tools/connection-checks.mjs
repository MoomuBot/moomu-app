// Real Worker + SQLite, a controllable clock, and intercepted provider calls.
// No external accounts, API traffic or real messages.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { createCipheriv, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const clock = `
  import { ChannelDo as Channel } from './index.js';
  export { AccountDo, DirectoryDo, default } from './index.js';
  const Clock = Date;
  let at;
  globalThis.Date = class extends Clock {
    constructor(...args) { super(...(args.length || !at ? args : [at])); }
    static now() { return at || Clock.now(); }
  };
  export class ChannelDo extends Channel {
    fetch(req) {
      at = Number(req.headers.get('Fixture-Time')) || at;
      return super.fetch(req);
    }
  }
`;

let at = Date.now() + 86_400_000;
let failure;
const calls = [];
const writes = [];
const kickScope = 'user:read channel:read events:subscribe chat:write';
const ytScope = 'https://www.googleapis.com/auth/youtube.force-ssl';
const subscriptions = [{ event: 'channel.followed', broadcaster_user_id: 321 }];
let listing = 'busy';
let auth = 'busy';
const renewalStarted = Promise.withResolvers();
const finishRenewal = Promise.withResolvers();
let profile = 'ok';
let youtube = 'ok';
let write = 'ok';
let twitch = 'busy';
const appScopes = [
  'chat:read', 'user:write:chat', 'moderator:manage:banned_users', 'moderator:manage:chat_messages',
  'channel:manage:vips', 'channel:manage:moderators', 'moderator:manage:shoutouts',
  'moderator:read:suspicious_users', 'channel:read:redemptions', 'channel:read:hype_train',
  'channel:read:polls', 'channel:read:predictions', 'channel:read:subscriptions',
  'moderator:read:followers', 'moderator:read:chatters', 'channel:manage:broadcast',
  'channel:read:ads', 'channel:edit:commercial', 'channel:manage:ads',
];

// Match the fixture Worker's sealed grant format. Only simulated grants
// are written to this in-memory AccountDo.
function seal(s) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.alloc(32, 1), nonce);
  return 'v1.' + Buffer.concat([nonce, cipher.update(s), cipher.final(), cipher.getAuthTag()]).toString('hex');
}
const busy = () => Reply.json({ secret: 'sensitive-error' }, { status: 429, headers: { 'Retry-After': '120' } });

async function fake(req) {
  const { hostname, pathname } = new URL(req.url);
  const route = hostname + pathname;
  calls.push(req.method + ' ' + route);
  switch (route) {
    case 'twitch.invalid/validate':
      if (twitch === 'busy') return busy();
      return Reply.json({ message: 'Invalid access token' }, { status: 401 });
    case 'twitch.invalid/token':
      return Reply.json({ message: 'Invalid refresh token' }, { status: 400 });
    case 'kick.invalid/oauth/token':
      if (auth === 'slow') {
        renewalStarted.resolve();
        await finishRenewal.promise;
      }
      if (auth === 'busy') return busy();
      if (auth === 'invalid') return Reply.json({ error: 'invalid_grant' }, { status: 400 });
      if (auth === 'broken') return Reply.json({ error: 'temporary' });
      return Reply.json({ access_token: 'sensitive-rotated', refresh_token: 'sensitive-new', expires_in: 3600 });
    case 'kick.invalid/events/subscriptions': {
      if (req.method === 'GET') {
        if (listing === 'busy') return busy();
        if (listing === 'broken') return Reply.json({ data: [{}] });
        return Reply.json({ data: subscriptions });
      }
      assert.equal(req.method, 'POST');
      const { events } = await req.json();
      writes.push(events);
      subscriptions.push(...events.map(e => ({ event: e.name, version: e.version })));
      if (write === 'uncertain') return Reply.json({}, { status: 503 });
      return Reply.json({ data: events.map(e => ({ ...e, subscription_id: e.name })) });
    }
    case 'kick.invalid/users':
      return Reply.json({ data: [{ user_id: profile === 'changed' ? 888 : 321, name: 'Maple' }] });
    case 'kick.invalid/channels':
      if (profile === 'partial') return Reply.json({}, { status: 503 });
      return Reply.json({ data: [{ slug: 'maple', stream: { is_live: true } }] });
    case 'youtube.invalid/token': return busy();
    case 'youtube.invalid/channels':
      if (youtube === 'limited') return busy();
      return Reply.json({ items: [{ id: 'UCfixture', snippet: { title: 'YT' } }] });
    default:
      assert.fail('Unexpected outbound request ' + route);
  }
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'connection-test', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/clock.js'), contents: clock },
      { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
      { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
    ],
    durableObjects: {
      ACCOUNT: { className: 'AccountDo', useSQLite: true },
      CHANNEL: { className: 'ChannelDo', useSQLite: true },
      DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
    },
    bindings: {
      MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32),
      TWITCH_CLIENT_ID: 'fixture', TWITCH_CLIENT_SECRET: 'fixture',
      TWITCH_API_URL: 'https://twitch.invalid', TWITCH_AUTH_URL: 'https://twitch.invalid',
      KICK_CLIENT_ID: 'fixture', KICK_CLIENT_SECRET: 'fixture',
      KICK_API_URL: 'https://kick.invalid', KICK_AUTH_URL: 'https://kick.invalid',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', YOUTUBE_API_URL: 'https://youtube.invalid',
      GOOGLE_TOKEN_URL: 'https://youtube.invalid/token',
    },
    async outboundService(req) {
      try { return await fake(req); }
      catch (error) {
        failure ??= error;
        return Reply.json({}, { status: 500 });
      }
    },
  }],
}));

try {
  const ns = await mf.getDurableObjectNamespace('CHANNEL');
  const channel = 'kick:321';
  await seedOwner(mf, channel, 'fixture');
  async function call(path, data, expected) {
    const stub = ns.get(ns.idFromName(channel));
    const r = await stub.fetch('https://channel.invalid/' + path, {
      headers: { 'Fixture-Time': String(at), 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel,
        'Content-Type': 'application/json' },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    if (failure) throw failure;
    if (expected) assert.equal(r.status, expected, path + ' ' + body.slice(0, 130));
    else assert.ok(r.ok, path + ' ' + r.status + ' ' + body.slice(0, 130));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
    return body;
  }

  const adopt = (tokens = {}) => call('adopt-link', {
    tokens: { access: 'sensitive-access', refresh: 'sensitive-refresh', exp: at + 3_600_000, scope: kickScope, ...tokens },
    account: { platform: 'kick', id: '321', login: 'maple', name: 'Maple', live: true },
  });
  const check = async platform => {
    const before = calls.length;
    const { connections } = await call('checks');
    assert.equal(calls.length, before, 'preflight reads are local');
    assert.doesNotMatch(JSON.stringify(connections), /sensitive-/);
    return connections.find(c => c.platform === platform);
  };
  const refresh = expected => call('platforms/kick/refresh', {}, expected);
  const token = expected => call('platforms/kick/token', undefined, expected);
  await adopt();
  const limited = await check('kick');
  assert.equal(limited.state, 'paused');
  assert.equal(limited.retryAt, at + 120_000);
  const before = calls.length;
  await refresh(409);
  assert.equal(calls.length, before, 'a manual check respects the provider pause');
  assert.equal(writes.length, 0, 'a failed list must never create duplicate subscriptions');
  at += 120_001;
  assert.equal((await check('kick')).action, 'refresh');
  listing = 'broken';
  await refresh(409);
  assert.equal((await check('kick')).pauseScope, 'events', 'webhook errors leave broadcast controls available');
  assert.equal(writes.length, 0, 'malformed subscription data is not an empty list');
  listing = 'ok';
  at += 30_001;
  write = 'uncertain';
  await refresh(409);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].length > 0 && !writes[0].some(e => e.name === 'channel.followed'));
  at += 30_001;
  await refresh();
  assert.equal(writes.length, 1, 'an ambiguous POST is reconciled by reading before writing');
  assert.equal((await check('kick')).state, 'connected');
  const history = (await call('diagnostics')).entries;
  assert.doesNotMatch(JSON.stringify(history), /sensitive-/);
  assert.deepEqual(history.filter(e => e.kind === 'connection').map(e => e.status).sort(), ['failed', 'recovered']);
  profile = 'partial';
  await refresh(409);
  assert.equal((await check('kick')).live, true, 'partial profile cannot end a live stream');
  profile = 'changed';
  await refresh(409);
  assert.equal((await token()).userId, '321', 'refresh cannot replace an account');
  profile = 'ok';
  console.log('Kick keeps the live account and reconciles missing events without replaying writes.');

  await adopt({ exp: at - 1 });
  await token(503);
  assert.equal((await check('kick')).retryAt, at + 120_000);
  assert.equal((await check('kick')).pauseScope, 'provider');
  const throttled = calls.length;
  await token(503);
  assert.equal(calls.length, throttled);
  at += 120_001;
  auth = 'broken';
  await token(503);
  assert.equal((await check('kick')).state, 'paused', 'bad OAuth response does not revoke a grant');
  auth = 'ok';
  at += 30_001;
  assert.equal((await token()).accessToken, 'sensitive-rotated');
  assert.equal((await check('kick')).state, 'connected');
  await adopt({ exp: at - 1, refresh: '' });
  assert.equal((await check('kick')).state, 'relink');
  await token(409);
  auth = 'invalid';
  await adopt({ exp: at - 1 });
  assert.equal((await token(409)).error, 'needs_relink');
  const revoked = calls.length;
  await token(409);
  assert.equal(calls.length, revoked, 'revoked tokens are not hammered');
  await adopt();
  assert.equal((await check('kick')).state, 'connected');
  await call('platforms/kick/off', {});
  assert.equal((await check('kick')).state, 'off');
  assert.equal((await check('kick')).live, false);
  await call('platforms/kick/on', {});
  auth = 'slow';
  await adopt({ exp: at - 1 });
  const oldRequest = token(503);
  await Promise.race([renewalStarted.promise, oldRequest.then(() => assert.fail('Expected a renewal request'))]);
  at += 10;
  try {
    await adopt({ access: 'sensitive-replacement' });
  } finally {
    finishRenewal.resolve();
  }
  await oldRequest;
  assert.equal((await token()).accessToken, 'sensitive-replacement', 'late renewal cannot overwrite a newer sign-in');
  console.log('Sign-in refresh distinguishes throttling, malformed responses, expiry and revocation.');

  await call('twitch-link', { platform: 'twitch', id: '123', login: 'creator', name: 'Creator' });
  await call('adopt-link', {
    tokens: { access: 'sensitive-access', refresh: 'sensitive-refresh', scope: ytScope, exp: at + 3_600_000 },
    account: { platform: 'youtube', id: 'UCfixture', login: 'yt', name: 'YT' },
  });
  youtube = 'limited';
  await call('platforms/youtube/refresh', {}, 409);
  assert.equal((await check('youtube')).retryAt, at + 120_000);
  assert.equal((await check('youtube')).pauseScope, 'provider');
  assert.equal((await check('kick')).state, 'connected');
  assert.equal((await check('twitch')).state, 'connected');
  const paused = calls.length;
  await call('platforms/youtube/refresh', {}, 409);
  assert.equal(calls.length, paused);
  at += 120_001;
  youtube = 'ok';
  await call('platforms/youtube/refresh', {});
  assert.equal((await check('youtube')).state, 'connected');
  await call('adopt-link', {
    tokens: { access: 'sensitive-expired', refresh: 'sensitive-refresh', scope: ytScope, exp: at - 1 },
    account: { platform: 'youtube', id: 'UCfixture', login: 'yt', name: 'YT' },
  });
  await call('platforms/youtube/token', undefined, 503);
  const stalled = calls.length;
  const snapshot = await call('platforms/youtube/chat');
  assert.equal(snapshot.state, 'unavailable');
  assert.equal(snapshot.retryAfterMs, 120_000, 'desktop chat must wait for OAuth recovery');
  await call('youtube-read', {});
  assert.equal(calls.length, stalled, 'chat and the alarm reserve the same retry window');
  console.log('YouTube pauses are shared across checks without changing Twitch or Kick.');

  const postTo = async (binding, name, path, data) => {
    const namespace = await mf.getDurableObjectNamespace(binding);
    const stub = namespace.get(namespace.idFromName(name));
    const res = await stub.fetch('https://fixture.invalid/' + path, { method: 'POST', body: JSON.stringify(data) });
    assert.ok(res.ok, 'Could not seed ' + path);
    await res.text();
  };
  const owner = { platform: 'twitch', platformUserId: '123' };
  await postTo('DIRECTORY', 'directory', 'resolve', { ...owner, newAccountId: 'fixture' });
  const grant = access => postTo('ACCOUNT', 'account:fixture', 'grant/save', {
    ...owner, purpose: 'apps', scopes: appScopes, expiresAt: at + 3_600_000,
    accessToken: seal(access), refreshToken: seal('sensitive-refresh'),
  });
  await grant('sensitive-apps');
  const twitchToken = 'platforms/twitch/token';
  assert.equal((await call(twitchToken)).userId, '123');
  await call(twitchToken + '?fresh=1', undefined, 503);
  assert.equal((await check('twitch')).retryAt, at + 120_000);
  const waiting = calls.length;
  await call(twitchToken + '?fresh=1', undefined, 503);
  assert.equal(calls.length, waiting, 'validation cooldown is respected');
  assert.ok(!calls.includes('POST twitch.invalid/token'), 'validation throttle does not trigger token rotation');
  at += 120_001;
  twitch = 'revoked';
  await call(twitchToken + '?fresh=1', undefined, 409);
  assert.equal((await check('twitch')).state, 'attention');
  assert.match((await check('twitch')).detail, /apps/);
  const denied = calls.length;
  await call(twitchToken, undefined, 409);
  assert.equal(calls.length, denied, 'a refused grant cannot be reused while its original expiry is still in the future');
  await grant('sensitive-reconnected');
  assert.equal((await call(twitchToken)).accessToken, 'sensitive-reconnected');
  assert.equal((await check('twitch')).state, 'connected');
  console.log('Twitch validation backs off, isolates revoked feature grants and accepts replacement grants.');
} finally {
  await mf.dispose();
}
