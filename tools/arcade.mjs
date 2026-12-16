// Run against the built Worker. Only accounts, starting points, legacy data and
// the clock are fixtures. Game calls use public routes and real session checks.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const clock = `
  import { ChannelDo as Channel } from './index.js';
  export { AccountDo, DirectoryDo, default } from './index.js';
  const Clock = Date;
  let at = Clock.now();
  globalThis.Date = class extends Clock {
    constructor(...args) { super(...(args.length ? args : [at])); }
    static now() { return at; }
  };
  export class ChannelDo extends Channel {
    constructor(state, env) {
      super(state, env);
      this.fixture = { state, env };
    }
    fetch(req) {
      if (new URL(req.url).pathname === '/fixture-retire') {
        // Start the real channel twice against old data in a separate test DB.
        const { state, env } = this.fixture;
        const sql = state.storage.sql;
        for (const user of ['717', 'kick:717', 'youtube:test']) {
          sql.exec("INSERT INTO points VALUES (?, 'player', 'Player', 40, 90, 0, 1)", user);
        }
        for (const user of ['kick:717', 'missing']) {
          sql.exec('INSERT INTO config VALUES (?, ?)', 'bj:' + user, JSON.stringify({
            bet: 50, player: [8, 9], dealer: [6, 4], at: 1,
          }));
        }
        sql.exec("INSERT INTO config VALUES ('bj:youtube:test', 'broken')");
        for (let i = 0; i < 2; i++) new Channel(state, env);
        return Response.json({
          hands: sql.exec("SELECT key FROM config WHERE key GLOB 'bj:*'").toArray(),
          players: sql.exec('SELECT user_id, balance, earned FROM points ORDER BY user_id').toArray(),
          credits: sql.exec('SELECT user_id, delta FROM points_ledger').toArray(),
        });
      }
      at = Number(req.headers.get('Fixture-Time')) || at;
      return super.fetch(req);
    }
  }
