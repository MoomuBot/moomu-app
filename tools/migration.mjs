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
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'migration-test', compatibilityDate: '2026-11-01',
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
  const channel = 'kick:321';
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
} finally {
  await mf.dispose();
}
