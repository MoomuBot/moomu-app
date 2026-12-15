// Exercise the built ChannelDo, its durable timer state and all three chat
// senders with fake accounts. No platform requests leave this process.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const start = Date.now() + 24 * 60 * 60_000;
const legacy = 'twitch:999';
const lastPost = start - 3 * 60_000;
const reminder = 'Join our Discord';
const timer = { name: 'Discord', message: reminder, interval: 10, lines: 2 };

// Keep alarms in the future and advance only this isolated test clock.
// Calling the real alarm directly lets ten minutes pass in one request.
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
    constructor(state, env) {
      // Existing installs can have a shared timer counter. Seed that old
      // schema before invoking the production constructor and migration.
      if (state.id.toString() === env.CHANNEL.idFromName('${legacy}').toString()) {
        const sql = state.storage.sql;
        sql.exec("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
        sql.exec("INSERT INTO config VALUES ('bot', ?)", JSON.stringify({
          enabled: true, timers: [${JSON.stringify({ ...timer, id: 't1', liveOnly: false })}],
        }));
        sql.exec("CREATE TABLE timer_state (id TEXT PRIMARY KEY, last INTEGER, lines INTEGER)");
        sql.exec("INSERT INTO timer_state VALUES ('t1', ?, 42)", ${lastPost});
      }
      super(state, env);
    }
    fetch(req) {
      at = Number(req.headers.get('Fixture-Time')) || at;
      return new URL(req.url).pathname === '/tick' ? super.alarm() : super.fetch(req);
    }
  }
