// Run against the built Worker. Exercise actual Directory links, ChannelDo
// earnings, chat commands and the watch alarm with simulated provider APIs.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const start = Date.now() + 24 * 60 * 60_000;
// Keep alarms in the future and advance only this isolated test clock.
// Calling the real alarm directly makes duplicate ticks deterministic.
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
      return new URL(req.url).pathname === '/tick' ? super.alarm() : super.fetch(req);
    }
  }
`;

const ids = { twitch: '123', kick: '321', youtube: 'UC' + 'A'.repeat(22) };
const room = 'stream-chat';
const sends = [];
let failure;
async function fake(req) {
  const { hostname, pathname } = new URL(req.url);
  if (hostname === 'api.betterttv.net' || hostname === '7tv.io') return Reply.json([]);
  const route = hostname + pathname;
  switch (route) {
    case 'twitch.invalid/token': return Reply.json({ access_token: 'bot', expires_in: 3600 });
    case 'kick.invalid/events/subscriptions': {
      if (req.method === 'GET') return Reply.json({ data: [] });
      const { events } = await req.json();
      return Reply.json({ data: events.map(e => ({ ...e, subscription_id: e.name })) });
    }
    case 'lookup.invalid/youtube/oembed':
      return Reply.json({ title: 'A video', author_name: 'Creator' });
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
      sends.push(['kick', line.content]);
      return Reply.json({ data: { is_sent: true, message_id: 'sent' } });
    }
    default: assert.fail('Unexpected outbound request: ' + route);
  }
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'loyalty-links', compatibilityDate: '2026-11-01',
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
      MOOMU_LOYALTY_TICK_MS: '60000', MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32),
      MOOMU_LOOKUP_URL: 'https://lookup.invalid',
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
  const channel = 'kick:' + ids.kick;
  await seedOwner(mf, channel);
  let at = start;
  async function call(path, data) {
    const stub = ns.get(ns.idFromName(channel));
    const r = await stub.fetch('https://channel.invalid/' + path, {
      headers: { 'Fixture-Time': String(at), 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel,
        'Content-Type': 'application/json' },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    if (failure) throw failure;
    assert.ok(r.ok, path + ' ' + r.status + ' ' + body.slice(0, 140));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  let seq = 0;
  const event = (platform, rawType, data = {}) => call('ingest', {
    channel, platform, rawType, kind: 'other', id: platform + ':' + ++seq,
    createdAt: new Date(at).toISOString(), ...data,
  });
  const raw = { twitch: 'channel.chat.message', kick: 'kick.chat.message.sent', youtube: 'youtube.textMessageEvent' };
  const actor = (platform, id, displayName) => ({
    id: platform === 'twitch' ? id : platform + ':' + id,
    login: displayName.toLowerCase(), displayName,
  });
  const linked = {
    twitch: actor('twitch', '717', 'Maple'),
    kick: actor('kick', '818', 'MapleK'),
    youtube: actor('youtube', 'UC' + 'B'.repeat(22), 'MapleY'),
  };
  // The same number AND the same login as Twitch. Never linked in Directory.
  const unrelated = actor('kick', '717', 'Maple');
  const chat = async (platform, message, expected, sender = linked[platform]) => {
    await event(platform, raw[platform], {
      kind: 'chat', message, actor: sender, chat: { messageId: String(seq + 1), roles: [] },
    });
    const replies = sends.splice(0);
    if (expected === null) {
      assert.deepEqual(replies, [], platform + ' should stay silent for ' + message);
    } else {
      assert.equal(replies.length, 1, platform + ' should answer ' + message + ' once');
      assert.equal(replies[0][0], platform, 'reply must stay in the originating chat');
      if (expected instanceof RegExp) assert.match(replies[0][1], expected);
      else assert.equal(replies[0][1], expected);
    }
  };
  const points = (platform, balance, rank, sender = linked[platform]) =>
    chat(platform, '!points', `${sender.displayName} has ${balance} leaves (rank ${rank}).`, sender);

  const link = platform => call('adopt-link', {
    tokens: { access: 'fixture', exp: at + 3_600_000 },
    account: { platform, id: ids[platform], login: platform + '-owner', name: platform + ' Creator' },
  });
  await link('kick');
  await link('youtube');
  await event('kick', 'kick.stream.online');
  at += 120_000;
  await call('youtube-read', {});
  await link('twitch');
  await event('twitch', 'stream.online', { raw: { started_at: new Date(at).toISOString() } });
  await call('bot', { enabled: true });
  const { settings } = await call('loyalty');
  await call('loyalty', { ...settings, enabled: true, name: 'leaves', give: true,
    watch: 11, active: 4, follow: 35, sub: 100 });
  const tick = at + 60_000;

  // Earn on separate accounts before sign-in. The YouTube profile starts
  // with no local points row but can see and use the whole verified balance.
  await event('twitch', 'channel.subscribe', { kind: 'subscriber', actor: linked.twitch });
  await event('kick', 'kick.channel.subscription.new', { kind: 'subscriber', actor: linked.kick });
  await event('kick', 'kick.channel.followed', { kind: 'follow', actor: unrelated });
  sends.length = 0;
  for (const [platform, viewer] of Object.entries(linked)) {
    const id = platform === 'twitch' ? viewer.id : viewer.id.split(':')[1];
    await seedOwner(mf, platform + ':' + id, 'verified-maple');
  }
  await points('youtube', 200, 1);
  await chat('twitch', '!points', null);
  await chat('kick', '!points', null);
  await points('kick', 35, 2, unrelated);
  at += 5_001;
  await points('kick', 200, 1);
  at += 5_001;
  await points('twitch', 200, 1);
  console.log('All three chats show one balance and cooldown. Unlinked matching IDs and names stay separate.');

  // One payment for the viewer, even when active in all three live chats.
  for (const platform of Object.keys(linked)) await chat(platform, 'hello', null);
  at = tick;
  await call('tick');
  await call('tick');
  await points('youtube', 215, 1);
  await points('kick', 50, 2, unrelated);
  console.log('Watch and active bonuses paid once per viewer, including a repeated alarm.');

  // Charges use the pooled balance. Each refund restores it without becoming
  // a new earning. The entry and request still belong to the originating chat.
  async function checkTotals(balance) {
    const { viewers } = await call('loyalty/viewers');
    assert.deepEqual(viewers.map(v => [v.balance, v.earned]), [[balance, 215], [50, 50]]);
  }
  const { announcements, audienceRevision } = await call('giveaways');
  assert.deepEqual(announcements, ['kick', 'twitch', 'youtube']);
  const { current } = await call('giveaways', {
    prize: 'A ticket', keyword: 'enter', cost: 150, announcements, audienceRevision,
  });
  sends.length = 0;
  await chat('youtube', '!enter', null);
  await chat('twitch', '!enter', null);
  await chat('kick', '!enter', null);
  assert.deepEqual((await call('giveaways')).entries.map(e => e.userId), [linked.youtube.id]);
  await checkTotals(65);
  await call('giveaways/' + current.id + '/cancel', {});
  sends.length = 0;
  await checkTotals(215);

  const media = (await call('viewer-media')).settings;
  await call('viewer-media', { ...media, videos: { ...media.videos, enabled: true, points: 150, perViewer: 1 } });
  await chat('kick', '!vr https://youtu.be/aaaaaaaaaaa', /Added A video/);
  await chat('twitch', '!vr https://youtu.be/bbbbbbbbbbb', /already have 1 video waiting/);
  await chat('youtube', '!wrongvideo', /no video waiting/);
  await checkTotals(65);
  await chat('kick', '!wrongvideo', /Took out A video/);
  await checkTotals(215);
  console.log('Giveaway and paid media limits, attribution and refunds passed.');

  // A self-gift to another profile is ignored. On Kick, a same-name native
  // recipient takes precedence over the linked Twitch identity.
  await chat('youtube', '!give @maplek 10', null);
  await chat('kick', '!give @maple 160', 'MapleK gave 160 leaves to Maple.');
  at += 5_001;
  await points('twitch', 55, 2);
  await points('kick', 210, 1, unrelated);
  await chat('kick', '!roulette 10 red', /MapleK bet on red and (won|lost) \d+ leaves/);
  await chat('youtube', '!roulette 10 red', null);
  await chat('twitch', '!roulette 10 red', null);
  await chat('kick', '!roulette 10 red', /Maple bet on red and (won|lost) \d+ leaves/, unrelated);
  await chat('kick', '!duel @maple 10', /MapleK challenges maple/);
  await chat('twitch', '!accept', null);
  await chat('kick', '!accept', /wins the duel/, unrelated);
  await chat('kick', '!accept', null, unrelated);
  console.log('Cross-profile spending, gift protection and shared game cooldowns passed.');
} finally {
  await mf.dispose();
}
