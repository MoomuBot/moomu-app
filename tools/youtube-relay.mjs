// Run after worker-build. Wrangler's Miniflare uses a private, ephemeral local
// port and in-memory Durable Objects. All Worker egress ends in this fixture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const google = 'https://google.invalid';
const room = 'chat/+?=owner';
const pageToken = 'opaque+/=next&1';
const scope = 'https://www.googleapis.com/auth/youtube.force-ssl';
const owner = 'UC' + 'A'.repeat(22);
const limited = 'UC' + 'B'.repeat(22);
const noChat = 'UC' + 'C'.repeat(22);
const channel = id => '/v1/channels/youtube:' + id;
const endpoint = id => channel(id) + '/platforms/youtube';
const codes = new Map();
const calls = [];
const sends = [];
let live = false;
let firstRead = 0;
let completeStream;
let outboundError;

function chat(id, text) {
  return {
    id, authorDetails: { channelId: 'UCViewer', displayName: 'Hazel' },
    snippet: { liveChatId: room, publishedAt: new Date().toISOString(), type: 'textMessageEvent',
      displayMessage: text, textMessageDetails: { messageText: text } },
  };
}
const poll = count => ({ id: 'poll', snippet: {
  liveChatId: room, type: 'pollEvent', displayMessage: 'private poll tally',
  pollDetails: { status: 'active', metadata: { options: [{ tally: String(count) }] } },
} });

// Hold the stream open after a complete page. The test must see that page on
// both clients before allowing the next page to arrive.
function stream() {
  return new Reply(new ReadableStream({
    start(controller) {
      const first = Buffer.from('[' + JSON.stringify({
        items: [chat('welcome', 'Hello 🌿'), poll(2), chat('command', '!relay')],
        nextPageToken: 'stream-1',
      }));
      const split = first.indexOf('🌿') + 2;
      controller.enqueue(first.subarray(0, split));
      controller.enqueue(first.subarray(split));
      completeStream = () => {
        completeStream = undefined;
        controller.enqueue(Buffer.from(',' + JSON.stringify({
          items: [chat('quota', '!limit'), chat('suppressed', '!later')], nextPageToken: 'stream-2',
        }) + ']'));
        controller.close();
      };
    },
    cancel() { completeStream = undefined; },
  }), { headers: { 'Content-Type': 'application/json' } });
}

async function youtube(req) {
  const { origin, pathname, searchParams } = new URL(req.url);
  assert.equal(origin, google, 'Unexpected external service');
  if (pathname === '/token') {
    const form = new URLSearchParams(await req.text());
    assert.equal(form.get('client_id'), 'fixture-client');
    assert.equal(form.get('client_secret'), 'fixture-secret');
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), 'renew-' + owner);
      calls.push({ id: owner, route: 'refresh' });
      return Reply.json({ access_token: 'fresh-' + owner, expires_in: 3600, scope });
    }
    assert.equal(form.get('grant_type'), 'authorization_code');
    const id = form.get('code');
    assert.ok(codes.has(id));
    assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), codes.get(id));
    codes.delete(id);
    return Reply.json({
      access_token: 'initial-' + id, refresh_token: 'renew-' + id,
      expires_in: id === owner ? 60 : 3600, scope,
    });
  }
  const authorization = req.headers.get('authorization');
  const id = [limited, noChat].find(key => authorization === 'Bearer initial-' + key) ?? owner;
  const route = req.method + ' ' + pathname;
  calls.push({ id, route });
  if (route === 'GET /channels') {
    assert.equal(authorization, 'Bearer initial-' + id);
    assert.equal(searchParams.get('mine'), 'true');
    return Reply.json({items: [{id, snippet: {title: 'Fixture ' + id, customUrl: '@' + id}}]});
  }
  assert.equal(authorization, 'Bearer ' + (id === owner ? 'fresh-' : 'initial-') + id);
  if (route === 'GET /liveBroadcasts') {
    assert.equal(searchParams.get('broadcastStatus'), 'active');
    if (id === limited) {
      return Reply.json({ error: { status: 'RESOURCE_EXHAUSTED', details: [
        { reason: 'RATE_LIMIT_EXCEEDED' }, { retryDelay: '75s' },
      ] } }, { status: 429, headers: { 'Retry-After': '120' } });
    }
    return Reply.json({ items: live ? [{
      id: 'video', snippet: { title: 'Live fixture', channelId: id, liveChatId: room },
      status: { lifeCycleStatus: 'live', privacyStatus: 'public' },
    }] : [] });
  }
  if (id === noChat && route === 'GET /liveChat/messages') {
    return Reply.json({error:{errors:[{reason:'liveChatDisabled'}]}}, {status:403});
  }
  assert.equal(id, owner);
  if (route === 'POST /liveChat/messages') {
    const { snippet } = await req.json();
    assert.equal(snippet.liveChatId, room);
    const text = snippet.textMessageDetails.messageText;
    sends.push(text);
    if (text === 'limited') {
      return Reply.json({error: {errors: [{reason: 'quotaExceeded'}]}},
        {status: 403, headers: {'Retry-After': '120'}});
    }
    return Reply.json({ id: 'sent' });
  }
  assert.equal(searchParams.get('liveChatId'), room);
  assert.equal(searchParams.get('part'), 'id,snippet,authorDetails');
  if (route === 'GET /liveChat/messages') {
    assert.equal(searchParams.has('pageToken'), false);
    assert.equal(firstRead, 0, 'Two observers must not start two baseline reads');
    firstRead = Date.now();
    return Reply.json({ items: [chat('old', '!history')], activePollItem: poll(1),
      nextPageToken: pageToken, pollingIntervalMillis: 15_500 });
  }
  assert.equal(route, 'GET /liveChat/messages/stream');
  assert.equal(searchParams.get('pageToken'), pageToken);
  assert.ok(Date.now() - firstRead >= 15_500, 'streamList respected the preceding list interval');
  return stream();
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'youtube-relay-test', compatibilityDate: '2026-11-01',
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
      MOOMU_SITE: '', MOOMU_TOKEN_KEY: '02'.repeat(32),
      MOOMU_ADMIN_TOKEN: 'fixture-admin',
      GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret',
      GOOGLE_TOKEN_URL: google + '/token', YOUTUBE_API_URL: google,
    },
    async outboundService(req) {
      try {
        const origin = new URL(req.url).origin;
        if (origin === 'https://api.betterttv.net' || origin === 'https://7tv.io') return Reply.json([]);
        return await youtube(req);
      } catch (error) {
        outboundError ??= error;
        return Reply.json({error: 'fixture rejected request'}, {status: 500});
      }
    },
  }],
}));

