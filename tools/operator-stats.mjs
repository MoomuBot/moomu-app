// Run after worker-build. Only the in-memory worker and fake providers are used.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';
import { CLIENT_ID, CLIENT_SECRET, FAKE_USER, startFakeTwitch } from './fake-twitch.mjs';

const port = 8795;
const provider = 'http://localhost:' + port;
const viewer = { id: '8202', login: 'viewer', display_name: 'Viewer', profile_image_url: '' };
const teammate = { id: '8203', login: 'helper', display_name: 'Helper', profile_image_url: '' };
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'operator-stats-test', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
      { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
    ],
    durableObjects: {
      ACCOUNT: { className: 'AccountDo', useSQLite: true },
      CHANNEL: { className: 'ChannelDo', useSQLite: true },
      DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
    },
    bindings: {
      MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32), MOOMU_OPERATOR_IDS: viewer.id + ', ' + FAKE_USER.id,
      TWITCH_CLIENT_ID: CLIENT_ID, TWITCH_CLIENT_SECRET: CLIENT_SECRET,
      TWITCH_AUTH_URL: provider + '/oauth2', TWITCH_API_URL: provider + '/helix',
      KICK_CLIENT_ID: 'fake-kick-client', KICK_CLIENT_SECRET: 'local-dev-kick-secret',
      KICK_AUTH_URL: provider + '/kick', KICK_API_URL: provider + '/kick/api',
    },
    async outboundService(req) {
      assert.equal(new URL(req.url).origin, provider);
      const res = await fetch(req.url, {
        method: req.method, headers: Object.fromEntries(req.headers),
        redirect: 'error', body: await req.text() || undefined,
      });
      return new Reply(await res.text() || null, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    },
  }],
}));

const fake = await startFakeTwitch(port);
try {
  const base = (await mf.ready).origin;
  const request = (path, headers, body) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  async function api(path, headers, body) {
    const res = await request(path, headers, body);
    assert.equal(res.status, 200, path + ' returned ' + res.status);
    if (path === '/v1/me') assert.match(res.headers.get('cache-control') || '', /\bno-store\b/);
    return res.json();
  }

  // Follow OAuth redirects manually, keeping viewer and creator sessions separate.
  async function oauth(path, user, browser) {
    fake.state.as = user;
    const start = await request(path, browser, browser && { next: '/viewer' });
    assert.equal(start.status, browser ? 200 : 302, path);
    const url = new URL(browser ? (await start.json()).url : start.headers.get('location'));
    assert.equal(url.origin, provider);
    const approved = await fetch(url, { redirect: 'manual' });
    const callback = new URL(approved.headers.get('location'));
    assert.equal(callback.origin, base);
    const cookies = start.headers.getSetCookie().map(c => c.split(';')[0]);
    if (browser) cookies.push(browser.Cookie);
    const done = await request(callback.pathname + callback.search, { Cookie: cookies.join('; ') });
    assert.equal(done.status, 302);
    if (browser) {
      assert.equal(new URL(done.headers.get('location'), base).searchParams.get('linked'), 'kick');
      return;
    }
    const cookie = done.headers.getSetCookie().find(c => c.startsWith('moomu_session='))?.split(';')[0];
    assert.ok(cookie, 'Sign-in failed for ' + path);
    return { Cookie: cookie };
  }

  async function stats(headers, status, totalAccounts) {
    const res = await request('/v1/operator/stats', headers);
    assert.equal(res.status, status);
    assert.match(res.headers.get('cache-control') || '', /\bno-store\b/);
    if (status === 200) assert.deepEqual(await res.json(), { totalAccounts });
    else assert.doesNotMatch(await res.text(), /totalAccounts/);
  }
  async function denied(headers, status = 403) {
    const me = await api('/v1/me', headers);
    assert.ok(me.operator === undefined || me.operator === false);
    assert.ok(!('totalAccounts' in me));
    await stats(headers, status);
    return me;
  }

  const operator = await oauth('/auth/twitch/start', FAKE_USER);
  const me = await api('/v1/me', operator);
  assert.equal(me.operator, true);
  await stats(operator, 200, 1);
  assert.equal((await request('/v1/operator/stats', operator, {})).status, 404);
  await stats({}, 401);

  // A viewer session and a desktop token can read /me for the same account.
  const asViewer = await oauth('/auth/viewer/twitch/start', FAKE_USER);
  assert.equal((await denied(asViewer)).accountId, me.accountId);
  const code = await api('/v1/device/code', {}, { clientName: 'Moomu Control' });
  await api('/v1/device', operator, { accountId: me.accountId, userCode: code.user_code, approve: true });
  const token = await api('/v1/device/token', {}, { deviceCode: code.device_code });
  const desktop = { Authorization: 'Bearer ' + token.access_token };
  assert.equal((await denied(desktop, 401)).accountId, me.accountId);
  await stats({ ...operator, ...desktop }, 401);
  await stats(operator, 200, 1);

  // A viewer-only account counts even without a channel. A linked identity adds no account.
  const guest = await oauth('/auth/viewer/twitch/start', viewer);
  assert.deepEqual((await denied(guest)).channels, []);
  await stats(operator, 200, 2);
  await oauth('/auth/viewer/kick/link', viewer, guest);
  assert.equal((await denied(guest)).identities.length, 2);
  await stats(operator, 200, 2);

  // Neither ownership elsewhere nor editing an operator's channel grants site access.
  fake.state.users.set(teammate.login, teammate);
  const key = 'twitch:' + FAKE_USER.id;
  await api('/v1/channels/' + key + '/team', operator, { login: teammate.login, role: 'editor' });
  await stats(operator, 200, 2);
  const helper = await oauth('/auth/twitch/start', teammate);
  const { channels } = await denied(helper);
  assert.ok(channels.some(c => c.role === 'owner'));
  assert.ok(channels.some(c => c.key === key && c.role === 'editor'));
  await stats(operator, 200, 3);
  await api('/v1/account/delete', guest, { confirm: viewer.login });
  await stats(guest, 401);
  await stats(operator, 200, 2);

  // Seed directory-only records to check email sign-ins and the internal bot.
  const ns = await mf.getDurableObjectNamespace('DIRECTORY');
  const dir = ns.get(ns.idFromName('directory'));
  async function identity(platform, id, accountId) {
    const res = await dir.fetch('https://directory.invalid/login/identity/put', {
      method: 'POST', body: JSON.stringify({ platform, id, accountId }),
    });
    assert.equal(res.status, 204);
  }
  await identity('twitch', '8999', 'moomu-bot');
  await identity('email', 'operator@example.invalid', me.accountId);
  await stats(operator, 200, 2);
  await identity('email', 'member@example.invalid', 'a'.repeat(32));
  await stats(operator, 200, 3);
  console.log('Operator stats: browser access, role isolation, distinct accounts and deletion passed.');
} finally {
  await mf.dispose();
  await fake.close();
}
