// Real public OAuth routes with in-memory Durable Objects and fake upstreams.
// Read-only test probes count grants and channel records. The only seeded
// authorization belongs to a separate, preexisting creator.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions, Response as Reply } from 'miniflare';

const inspect = `
  import { AccountDo as A, DirectoryDo as D } from './index.js';
  export { default, ChannelDo } from './index.js';
  export class AccountDo extends A {
    constructor(state, env) { super(state,env); this.db = state.storage.sql; }
    fetch(req) {
      if (new URL(req.url).pathname !== '/fixture') return super.fetch(req);
      return Response.json(this.db.exec(
        "SELECT (SELECT COUNT(*) FROM grants) AS grants, (SELECT COUNT(*) FROM channels) AS channels, " +
        "(SELECT COUNT(*) FROM identities WHERE scopes!='' OR access_token!='' OR refresh_token!='' OR expires_at!=0) AS authorized"
      ).one());
    }
  }
  export class DirectoryDo extends D {
    constructor(state, env) { super(state,env); this.db = state.storage.sql; }
    fetch(req) {
      if (new URL(req.url).pathname !== '/fixture') return super.fetch(req);
      return Response.json(this.db.exec(
        "SELECT (SELECT COUNT(*) FROM platform_links) AS linked, (SELECT COUNT(*) FROM public_profiles) AS profiles, " +
        "(SELECT COUNT(*) FROM handles) AS handles"
      ).one());
    }
  }
`;

const urls = {
  twitch: 'https://twitch.invalid',
  youtube: 'https://youtube.invalid',
  kick: 'https://kick.invalid',
};
const scopes = {
  twitch: 'openid',
  kick: 'user:read',
  youtube: 'https://www.googleapis.com/auth/youtube.readonly',
};
const manage = 'https://www.googleapis.com/auth/youtube.force-ssl';
const codes = new Map();
const tokens = new Map();
let twitchCalls = 0;
let youtubeRevocations = 0;
let outboundError;
let base;

async function provider(req) {
  const { origin, pathname, searchParams } = new URL(req.url);
  if (origin === 'https://oauth2.googleapis.com' && pathname === '/revoke') {
    assert.equal(req.method, 'POST');
    assert.equal(new URLSearchParams(await req.text()).get('token'), 'fixture-renewal');
    youtubeRevocations++;
    return Reply.json({});
  }
  const p = Object.keys(urls).find(p => origin === urls[p]);
  assert.ok(p, 'unexpected provider ' + origin);
  if (p === 'twitch') twitchCalls++;
  if (pathname.endsWith('/token')) {
    assert.equal(req.method, 'POST');
    const form = new URLSearchParams(await req.text());
    assert.equal(form.get('client_id'), p + '-client');
    assert.equal(form.get('client_secret'), p + '-secret');
    assert.equal(form.get('grant_type'), 'authorization_code');
    const proof = codes.get(form.get('code'));
    if (!proof) return Reply.json({ error: 'invalid_grant' }, { status: 400 });
    codes.delete(form.get('code'));
    assert.equal(proof.p, p);
    assert.equal(form.get('redirect_uri'), proof.redirect);
    if (p !== 'twitch') {
      const hash = createHash('sha256').update(form.get('code_verifier')).digest('base64url');
      assert.equal(hash, proof.challenge);
    }
    const token = 'viewer-proof-' + randomUUID();
    tokens.set(token, proof);
    return Reply.json({
      access_token: token,
      refresh_token: 'fixture-renewal',
      expires_in: 3600,
      token_type: 'bearer',
      scope: p === 'twitch' ? [proof.scope] : proof.scope,
    });
  }
  assert.equal(req.method, 'GET');
  const auth = req.headers.get('authorization') ?? '';
  const proof = tokens.get(auth.replace(/^(OAuth|Bearer) /, ''));
  assert.equal(proof?.p, p);
  const { id, scope } = proof;
  const name = p + id.slice(-3);
  const avatar = 'https://example.invalid/avatar.png';
  switch (p + pathname) {
    case 'twitch/oauth2/validate':
      return Reply.json({
        client_id: id === '999' ? 'wrong-client' : 'twitch-client',
        user_id: id,
        login: name,
        scopes: [scope],
        expires_in: 3600,
      });
    case 'twitch/helix/users':
      assert.equal(req.headers.get('client-id'), 'twitch-client');
      return Reply.json({ data: [{ id, login: name, display_name: name, profile_image_url: avatar }] });
    case 'kick/api/users':
      return Reply.json({
        data: [{ user_id: Number(id), name, profile_picture: avatar, email: 'private@example.invalid' }],
      });
    case 'youtube/channels':
      assert.equal(searchParams.get('mine'), 'true');
      if (scope === scopes.youtube) assert.equal(searchParams.get('part'), 'snippet');
      return Reply.json({
        items: id
          ? [
              {
                id,
                snippet: { title: name, customUrl: '@' + name, thumbnails: { default: { url: avatar } } },
              },
            ]
          : [],
      });
    case 'youtube/liveBroadcasts':
      assert.equal(scope, manage, 'Viewer sign-in must never start the live reader');
      return Reply.json({ items: [] });
    default:
      assert.fail('Unexpected provider call ' + p + pathname);
  }
}

