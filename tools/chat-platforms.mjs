// Public chat stats and asset lookup on the real worker. The channel, account
// directory and every provider response are isolated to this process.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const ids = { kick: '123', twitch: '123', youtube: 'UC' + 'A'.repeat(22) };
const requests = [];
const unexpected = [];
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'chat-test', compatibilityDate: '2026-11-01',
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
      MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32),
      TWITCH_CLIENT_ID: 'fixture', TWITCH_CLIENT_SECRET: 'fixture',
      TWITCH_API_URL: 'https://twitch.invalid', TWITCH_AUTH_URL: 'https://twitch.invalid',
      KICK_CLIENT_ID: 'fixture', KICK_CLIENT_SECRET: 'fixture', KICK_API_URL: 'https://kick.invalid',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', YOUTUBE_API_URL: 'https://youtube.invalid',
    },
    async outboundService(req) {
      const { hostname, pathname } = new URL(req.url);
      const route = hostname + pathname;
      requests.push(route);
      switch (route) {
        case 'kick.invalid/events/subscriptions':
        case 'kick.invalid/channels':
        case 'twitch.invalid/chat/badges/global':
        case 'twitch.invalid/chat/badges':
        case 'twitch.invalid/streams': return Reply.json({ data: [] });
        case 'twitch.invalid/token': return Reply.json({ access_token: 'bot', expires_in: 3600 });
        case 'youtube.invalid/liveBroadcasts':
        case 'youtube.invalid/videos': return Reply.json({ items: [] });
        case 'api.betterttv.net/3/cached/emotes/global':
        case 'api.betterttv.net/3/cached/frankerfacez/emotes/global':
        case 'api.betterttv.net/3/cached/frankerfacez/users/twitch/123':
        case 'api.betterttv.net/3/cached/users/twitch/123':
          return Reply.json([]);
        case '7tv.io/v3/emote-sets/global': return Reply.json({ emotes: [{ id: 'global', name: 'Wave' }] });
        case '7tv.io/v3/users/kick/123':
        case '7tv.io/v3/users/twitch/123':
          return Reply.json({ emote_set: { emotes: [{ id: pathname.split('/')[3], name: 'Wave' }] } });
        case 'api.betterttv.net/3/cached/users/youtube/' + ids.youtube:
          return Reply.json({ sharedEmotes: [{ id: 'youtube', code: 'Wave' }] });
        default:
          unexpected.push(route);
          return Reply.json({}, { status: 404 });
      }
    },
  }],
}));