`;

const ids = { twitch: '123', kick: '321', youtube: 'UC' + 'A'.repeat(22) };
const room = 'stream-chat';
const sends = [];
let rejectKick = false;
let failure;
async function fake(req) {
  const { hostname, pathname } = new URL(req.url);
  if (hostname === 'api.betterttv.net' || hostname === '7tv.io') return Reply.json([]);
  const route = hostname + pathname;
  switch (route) {
    case 'twitch.invalid/token': return Reply.json({ access_token: 'bot', expires_in: 3600 });
    case 'kick.invalid/events/subscriptions':
    case 'twitch.invalid/chat/badges/global':
    case 'twitch.invalid/chat/badges':
    case 'twitch.invalid/streams':
    case 'kick.invalid/channels':
      return Reply.json({ data: [] });
    case 'youtube.invalid/videos': return Reply.json({ items: [] });
    case 'youtube.invalid/liveBroadcasts':
      return Reply.json({ items: [{
        id: 'video', snippet: { title: 'Live', channelId: ids.youtube, liveChatId: room },
        status: { lifeCycleStatus: 'live', privacyStatus: 'public' },
      }] });
    case 'youtube.invalid/liveChat/messages': {
      if (req.method === 'GET') return Reply.json({ items: [], nextPageToken: 'next' });
      const { snippet } = await req.json();
      assert.equal(snippet.liveChatId, room);
      sends.push(['youtube', snippet.textMessageDetails.messageText]);
      return Reply.json({ id: 'ok' });
    }
    case 'twitch.invalid/chat/messages': {
      const line = await req.json();
      assert.equal(line.broadcaster_id, ids.twitch);
      sends.push(['twitch', line.message]);
      return Reply.json({ data: [{ is_sent: true }] });
    }
    case 'kick.invalid/chat': {
      const line = await req.json();
      assert.equal(line.broadcaster_user_id, Number(ids.kick));
      if (rejectKick) return Reply.json({ data: { is_sent: false } });
      sends.push(['kick', line.content]);
      return Reply.json({ data: { is_sent: true, message_id: 'sent' } });
    }
    default: assert.fail('Unexpected outbound request: ' + route);
  }
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'timer-test', compatibilityDate: '2026-11-01',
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
      KICK_CLIENT_ID: 'fixture', KICK_CLIENT_SECRET: 'fixture', KICK_API_URL: 'https://kick.invalid',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', YOUTUBE_API_URL: 'https://youtube.invalid',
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
  let channel = 'twitch:' + ids.twitch;
  await seedOwner(mf, channel);
  let at = start;
  async function call(path, data, expectedStatus) {
    const stub = ns.get(ns.idFromName(channel));
    const r = await stub.fetch('https://channel.invalid/' + path, {
      headers: { 'Fixture-Time': String(at), 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel,
        'Content-Type': 'application/json' },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    if (failure) throw failure;
    if (expectedStatus) {
      assert.equal(r.status, expectedStatus, path + ' should reject this request');
      return;
    }
    assert.ok(r.ok, path + ' ' + r.status + ' ' + body.slice(0, 140));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  let seq = 0;
  const event = (platform, rawType, data = {}) => call('ingest', {
    channel, platform, rawType, kind: 'other', id: platform + ':' + ++seq,
    createdAt: new Date(at).toISOString(), ...data,
  });
  const raw = { twitch: 'channel.chat.message', kick: 'kick.chat.message.sent', youtube: 'youtube.textMessageEvent' };
  const chat = (platform, message, { owner = false, sent = at } = {}) => {
    const id = owner ? ids[platform] : '997';
    return event(platform, raw[platform], {
      kind: 'chat', message, createdAt: new Date(sent).toISOString(),
      chat: { messageId: String(seq + 1), roles: owner ? ['broadcaster'] : [] },
      actor: { id: platform === 'twitch' ? id : platform + ':' + id, login: 'viewer', displayName: 'Viewer' },
    });
  };
  const tick = ms => { at += ms; return call('tick'); };
  const statuses = async () => {
    const { timerPlatforms } = await call('bot');
    return Object.fromEntries(timerPlatforms.map(p => [p.platform, p.timers[0]]));
  };
  const expected = [];
  function sent(platform) {
    if (platform) expected.push([platform, reminder]);
    assert.deepEqual(sends, expected, platform ? 'Only ' + platform + ' should post' : 'Unexpected timer post');
  }

  const link = platform => call('adopt-link', {
    tokens: { access: 'fixture', exp: at + 3_600_000 },
    account: { platform, id: ids[platform], login: 'creator' },
  });
  await link('kick');
  await link('youtube');
  await event('twitch', 'stream.online', { raw: { started_at: new Date(at).toISOString() } });
  await event('kick', 'kick.stream.online');
  await call('youtube-read', {});
  const platforms = await call('platforms');
  for (const p of ['kick', 'youtube']) assert.ok(platforms.find(x => x.platform === p)?.account.live, p + ' must be live');
  const interval = timer.interval * 60_000;
  await call('bot', { enabled: true, timers: [timer] });
  await tick(interval - 60_000);
  await chat('twitch', 'hello');
  await chat('twitch', 'hi');
  await tick(59_999);
  assert.deepEqual(sends, [], 'two lines cannot bypass the interval');
  await tick(1);
  sent('twitch');
  await chat('twitch', reminder, { owner: true });
  await chat('kick', 'testing my mic', { owner: true });
  await chat('youtube', 'testing my mic', { owner: true });
  const reset = await statuses();
  for (const platform of Object.keys(ids)) {
    assert.equal(reset[platform].linesNeeded, 2, platform + ' should wait for viewers');
  }

  // A recent post only spaces out reminders within its own chat.
  await tick(1_000);
  // A Kick viewer repeating what Twitch just saw is not a Kick bot echo.
  await chat('kick', reminder);
  await chat('youtube', 'hi');
  sent();
  await chat('youtube', 'how are you?');
  sent('youtube');
  await chat('youtube', reminder, { owner: true });
  const half = await statuses();
  assert.equal(half.kick.linesNeeded, 1, 'YouTube sending preserves Kick progress');
  assert.equal(half.youtube.linesNeeded, 2, 'YouTube echo is ignored');
  assert.equal(half.twitch.linesNeeded, 2);
  await tick(1_000);
  await chat('kick', 'all good');
  sent('kick');
  await chat('kick', reminder);
  assert.equal((await statuses()).kick.linesNeeded, 2, 'Kick echo is ignored');
  console.log('Each chat earned its own Discord reminder. Streamer messages and bot echoes did not count.');

  // A burst followed by silence cannot post when the clock runs out.
  await chat('youtube', 'one');
  await chat('youtube', 'two');
  await tick(interval);
  sent();
  assert.equal((await statuses()).youtube.waiting, 'quiet');
  await chat('twitch', 'anyone there?');
  await chat('youtube', 'a delayed page', { sent: at - 6 * 60_000 });
  sent();
  await chat('youtube', 'back!');
  sent('youtube');
  await tick(interval);
  sent();
  console.log('Old lines in a quiet room cannot trigger a timer until a viewer returns to that same room.');

  await call('bot/timers/t1/send?platform=kick', {});
  sent('kick');
  assert.equal((await statuses()).twitch.linesNeeded, 1, 'Send now only resets its selected chat');
  console.log('Manual send targeted Kick without posting to other rooms or clearing their progress.');

  await chat('kick', 'before going offline');
  assert.equal((await statuses()).kick.linesNeeded, 1);
  await event('kick', 'kick.stream.offline');
  await call('bot/timers/t1/send?platform=kick', {}, 409);
  await event('kick', 'kick.stream.online');
  const restarted = await statuses();
  assert.equal(restarted.kick.linesNeeded, 2, 'a new Kick broadcast starts a new wait');
  assert.equal(restarted.twitch.linesNeeded, 1, 'another platform going live leaves Twitch alone');
  sent();

  const { settings } = await call('bot');
  for (const disabled of [
    { ...settings, enabled: false },
    { ...settings, timers: [{ ...settings.timers[0], enabled: false }] },
  ]) {
    await call('bot', disabled);
    await chat('kick', 'while disabled');
    await chat('kick', 'still disabled');
    await call('bot/timers/t1/send?platform=kick', {}, 409);
    await call('bot', settings);
    assert.equal((await statuses()).kick.linesNeeded, 2, 'lines while disabled must not carry over');
    sent();
  }
  console.log('Turning the bot or a timer back on required fresh activity.');

  // A successful HTTP response can still explicitly decline the message.
  rejectKick = true;
  await call('bot/timers/t1/send?platform=kick', {}, 502);
  sent();
  console.log('Kick declining a message surfaced an error instead of a successful Send now.');

  channel = legacy;
  at = start;
  const old = (await call('bot')).timers[0];
  assert.equal(old.id, 't1');
  assert.equal(old.linesNeeded, 2, 'legacy cross-platform lines must be discarded');
  await chat('twitch', 'fresh line');
  await chat('twitch', 'another one');
  assert.equal((await statuses()).twitch.nextAt, lastPost + interval, 'preserve the last send time');
  sent();
  console.log('Existing timers kept their clock and discarded the ambiguous shared line count.');

  // This is a separate creator. Keep the original channel's links intact.
  const multi = { ...ids };
  ids.youtube = 'UC' + 'B'.repeat(22);
  ids.kick = '432';
  channel = 'youtube:' + ids.youtube;
  await seedOwner(mf, channel);
  await link('youtube');
  await call('youtube-read', {});
  await call('bot', { enabled: true, timers: [timer] });
  await call('bot/timers/t1/send?platform=twitch', {}, 409);
  await tick(interval);
  sent();
  await chat('youtube', 'one');
  sent();
  await chat('youtube', 'two');
  sent('youtube');
  console.log('A YouTube-only creator can send timers after enough local activity.');

  // Game messages use the same availability checks as scheduled posts.
  // A creator opening a giveaway sees every participating chat before sending.
  rejectKick = false;
  sends.length = 0;
  await call('bot', { enabled: true, timers: [] });
  const draw = { prize: 'A ticket', keyword: 'enter' };
  const solo = await call('giveaways');
  assert.deepEqual(solo.announcements, ['youtube']);
  await call('giveaways', draw, 409);
  await call('giveaways', { ...draw, announcements: ['kick'], audienceRevision: solo.audienceRevision }, 409);
  await call('giveaways', { ...draw, announcements: solo.announcements, audienceRevision: 'another-room' }, 409);
  assert.deepEqual(sends, []);
  const only = await call('giveaways', { ...draw, announcements: solo.announcements, audienceRevision: solo.audienceRevision });
  await link('kick');
  await event('kick', 'kick.stream.online');
  await chat('kick', '!enter');
  assert.equal((await call('giveaways')).current.entries, 0, 'a chat added later cannot join');
  await chat('youtube', '!enter');
  await call('giveaways/' + only.current.id + '/draw', {});
  assert.deepEqual(sends.map(([p]) => p), ['youtube', 'youtube']);
  await call('giveaways/' + only.current.id + '/end', {});

  Object.assign(ids, multi);
  channel = 'twitch:' + ids.twitch;
  at = start + 40 * 60_000;
  await call('bot', { enabled: true, timers: [] });
  await call('youtube-read', {});
  sends.length = 0;
  const all = ['kick', 'twitch', 'youtube'];
  assert.deepEqual((await call('giveaways')).announcements, all);
  const mixed = await call('giveaways', { ...draw, announcements: all, audienceRevision: (await call('giveaways')).audienceRevision });
  assert.deepEqual(sends.map(([p]) => p), all);
  await chat('kick', '!enter');
  await call('platforms/twitch/off', {});
  await call('giveaways/' + mixed.current.id + '/draw', {});
  assert.deepEqual(sends.slice(3), [
    ['kick', '@Viewer won A ticket! Congratulations!'],
    ['youtube', 'Kick viewer Viewer won A ticket! Congratulations!'],
  ]);
  await call('giveaways/' + mixed.current.id + '/end', {});
  await call('platforms/twitch/on', {});
  console.log('Giveaways reached only the confirmed chats and mentioned the winner only on the correct platform.');

  const loyalty = (await call('loyalty')).settings;
  await call('loyalty', { ...loyalty, enabled: true, name: 'points' });
  for (const platform of all) {
    sends.length = 0;
    await chat(platform, '!raffle 50', { owner: true });
    await chat(platform === 'kick' ? 'youtube' : 'kick', '!join');
    await tick(15_000);
    if (platform !== 'twitch') await chat(platform, '!join');
    await tick(15_000);
    assert.deepEqual(sends.map(([p]) => p), [platform, platform, platform]);
    assert.match(sends[2][1], platform === 'twitch' ? /nobody joined/ : /Viewer won 50/);
  }
  sends.length = 0;
  await chat('kick', '!raffle 50', { owner: true });
  await event('kick', 'kick.stream.offline');
  await tick(30_000);
  await chat('twitch', '!raffle 50', { owner: true });
  await call('bot', { enabled: false, timers: [] });
  await tick(30_000);
  assert.deepEqual(sends.map(([p]) => p), ['kick', 'twitch']);
  assert.deepEqual((await call('giveaways')).announcements, []);
  console.log('Raffles stayed in the originating chat. A silent or unavailable bot did not redirect results.');
} finally {
  await mf.dispose();
}