const mf = new Miniflare(
  convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    workers: [
      {
        name: 'viewer-signin',
        compatibilityDate: '2026-11-01',
        modules: [
          { type: 'ESModule', path: resolve('workers/edge/build/viewer-fixture.js'), contents: inspect },
          { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
          { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
        ],
        durableObjects: {
          ACCOUNT: { className: 'AccountDo', useSQLite: true },
          DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
          CHANNEL: { className: 'ChannelDo', useSQLite: true },
        },
        bindings: {
          MOOMU_SITE: '',
          MOOMU_TOKEN_KEY: '07'.repeat(32),
          TWITCH_CLIENT_ID: 'twitch-client',
          TWITCH_CLIENT_SECRET: 'twitch-secret',
          TWITCH_AUTH_URL: urls.twitch + '/oauth2',
          TWITCH_API_URL: urls.twitch + '/helix',
          KICK_CLIENT_ID: 'kick-client',
          KICK_CLIENT_SECRET: 'kick-secret',
          KICK_AUTH_URL: urls.kick,
          KICK_API_URL: urls.kick + '/api',
          GOOGLE_CLIENT_ID: 'youtube-client',
          GOOGLE_CLIENT_SECRET: 'youtube-secret',
          GOOGLE_TOKEN_URL: urls.youtube + '/token',
          YOUTUBE_API_URL: urls.youtube,
        },
        async outboundService(req) {
          try {
            return await provider(req);
          } catch (e) {
            outboundError ??= e;
            return Reply.json({ error: 'fixture failure' }, { status: 500 });
          }
        },
      },
    ],
  })
);

async function request(path, cookie = '', body, origin = base) {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'manual',
    body: JSON.stringify(body),
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (outboundError) throw outboundError;
  return res;
}

async function api(path, cookie, body) {
  const res = await request(path, cookie, body);
  assert.equal(res.status, 200, path + ' status ' + res.status);
  const raw = await res.text();
  assert.doesNotMatch(
    raw,
    /viewer-proof-|fixture-access|fixture-renewal|private@example|accessToken|refreshToken/
  );
  return JSON.parse(raw);
}

const me = cookie => api('/v1/me', cookie);
const links = user => Object.fromEntries(user.identities.map(i => [i.platform, i.id]));
const cookies = res =>
  res.headers
    .getSetCookie()
    .map(c => c.split(';')[0])
    .filter(c => !c.endsWith('='));
const session = res => cookies(res).find(c => c.startsWith('moomu_session='));

