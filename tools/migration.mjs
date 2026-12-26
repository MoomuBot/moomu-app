// Real file reader and ChannelDo. No credentials, external network, or live accounts.
import assert from 'node:assert/strict';
import { seedOwner } from './fixture-owner.mjs';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';
import { readExports, commandTemplate } from '../site/src/app/dash/settings/importFiles.ts';

const file = text => ({ name: 'export.csv', text });
const json = commands => ({ name: 'commands.json', text: JSON.stringify({ commands }) });
const sample = readExports([
  file('\uFEFF' + commandTemplate),
  file('name;message;user_level;aliases;disabled\n!HELLO;dupe;everyone;;no\n!missing;bad;unknown;;false\n!off;"hello ""there""";mod;paused;yes'),
  json([
    { name: 'hello', message: 'a duplicate' },
    { name: 'wave', response: 'hey $(user)', aliases: ['!hey'], enabled: false, level: 'vip', userCooldown: 12, cooldown: 5, token: 'untouched' },
    { name: 'bad', reply: '$(urlfetch x)' },
    { name: 'omit', reply: 'not selected' },
    { name: 'hi', message: 'would overwrite alias' },
    { name: 'commands', reply: 'would shadow a built-in' },
    { name: 'skip', reply: 'would shadow an alias', aliases: ['!uptime'] },
    { name: 'blocked', reply: 'no', role: 'friends' },
  ]),
  file('login\tuserId\tpoints\thours\nあや\t112\t25\t1.5\nあや\t112\t50\t0'),
  file('Donor,Amount,Date\nPat,$5,2020-01-01T00:00:00Z'),
]);
assert.equal(sample.skipped.length, 2);
assert.equal(sample.data.commands[0].reply, 'Welcome, $(user)!');
assert.equal(sample.data.commands[2].reply, 'hello "there"');
assert.equal(sample.data.commands[2].enabled, false);
assert.equal(sample.data.commands[2].level, 'moderator');
assert.equal(sample.data.watchtime[0].n, 90);
assert.ok(!JSON.stringify(sample.data).includes('untouched'));
assert.throws(() => readExports([file('name,reply\nhi,"bad')]), /quote/);
assert.throws(() => readExports([json(Array(5001).fill({}))]), /5,000/);
assert.throws(() => readExports([file('name,reply,reply\ntwo,one,three')]), /duplicate/);
assert.equal(readExports([file('name,reply,level\nbad,extra,column,here')]).skipped.length, 1);
assert.equal(readExports([json([{name:'mod',message:'restricted',role_ids:['private']}])]).skipped.length, 1);
assert.equal(readExports([file('name,reply,is_active\nquiet,off,0')]).data.commands[0].enabled, false);
assert.equal(readExports([file('name,message,amount,date\npat,tip,,2020-01-01')]).skipped.length, 1);
assert.equal(readExports([{name:'commands.json', text:'[{"name":"hi","reply":"a"}]'}]).data.commands.length, 1);
console.log('Command files, permissions, quotes, field filtering, malformed and oversized exports passed.');
if (process.argv.includes('--parser')) process.exit(0);

