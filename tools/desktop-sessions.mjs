// Exercise desktop sign-in and active feeds through the built Worker, including
// the AccountDo -> ChannelDo revocation path. No external accounts are needed.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions, Response as Reply } from 'miniflare';

let requests = 0;
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'desktop-sessions-test', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
      { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
    ],
    durableObjects: {
      ACCOUNT: { className: 'AccountDo', useSQLite: true },
      CHANNEL: { className: 'ChannelDo', useSQLite: true },
      DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
    },
    bindings: { MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32) },
    outboundService(req) {
      if (req.url === 'https://github.com/MoomuBot/moomu-chat/releases/latest/download/latest.json') {
        requests++;
        return Reply.json({ version: '0.26.0', url: 'https://example.invalid' });
      }
      if (req.url === 'https://github.com/MoomuBot/moomu-control/releases/latest/download/latest.json') {
        return Reply.json({ version: '1.1./untrusted' });
      }
      throw new Error('Unexpected provider request');
    },
  }],
}));

const sockets = new Set();
try {
  const base = (await mf.ready).origin;
  const directory = await mf.getDurableObjectNamespace('DIRECTORY');
  const dir = directory.get(directory.idFromName('directory'));
  const accounts = await mf.getDurableObjectNamespace('ACCOUNT');
  async function internal(stub, path, data) {
    const r = await stub.fetch('https://internal.invalid/' + path, {
      method: 'POST', body: JSON.stringify(data),
    });
    assert.ok(r.ok, path + ' returned ' + r.status);
    await r.text();
  }

  async function signedIn(platformUserId, ownsChannel = true) {
    const accountId = randomBytes(16).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const platform = 'kick';
    const key = platform + ':' + platformUserId;
    const account = accounts.get(accounts.idFromName('account:' + accountId));
    const identity = {
      platform, platformUserId, login: 'test' + platformUserId, displayName: 'River',
      avatar: '', scopes: [], accessToken: 'hidden', refreshToken: '', expiresAt: 0,
    };
    await internal(dir, 'resolve', { platform, platformUserId, newAccountId: accountId });
    if (ownsChannel) {
      await internal(account, 'link', { accountId, identity, channel: key });
    } else {
      await internal(account, 'viewer/identity', [accountId, {
        platform, id: platformUserId, login: identity.login, displayName: identity.displayName, avatar: '', scopes: [],
      }]);
    }
    await internal(account, 'sessions', {
      hash: createHash('sha256').update(secret).digest('hex'), expiresAt: Date.now() + 120_000,
    });
    const browser = { Cookie: 'moomu_session=' + accountId + '.' + secret };
    return { account, accountId, key, browser, path: '/v1/channels/' + encodeURIComponent(key) };
  }

  const owner = await signedIn('143');
  const other = await signedIn('831');
  const request = (path, headers, data) => fetch(base + path, {
    headers: { ...headers, Origin: base, 'Content-Type': 'application/json' },
    method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
  });
  async function api(path, headers, data, status = 200) {
    const r = await request(path, headers, data);
    const text = await r.text();
    assert.equal(r.status, status, path + ' returned ' + r.status);
    if (r.ok && text) return JSON.parse(text);
  }
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await api('/v1/desktop/chat', {}), { version: '0.26.0' });
  }
  assert.equal(requests, 1);
  await api('/v1/desktop/control', {}, undefined, 503);
  await api('/v1/desktop/other', {}, undefined, 404);
  const code = await api('/v1/device/code', {}, { clientName: 'Moomu Control' });
  const decision = { userCode: code.user_code, accountId: owner.accountId, approve: true };
  await api('/v1/device', other.browser, decision, 409);
  await api('/v1/device', owner.browser, { ...decision, approve: false });

  // Viewers can decline a code but cannot grant access to future channels.
  const viewer = await signedIn('637', false);
  const device = await api('/v1/device/code', {}, { clientName: 'Moomu Control' });
  const approval = { userCode: device.user_code, accountId: viewer.accountId, approve: true };
  await api('/v1/device', viewer.browser, approval, 403);
  assert.deepEqual(await api('/v1/apps', viewer.browser), []);
  assert.deepEqual(await api('/v1/device', viewer.browser, { ...approval, approve: false }), { approved: false });

  // Team access is enough to approve. Losing that role must not prevent an
  // account from finding and revoking a previously approved app.
  const team = await api('/v1/device/code', {}, { clientName: 'Moomu Control' });
  const review = { ...approval, userCode: team.user_code };
  await api('/v1/device', viewer.browser, review, 403);
  await internal(viewer.account, 'memberships/put', {
    channel: owner.key, role: 'moderator', name: 'River', login: 'test143', avatar: '',
  });
  // Chat can only sign in to a channel the account owns.
  const ownerOnly = await api('/v1/device/code', {}, { clientName: 'Moomu Chat' });
  await api('/v1/device', viewer.browser, { ...approval, userCode: ownerOnly.user_code }, 403);
  assert.equal((await api('/v1/device', viewer.browser, review)).approved, true);
  const teamToken = await api('/v1/device/token', {}, { deviceCode: team.device_code });
  const desktop = { Authorization: 'Bearer ' + teamToken.access_token };
  await internal(viewer.account, 'memberships/remove', { channel: owner.key });
  await api(owner.path + '/state', desktop, undefined, 403);
  const sessions = await api('/v1/apps', viewer.browser);
  assert.equal(sessions.length, 1);
  assert.deepEqual(await api('/v1/apps/' + sessions[0].id + '/revoke', viewer.browser, {}), { revoked: true });
  await api('/v1/me', desktop, undefined, 401);
  assert.deepEqual(await api('/v1/apps', viewer.browser), []);

  const guest = await fetch(base + '/app/reconnect?channel=kick%3A143&for=apps', { redirect:'manual' });
  assert.equal(guest.status, 302);
  assert.equal(decodeURIComponent(guest.headers.get('location')), '/signin?next=/app/reconnect?channel=kick:143&for=apps');
  const apps = () => api('/v1/apps', owner.browser);
  async function approve(clientName, attempts = 1) {
    const previous = new Set((await apps()).map(app => app.id));
    const code = await api('/v1/device/code', {}, { clientName });
    const decisions = await Promise.all(Array.from({ length: attempts }, async () => {
      const r = await request('/v1/device', owner.browser, { userCode: code.user_code, approve: true });
      await r.text();
      return r.status;
    }));
    assert.deepEqual(decisions.sort(), [200, ...Array(attempts - 1).fill(404)]);
    const result = await api('/v1/device/token', {}, { deviceCode: code.device_code });
    const sessions = await apps();
    const matches = sessions.filter(a => !previous.has(a.id));
    assert.equal(matches.length, 1, 'only the winning approval can keep its token');
    const app = matches[0];
    assert.equal(app.name, clientName);
    assert.equal(app.os, undefined);
    assert.equal(app.version, undefined);
    const secret = result.access_token.split('.')[1];
    assert.ok(secret && !JSON.stringify(sessions).includes(secret));
    assert.ok(!JSON.stringify(sessions).includes(createHash('sha256').update(secret).digest('hex')));
    return { ...app, headers: { Authorization: 'Bearer ' + result.access_token } };
  }
  const chat = await approve('Moomu Chat', 4);
  const control = await approve('Moomu Control');
  const secondChat = await approve('Moomu Chat');
  await api('/v1/apps', chat.headers, undefined, 401);
  const build = (session, name, version, os) => ({
    ...session.headers, 'X-Moomu-Client': name, 'X-Moomu-Version': version, 'X-Moomu-OS': os,
  });
  const metadata = async app => {
    const saved = (await apps()).find(a => a.id === app.id);
    return [saved.version, saved.os];
  };
  await api('/v1/me', build(chat, chat.name, '0.1.2+notes', 'macos'));
  await api('/v1/me', build(chat, chat.name, '0.1.2', 'other'));
  await api(owner.path + '/state', build(chat, chat.name, '0.1.2', 'macos'));
  assert.deepEqual(await metadata(chat), [undefined, undefined]);
  await api('/v1/me', build(chat, 'moomu CHAT', '0.25.1', 'macos'));
  await api('/v1/me', chat.headers);
  assert.deepEqual(await metadata(chat), ['0.25.1', 'macos']);
  await api('/v1/me', build(control, control.name, '0.27.0', 'windows'));
  // Chat may borrow Control's token on the same computer.
  await api('/v1/me', build(control, chat.name, '0.25.1', 'macos'));
  assert.deepEqual(await metadata(control), ['0.27.0', 'windows']);

  const membership = { channel: other.key, role: 'moderator', name: 'River', login: 'test831', avatar: '' };
  await internal(owner.account, 'memberships/put', membership);
  function next(ws, type, matches = () => true) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.removeEventListener(type, received);
        reject(new Error('Timed out waiting for socket ' + type));
      }, 5_000);
      function received(event) {
        if (!matches(event)) return;
        clearTimeout(timeout);
        ws.removeEventListener(type, received);
        resolve(event);
      }
      ws.addEventListener(type, received);
    });
  }
  async function hello(ws) {
    const ready = next(ws, 'message', e => JSON.parse(e.data).type === 'ready');
    ws.send(JSON.stringify({ type: 'hello', role: 'feed', lastSeq: 0 }));
    await ready;
  }
  async function open(channel, headers, handshake = true) {
    const r = await mf.dispatchFetch(base + channel.path + '/ws', {
      headers: { ...headers, Upgrade: 'websocket' },
    });
    assert.equal(r.status, 101);
    const ws = r.webSocket;
    ws.accept();
    sockets.add(ws);
    ws.addEventListener('close', () => sockets.delete(ws));
    if (handshake) {
      await hello(ws);
    } else {
      // Confirm Miniflare's bridge is open without assigning a feed role.
      const pong = next(ws, 'message', e => JSON.parse(e.data).type === 'pong');
      ws.send(JSON.stringify({ type: 'ping' }));
      await pong;
    }
    return ws;
  }
  async function expectClose(ws, reason) {
    const event = await next(ws, 'close');
    assert.equal(event.code, 4003);
    assert.equal(event.reason, reason);
  }
  // Both apps must receive the browser's changes, even for a non-Twitch owner.
  const channels = await mf.getDurableObjectNamespace('CHANNEL');
  const stub = channels.get(channels.idFromName(owner.key));
  const setup = await stub.fetch('https://internal.invalid/adopt-link', {
    method: 'POST', headers: { 'X-Moomu-Channel': owner.key, 'X-Moomu-Access': 'owner' },
    body: JSON.stringify({
      tokens: { access:'mock', scope:'channel:write', exp:Date.now()+3600000 },
      account: { platform:'kick', id:'143', login:'test143', name:'River' },
    }),
  });
  assert.equal(setup.status, 204);
  const checks = await api(owner.path + '/checks', chat.headers);
  assert.equal(checks.connections[0].id, '143');
  assert.ok(checks.connections[0].linkedAt > 0);
  const forgedOwner = { account_id: owner.accountId, app_id: control.id };
  const active = await open(owner, { ...chat.headers, 'X-Moomu-Socket-Owner': JSON.stringify(forgedOwner) });
  const pending = await open(owner, chat.headers, false);
  const teammate = await open(other, chat.headers);
  const surviving = await open(owner, control.headers);
  const secondInstall = await open(owner, secondChat.headers);
  const browser = await open(owner, owner.browser);
  const teamControl = await open(other, control.headers);
  const unrelated = await open(other, other.browser);
  async function changed(type, section, save) {
    const match = event => {
      const data = JSON.parse(event.data);
      return data.type === type && data.section === section;
    };
    await Promise.all([...[active, surviving, browser].map(ws => next(ws, 'message', match)), save()]);
  }
  const user = await api('/v1/me', owner.browser);
  const profile = user.channels.find(c => c.key === owner.key).profile;
  assert.ok(profile);
  assert.deepEqual((await api('/v1/me', chat.headers)).channels, user.channels);
  await changed('profile', undefined, () => api('/v1/account/profile', owner.browser, {
    channel: owner.key, handle: 'riverside', name: 'River Test', about: '', revision: profile.revision,
  }));
  const updated = await api('/v1/me', control.headers);
  assert.equal(updated.channels.find(c => c.key === owner.key).profile.handle, 'riverside');
  await api(owner.path + '/commands', chat.headers, undefined, 404);
  const bot = await api(owner.path + '/bot', owner.browser);
  await changed('settings', 'commands', () => api(owner.path + '/bot', owner.browser, {
    ...bot.settings, enabled:true, commands:[{name:'puzzles',reply:'Hello'}],
  }));
  assert.match(JSON.stringify(await api(owner.path + '/commands', chat.headers)), /puzzles/);
  await changed('songs', undefined, () => api(owner.path + '/songs/changes', owner.browser, { maxQueue: 16 }));
  await changed('songs', undefined, () => api(owner.path + '/songs/enabled', control.headers, { enabled:true }));
  const {settings} = await api(owner.path + '/songs', owner.browser);
  assert.equal(settings.maxQueue, 16);
  assert.equal(settings.enabled, true);
  await api(owner.path + '/songs/changes', owner.browser, { unknown:true }, 400);
  await api(owner.path + '/songs/enabled', control.headers, { enabled:true, maxQueue:7 }, 400);
  await api(other.path + '/songs/enabled', control.headers, { enabled:true }, 403);
  console.log('Desktop release lookup, profiles, approved accounts, commands and song sync passed.');
  await api(owner.path + '/revoke-sockets', owner.browser, forgedOwner, 404);
  await api('/v1/apps/' + chat.id + '/revoke', control.headers, {}, 401);
  await Promise.all([
    ...[active, pending, teammate].map(ws => expectClose(ws, 'app revoked')),
    api('/v1/apps/' + chat.id + '/revoke', owner.browser, {}),
  ]);
  assert.deepEqual((await apps()).map(a => a.id).sort(), [control.id, secondChat.id].sort());
  await api('/v1/me', chat.headers, undefined, 401);
  await api(owner.path + '/ws', chat.headers, undefined, 401);
  await Promise.all([surviving, secondInstall, browser, teamControl, unrelated].map(hello));

  // Updating the owner's display name must not interrupt a teammate.
  await internal(owner.account, 'memberships/put', { ...membership, name: 'Changed' });
  await hello(teamControl);
  await Promise.all([
    expectClose(teamControl, 'access changed'),
    internal(owner.account, 'memberships/put', { ...membership, role: 'viewer' }),
  ]);
  const viewerFeed = await open(other, control.headers);
  await Promise.all([
    expectClose(viewerFeed, 'access changed'),
    internal(owner.account, 'memberships/remove', { channel: other.key }),
  ]);
  await api(other.path + '/ws', control.headers, undefined, 403);
  await Promise.all([surviving, browser, unrelated].map(hello));
  await internal(owner.account, 'memberships/put', membership);
  const shared = await open(other, control.headers);
  await Promise.all([
    expectClose(shared, 'access changed'),
    internal(owner.account, 'erase', {}),
  ]);
  await hello(unrelated);
  console.log('Desktop approval, version reporting, feed revocation and team isolation passed.');
} finally {
  for (const ws of sockets) ws.close(1000);
  await mf.dispose();
}