async function start(p, id, intent = 'start', cookie = '', next = '/viewer') {
  const path = '/auth/viewer/' + p + '/' + intent;
  const signIn = intent === 'start';
  const res = signIn
    ? await request(path + '?next=' + encodeURIComponent(next), cookie)
    : await request(path, cookie, { next });
  assert.equal(res.status, signIn ? 302 : 200, path + ' status ' + res.status);
  const url = new URL(signIn ? res.headers.get('location') : (await res.json()).url);
  const q = url.searchParams;
  assert.equal(url.origin, p === 'youtube' ? 'https://accounts.google.com' : urls[p]);
  assert.equal(q.get('client_id'), p + '-client');
  assert.equal(q.get('response_type'), 'code');
  const redirect = base + '/auth/' + p + '/callback';
  assert.equal(q.get('redirect_uri'), redirect);
  const scope = q.get('scope');
  assert.equal(scope, intent === 'create' ? manage : scopes[p]);
  if (p !== 'twitch') assert.equal(q.get('code_challenge_method'), 'S256');
  if (p === 'youtube' && intent !== 'create') assert.equal(q.get('access_type'), 'online');
  const state = q.get('state');
  assert.match(state, /^viewer\./);
  const code = randomUUID();
  codes.set(code, { p, id, scope, redirect, challenge: q.get('code_challenge') });
  const pending = cookies(res).join('; ');
  assert.ok(pending && !session(res));
  const callback = '/auth/' + p + '/callback?' + new URLSearchParams({ code, state });
  return {
    code,
    pending,
    finish: (as = cookie, marker = pending) => request(callback, [as, marker].filter(Boolean).join('; ')),
  };
}

function redirect(res, pathname) {
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get('location'), base);
  assert.equal(url.origin, base);
  assert.equal(url.pathname, pathname, url.pathname + '?' + url.searchParams);
  return url.searchParams;
}

async function login(p, id, next = '/viewer') {
  const result = await (await start(p, id, 'start', '', next)).finish();
  redirect(result, next);
  const browser = session(result);
  assert.ok(browser, 'Sign-in did not create a session');
  return { browser, user: await me(browser) };
}

async function fixture(stub, path, body) {
  const res = await stub.fetch('https://fixture.invalid/' + path, {
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
  });
  assert.ok(res.ok, path + ' ' + res.status);
  return body ? res.text() : res.json();
}

function failedLink(res, p, reason) {
  assert.ok(!session(res));
  const q = redirect(res, '/viewer');
  assert.equal(q.get('why'), reason);
  assert.equal(q.get('platform'), p);
}

