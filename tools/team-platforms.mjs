// Team roles use actual local AccountDo and DirectoryDo storage. Seed only
// signed-in test accounts. Invitations must work without contacting a provider.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'team-platforms-test', compatibilityDate: '2026-11-01',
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
    outboundService() { throw new Error('Unexpected provider request for a team operation'); },
  }],
}));

try {
  const base = (await mf.ready).origin;
  const directory = await mf.getDurableObjectNamespace('DIRECTORY');
  const accounts = await mf.getDurableObjectNamespace('ACCOUNT');
  const dir = directory.get(directory.idFromName('directory'));
  async function internal(stub, path, data) {
    const r = await stub.fetch('https://internal.invalid/' + path, {
      method: 'POST', body: JSON.stringify(data),
    });
    assert.ok(r.ok, path + ' returned ' + r.status);
    if (r.headers.get('content-type')?.includes('json')) return r.json();
  }

  async function signedIn(platform, platformUserId) {
    const accountId = randomBytes(16).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const key = platform + ':' + platformUserId;
    const account = accounts.get(accounts.idFromName('account:' + accountId));
    const identity = {
      platform, platformUserId, login: 'same-name', displayName: 'Same Name',
      avatar: '', scopes: [], accessToken: 'hidden', refreshToken: '', expiresAt: 0,
    };
    await internal(dir, 'resolve', { platform, platformUserId, newAccountId: accountId });
    await internal(account, 'link', { accountId, identity, channel: key });
    await internal(account, 'sessions', {
      hash: createHash('sha256').update(secret).digest('hex'), expiresAt: Date.now() + 60_000,
    });
    async function call(path, data, status = 200) {
      const r = await fetch(base + path, {
        headers: { Cookie: 'moomu_session=' + accountId + '.' + secret, Origin: base, 'Content-Type': 'application/json' },
        method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
      });
      const body = await r.text();
      assert.equal(r.status, status, path + ' returned ' + r.status);
      if (status === 200) return JSON.parse(body);
    }
    const team = '/v1/channels/' + encodeURIComponent(key) + '/team';
    const { teamId } = await call(team);
    assert.match(teamId, /^team-[a-f0-9]{32}$/);
    assert.equal((await call(team)).teamId, teamId);
    return { key, team, teamId, platform, accountId, call,
      role: async channel => (await call('/v1/me')).channels.find(c => c.key === channel)?.role };
  }

  // Deliberate collisions in the platform-local IDs and names.
  const kick = await signedIn('kick', '443');
  const twitch = await signedIn('twitch', '443');
  const youtube = await signedIn('youtube', 'UC' + 'A'.repeat(22));
  const claim = async (owner,platform,platformUserId,expected) => {
    const r = await dir.fetch('https://internal.invalid/platform/put', {
      method:'POST', body:JSON.stringify({platform,platformUserId,channel:owner.key}),
    });
    assert.equal(r.status,expected);
  };
  await claim(twitch,'kick','443',409);
  await claim(kick,'kick','501',409);
  await claim(kick,'youtube','UC'+'B'.repeat(22),200);
  await claim(twitch,'youtube','UC'+'B'.repeat(22),409);
  await claim(kick,'youtube','UC'+'B'.repeat(22),200);
  for (const [owner, member] of [[kick, youtube], [youtube, twitch], [twitch, kick]]) {
    const { team, call } = owner;
    const { teamId } = member;
    for (const id of [member.key, 'same-name', 'team-' + 'f'.repeat(32)]) {
      await call(team + '/preview', { teamId: id }, 404);
      await call(team, { teamId: id, role: 'editor' }, 404);
    }
    await call(team + '/preview', { teamId: owner.teamId }, 400);
    await call(team, { teamId: owner.teamId, role: 'viewer' }, 400);
    await call(team, { teamId, role: 'owner' }, 400);
    const preview = await call(team + '/preview', { teamId });
    assert.deepEqual(Object.keys(preview).sort(), ['avatar','login','name','platform','teamId']);
    assert.equal(preview.platform, member.platform);
    assert.equal(await member.role(owner.key), undefined);
    const added = await call(team, { teamId, role: 'moderator', login: 'forged' });
    assert.equal(added.team.length, 1);
    const [person] = added.team;
    assert.equal(person.platform, member.platform);
    assert.equal(person.login, 'same-name');
    assert.equal(person.joined, true);
    assert.equal(await member.role(owner.key), 'moderator');
    await call(team, { teamId, role: 'editor' }, 409);
    const target = team + '/' + encodeURIComponent(person.id);
    await call(target + '/role', { role: 'owner' }, 400);
    await call(target + '/role', { role: 'editor' });
    assert.equal(await member.role(owner.key), 'editor');
    await member.call(team, undefined, 403);
    await member.call(team + '/preview', { teamId }, 403);
    await member.call(target + '/role', { role: 'viewer' }, 403);
    await member.call(target + '/remove', {}, 403);
    await call(target + '/remove', {});
    assert.equal(await member.role(owner.key), undefined);
    await call(target + '/role', { role: 'editor' }, 404);
  }
  console.log('Every provider can own or join teams. Exact ID lookup, role changes, revocation and owner checks passed.');

  // Moomu names do not depend on the provider or hit a provider on read.
  const endpoint = '/v1/account/profile';
  async function profile(user) {
    const channel = (await user.call('/v1/me')).channels.find(c => c.key === user.key);
    assert.equal(channel.login, 'same-name');
    assert.ok(channel.profile?.handle);
    return channel.profile;
  }
  const names = await Promise.all([kick,twitch,youtube].map(profile));
  assert.equal(new Set(names.map(p => p.handle)).size,3);
  const previous = names[0].handle;
  const changes = { revision:names[0].revision, channel:kick.key, handle:'Maple', name:'楓', about:'Quiet evenings' };
  const saved = await kick.call(endpoint, changes);
  assert.equal(saved.handle,'maple');
  assert.ok(saved.renameAt > Date.now());
  assert.deepEqual(await profile(kick), saved);
  await kick.call(endpoint, changes, 409);
  await kick.call(endpoint, { ...changes, handle:'another', revision:saved.revision },429);
  await twitch.call(endpoint, { ...changes, channel:twitch.key, revision:names[1].revision },409);
  await kick.call(endpoint, { ...changes, handle:'MoomuSupport', revision:saved.revision },400);
  const read = async (path, status = 200) => {
    const res = await fetch(base + '/v1/public/' + path);
    assert.equal(res.status,status,path);
    if (res.ok) return res.json();
  };
  for (const address of ['@MAPLE','%40Maple','@' + previous]) {
    const p = await read(address + '/profile');
    assert.equal(p.name,changes.name);
    assert.equal(p.login,'@maple');
    assert.equal(p.description,changes.about);
    assert.equal((await read(address + '/tip')).key,kick.key);
  }
  for (const [i,owner] of [kick,twitch,youtube].entries()) {
    assert.equal((await read('@' + names[i].handle + '/tip')).key,owner.key);
    const route = '/v1/channels/' + encodeURIComponent(owner.key);
    await owner.call(route + '/public-address', ['fake',300],404);
    const snap = await owner.call(route + '/checks');
    assert.ok(Array.isArray(snap.connections));
    assert.equal(snap.hasActivity,false);
    await owner.call(route + '/diagnostics');
  }
  await read('@missing/profile',404);
  assert.equal((await fetch(base + endpoint,{method:'POST',headers:{ Origin:base }})).status,401);
  console.log('Public profile, tip ownership, stable aliases and independent channel checks passed.');

  // A second login identity cannot replace existing memberships on sign-in.
  const grant = await kick.call(kick.team, { teamId: youtube.teamId, role:'viewer' });
  await youtube.call(endpoint, { ...changes, revision:saved.revision },403);
  const legacyInvite = {
    channel: kick.key, platform: 'twitch', teamId: null,
    owner: { id: '443', login: 'same-name', name: 'Same Name', avatar: '' },
    member: { id: '551', login: 'alias', name: 'Alias', avatar: '' }, role: 'editor',
  };
  await internal(dir, 'team/put', legacyInvite);
  assert.equal((await kick.call(kick.team)).team.length, 2);
  await internal(dir, 'resolve', { platform: 'twitch', platformUserId: '551', newAccountId: youtube.accountId });
  const synced = await internal(dir, 'team/sign-in', {
    platform: 'twitch', accountId: youtube.accountId, person: { id: '551', login: 'alias', name: 'Alias', avatar: '' },
  });
  assert.deepEqual(synced.map(m => [m.channel,m.role]), [[kick.key,'viewer']]);
  assert.equal((await kick.call(kick.team)).team.length, 1);
  assert.equal((await youtube.call(youtube.team)).teamId, youtube.teamId);
  await kick.call(kick.team + '/' + encodeURIComponent(grant.team[0].id) + '/remove', {});
  assert.equal((await kick.call(kick.team)).team.length, 0);

  // A deleted account's code cannot be used to grant a new account access.
  await internal(dir, 'forget', { accountId: youtube.accountId, channels: [youtube.key] });
  const recreated = await signedIn('youtube', youtube.key.split(':')[1]);
  assert.notEqual(recreated.teamId, youtube.teamId);
  await read('@' + names[2].handle + '/tip',404);
  const replacement = await profile(recreated);
  await recreated.call(endpoint,{revision:replacement.revision, name:replacement.name, about:replacement.about, channel:recreated.key, handle:names[2].handle},409);
  await kick.call(kick.team, { teamId: youtube.teamId, role: 'editor' }, 404);
  assert.equal(await recreated.role(kick.key), undefined);
  console.log('Linked sign-ins preserved memberships. Deletion invalidated the old team ID.');
} finally {
  await mf.dispose();
}
