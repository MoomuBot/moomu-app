// Real ChannelDo and provider-specific command, cooldown and moderation paths.
// Every provider is intercepted in-process. No live accounts are involved.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const start = Date.now() + 24 * 60 * 60_000;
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
    fetch(req) {
      at = Number(req.headers.get('Fixture-Time')) || at;
      return new URL(req.url).pathname === '/tick' ? super.alarm() : super.fetch(req);
    }
  }
`;

const ids = { twitch: '123', kick: '321', youtube: 'UC' + 'A'.repeat(22) };
const room = 'stream-chat';
const sends = [];
const changes = [];
const moderation = [];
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
      return Reply.json({ data: [] });
    case 'sample.invalid/list': return new Reply('One\nTwo');
    case 'youtube.invalid/channels': {
      const { searchParams } = new URL(req.url);
      assert.equal(searchParams.get('forHandle'), 'maple');
      return Reply.json({ items: [{ id: 'UCMaple', snippet: { title: 'Maple YT', publishedAt: '2013-01-01T12:00:00Z' } }] });
    }
    case 'kick.invalid/channels': {
      if (req.method === 'PATCH') {
        changes.push(await req.json());
        return Reply.json({});
      }
      const query = new URL(req.url).searchParams.get('slug');
      if (query) assert.equal(query, 'maple');
      return Reply.json({ data: [{
        broadcaster_user_id: query ? 12345 : Number(ids.kick), slug: query || 'creator',
        stream_title: 'Kick stream', category: { name: 'Overwatch' },
      }] });
    }
    case 'kick.invalid/moderation/bans':
      moderation.push(['kick', req.method, await req.json()]);
      return Reply.json({});
    case 'youtube.invalid/liveChat/bans':
      moderation.push(['youtube', req.method, req.method === 'DELETE'
        ? new URL(req.url).searchParams.get('id') : (await req.json()).snippet]);
      return Reply.json({id: 'ban-yt'});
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
    name: 'command-test', compatibilityDate: '2026-11-01',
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
  const channel = 'kick:' + ids.kick;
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
  const chat = (platform, message, { owner = false, mod = false, sent = at } = {}) => {
    const id = owner ? ids[platform] : '997';
    return event(platform, raw[platform], {
      kind: 'chat', message, createdAt: new Date(sent).toISOString(),
      chat: { messageId: String(seq + 1), roles: owner ? ['broadcaster'] : mod ? ['moderator'] : [] },
      actor: { id: platform === 'twitch' ? id : platform + ':' + id, login: 'viewer', displayName: 'Viewer' },
    });
  };
  const tick = ms => { at += ms; return call('tick'); };
  const link = platform => call('adopt-link', {
    tokens: { access: 'fixture', scope: 'channel:write moderation:ban', exp: at + 3_600_000 },
    account: { platform, id: ids[platform], login: platform + '-owner', name: platform + ' Creator' },
  });
  await link('kick');
  await call('bot', { enabled: true, commands: [{ name: 'hello', reply: '${channel} says hi', cooldown: 90 }] });
  assert.deepEqual((await call('bot')).activeChats, ['kick']);
  const kickPage = await call('public/commands');
  assert.equal(kickPage.login, 'kick-owner');
  assert.ok(kickPage.commands.some(c => c.name === 'so'));
  assert.ok(!kickPage.commands.some(c => c.name === 'clip'));
  await chat('kick', '!title');
  assert.deepEqual(sends.pop(), ['kick', 'Kick stream']);

  // The account was created on Kick. A thank-you should never require (or
  // fall through to) a Twitch broadcaster, including after a second link.
  const announcements = await call('chat-alerts');
  const alerts = announcements.settings.alerts;
  for (const id of ['kick_follow','kicks','superchat']) alerts[id].enabled = true;
  await call('chat-alerts', announcements.settings);
  const supporter = platform => ({id: platform + ':345', login: 'maple', displayName: 'Maple'});
  await event('kick', 'kick.channel.followed', {kind: 'follow', actor: supporter('kick')});
  assert.deepEqual(sends.pop(), ['kick', 'Maple just followed the stream!']);
  await event('kick', 'kick.kicks.gifted', {kind: 'cheer', currency: 'kicks', amount: 120, actor: supporter('kick')});
  assert.deepEqual(sends.pop(), ['kick', 'Thanks for the 120 Kicks, Maple!']);

  // These filters have to work before Twitch is ever linked.
  const base = (await call('moderation')).settings;
  const rule = action => call('moderation', { ...base, preset: 'custom', words: ['rude'],
    tuning: { words: { action } }, notice: false });
  const latest = async () => (await call('moderation/log')).entries[0];
  await rule({ kind: 'timeout', seconds: 30 });
  await chat('kick', 'rude');
  const first = await latest();
  assert.equal(first.platform, 'kick');
  assert.equal(first.seconds, 60, 'Kick rounds up to whole minutes');
  assert.ok(first.canUndo);
  assert.equal(first.target, undefined);
  await call('moderation/log/' + first.id + '/undo', {});
  assert.deepEqual(moderation.pop(), ['kick', 'DELETE', { broadcaster_user_id: 321, user_id: 997 }]);
  assert.equal(moderation.pop()[2].duration, 1);
  await call('moderation/log/' + first.id + '/undo', {}, 409);

  await link('youtube');
  await event('kick', 'kick.stream.online');
  at += 120_000;
  await call('youtube-read', {});
  await event('youtube', 'youtube.superChatEvent', {kind: 'tip', currency: 'CAD', amount: 4.99, actor: supporter('youtube')});
  assert.deepEqual(sends.pop(), ['youtube', 'Thanks for the 4.99 CAD Super Chat, Maple!']);
  await event('youtube', 'youtube.superStickerEvent', {kind: 'tip', currency: 'USD', amount: 1.99, actor: supporter('youtube')});
  assert.deepEqual(sends, []);
  await chat('youtube', 'rude');
  const timeout = await latest();
  assert.equal(timeout.platform, 'youtube');
  assert.equal(timeout.canUndo, false);
  await call('moderation/log/' + timeout.id + '/undo', {}, 409);
  assert.equal(moderation.pop()[2].type, 'temporary');
  await rule({ kind: 'ban' });
  await chat('kick', '!permit viewer', { mod: true });
  await chat('kick', 'rude');
  assert.equal(moderation.length, 0, 'Kick permit applies to Kick only');
  await chat('youtube', 'rude');
  const ban = await latest();
  assert.equal(ban.canUndo, true);
  assert.equal(moderation.pop()[2].type, 'permanent');
  await call('moderation/log/' + ban.id + '/undo', {});
  assert.deepEqual(moderation.pop(), ['youtube', 'DELETE', 'ban-yt']);
  await call('moderation', base);

  await link('twitch');
  await event('twitch', 'stream.online', { raw: {
    broadcaster_user_login: 'secondary', broadcaster_user_name: 'Secondary',
    started_at: new Date(at).toISOString(),
  } });
  const page = await call('public/commands');
  assert.equal(page.login, 'kick-owner');
  assert.equal(page.channel, 'kick Creator');
  assert.deepEqual(page.commands.find(c => c.name === 'clip')?.platforms, ['twitch']);
  assert.deepEqual(page.commands.find(c => c.name === 'permit')?.platforms, ['kick', 'twitch']);
  assert.deepEqual(page.commands.find(c => c.name === 'so')?.platforms, ['kick', 'twitch', 'youtube']);

  sends.length = 0;
  for (const platform of ['youtube', 'kick']) {
    await chat(platform, '!clip', { mod: true });
    await chat(platform, '!followage');
    await chat(platform, '!nuke spam 3m ban', { mod: true });
    assert.deepEqual(sends, [], 'unsupported actions must be silent');
    await chat(platform, '!hello');
    await chat(platform, '!hello');
    assert.deepEqual(sends.splice(0), [[platform, platform + ' Creator says hi']]);
    await chat(platform, '!so @maple', { mod: true });
    const [dest, text] = sends.pop();
    assert.equal(dest, platform);
    assert.ok(text.includes(platform === 'youtube' ? 'youtube.com/channel/UCMaple' : 'kick.com/maple'));
    assert.doesNotMatch(text, /twitch/i);
  }
  await chat('youtube', '!accountsince @maple');
  assert.match(sends.pop()[1], /YouTube channel.*2013/);
  await chat('kick', '!settitle Just here', { mod: true });
  assert.deepEqual(changes, [{ stream_title: 'Just here' }]);
  assert.deepEqual(sends.pop(), ['kick', 'Title changed to: Just here']);
  const preview = (platform, message) => call('bot/try', { platform, message, level: 'moderator' });
  assert.match((await preview('kick', '!uptime')).reply, /2 minutes/);
  assert.doesNotMatch((await preview('youtube', '!uptime')).reply, /2 minutes/);
  assert.equal((await preview('youtube', '!title')).reply, 'Live');
  assert.equal((await preview('kick', '!clip')).skip, 'off');
  await event('kick', 'kick.livestream.metadata.updated', {
    raw: { metadata: { title: 'Just here', category: { name: 'Chess' } } },
  });
  const history = await preview('kick', '!gamesplayed');
  assert.match(history.reply, /Chess/);
  assert.doesNotMatch((await preview('youtube', '!gamesplayed')).reply, /Chess/);

  for (const p of ['kick', 'youtube']) await chat(p, '!filesay https://sample.invalid/list', { owner: true });
  sends.length = 0;
  await tick(2100);
  assert.deepEqual(sends.splice(0), [['kick', 'One'], ['youtube', 'One']]);
  await chat('kick', '!filesaystop', { owner: true });
  assert.deepEqual(sends.pop(), ['kick', 'Stopped !filesay.']);
  await tick(2100);
  assert.deepEqual(sends, [['youtube', 'Two']]);
  console.log('Command routing, account identity, cooldowns, delayed messages and moderation passed.');
} finally {
  await mf.dispose();
}