try {
  base = (await mf.ready).origin;
  const accounts = await mf.getDurableObjectNamespace('ACCOUNT');
  const directory = await mf.getDurableObjectNamespace('DIRECTORY');
  const dir = directory.get(directory.idFromName('directory'));
  const account = user => accounts.get(accounts.idFromName('account:' + user.accountId));
  const ids = { kick: '401', twitch: '402', youtube: 'UC' + 'A'.repeat(22) };
  const points = '/v1/viewer/points';
  const link = '/auth/viewer/twitch/link';
  assert.equal((await request(points)).status, 401);
  assert.equal((await request(link, '', {})).status, 401);

  // State belongs to one browser. An obsolete callback must leave the newer
  // flow untouched, and no callback can exchange the same provider code twice.
  const old = await start('kick', ids.kick);
  const fresh = await start('kick', ids.kick, 'start', '', '//elsewhere.invalid/');
  const rejected = await old.finish('', fresh.pending);
  assert.equal(redirect(rejected, '/signin').get('signin'), 'expired');
  assert.ok(codes.has(old.code));
  assert.deepEqual(rejected.headers.getSetCookie(), []);
  const res = await fresh.finish();
  redirect(res, '/viewer');
  const browser = session(res);
  assert.ok(browser);
  assert.ok(res.headers.getSetCookie().some(c => c.startsWith('moomu_viewer=;') && c.includes('Max-Age=0')));
  const replay = await fresh.finish();
  assert.ok(redirect(replay, '/signin').has('signin'));
  assert.ok(!session(replay));
  assert.equal((await request(link, browser, {}, 'https://elsewhere.invalid')).status, 403);

  const player = await me(browser);
  const twitch = await login('twitch', ids.kick);
  const youtube = await login('youtube', 'UC' + 'B'.repeat(22));
  const users = [player, twitch.user, youtube.user];
  assert.equal(new Set(users.map(u => u.accountId)).size, 3);
  assert.deepEqual(links(player), { kick: ids.kick });
  for (const user of users) {
    assert.equal(user.identities.length, 1);
    assert.deepEqual(user.identities[0].scopes, []);
    assert.deepEqual(user.channels, []);
    assert.deepEqual(await fixture(account(user), 'fixture'), { grants: 0, authorized: 0, channels: 0 });
  }
  assert.deepEqual(await api(points, browser), { channels: [], partial: false });
  assert.equal((await request('/v1/channels/kick%3A401/loyalty', browser)).status, 403);

  // A provider mismatch, a missing YouTube channel, an account switch, and a
  // provider that's already claimed must all leave the account unchanged.
  for (const [p, id, reason] of [
    ['twitch', '999', 'failed'],
    ['youtube', '', 'nochannel'],
  ]) {
    const failed = await (await start(p, id)).finish();
    assert.ok(!session(failed));
    assert.deepEqual(Object.fromEntries(redirect(failed, '/signin')), {
      signin: reason,
      from: p,
      next: '/viewer',
    });
  }
  const pending = await start('twitch', ids.twitch, 'link', browser);
  failedLink(await pending.finish(twitch.browser), 'twitch', 'expired');
  assert.ok(codes.has(pending.code));
  const other = await start('twitch', ids.kick, 'link', browser);
  failedLink(await other.finish(), 'twitch', 'claimed');
  assert.deepEqual(links(await me(browser)), { kick: ids.kick });
  const stale = await start('kick', '499', 'link', youtube.browser);
  await fixture(dir, 'forget', { accountId: youtube.user.accountId });
  failedLink(await stale.finish(), 'kick', 'expired');

  // Two tabs start linking different Twitch accounts before either finishes.
  const late = await start('twitch', '403', 'link', browser);
  for (const p of ['twitch', 'youtube']) {
    const result = await (await start(p, ids[p], 'link', browser)).finish();
    assert.equal(redirect(result, '/viewer').get('linked'), p);
    assert.ok(!session(result));
  }
  failedLink(await late.finish(), 'twitch', 'connected');
  const duplicate = await api(link, browser, { next: '/viewer' });
  assert.equal(new URL(duplicate.url, base).searchParams.get('why'), 'connected');
  for (const [p, id] of Object.entries(ids)) {
    const { user } = await login(p, id, '/@maple/games');
    assert.equal(user.accountId, player.accountId);
    assert.deepEqual(links(user), ids);
    assert.deepEqual(user.channels, []);
  }
  assert.deepEqual(await fixture(account(player), 'fixture'), { grants: 0, authorized: 0, channels: 0 });
  assert.deepEqual(await fixture(dir, 'fixture'), { linked: 0, profiles: 0, handles: 0 });

  // An existing creator's real settings must survive a viewer sign-in.
  const prior = account(twitch.user);
  const existingScopes = ['moderator:read:chatters'];
  const broadcaster = {
    accountId: twitch.user.accountId,
    channel: 'twitch:401',
    identity: {
      platform: 'twitch',
      platformUserId: '401',
      login: 'user',
      displayName: 'User',
      avatar: '',
      scopes: existingScopes,
      accessToken: 'fixture-access',
      refreshToken: 'fixture-renewal',
      expiresAt: Date.now() + 60000,
    },
  };
  // Opening a legacy reconnect URL must not silently promote a viewer.
  await fixture(prior, 'link', broadcaster);
  assert.deepEqual(await fixture(prior, 'fixture'), { grants: 0, authorized: 0, channels: 0 });
  await fixture(prior, 'viewer/activate', broadcaster);
  const before = await fixture(prior, 'fixture');
  assert.deepEqual(before, { grants: 1, authorized: 1, channels: 1 });
  const again = await login('twitch', '401');
  assert.equal(again.user.accountId, twitch.user.accountId);
  assert.deepEqual(again.user.identities[0].scopes, existingScopes);
  assert.deepEqual(await fixture(prior, 'fixture'), before);
  await fixture(prior, 'login/totp/pending', { sealed: 'fixture' });
  await fixture(prior, 'login/totp/enable', { step: 1 });
  const gated = await (await start('twitch', '401')).finish();
  assert.equal(redirect(gated, '/signin').get('step'), '2fa');
  assert.ok(!session(gated) && cookies(gated).some(c => c.startsWith('moomu_mfa=')));

  // Only an explicit upgrade with the same verified YouTube ID may create a
  // channel. Another linked sign-in must retain exactly that owner role.
  const mismatched = await start('youtube', 'UC' + 'C'.repeat(22), 'create', browser);
  failedLink(await mismatched.finish(), 'youtube', 'different');
  assert.deepEqual((await me(browser)).channels, []);
  const create = await start('youtube', ids.youtube, 'create', browser);
  redirect(await create.finish(), '/app');
  const { user: owner } = await login('twitch', ids.twitch);
  assert.equal(owner.accountId, player.accountId);
  assert.deepEqual(
    owner.channels.map(c => [c.key, c.role]),
    [['youtube:' + ids.youtube, 'owner']]
  );
  assert.deepEqual(links(owner), ids);
  assert.equal((await fixture(dir, 'fixture')).linked, 1);
  // Legacy creator connections may predate the sign-in record. They must go
  // through their original creator's two-factor gate, not open a new account.
  await fixture(dir, 'platform/put', { platform: 'kick', platformUserId: '765', channel: 'twitch:401' });
  const legacy = await (await start('kick', '765')).finish();
  assert.equal(redirect(legacy, '/signin').get('step'), '2fa');
  assert.ok(!session(legacy));
  assert.deepEqual(links(await me(twitch.browser)), { twitch: '401', kick: '765' });
  assert.deepEqual(await fixture(prior, 'fixture'), before);

  // A linked viewer may help with someone else's stream. Removing their
  // account must never revoke a broadcaster grant or change that channel.
  const viewer = await login('kick', '450');
  const linked = await (await start('twitch', '451', 'link', viewer.browser)).finish();
  assert.equal(redirect(linked, '/viewer').get('linked'), 'twitch');
  const second = await login('twitch', '451');
  assert.equal(second.user.accountId, viewer.user.accountId);
  await fixture(account(viewer.user), 'memberships/put', {
    channel: 'twitch:401', role: 'editor', login: 'user', name: 'User', avatar: '',
  });
  assert.deepEqual((await me(viewer.browser)).channels.map(c => c.role), ['editor']);
  const erase = (cookie, confirm) => request('/v1/account/delete', cookie, { confirm });
  const calls = twitchCalls;
  for (const name of ['   ', 'someone-else']) {
    assert.equal((await erase(viewer.browser, name)).status, 400);
  }
  const deletion = await erase(viewer.browser, '  TWITCH451  ');
  assert.equal(deletion.status, 200);
  assert.equal(deletion.headers.get('cache-control'), 'no-store');
  assert.ok(deletion.headers.getSetCookie().some(c => c.startsWith('moomu_session=;')));
  for (const cookie of [viewer.browser, second.browser]) {
    assert.equal((await request('/v1/me', cookie)).status, 401);
    assert.equal((await request(points, cookie)).status, 401);
  }
  assert.equal(twitchCalls, calls);
  assert.equal(youtubeRevocations, 0);
  assert.deepEqual(await fixture(prior, 'fixture'), before);

  // The upgraded account owns a YouTube channel. Its Twitch login is still
  // a viewer proof, so only the YouTube creator authorization is revoked.
  assert.equal((await erase(browser, 'twitch402')).status, 200);
  assert.equal((await request('/v1/me', browser)).status, 401);
  assert.equal(twitchCalls, calls);
  assert.equal(youtubeRevocations, 1);
  assert.deepEqual(await fixture(prior, 'fixture'), before);
  const returning = await login('twitch', '451');
  assert.notEqual(returning.user.accountId, viewer.user.accountId);
  assert.deepEqual(links(returning.user), { twitch: '451' });
  assert.deepEqual(returning.user.channels, []);
  if (outboundError) throw outboundError;
  console.log(
    'Viewer OAuth passed for Twitch, Kick and YouTube, including linking, points, upgrade and deletion.'
  );
} finally {
  await mf.dispose();
}
