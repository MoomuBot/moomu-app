// Exercise the real channel worker and WebSocket acknowledgements in memory.
// The clock, providers and credentials are fixtures. No requests reach accounts.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const harness = `
  import { ChannelDo as Channel } from './index.js';
  export { AccountDo, DirectoryDo, default } from './index.js';
  const Clock = Date;
  let at;
  globalThis.Date = class extends Clock {
    constructor(...args) { super(...(args.length || !at ? args : [at])); }
    static now() { return at || Clock.now(); }
  };
  export class ChannelDo extends Channel {
    constructor(state, env) {
      super(state, env);
      this.fixtureSql = state.storage.sql;
      this.coldAlarm = () => new Channel(state, env).alarm();
    }
    fetch(req) {
      at = Number(req.headers.get('Fixture-Time')) || at;
      switch (new URL(req.url).pathname) {
        case '/tick': return super.alarm();
        case '/cold-tick': return this.coldAlarm();
        case '/size': return Response.json(this.fixtureSql.exec('SELECT COUNT(*) AS n FROM diagnostics').one().n);
        case '/break-history': {
          this.fixtureSql.exec('DROP TABLE diagnostics');
          return new Response('ok');
        }
        default: return super.fetch(req);
      }
    }
  }
`;
const posts = [];
let rejectKick = false;
let unexpected;
async function provider(req) {
  const { hostname, pathname } = new URL(req.url);
  if (hostname === 'api.betterttv.net' || hostname === '7tv.io') return Reply.json([]);
  switch (hostname + pathname) {
    case 'twitch.invalid/token': return Reply.json({ access_token: 'fixture', expires_in: 3600 });
    case 'twitch.invalid/streams':
    case 'twitch.invalid/chat/badges':
    case 'twitch.invalid/chat/badges/global':
    case 'kick.invalid/channels': return Reply.json({ data: [] });
    case 'kick.invalid/events/subscriptions': {
      const events = req.method === 'POST' ? (await req.json()).events : [];
      return Reply.json({ data: events.map(event => ({ ...event, broadcaster_user_id: 321 })) });
    }
    case 'kick.invalid/chat':
      posts.push((await req.json()).content);
      return Reply.json({ data: { is_sent: !rejectKick, message_id: 'fixture' } });
    default:
      unexpected ??= hostname + pathname;
      return new Reply('unexpected request', { status: 500 });
  }
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'diagnostics-test', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/harness.js'), contents: harness },
      { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
      { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
    ],
    durableObjects: {
      CHANNEL: { className: 'ChannelDo', useSQLite: true },
      ACCOUNT: { className: 'AccountDo', useSQLite: true },
      DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
    },
    bindings: {
      MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32),
      TWITCH_CLIENT_ID: 'fixture', TWITCH_CLIENT_SECRET: 'fixture',
      TWITCH_API_URL: 'https://twitch.invalid', TWITCH_AUTH_URL: 'https://twitch.invalid',
      KICK_CLIENT_ID: 'fixture', KICK_CLIENT_SECRET: 'fixture', KICK_API_URL: 'https://kick.invalid',
    },
    outboundService: provider,
  }],
}));

function nextFrame(ws, test) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.removeEventListener('message', listener);
      reject(new Error('Missing overlay frame ' + test));
    }, 5_000);
    function listener(message) {
      const frame = JSON.parse(message.data);
      if (!test(frame)) return;
      clearTimeout(timeout);
      ws.removeEventListener('message', listener);
      resolve(frame);
    }
    ws.addEventListener('message', listener);
  });
}

try {
  const ns = await mf.getDurableObjectNamespace('CHANNEL');
  const channel = 'twitch:123';
  await seedOwner(mf, channel);
  const stub = ns.get(ns.idFromName(channel));
  let at = Date.now() + 86_400_000;
  let seq = 0;
  const url = 'https://channel.invalid/';
  const headers = () => ({
    'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel,
    'Fixture-Time': String(at), 'Content-Type': 'application/json',
  });
  async function call(path, data, status) {
    const r = await stub.fetch(url + path, {
      headers: headers(), method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    assert.equal(unexpected, undefined, 'Outbound request to ' + unexpected);
    assert.ok(status ? r.status === status : r.ok, path + ' ' + r.status + ': ' + body.slice(0, 180));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  const event = (platform, rawType, kind, extra = {}) => call('ingest', {
    id: platform + ':' + ++seq, platform, channel, rawType, kind,
    createdAt: new Date(at).toISOString(),
    actor: { id: platform + ':77666', login: 'private_name', displayName: 'Private_Name' },
    ...extra,
  });
  const chat = message => event('kick', 'kick.chat.message.sent', 'chat', {
    message, chat: { messageId: String(seq + 1), roles: [] },
  });
  const history = async () => {
    const { entries } = await call('diagnostics');
    assert.doesNotMatch(JSON.stringify(entries), /private_|77666|fixture|unrecognized/i);
    return entries;
  };
  const latest = async (platform, kind, status, label, reason) => {
    const [d] = await history();
    assert.deepEqual([d.platform, d.kind, d.status, d.label], [platform, kind, status, label]);
    assert.equal(d.at, at);
    assert.match(d.detail, reason);
  };
  assert.equal((await stub.fetch(url + 'diagnostics')).status, 401);
  await call('adopt-link', {
    tokens: { access: 'fixture', exp: at + 8 * 86_400_000 },
    account: { platform: 'kick', id: '321', login: 'creator' },
  });
  await event('kick', 'kick.stream.online', 'other');
  const commands = [
    { name: 'hello', aliases: ['hi'], cooldown: 20, reply: 'private_reply' },
    { name: 'off', enabled: false, reply: 'private_reply' },
    { name: 'staff', level: 'moderator', reply: 'private_reply' },
  ];
  await call('bot', { enabled: true, commands });
  const before = await history();
  await chat('private_ordinary_chat');
  await chat('!unrecognized private_input');
  assert.deepEqual(await history(), before);
  await chat('!followage');
  await latest('kick', 'command', 'skipped', '!followage', /unavailable/);
  await chat('!off');
  await latest('kick', 'command', 'skipped', '!off', /switched off/);
  await chat('!staff');
  await latest('kick', 'command', 'skipped', '!staff', /permission/);
  await chat('!hi private_input');
  await latest('kick', 'command', 'sent', '!hello', /accepted/);
  const other = 'twitch:987';
  const empty = await ns.get(ns.idFromName(other)).fetch(url + 'diagnostics', {
    headers: { ...headers(), 'X-Moomu-Channel': other },
  });
  assert.deepEqual(await empty.json(), { entries: [] }, 'diagnostics stay in their channel');
  await chat('!hello');
  await latest('kick', 'command', 'skipped', '!hello', /cooldown/);
  const size = (await history()).length;
  await chat('!hi');
  assert.equal((await history()).length, size, 'duplicate cooldown attempts are coalesced');
  await call('bot', { enabled: false, commands });
  await chat('!hello');
  await latest('kick', 'command', 'skipped', '!hello', /bot is switched off/);

  const timer = { interval: 5, name: 'Discord', lines: 2, message: 'private_timer' };
  await call('bot', { enabled: true, commands, timers: [timer] });
  at += 300_000;
  await call('tick');
  await latest('kick', 'timer', 'skipped', 'Discord', /viewer messages/);
  const held = await history();
  await call('tick');
  await call('cold-tick');
  await chat('private_first');
  assert.deepEqual(await history(), held, 'no repeated entries for an unchanged timer');
  await chat('private_second');
  await latest('kick', 'timer', 'sent', 'Discord', /accepted/);
  console.log('Testing a rejected post. An intentional Kick warning follows.');
  rejectKick = true;
  await call('bot/timers/t1/send?platform=kick', {}, 502);
  await latest('kick', 'timer', 'failed', 'Discord', /confirm/);
  rejectKick = false;
  assert.deepEqual(posts, ['private_reply', 'private_timer', 'private_timer']);

  const settings = await call('alert-settings');
  settings.kinds.find(a => a.kind === 'tip').minAmount = 2;
  settings.kinds.find(a => a.kind === 'follow').enabled = false;
  await call('alert-settings', settings);
  await event('youtube', 'youtube.superChatEvent', 'tip', { amount: 1, message: 'private_tip' });
  await latest('youtube', 'alert', 'skipped', 'Super Chat', /minimum/);
  await event('twitch', 'channel.follow', 'follow');
  await latest('twitch', 'alert', 'skipped', 'Follow', /switched off/);
  await call('chat-alerts', { alerts: { kick_follow: { enabled: true, message: 'private_announcement' } } });
  await event('kick', 'kick.channel.followed', 'follow');
  await latest('kick', 'announcement', 'sent', 'Follow', /accepted/);
  assert.equal(posts.at(-1), 'private_announcement');
  await event('youtube', 'youtube.newSponsorEvent', 'subscriber');
  await latest('youtube', 'alert', 'queued', 'Membership', /connect/);

  const response = await stub.fetch(url + 'ws', { headers: { ...headers(), Upgrade: 'websocket' } });
  const ws = response.webSocket;
  assert.ok(ws, 'overlay connection');
  ws.accept();
  const first = nextFrame(ws, f => f.type === 'play');
  ws.send(JSON.stringify({ type: 'hello', role: 'overlay' }));
  const { alertId } = await first;
  const cleared = nextFrame(ws, f => f.type === 'state' && f.playing === null);
  ws.send(JSON.stringify({ type: 'ack', alertId }));
  await cleared;
  await latest('youtube', 'alert', 'played', 'Membership', /confirmed/);
  await event('kick', 'kick.kicks.gifted', 'cheer', { amount: 100 });
  await call('alerts/skip', {});
  await latest('kick', 'alert', 'skipped', 'Kicks', /manually/);
  await event('twitch', 'channel.raid', 'raid', { amount: 20 });
  at += 45_000;
  await call('tick');
  await latest('twitch', 'alert', 'failed', 'Raid', /timed out/);
  ws.close(1000);

  // The separate redemptions lane drops a stale backlog on reconnect.
  await event('kick', 'kick.channel.reward.redemption.updated', 'redemption');
  await latest('kick', 'alert', 'queued', 'Reward redemption', /connect/);
  at += 16 * 60_000;
  const redeems = (await stub.fetch(url + 'ws', {
    headers: { ...headers(), Upgrade: 'websocket' },
  })).webSocket;
  redeems.accept();
  const drained = nextFrame(redeems, f => f.type === 'state' && f.redeemsQueued === 0);
  redeems.send(JSON.stringify({ type: 'hello', role: 'redeems' }));
  await drained;
  await latest('kick', 'alert', 'skipped', 'Reward redemption', /expired/);
  redeems.close(1000);

  for (let i = 0; i < 101; ++i) await event('twitch', 'channel.follow', 'follow');
  const rows = await history();
  assert.equal(rows.length, 100);
  assert.equal(await call('size'), 100, 'storage is bounded, including hidden rows');
  assert.ok(rows.every((d, i) => d.id === rows[0].id - i), 'newest first, including ties');
  at += 7 * 86_400_000 + 1;
  assert.deepEqual(await history(), [], 'old diagnostics expire on read');
  await event('twitch', 'channel.follow', 'follow');
  assert.equal(await call('size'), 1, 'expired rows are pruned on write');
  console.log('Testing unavailable diagnostics storage. Intentional write warnings follow.');
  await call('break-history');
  const total = posts.length;
  await chat('!hello');
  assert.equal(posts.length, total + 1, 'a logging error must not duplicate a send');
  assert.equal(posts.at(-1), 'private_reply', 'a logging failure cannot block a send');
  console.log('Diagnostics passed for command, timer, announcement and overlay decisions, privacy, retention and delivery.');
} finally {
  await mf.dispose();
}