let base;
const browser = cookie => ({ Cookie: cookie });
const request = (path, headers = {}, data) => fetch(base + path, {
  redirect: 'manual', headers: { ...headers, Origin: base, 'Content-Type': 'application/json' },
  method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data), signal: AbortSignal.timeout(10_000),
});
async function json(path, headers, data) {
  const r = await request(path, headers, data);
  if (outboundError) throw outboundError;
  const body = await r.text();
  assert.equal(r.status, 200, path + ' ' + body.slice(0, 120));
  return JSON.parse(body);
}
async function eventually(check, message) {
  const end = Date.now() + 12_000;
  while (Date.now() < end) {
    if (outboundError) throw outboundError;
    const value = await check();
    if (value) return value;
    await sleep(125);
  }
  assert.fail(message + ' ' + JSON.stringify(calls));
}

// Never follow the Google redirect. Return the mock authorization code through
// the real callback with its browser nonce and verify PKCE at the token endpoint.
async function signIn(id) {
  const start = await request('/auth/youtube/start');
  const params = new URL(start.headers.get('location')).searchParams;
  assert.equal(params.get('scope'), scope);
  assert.equal(params.get('code_challenge_method'), 'S256');
  codes.set(id, params.get('code_challenge'));
  const cookie = start.headers.getSetCookie().find(c => c.startsWith('moomu_signin=')).split(';')[0];
  const query = new URLSearchParams({ state: params.get('state'), code: id });
  const callback = await request('/auth/youtube/callback?' + query, browser(cookie));
  if (outboundError) throw outboundError;
  const signed = callback.headers.getSetCookie().find(c => c.startsWith('moomu_session='));
  assert.ok(signed, 'Sign-in failed: ' + callback.headers.get('location'));
  return browser(signed.split(';')[0]);
}
async function device(session) {
  const code = await json('/v1/device/code', {}, {clientName: 'Moomu Chat'});
  await json('/v1/device', session, { userCode: code.user_code, approve: true });
  const { access_token } = await json('/v1/device/token', {}, {deviceCode: code.device_code});
  assert.ok(access_token);
  return { Authorization: 'Bearer ' + access_token };
}
async function snapshot(id, headers, after = '') {
  const r = await request(endpoint(id) + '/chat?after=' + encodeURIComponent(after), headers);
  if (outboundError) throw outboundError;
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /private, no-store/);
  const data = await r.json();
  assert.doesNotMatch(JSON.stringify(data), /opaque\+|stream-[12]|renew-|fresh-|initial-|access_token|refresh_token/);
  return data;
}