`;
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'arcade-test', compatibilityDate: '2026-11-01',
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
    bindings: { MOOMU_SITE: '', MOOMU_TOKEN_KEY: '01'.repeat(32) },
    outboundService() { throw new Error('Unexpected provider request'); },
  }],
}));

try {
  const base = (await mf.ready).origin;
  const directory = await mf.getDurableObjectNamespace('DIRECTORY');
  const dir = directory.get(directory.idFromName('directory'));
  const accounts = await mf.getDurableObjectNamespace('ACCOUNT');
  const channels = await mf.getDurableObjectNamespace('CHANNEL');
  const key = 'kick:911';
  const channel = channels.get(channels.idFromName(key));
  let at = Date.now() + 60_000;
  async function internal(stub, path, data) {
    const r = await stub.fetch('https://fixture.invalid/' + path, {
      method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      headers: { 'X-Moomu-Access': 'owner', 'X-Moomu-Channel': key, 'Fixture-Time': String(at) },
    });
    const body = await r.text();
    assert.ok(r.ok, path + ' ' + r.status + ' ' + body.slice(0, 150));
  }
  async function advance(ms) {
    at += ms;
    await internal(channel, 'state');
  }
  async function signIn(identities, viewer) {
    const accountId = randomBytes(16).toString('hex');
    const secret = randomBytes(32).toString('hex');
    const account = accounts.get(accounts.idFromName('account:' + accountId));
    for (const [platform, platformUserId] of Object.entries(identities)) {
      await internal(dir, 'resolve', { platform, platformUserId, newAccountId: accountId });
      await internal(account, 'link', {
        accountId, channel: (platform + ':' + platformUserId) === key ? key : '',
        identity: {
          platform, platformUserId, login: 'player' + platformUserId, displayName: 'Player',
          avatar: '', scopes: [], accessToken: viewer ? '' : 'fixture', refreshToken: '', expiresAt: 0,
        },
      });
    }
    await internal(account, 'sessions', {
      hash: createHash('sha256').update(secret).digest('hex'), expiresAt: at + 3_600_000, viewer,
    });
    return { Cookie: 'moomu_session=' + accountId + '.' + secret };
  }
  async function api(path, headers, data, expected = 200) {
    const r = await fetch(base + path, {
      headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data),
    });
    const body = await r.text();
    const allowed = Array.isArray(expected) ? expected : [expected];
    assert.ok(allowed.includes(r.status), path + ' expected ' + expected + ', got ' + r.status + ' ' + body.slice(0, 160));
    if (r.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }

  const oldChannel = channels.get(channels.idFromName('kick:retired'));
  const refunds = await (await oldChannel.fetch('https://fixture.invalid/fixture-retire')).json();
  assert.deepEqual(refunds.hands, []);
  assert.deepEqual(refunds.players, [
    { user_id: '717', balance: 40, earned: 90 },
    { user_id: 'kick:717', balance: 90, earned: 90 },
    { user_id: 'youtube:test', balance: 40, earned: 90 },
  ]);
  assert.deepEqual(refunds.credits, [{ user_id: 'kick:717', delta: 50 }]);

  // Only IDs verified on the same account can spend the pooled balance.
  const ids = { kick: '717', twitch: '717', youtube: 'UC' + 'B'.repeat(22) };
  const owner = await signIn({ kick: '911' });
  const player = await signIn(ids);
  const other = await signIn({ kick: '718' });
  const handle = (await api('/v1/me', owner)).channels[0].profile.handle;
  const profile = '/v1/public/%40' + handle;
  const loyalty = '/v1/channels/' + encodeURIComponent(key) + '/loyalty';
  const view = (platform, session = player) => api(profile + '/games' + (platform ? '?as=' + platform : ''), session);
  const play = (game, body, status, session = player) => api('/v1/games/' + encodeURIComponent(key) + '/' + game, session, body, status);
  const { settings } = await api(loyalty, owner);
  const arcade = { crash: true, slide: true, plinko: true, mines: true, minBet: 20, maxBet: 500 };
  const games = { ...settings.games, page: true, pageCooldown: 2, arcade };
  const save = (patch, enabled = true) => api(loyalty, owner, {
    ...settings, enabled, name: 'leaves', sub: 2000, games: { ...games, ...patch },
  });
  // Before this feature, a creator could close the entire page by disabling
  // the two original games. Upgrading must preserve that choice.
  await save({ arcade: undefined, blackjack: false, slots: false });
  assert.equal((await view()).on, false);
  await save({ arcade: undefined });
  assert.equal((await view()).plinko.on, true);
  await save({ plinkoCooldown: undefined, pageCooldown: 30 });
  assert.equal((await view()).plinko.cooldown, 30);
  await save({ plinkoCooldown: 0, pageCooldown: 30 });
  assert.equal((await view()).plinko.cooldown, 0);
  await save({});
  await internal(channel, 'twitch-link', { platform: 'twitch', id: '911', login: 'creator', name: 'Creator' });
  const events = { twitch: 'channel.subscribe', kick: 'kick.channel.subscription.new', youtube: 'youtube.newSponsorEvent' };
  for (const [platform, id] of Object.entries(ids)) {
    await internal(channel, 'ingest', {
      channel: key, platform, rawType: events[platform], kind: 'subscriber', id: 'sub-' + platform,
      actor: { id: platform === 'twitch' ? id : platform + ':' + id, login: 'player', displayName: 'Player' },
      createdAt: new Date(at).toISOString(),
    });
  }
  const anon = await view(null, {});
  assert.equal(anon.key, key);
  assert.equal(anon.me, null);
  assert.equal(anon.seats, undefined);
  const balance = async () => (await view()).me.balance;
  let expected = 6000;
  const platforms = Object.keys(ids).sort();
  assert.deepEqual((await view()).me.platforms, platforms);
  for (const platform of platforms) assert.equal((await view(platform)).me.balance, expected);
  assert.equal((await view(null,other)).me.balance, 0);
  const list = async () => api(loyalty + '/viewers', owner);
  assert.equal((await list()).total, 1);
  assert.equal((await list()).viewers[0].earned, expected);
  const board = await api(profile, {});
  assert.equal(board.top.length, 1);
  assert.equal(board.top[0].rank, 1);
  assert.equal(board.top[0].balance, expected);
  assert.ok(!JSON.stringify(board).includes('m:'));
  const change = (id, delta) => api(loyalty + '/viewers/' + encodeURIComponent(id) + '/adjust', owner, {delta});
  // This charge needs more than one native row. Credit a different alias,
  // then re-open the pooled history from a third.
  assert.equal((await change('kick:717',-3600)).balance, 2400);
  assert.equal((await change('youtube:' + ids.youtube,3600)).balance, expected);
  const history = (await api(loyalty + '/viewers/717/ledger', owner)).entries;
  assert.equal(history.reduce((sum,r)=>sum+r.delta,0),expected);
  assert.equal(history.length,5);
  const points = '/v1/viewer/points';
  await api(points, {}, undefined, 401);
  assert.deepEqual((await api(points,other)).channels, []);
  const searched = await api(points + '?channel=%40' + handle, player);
  assert.equal(searched.partial, false);
  const [card] = searched.channels;
  assert.equal(card.pointsName, 'leaves');
  assert.equal(card.balance, expected);
  assert.equal(card.rank, 1);
  assert.equal(card.games, true);
  assert.equal(card.entries.length, history.length);
  assert.equal(card.entries.reduce((sum,e)=>sum+e.delta,0), expected);
  assert.deepEqual(Object.keys(card.entries[0]).sort(), ['at','delta','reason']);
  assert.ok(!JSON.stringify(card).includes('m:'));
  assert.deepEqual((await api(points,player)).channels, [card]);
  assert.deepEqual((await api(points + '?channel=%40' + handle,other)).channels, []);
  assert.equal(await balance(), expected);
  const spin = { platform: 'kick', bet: 25, target: 200 };
  await play('slide', spin, 401, {});
  await play('slide', spin, 403, { ...player, Origin: 'https://other.invalid' });
  await play('crash', { ...spin, platform: 'youtube' }, 403, other);
  await play('crash', { ...spin, seats: [{ platform: 'kick', id: 'kick:717' }] }, 409, other);
  await play('roulette', spin, 404);

  for (const game of ['slots', 'blackjack']) {
    assert.equal(game in anon, false);
    await play(game, spin, 404);
  }
  assert.equal(await balance(), expected);
  console.log('Session ownership, one balance across three platforms, retired games and stake refunds passed.');

  assert.equal(anon.pointsName, 'leaves');
  const newGames = ['crash', 'slide', 'plinko', 'mines'];
  for (const game of newGames) {
    assert.equal(anon[game].on, true);
    assert.equal(anon[game].minBet, 20);
    assert.equal(anon[game].maxBet, 500);
  }
  for (const game of ['crash', 'slide']) {
    for (const invalid of [{ target: 109 }, { target: 10001 }, { bet: 19 }, { bet: 501 }]) {
      await play(game, { ...spin, ...invalid }, 400);
    }
  }
  await play('plinko', { ...spin, rows: 11 }, 400);
  await play('mines', { ...spin, action: 'start', mines: 11 }, 400);
  assert.equal(await balance(), expected);

  // Manual Crash uses server time. Advance the fixture while keeping the
  // browser's submitted timestamps, alleged multipliers and awards irrelevant.
  const launch = { ...spin, action: 'start', bet: 100 };
  const flight = (await play('crash', launch)).result;
  assert.equal(flight.outcome, null);
  assert.ok(flight.round && flight.elapsed < 0);
  const running = (await view('kick')).me;
  assert.equal(running.balance, expected - launch.bet);
  assert.equal(running.crash.round, flight.round);
  assert.ok(!('stop' in running.crash) && !('due' in running.crash));
  assert.equal((await view('youtube')).me.crash.round, flight.round);
  assert.equal((await view()).me.crash.round, flight.round);
  const collect = { platform: 'kick', action: 'collect', round: flight.round, elapsed: 99_999, back: 9000 };
  await play('crash', collect, 400);
  await play('crash', { ...collect, round: 'stale' }, 409);
  await advance(900);
  const stop = await play('crash', collect);
  assert.ok(['crash', 'collect'].includes(stop.result.outcome));
  assert.ok(stop.result.stop >= stop.result.multiplier);
  if (stop.result.outcome === 'crash') assert.equal(stop.result.stop, stop.result.multiplier);
  const pay = stop.result.outcome === 'crash' ? 0 : Math.floor(100 * Math.exp(400 / 4200));
  assert.equal(stop.result.back, pay);
  expected += pay - 100;
  assert.equal(stop.view.me.balance, expected);
  assert.equal((await play('crash', collect)).view.me.balance, expected);
  await advance(2100);
  const next = (await play('crash', { ...launch, target: 110 })).result;
  assert.notEqual(next.round, flight.round);
  await play('crash', collect, 409);
  await advance(10000);
  const check = { platform: 'kick', action: 'check', round: next.round };
  const expired = await play('crash', check);
  assert.ok(['crash', 'auto'].includes(expired.result.outcome));
  assert.ok(expired.result.stop >= expired.result.multiplier);
  if (expired.result.outcome === 'auto') assert.equal(expired.result.multiplier, 110);
  assert.equal(expired.result.back, expired.result.outcome === 'auto' ? 110 : 0);
  expected += expired.result.back - 100;
  assert.equal((await play('crash', check)).view.me.balance, expected);

  for (const game of ['slide', 'crash']) {
    const { result, view: after } = await play(game, { ...spin, target: 175, multiplier: 25000, back: 9000 });
    assert.equal(result.game, game);
    assert.ok(Number.isInteger(result.multiplier) && result.multiplier >= 100 && result.multiplier <= 10000);
    assert.equal(result.target, 175);
    assert.equal(result.back, result.multiplier >= 175 ? Math.floor(25 * 175 / 100) : 0);
    expected += result.back - spin.bet;
    assert.equal(after.me.balance, expected);
    assert.ok(after.me.wait[game] > 0);
    await play(game, spin, 429);
  }
  assert.equal(await balance(), expected);
  console.log('Crash timing, automatic settlement, Slide targets and repeat requests passed.');

  // Each landing and award must agree with the same server-selected path
  // and the public payout table, including while earlier balls are in flight.
  assert.equal(anon.plinko.maxBalls, 10);
  assert.equal(anon.plinko.cooldown, 0);
  const verifyDrop = (ball, bet, rows) => {
    assert.equal(ball.game, 'plinko');
    assert.equal(ball.bet, bet);
    assert.equal(ball.rows, rows);
    assert.equal(ball.path.length, rows);
    assert.ok(ball.path.every(n => n === 0 || n === 1));
    assert.equal(ball.slot, ball.path.reduce((sum, n) => sum + n, 0));
    assert.equal(ball.multiplier, anon.plinko.payouts[rows][ball.slot]);
    assert.equal(ball.back, Math.floor(bet * ball.multiplier / 100));
    assert.equal(ball.balls, undefined);
  };
  // Send 32 drops at the same instant through linked identities. Every
  // accepted stake settles once, regardless of the order responses arrive.
  const plinkoLedger = async () => (await api(loyalty + '/viewers/717/ledger', owner)).entries;
  const previousId = (await plinkoLedger())[0].id;
  const burst = Array.from({ length: 32 }, (_, i) => ({
    platform: platforms[i % 3], rows: [8, 12, 16][i % 3], bet: 20, balls: i % 2 + 1,
  }));
  const receipts = await Promise.all(burst.map(drop => play('plinko', drop)));
  const netChanges = receipts.map(({ result, view: after }, i) => {
    const { rows, bet, balls } = burst[i];
    assert.equal(after.plinko.cooldown, 0);
    assert.equal(after.me.wait.plinko, 0);
    assert.equal(result.bet, balls * bet);
    const drops = result.balls ?? [result];
    assert.equal(drops.length, balls);
    for (const ball of drops) verifyDrop(ball, bet, rows);
    assert.equal(result.back, drops.reduce((n, ball) => n + ball.back, 0));
    return result.back - result.bet;
  });
  expected += netChanges.reduce((a, b) => a + b, 0);
  const entries = (await plinkoLedger()).filter(e => e.id > previousId);
  assert.ok(entries.every(e => e.reason === 'Plinko'));
  assert.deepEqual(entries.map(e => e.delta).sort(), netChanges.filter(Boolean).sort());
  assert.equal(await balance(), expected);
  await play('plinko', burst[0], 429);
  await advance(59);
  await play('plinko', burst[1], 429);
  await advance(1);
  const refill = await play('plinko', burst[0]);
  expected += refill.result.back - refill.result.bet;
  assert.equal(await balance(), expected);
  console.log('Rapid Plinko accepted 32 concurrent drops, reconciled all stakes and shared one burst limit.');

  // A creator can still set a separate cooldown shared by all identities.
  await save({ plinkoCooldown: 1 });
  for (const [platform, rows] of [['kick', 8], ['twitch', 12], ['youtube', 16]]) {
    await advance(2100);
    const table = anon.plinko.payouts[rows];
    assert.equal(table.length, rows + 1);
    assert.deepEqual(table, [...table].reverse());
    const payload = { platform, rows, bet: 41, ...(rows === 12 ? { balls: 1 } : {}) };
    const { result, view: after } = await play('plinko', payload);
    verifyDrop(result, payload.bet, rows);
    expected += result.back - 41;
    assert.deepEqual(after.me.platforms, platforms);
    assert.equal(after.me.balance, expected);
    assert.equal(after.plinko.cooldown, 1);
    assert.equal(after.me.wait.plinko, 1000);
    await play('plinko', { ...payload, platform: platform === 'kick' ? 'twitch' : 'kick' }, 429);
  }
  assert.equal(await balance(), expected);

  // A malformed volley never spends a stake or consumes a cooldown.
  await advance(2100);
  const volley = { action: 'volley', rows: 16, balls: 10, bet: 50 };
  for (const balls of [0, 1, 11, -1, 2.5, '3', undefined]) {
    await play('plinko', { ...volley, balls }, 400);
  }
  await play('slide', { ...spin, balls: 2 }, 400);
  await play('plinko', { ...volley, bet: 19 }, 400);
  await play('plinko', { ...volley, bet: 51 }, 400);
  await play('plinko', { ...volley, rows: 13 }, 400);
  await save({ arcade: { ...arcade, maxBet: 0 } });
  await Promise.all(platforms.map(platform =>
    play('plinko', { ...volley, platform, bet: Math.floor(expected / 10) + 1 }, 400)));
  await save({ plinkoCooldown: 1 });
  assert.equal(await balance(), expected);
  for (const payload of [volley, { rows: 12, balls: 3, bet: 47 }, { action: 'drop', rows: 8, balls: 2, bet: 27 }]) {
    await advance(2100);
    const prior = await plinkoLedger();
    const replies = await Promise.all(['youtube', 'twitch'].map(platform =>
      play('plinko', { ...payload, platform, back: 999999, path: [1] }, [200, 429])));
    const settled = replies.filter(r => r.result);
    assert.equal(settled.length, 1);
    const { result, view: after } = settled[0];
    assert.equal(result.game, 'plinko');
    assert.equal(result.rows, payload.rows);
    assert.equal(result.bet, payload.bet * payload.balls);
    assert.equal(result.balls.length, payload.balls);
    for (const ball of result.balls) verifyDrop(ball, payload.bet, payload.rows);
    assert.equal(result.back, result.balls.reduce((n, ball) => n + ball.back, 0));
    const net = result.back - result.bet;
    expected += net;
    assert.equal(after.me.balance, expected);
    assert.ok(after.me.wait.plinko > 0);
    const entries = (await plinkoLedger()).filter(e => e.id > prior[0].id);
    assert.deepEqual(entries.map(e => [e.reason, e.delta]), net ? [['Plinko', net]] : []);
    await play('plinko', { platform: 'kick', bet: 20, rows: 8 }, 429);
    assert.equal(await balance(), expected);
  }
  console.log('Plinko volleys settle once with independent paths, combined limits and one cooldown.');

  // Never predict the mine location. A first-pick loss must also settle once.
  const start = { platform: 'kick', action: 'start', bet: 100, mines: 1 };
  const lifetime = async () => (await list()).viewers[0].earned;
  const beforeMines = await lifetime();
  const noBombs = state => {
    assert.equal(state.outcome, null);
    assert.equal(state.bombs, undefined);
    assert.equal(state.hit, undefined);
  };
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 16, 'could not reach a safe pick');
    await advance(2100);
    const { result, view: active } = await play('mines', start);
    const { round } = result;
    assert.ok(round);
    noBombs(result);
    noBombs(active.me.mines);
    expected -= 100;
    assert.equal(active.me.balance, expected);
    const claim = { platform: 'kick', action: 'collect', round };
    const pick = { platform: 'kick', action: 'pick', round, tile: 0 };
    await advance(2100);
    await play('mines', start, 409);
    await play('mines', claim, 400);
    await play('mines', { ...pick, tile: 25 }, 400);
    await play('mines', { ...pick, round: 'stale' }, 409);
    assert.equal((await view('twitch')).me.mines.round, round);
    assert.equal((await view()).me.mines.round, round);
    assert.equal((await view('kick')).me.mines.round, round);
    const first = (await play('mines', { ...pick, platform: 'youtube' })).result;
    if (first.outcome === 'mine') {
      assert.equal(first.hit, 0);
      assert.deepEqual(first.bombs, [0]);
      assert.equal(first.back, 0);
      await advance(300);
      await play('mines', claim, 409);
      assert.equal(await balance(), expected);
      continue;
    }
    noBombs(first);
    assert.deepEqual(first.picks, [0]);
    assert.equal(first.multiplier, 100);
    assert.equal(first.back, 100);
    const resumed = (await view('kick')).me.mines;
    noBombs(resumed);
    assert.deepEqual(resumed.picks, [0]);
    assert.equal(resumed.round, round);
    await play('mines', claim, 429);
    await advance(300);
    await play('mines', pick, 409);
    const results = await Promise.all([play('mines', claim, [200, 409]), play('mines', claim, [200, 409])]);
    const paid = results.filter(r => r.result);
    assert.equal(paid.length, 1, 'one payout even for concurrent collect requests');
    assert.equal(paid[0].result.outcome, 'collect');
    assert.equal(paid[0].result.bombs.length, 1);
    assert.notEqual(paid[0].result.bombs[0], 0);
    assert.equal(paid[0].result.back, first.back);
    expected += first.back;
    await advance(300);
    await play('mines', claim, 409);
    assert.equal((await view('kick')).me.mines, null);
    break;
  }
  assert.equal(await balance(), expected);
  assert.equal(await lifetime(), beforeMines, 'a returned stake is not new lifetime earnings');
  console.log('Plinko boards, Mines secrecy, resume and single settlement passed.');

  // A channel may turn off a game after the player closes the browser.
  await advance(2100);
  await play('mines', start);
  await save({arcade:{...arcade,mines:false}});
  assert.equal((await list()).viewers[0].balance, expected);
  assert.equal(await lifetime(),beforeMines);
  await save({});
  assert.equal((await view()).me.mines,null);
  const allOff = { ...arcade, crash: false, mines: false, slide: false, plinko: false };
  await save({ arcade: allOff });
  for (const game of newGames) {
    assert.equal((await view())[game].on, false);
    await play(game, spin, 409);
  }
  assert.equal((await view()).on, false);
  assert.equal((await api(profile + '/profile', {})).games, false);
  await save({ arcade: { ...allOff, slide: true } });
  assert.equal((await api(profile + '/profile', {})).games, true, 'a page can offer Slide by itself');
  await play('slots', spin, 404);
  await save({ page: false });
  assert.equal((await view()).on, false);
  assert.equal((await api(profile + '/profile', {})).games, false);
  await play('slide', spin, 409);
  await save({}, false);
  assert.equal((await view()).on, false);
  await play('crash', spin, 409);
  assert.equal(await balance(), expected);
  console.log('Per-game switches, closing a board offline, page opt-out and loyalty opt-out passed.');
  // A broadcaster connection can predate a sign-in on that service. It can
  // also go away. Never copy the balance into the other identity on link.
  const pending = {platform:'youtube',platformUserId:'UC'+'C'.repeat(22),channel:'kick:718'};
  await save({});
  await internal(channel, 'ingest', {
    channel:key, platform:'youtube', rawType:events.youtube, kind:'subscriber', id:'sub-pending',
    actor:{id:'youtube:'+pending.platformUserId,login:'another',displayName:'Player'},createdAt:new Date(at).toISOString(),
  });
  assert.equal((await view(null,other)).me.balance,0);
  for(let cycle=0;cycle<2;cycle++) {
    await internal(dir,'platform/put',pending);
    const linked = (await view(null,other)).me;
    assert.equal(linked.balance,2000);
    assert.deepEqual(linked.platforms,['kick','youtube']);
    await internal(dir,'platform/remove',pending);
    assert.equal((await view(null,other)).me.balance,0);
    assert.equal(await balance(),expected);
  }
  console.log('Verified connections before first sign-in, unlink, relink and isolation passed.');

  // A viewer disconnects the wrong profile with a board still in progress.
  // Native contributions, history and the board must follow the correct ID.
  const split = { kick: '801', youtube: 'UC' + 'D'.repeat(22), twitch: '802' };
  const kept = await signIn(split, { platform: 'kick', id: split.kick });
  const { accountId } = await api('/v1/me', kept);
  for (const platform of ['kick', 'twitch']) {
    await advance(250);
    await internal(channel, 'ingest', {
      channel: key, platform, rawType: events[platform], kind: 'subscriber', id: 'split-' + platform,
      actor: { id: platform === 'kick' ? 'kick:' + split.kick : split.twitch, login: 'split', displayName: 'Split' },
      createdAt: new Date(at).toISOString(),
    });
    if (platform === 'kick') await change('kick:' + split.kick, -1990);
  }
  assert.equal((await view(null,kept)).me.balance, 2010);
  const activeBoard = await play('mines', start, 200, kept);
  assert.equal(activeBoard.view.me.balance, 1910);
  assert.equal((await api(points,kept)).channels[0].balance, 1910);
  await advance(500);
  await api('/auth/viewer/twitch/unlink', kept, { accountId, id: split.twitch });
  const remaining = (await view(null,kept)).me;
  assert.deepEqual(remaining.platforms, ['kick','youtube']);
  assert.equal(remaining.balance, 10);
  assert.equal(remaining.mines, null);
  assert.equal((await view('twitch',kept)).me, null);
  // An older portfolio read arriving later must not revive the cached link.
  const delayed = await channel.fetch('https://channel.invalid/viewer-points', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ids: [split.twitch, 'kick:' + split.kick, 'youtube:' + split.youtube],
      wallet: 'm:' + createHash('sha256').update('points/' + accountId).digest('hex'),
      checked: 1, manual: false,
    }),
  });
  assert.equal(delayed.status, 409);
  const [keptCard] = (await api(points,kept)).channels;
  assert.equal(keptCard.balance, 10);
  assert.equal(keptCard.entries.length, 2);
  assert.equal(keptCard.entries.reduce((sum,e)=>sum+e.delta,0), 10);
  await play('plinko', { rows: 8, bet: 20 }, 400, kept);
  await play('mines', { action:'pick', tile: 1, round: activeBoard.result.round }, 409, kept);
  const moved = await signIn({ twitch: split.twitch, kick: '803' });
  const independent = (await view(null,moved)).me;
  assert.equal(independent.balance, 1900);
  assert.equal(independent.mines.round, activeBoard.result.round);
  const [movedCard] = (await api(points + '?channel=%40' + handle,moved)).channels;
  assert.equal(movedCard.balance, 1900);
  assert.equal(movedCard.entries.length, 2);
  assert.equal((await view(null,kept)).me.balance, 10);
  // Simulate a session read that still contained the old first identity. Its
  // account no longer owns that profile in the directory.
  const stale = await signIn({ twitch: split.twitch });
  await api(profile + '/games', stale, undefined, 409);
  await play('plinko', { rows: 8, bet: 20 }, 409, stale);
  const rejected = await play('crash', { action:'check', round:'old' }, 409, stale);
  assert.equal(rejected.view, undefined);
  assert.deepEqual((await api(points,stale)).channels, []);
  assert.equal((await view(null,moved)).me.balance, 1900);
  console.log('Viewer unlink splits live boards, native points and history, including stale session reads.');
} finally {
  await mf.dispose();
}