try {
  const ns = await mf.getDurableObjectNamespace('CHANNEL');
  const dir = await mf.getDurableObjectNamespace('DIRECTORY');
  const directory = dir.get(dir.idFromName('directory'));
  let channel;
  let seq = 0;
  async function read(r) {
    const body = await r.text();
    assert.ok(r.ok, r.status + ': ' + body.slice(0, 150));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  async function call(path, data) {
    return read(await ns.get(ns.idFromName(channel)).fetch('https://channel.invalid/' + path, {
      headers: { 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel, 'Content-Type': 'application/json' },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    }));
  }
  const get = async path => read(await mf.dispatchFetch('http://localhost/v1/' + path));
  const link = async platform => {
    const login = platform + '-creator';
    const account = { platform, id: ids[platform], login, name: platform, avatar: 'https://example.test/' + login };
    if (channel === platform + ':' + ids[platform]) {
      await read(await directory.fetch('https://directory.invalid/handle/put', {
        method: 'POST', body: JSON.stringify({ ...account, channel }),
      }));
    }
    await call('adopt-link', { account, tokens: { access: 'fixture', exp: Date.now() + 3600000 } });
  };
  const rawTypes = { kick: 'kick.chat.message.sent', twitch: 'channel.chat.message', youtube: 'youtube.textMessageEvent' };
  const chat = (platform, message, raw = {}, emotes = []) => call('ingest', {
    channel, platform, rawType: rawTypes[platform], kind: 'chat', id: platform + ':' + ++seq,
    createdAt: new Date().toISOString(), message, raw,
    actor: { id: platform === 'twitch' ? '997' : platform + ':997', login: 'viewer', displayName: 'Viewer' },
    chat: { messageId: String(seq), roles: [], emotes },
  });

  channel = 'youtube:' + ids.youtube;
  await seedOwner(mf, channel);
  await link('youtube');
  await chat('youtube', 'wow:yt::yt:! Wave #hello');
  const yt = await get('public/youtube-creator/chatstats');
  assert.equal(yt.channel.name, 'youtube');
  assert.deepEqual(yt.channel.platforms.map(p => p.platform), ['youtube']);
  assert.equal(yt.total, 1);
  assert.equal(yt.emotes.youtube[0].uses, 2);
  assert.equal(yt.emotes.bttv[0].id, 'youtube');

  // The multistream creator has their own YouTube account.
  ids.youtube = 'UC' + 'B'.repeat(22);
  channel = 'kick:' + ids.kick;
  await seedOwner(mf, channel);
  await link('kick');
  await chat('kick', 'Fish Fish Wave', { content: '[emote:1:Fish] [emote:1:Fish] Wave' },
    [{ text: 'Fish', url: 'https://files.kick.com/emotes/1/fullsize' }]);
  const kick = await get('public/kick-creator/chatstats');
  assert.equal(kick.total, 1);
  assert.equal(kick.emotes.kick[0].uses, 2);
  assert.equal(kick.emotes['7tv'][0].id, 'kick');
  const top = await get('chatstats/top');
  assert.deepEqual(top.map(t => t.login), ['kick-creator', 'youtube-creator']);
  for (const t of top) assert.equal(t.avatar, 'https://example.test/' + t.login);
  assert.ok(!requests.some(r => r.includes('twitch')), 'No Twitch dependency for these public pages');

  await link('youtube');
  await link('twitch');
  await chat('youtube', 'Wave :yt: #hello');
  await chat('twitch', 'Kappa Wave #hello', { message: { fragments: [
    { type: 'emote', text: 'Kappa', emote: { id: '25' } },
    { type: 'text', text: ' Wave #hello' },
  ] } });
  const all = await get('public/kick-creator/chatstats');
  assert.equal(all.total, 3);
  assert.deepEqual(all.sources, ['kick', 'twitch', 'youtube'].map(platform => ({ platform, messages: 1 })));
  assert.deepEqual(all.chatters.map(t => t.platform).sort(), ['kick', 'twitch', 'youtube']);
  assert.ok(all.chatters.every(t => t.name === 'Viewer' && t.messages === 1 && !('user_id' in t)));
  assert.equal(all.emotes.twitch[0].id, '25');
  assert.deepEqual(all.emotes['7tv'].map(t => t.id).sort(), ['kick', 'twitch']);
  assert.equal(all.emotes.bttv[0].id, 'youtube');
  assert.equal(all.hashtags[0].uses, 2);
  for (const [platform, id] of Object.entries(ids)) {
    const assets = await get('chat-assets/' + platform + ':' + id);
    assert.equal(assets.emotes.Wave.id, platform, 'Cache is scoped to provider and account');
    assert.equal(!!assets.emotes[':yt:'], platform === 'youtube');
  }
  const settings = (await call('loyalty')).settings;
  await call('loyalty', { ...settings, enabled: true, sub: 100 });
  const events = { twitch: 'channel.subscribe', kick: 'kick.channel.subscription.new', youtube: 'youtube.newSponsorEvent' };
  const long = 'some.viewer-with-a-long-handle';
  for (const [platform, rawType] of Object.entries(events)) {
    await call('ingest', {
      channel, platform, rawType, kind: 'subscriber', id: platform + ':' + ++seq,
      actor: { id: platform === 'twitch' ? '997' : platform + ':997', displayName: 'Viewer',
        login: platform === 'kick' ? long : 'viewer' }, createdAt: new Date().toISOString(),
    });
  }
  const board = await get('public/kick-creator?viewer=@Viewer');
  assert.ok(!('profile' in board));
  const rewards = await get('public/kick-creator?profile=1');
  assert.equal(rewards.profile.login, 'kick-creator');
  assert.equal(rewards.profile.points, true);
  for (const rows of [board.top, board.viewers]) {
    assert.deepEqual(rows.map(v => v.platform).sort(), ['kick', 'twitch', 'youtube']);
    assert.ok(rows.every(v => v.balance === 100 && v.rank === 1 && !('user_id' in v)));
  }
  assert.equal((await get('public/kick-creator?viewer=' + long)).viewer.platform, 'kick');
  assert.deepEqual((await get('public/kick-creator?viewer=unknown')).viewers, []);
  assert.deepEqual(unexpected, []);
  console.log('Kick, YouTube and Twitch chat stats, profiles, same-name viewers and per-platform emotes passed.');
} finally {
  await mf.dispose();
}