try {
  base = (await mf.ready).origin;
  const session = await signIn(owner);
  const a = await device(session);
  const b = await device(session);
  assert.notEqual(a.Authorization, b.Authorization);
  const path = endpoint(owner);
  assert.equal((await request(path + '/chat', session)).status, 403);
  assert.equal((await request(path + '/chat', { Authorization: 'Bearer fixture-admin' })).status, 403);
  assert.equal((await request(path + '/chat')).status, 401);
  assert.equal((await request(path + '/chat', { Authorization: 'Bearer expired' })).status, 401);
  const bot = await json(channel(owner) + '/bot', session, {
    enabled: true, commands: [
      {name: 'history', reply: 'must not replay'},
      {name: 'relay', reply: 'live reply'},
      {name: 'limit', reply: 'limited'},
      {name: 'later', reply: 'must not retry'},
    ],
  });
  assert.equal(bot.settings.enabled, true);
  await eventually(() => calls.some(c => c.id === owner && c.route === 'GET /liveBroadcasts'), 'missing discovery');
  live = true;
  await json(path + '/on', session, {});
  await eventually(() => firstRead, 'missing baseline');
  const observe = (after = '') => Promise.all([a, b].map(headers => snapshot(owner, headers, after)));
  const initial = await eventually(async () => {
    const [left, right] = await observe();
    if (!left.items.length || !right.items.length) return;
    assert.deepEqual(left, right);
    return left;
  }, 'missing owner history');
  assert.equal(initial.ownerId, owner);
  assert.equal(initial.chatId, room);
  assert.equal(initial.snapshot, true);
  assert.deepEqual(initial.items.map(i => i.id), ['old']);
  assert.deepEqual(initial.activePollItem, poll(1));
  assert.deepEqual(sends, []);
  assert.equal(calls.filter(c => c.route === 'refresh').length, 1);
  const token = await json(path + '/token', a);
  assert.equal(token.accessToken, 'fresh-' + owner);
  assert.ok(!('refreshToken' in token));
  console.log('Two approved devices share the initial page, poll and renewed credential. No old commands ran.');

  const otherSession = await signIn(limited);
  const other = await device(otherSession);
  assert.equal((await request(path + '/chat', other)).status, 403);
  const rate = await eventually(async () => {
    const state = await snapshot(limited, other);
    if (state.state === 'rate') return state;
  }, 'missing rate pause');
  assert.ok(rate.retryAfterMs > 90_000 && rate.retryAfterMs <= 120_000);
  assert.equal(rate.chatId, '');
  await json(endpoint(limited) + '/on', otherSession, {});
  assert.equal((await snapshot(limited, other)).state, 'rate');
  assert.equal((await request(endpoint(limited) + '/refresh', otherSession, {})).status, 409);
  assert.equal(calls.filter(c => c.id === limited).length, 2, 'paused discovery and profile calls stay local');
  console.log('Standalone YouTube owner sees a temporary pause respecting Retry-After, even across reactivation.');

  await sleep(Math.max(0, firstRead + 15_000 - Date.now()));
  const page = await eventually(async () => {
    const [left, right] = await observe(initial.cursor);
    if (!left.items.length || !right.items.length) return;
    assert.deepEqual(left, right);
    return left;
  }, 'streamList did not deliver to both observers');
  assert.equal(page.snapshot, false);
  assert.deepEqual(page.items.map(i => i.snippet.displayMessage), ['Hello 🌿', '!relay']);
  assert.deepEqual(page.activePollItem, poll(2));
  assert.deepEqual((await snapshot(owner, a, page.cursor)).items, []);
  await eventually(() => sends.length, 'live command did not reach the bot');
  assert.deepEqual(sends, ['live reply']);
  assert.equal(calls.filter(c => c.route === 'GET /liveChat/messages/stream').length, 1);
  const events = await json(channel(owner) + '/events?after=0', a);
  assert.deepEqual(events.filter(e => e.kind === 'chat').map(e => e.message), ['Hello 🌿', '!relay']);
  assert.doesNotMatch(JSON.stringify(events), /pollEvent|pollDetails|private poll tally|tally/);
  console.log('A single open streamList delivers live messages and poll changes to both clients. Bot answered once.');

  completeStream();
  const daily = await eventually(async () => {
    const state = await snapshot(owner, b, page.cursor);
    if (state.state === 'daily') return state;
  }, 'bot send quota error did not pause the reader');
  assert.equal(daily.chatId, '');
  assert.ok(daily.retryAfterMs >= 90_000);
  // Midnight near the end of the quota day can be sooner than Retry-After.
  if (daily.retryAfterMs > 120_000) {
    const pacific = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    });
    assert.equal(pacific.format(Date.now() + daily.retryAfterMs), '00:00');
  }
  assert.deepEqual(daily.items, []);
  assert.equal(daily.activePollItem, null);
  assert.deepEqual(sends, ['live reply', 'limited']);
  const before = calls.length;
  await json(path + '/on', session, {});
  assert.equal((await request(path + '/refresh', session, {})).status, 409);
  for (const state of await observe()) assert.equal(state.state, 'daily');
  assert.equal(calls.length, before, 'no upstream requests while paused');
  if (outboundError) throw outboundError;
  console.log('Daily quota on a bot write suppressed subsequent commands, reads and profile refreshes.');

  const chatOff = await signIn(noChat);
  const app = await device(chatOff);
  await json(endpoint(noChat) + '/on', chatOff, {});
  const pausedChat = await eventually(async () => {
    const {connections} = await json(channel(noChat) + '/checks', app);
    return connections.find(c => c.platform === 'youtube' && c.state === 'paused');
  }, 'Chat disabled should report a pause');
  assert.equal(pausedChat.pauseScope, 'chat');
  assert.ok(pausedChat.live && pausedChat.retryAt > Date.now());
  assert.equal((await request(endpoint(noChat) + '/token', app)).status, 200);
  if (outboundError) throw outboundError;
  console.log('Disabled YouTube chat keeps the live broadcast accessible.');
} finally {
  completeStream?.();
  await mf.dispose();
}