const outbound = [];
let seReply = 'Hi ${sender}';
const block = Promise.withResolvers();
const resume = Promise.withResolvers();
let pause = false;
const legacyChannel = 'twitch:776';
// Run before the production constructor. This channel has the old tables
// and balances, no source receipts and a chat snapshot without Twitch IDs.
function seedLegacy(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS points (
    user_id TEXT PRIMARY KEY, login TEXT NOT NULL, name TEXT NOT NULL,
    balance INTEGER NOT NULL DEFAULT 0, earned INTEGER NOT NULL DEFAULT 0,
    followed INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`);
  db.exec("INSERT OR IGNORE INTO points VALUES ('112','viewer','Viewer',20,90,0,3000)");
  db.exec(`CREATE TABLE IF NOT EXISTS points_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
    delta INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)`);
  db.exec(`INSERT OR IGNORE INTO points_ledger VALUES
    (1,'112',50,'Imported from Streamlabs',1000),
    (2,'112',40,'Imported from Streamlabs',2000),
    (3,'112',-70,'Redeemed old reward',3000)`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_se (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL)`);
  db.exec('INSERT OR IGNORE INTO chat_se VALUES (1,1000,?)', JSON.stringify({
    total:300, unique:1, chatters:[['viewer',300]], emotes:[], commands:[], hashtags:[],
  }));
  db.exec(`CREATE TABLE IF NOT EXISTS chat_users (
    user_id TEXT PRIMARY KEY, login TEXT NOT NULL, name TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0)`);
  db.exec(`INSERT OR IGNORE INTO chat_users VALUES
    ('112','viewer','Viewer',1), ('kick:112','viewer','Viewer',7)`);
  // The Twitch match is deliberately below the native top 100 until
  // its snapshot is included. The same-name Kick viewer stays separate.
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT OR IGNORE INTO chat_users SELECT CAST(2000+i AS TEXT),'user'||i,'User'||i,2 FROM n`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_meta (
    id INTEGER PRIMARY KEY, since INTEGER NOT NULL, total INTEGER NOT NULL DEFAULT 0,
    live_messages INTEGER NOT NULL DEFAULT 0, live_ms INTEGER NOT NULL DEFAULT 0, live_started INTEGER)`);
  db.exec('INSERT OR IGNORE INTO chat_meta (id,since,total) VALUES (1,1000,208)');
}
// Only the isolated fixture sees these hooks. Public values can be pooled,
// so also check the contributions left on the actual platform rows.
const inspect = `
  import { ChannelDo as Channel } from './index.js';
  export { AccountDo, DirectoryDo, default } from './index.js';
  ${seedLegacy}
  export class ChannelDo extends Channel {
    constructor(state, env) {
      if (state.id.toString() === env.CHANNEL.idFromName('${legacyChannel}').toString()) {
        seedLegacy(state.storage.sql);
      }
      super(state, env);
      this.db = state.storage.sql;
    }
    fetch(req) {
      switch (new URL(req.url).pathname) {
        case '/fixture/native':
          return Response.json(this.db.exec(
            "SELECT user_id, balance, earned FROM points ORDER BY user_id"
          ).toArray());
        case '/fixture/old-note':
          this.db.exec("UPDATE points_ledger SET reason='Imported from OldBot' WHERE user_id='112' AND delta=25");
          return Response.json(this.db.exec(
            "SELECT COUNT(*) AS n FROM points_ledger WHERE reason='Imported from OldBot'"
          ).one().n);
        default: return super.fetch(req);
      }
    }
  }
`;
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'migration-test', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/migration-fixture.js'), contents: inspect },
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
      MOOMU_SE_URL: 'https://se.invalid',
      TWITCH_CLIENT_ID: 'fixture', TWITCH_CLIENT_SECRET: 'fixture',
      TWITCH_API_URL: 'https://twitch.invalid', TWITCH_AUTH_URL: 'https://twitch.invalid',
      KICK_CLIENT_ID: 'fixture', KICK_CLIENT_SECRET: 'fixture', KICK_API_URL: 'https://kick.invalid',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', YOUTUBE_API_URL: 'https://youtube.invalid',
    },
    async outboundService(req) {
      outbound.push(req.url);
      const { hostname, pathname } = new URL(req.url);
      switch (hostname + pathname) {
        case 'se.invalid/channels/me': return Reply.json({_id:'se123',username:'maple'});
        case 'se.invalid/points/se123/top':
          return Reply.json({users:[{username:'Viewer', points:40}]});
        case 'se.invalid/chatstats/maple/stats':
          // Top chatters are only a subset of all messages.
          return Reply.json({totalMessages:17, uniqueChatters:3, chatters:[{name:'Viewer', amount:13}]});
        case 'se.invalid/bot/se123/counters': return Reply.json([
          {id:'Big wins', count:47, enabled:false},
          {id:'commands', count:1},
        ]);
        case 'se.invalid/bot/commands/se123':
          if (pause) { block.resolve(); await resume.promise; }
          return Reply.json([
            {command:'fromse', reply:seReply, enabled:false, accessLevel:500, cooldown:{global:15,user:45}},
            {command:'wouldshadow', aliases:['!UPTIME'], reply:'bad alias'},
            {command:'hello', reply:'must not replace the uploaded command'},
          ]);
        case 'se.invalid/bot/timers/se123': return Reply.json([
          {name:'Discord', messages:['Visit Discord'], onlineInterval:20, chatLines:4, enabled:false},
          {name:'Duplicate', messages:['Visit Discord'], onlineInterval:20, chatLines:4, enabled:true},
        ]);
        case 'youtube.invalid/liveBroadcasts': return Reply.json({ items: [] });
        case 'kick.invalid/events/subscriptions': {
          if (req.method === 'GET') return Reply.json({ data: [] });
          const {events} = await req.json();
          return Reply.json({data:events.map(e => ({...e,subscription_id:e.name}))});
        }
        case 'api.nightbot.tv/1/channels/t/maple': return Reply.json({channel:{_id:'123'}});
        case 'api.nightbot.tv/1/commands': return Reply.json({
          commands: [{name:'!welcome', message:'Hi $(user)', userLevel:'moderator', coolDown:8}],
        });
        case 'fossabot.com/api/v2/cached/channels/by-slug/maple': return Reply.json({channel:{id:'456'}});
        case 'fossabot.com/api/v2/cached/channels/456/commands': return Reply.json({
          roles: [{id:'a',name:'VIP'}],
          commands: [{name:'!bye', response:'Bye $(user)', type:'custom', aliases:['goodbye'], role_ids:['a']}],
        });
        case 'twitch.invalid/token': return Reply.json({access_token:'fixture', expires_in:3600});
        case 'twitch.invalid/users': return Reply.json({data:[{id:'112',login:'viewer',display_name:'Viewer'}]});
      }
      return Reply.json({data:[]});
    },
  }],
}));
try {
  const ns = await mf.getDurableObjectNamespace('CHANNEL');
  let channel = 'kick:321';
  await seedOwner(mf, channel);
  async function call(path, data, status = 200) {
    const r = await ns.get(ns.idFromName(channel)).fetch('https://channel.invalid/' + path, {
      headers: { 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': channel, 'Content-Type': 'application/json' },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    assert.equal(r.status, status, path + ' ' + body.slice(0, 180));
    if (r.ok && r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  const migrate = (data, status) => call('import/other', data, status);
  await call('adopt-link', {
    tokens: { access: 'fixture', scope: 'channel:write', exp: Date.now() + 3_600_000 },
    account: { platform: 'kick', id: '321', login: 'owner', name: 'Creator' },
  }, 204);
  const original = (await call('bot')).settings;
  const nightbot = await migrate({ source: 'preview', preview: 'nightbot', login: 'maple' });
  assert.equal(nightbot.prepared[0].level, 'moderator');
  assert.equal(nightbot.prepared[0].cooldown, 8);
  const fossabot = await migrate({ source: 'preview', preview: 'fossabot', login: 'maple' });
  assert.equal(fossabot.prepared[0].level, 'vip');
  assert.deepEqual(fossabot.prepared[0].aliases, ['goodbye']);
  const payload = { ...sample.data, viewerPlatform: 'kick' };
  await migrate({ ...payload, source: 'file', viewerPlatform: 'youtube' }, 400);
  await migrate({ ...payload, source: 'file', points: [{ login: 'sameName', n: 10 }] }, 400);
  await migrate({ source: 'file', commands: Array(5001).fill({ name: 'aaa', reply: 'hi' }) }, 400);
  const preview = await migrate({ ...payload, source: 'preview', preview: 'file' });
  assert.deepEqual((await call('bot')).settings, original);
  assert.equal(preview.commands, 4);
  assert.equal(preview.skipped.length, 6);
  assert.equal(preview.skipped.filter(s => s.why.includes('built in')).length, 2);
  assert.equal(preview.prepared[0].reply, 'Welcome, $' + '{user}!');
  const picked = preview.prepared.filter(c => c.name !== 'omit');
  const apply = { ...payload, source: 'apply', commands: picked };
  const result = await migrate(apply);
  for (const key of ['tips', 'points', 'watchtime']) assert.equal(result[key], 1, key);
  assert.equal(result.commands, 3);
  const after = (await call('bot')).settings;
  assert.equal(after.enabled, original.enabled);
  assert.deepEqual(after.commands.slice(original.commands.length), picked);
  assert.equal(picked[2].enabled, false);
  assert.equal(picked[2].userCooldown, 12);
  assert.equal(picked[2].level, 'vip');
  assert.deepEqual(picked[2].aliases, ['hey']);
  const repeated = await migrate(apply);
  for (const key of ['commands', 'tips', 'points', 'watchtime']) assert.equal(repeated[key], 0, key);
  const race = await migrate({ source: 'apply', commands: [{ name:'HELLO', reply:'overwrite' }, {name:'hello2', reply:'shadow', aliases:['!uptime']}] });
  assert.equal(race.commands, 0);
  assert.deepEqual((await call('bot')).settings, after);
  await call('adopt-link', {
    tokens: { access: 'fixture', scope: '', exp: Date.now() + 3_600_000 },
    account: { platform: 'youtube', id: 'UC' + 'a'.repeat(22), login: 'creator', name: 'Creator' },
  }, 204);
  const youtube = { source: 'apply', viewerPlatform: 'youtube', points: [{ login:'あや', userId:'UC' + 'b'.repeat(22), n:15 }] };
  assert.equal((await migrate(youtube)).points, 1);
  assert.equal((await migrate(youtube)).points, 0);
  await migrate({ ...youtube, points:[{login:'あや',userId:'kick:112',n:60}] }, 400);
  assert.ok(!outbound.some(url => url.includes('twitch.invalid/users')), 'Kick and YouTube names must never be resolved as Twitch logins.');
  await call('adopt-link', {
    tokens: { access: 'fixture', scope: '', exp: Date.now() + 3_600_000 },
    account: { platform: 'twitch', id: '999', login: 'creator', name: 'Creator' },
  }, 204);
  // Older file clients do not specify a platform. The same raw ID exists
  // on Kick, where the viewer already has more points than this import.
  const legacy = { source:'file', points:[{ login:'viewer', n:25 }] };
  assert.equal((await migrate(legacy)).points, 1);
  assert.equal((await migrate(legacy)).points, 0);
  assert.equal(outbound.filter(url => url.includes('nightbot.tv/1/commands')).length, 1);
  assert.equal(outbound.filter(url => url.includes('/456/commands')).length, 1);
  console.log('Migration preview, selection, viewer identity, permissions, revalidation and duplicate protection passed.');
  const sePath = 'import/streamelements';
  const options = {token:'example-token',commands:true,timers:true,counters:true};
  const before = (await call('bot')).settings;
  const proposal = await call(sePath + '/preview', {...options,history:true,loyalty:true,store:true,points:true,watchtime:true,chatstats:true});
  assert.equal(proposal.proposal.source,'maple');
  assert.match(proposal.review,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(proposal).includes('example-token'));
  assert.deepEqual((await call('bot')).settings,before);
  assert.ok(outbound.filter(url => url.includes('se.invalid')).every(url => url.includes('/channels/me') || url.includes('/bot/')));
  const {commands,timers,counters} = proposal.proposal;
  assert.deepEqual([commands.length,timers.length,counters.length],[1,1,1]);
  assert.equal(commands[0].reply,'Hi ${user}');
  assert.equal(commands[0].level,'moderator');
  assert.equal(commands[0].userCooldown,45);
  assert.equal(timers[0].lines,4);
  assert.equal(timers[0].interval,20);
  assert.equal(counters[0].value,47);
  assert.ok([commands[0],counters[0],timers[0]].every(i => i.enabled === false));
  assert.equal(proposal.skipped.length,4);
  assert.equal(proposal.skipped.filter(i => i.why.includes('built in')).length,2);
  // Changing picks or changing StreamElements data invalidates a review.
  await call(sePath,{...options,review:proposal.review},400);
  const {review} = await call(sePath + '/preview',options);
  seReply = 'Changed meanwhile';
  await call(sePath,{...options,review},400);
  assert.deepEqual((await call('bot')).settings,before);
  seReply = 'Hi ${sender}';
  // A dashboard edit during a remote read must survive the write.
  pause = true;
  const pending = call(sePath,{...options,review});
  let timeout;
  try {
    const deadline = new Promise((_,reject) => {
      timeout = setTimeout(() => reject(new Error('Timed out waiting for concurrent StreamElements edit')), 5000);
    });
    await Promise.race([block.promise, pending, deadline]);
    const edit = migrate({source:'file',commands:[{name:'newlyadded',reply:'concurrent change'}]});
    const concurrent = await Promise.race([edit, deadline]);
    assert.equal(concurrent.commands,1);
  } finally { clearTimeout(timeout); pause = false; resume.resolve(); }
  const confirmed = await pending;
  assert.deepEqual([confirmed.commands,confirmed.timers,confirmed.counters],[1,1,1]);
  const settings = (await call('bot')).settings;
  assert.deepEqual(settings.commands.slice(0,before.commands.length),before.commands);
  assert.equal(settings.commands.at(-2).name,'newlyadded');
  assert.deepEqual(settings.commands.at(-1),commands[0]);
  assert.deepEqual(settings.counters.at(-1),counters[0]);
  assert.deepEqual(settings.timers.at(-1),timers[0]);
  assert.equal(settings.enabled,before.enabled);
  const duplicates = await call(sePath + '/preview',options);
  assert.deepEqual([duplicates.commands,duplicates.timers,duplicates.counters],[0,0,0]);
  console.log('StreamElements read-only review, disabled items, duplicate timers, stale sources and concurrent edits passed.');

  const loyalty = (await call('loyalty')).settings;
  await call('loyalty', { ...loyalty, enabled: true });
  const adjust = delta => call('loyalty/viewers/112/adjust', { delta, reason:'Channel adjustment' });
  const twitchFile = (...amounts) => migrate({
    source: 'apply', label: 'Streamlabs', viewerPlatform: 'twitch',
    points: amounts.map(n => ({login:'viewer', n})),
  });
  async function nativeBalances(twitch, earned, kick, yt) {
    assert.deepEqual(await call('fixture/native'), [
      { user_id:'112', balance:twitch, earned },
      { user_id:'kick:112', balance:kick, earned:kick },
      { user_id:'youtube:' + youtube.points[0].userId, balance:yt, earned:yt },
    ]);
  }
  assert.equal(await call('fixture/old-note', {}), 1);
  assert.equal((await adjust(40)).balance, 65);
  // Only the highest amount for a given provider and native ID counts.
  // A replay cannot replenish funds already spent, even below the old amount.
  assert.equal((await twitchFile(5, 20, 20)).points, 1);
  await nativeBalances(85, 85, 50, 15);
  assert.equal((await adjust(-75)).balance, 10);
  assert.equal((await twitchFile(20)).points, 0);
  assert.equal((await twitchFile(12)).points, 0);
  await nativeBalances(10, 85, 50, 15);
  assert.equal((await twitchFile(35)).points, 1);
  assert.equal((await twitchFile(35)).points, 0);
  await nativeBalances(25, 100, 50, 15);

  // Same raw number as Twitch, same display name as YouTube. These are
  // three distinct native viewers until the two non-Twitch accounts link.
  const sameName = 'public?viewer=' + encodeURIComponent('あや');
  assert.deepEqual((await call(sameName)).viewers.map(v => v.platform).sort(), ['kick','youtube']);
  await seedOwner(mf, 'kick:112', 'verified-aya');
  await seedOwner(mf, 'youtube:' + youtube.points[0].userId, 'verified-aya');
  const kickFile = { source:'apply', label:'Streamlabs', viewerPlatform:'kick',
    points:[{login:'あや',userId:'112',n:20}] };
  const youtubeFile = { ...youtube, label:'Streamlabs', points:[{ ...youtube.points[0], n:20 }] };
  for (const update of [kickFile, youtubeFile]) {
    assert.equal((await migrate(update)).points, 1);
    assert.equal((await migrate(update)).points, 0);
  }
  await nativeBalances(25, 100, 70, 35);
  const pooled = await call(sameName);
  assert.deepEqual(pooled.viewers.map(v => [v.name, v.balance, v.rank]), [['あや',105,1]]);
  for (const platform of ['kick', 'youtube']) {
    const filtered = await call('loyalty/viewers?platform=' + platform);
    assert.deepEqual(filtered.viewers.map(v => [v.platform,v.balance]), [[platform,105]]);
  }
  console.log('Native balances, provider increments, duplicate rows, spending and verified links passed.');

  let message = 0;
  const chat = platform => call('ingest', {
    channel, platform, kind:'chat', id:platform + ':' + ++message,
    rawType: platform === 'twitch' ? 'channel.chat.message' : 'kick.chat.message.sent',
    createdAt:new Date().toISOString(), message:'Hello there',
    actor:{id:platform === 'twitch' ? '112' : 'kick:113', login:'viewer', displayName:'Viewer'},
    chat:{messageId:String(message), roles:[]},
  });
  await chat('twitch');
  await chat('kick');
  const beforeSync = await call('public/chatstats');
  assert.equal(beforeSync.total, 2);
  assert.deepEqual(beforeSync.chatters.map(c => c.platform).sort(), ['kick', 'twitch']);
  const snapshot = {token:'example-token', points:true, chatstats:true};
  const sync = async () => {
    const {review} = await call(sePath + '/preview', snapshot);
    return call(sePath, {...snapshot, review});
  };
  async function checkStats(nativeTwitch) {
    const stats = await call('public/chatstats');
    assert.ok(!('imported' in stats));
    assert.equal(stats.total, 17 + nativeTwitch + 1);
    assert.equal(stats.sources.length, 2);
    assert.deepEqual(Object.fromEntries(stats.sources.map(s => [s.platform, s.messages])),
      {twitch:17 + nativeTwitch, kick:1});
    assert.deepEqual(stats.chatters.map(c => [c.platform,c.login,c.messages]),
      [['twitch','viewer',13 + nativeTwitch],['kick','viewer',1]]);
  }
  assert.equal((await sync()).points, 1);
  await checkStats(1);
  await nativeBalances(65, 140, 70, 35);
  await chat('twitch');
  await checkStats(2);
  assert.equal((await adjust(-32)).balance, 33);
  assert.equal((await sync()).points, 0);
  await checkStats(2);
  await nativeBalances(33, 140, 70, 35);
  const board = await call('public?viewer=viewer');
  assert.deepEqual(board.viewers, [{name:'Viewer',platform:'twitch',balance:33,rank:2}]);
  assert.deepEqual(board.top.map(v => [v.rank,v.balance]), [[1,105],[2,33]]);
  const dashboard = await call('loyalty/viewers');
  assert.equal(dashboard.total, 2);
  assert.deepEqual(dashboard.viewers.map(v => v.balance), [105,33]);
  const {entries} = await call('loyalty/viewers/112/ledger');
  assert.deepEqual(entries.map(e => e.delta), [-32,40,15,-75,20,40,25]);
  assert.equal(entries.filter(e => e.reason === 'Channel adjustment').length, 3);
  assert.doesNotMatch(JSON.stringify(entries), /imported from|oldbot|streamelements|streamlabs/i);
  console.log('StreamElements balances, chat totals, sources, rankings and historical ledger labels passed.');

  channel = legacyChannel;
  await seedOwner(mf, channel);
  await call('adopt-link', {
    tokens: { access:'fixture', scope:'', exp:Date.now() + 3_600_000 },
    account: { platform:'twitch', id:'776', login:'legacy', name:'Legacy channel' },
  }, 204);
  await call('loyalty', { ...(await call('loyalty')).settings, enabled:true });
  async function checkLegacy(balance, earned, deltas) {
    assert.deepEqual(await call('fixture/native'), [{user_id:'112',balance,earned}]);
    const history = await call('loyalty/viewers/112/ledger');
    const personal = await call('viewer-points', {ids:['112'],wallet:'112',checked:Date.now(),manual:false});
    const page = await call('public?viewer=viewer');
    assert.deepEqual([personal.balance,personal.earned,personal.rank], [balance,earned,1]);
    assert.deepEqual(page.viewers, [{name:'Viewer',platform:'twitch',balance,rank:1}]);
    for (const response of [history,personal]) {
      assert.deepEqual(response.entries.map(entry => entry.delta), deltas);
      assert.ok(response.entries.filter(entry => entry.delta > 0).every(entry => entry.reason === 'Starting points'));
    }
    assert.doesNotMatch(JSON.stringify([history,personal,page]), /imported|streamlabs/i);
    assert.ok(!('entries' in page.viewers[0]));
  }
  await checkLegacy(20,90,[-70,40,50]);
  assert.equal((await twitchFile(90)).points, 0);
  await checkLegacy(20,90,[-70,40,50]);
  assert.equal((await twitchFile(100)).points, 1);
  assert.equal((await adjust(-25)).balance, 5);
  assert.equal((await twitchFile(100)).points, 0);
  await checkLegacy(5,100,[-25,10,-70,40,50]);
  const historical = await call('public/chatstats');
  assert.ok(!('imported' in historical));
  assert.equal(historical.total, 508);
  assert.deepEqual(Object.fromEntries(historical.sources.map(s => [s.platform,s.messages])), {twitch:501,kick:7});
  assert.deepEqual(historical.chatters.filter(c => c.login === 'viewer').map(c => [c.platform,c.name,c.messages]),
    [['twitch','Viewer',301],['kick','Viewer',7]]);
  console.log('Pre-upgrade spending, ledger privacy and legacy Twitch chat outside the top 100 passed.');
} finally {
  await mf.dispose();
}
