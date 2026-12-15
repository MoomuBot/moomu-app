// Plays the Stream Deck app's part for the Moomu plugin: launches the built
// plugin (streamdeck/, `npm run build` there first) against the local Worker
// from `npm run dev:test`, signs in through the device code as the fake
// Twitch streamer, presses keys, and checks what Moomu and the keys did.
// Run with `npm run test:deck`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(APP + '/package.json');
const { WebSocketServer } = require('ws');
import { BASE } from './lib.mjs';
import { FAKE_USER, startFakeTwitch } from './fake-twitch.mjs';

const fake = await startFakeTwitch();
const cookieOf = (res, name) => {
  const c = res.headers.getSetCookie().find((x) => x.startsWith(name + '='));
  return c ? c.split(';')[0].slice(name.length + 1) : null;
};
const start = await fetch(`${BASE}/auth/twitch/start`, { redirect: 'manual' });
const state = cookieOf(start, 'moomu_oauth');
const ok = await fetch(start.headers.get('location'), { redirect: 'manual' });
const cb = await fetch(ok.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${state}` } });
const session = cookieOf(cb, 'moomu_session');
assert.ok(session, 'owner signed in');
const ownKey = `twitch:${FAKE_USER.id}`;

// A copy of the built plugin that talks to the local Worker instead of moomu.live.
const dir = path.join(mkdtempSync(path.join(tmpdir(), 'moomu-deck-')), 'live.moomu.streamdeck.sdPlugin');
cpSync(APP + '/streamdeck/live.moomu.streamdeck.sdPlugin', dir, { recursive: true });
const js = readFileSync(dir + '/bin/plugin.js', 'utf8');
assert.ok(js.includes('https://moomu.live'));
writeFileSync(dir + '/bin/plugin.js', js.replaceAll('https://moomu.live', BASE));

const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((r) => wss.once('listening', r));
const port = wss.address().port;
let global = {};
const got = [];
let plugin;
const waiters = [];
function waitFor(pred, what, ms = 15000) {
  const hit = got.find(pred);
  if (hit) { got.splice(got.indexOf(hit), 1); return Promise.resolve(hit); }
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timed out waiting for ' + what)), ms);
    waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
  });
}
wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.event === 'registerPlugin') { plugin = ws; return; }
    if (m.event === 'getGlobalSettings') { ws.send(JSON.stringify({ event: 'didReceiveGlobalSettings', payload: { settings: global } })); return; }
    if (m.event === 'setGlobalSettings') global = m.payload;
    if (m.event === 'logMessage') return;
    const w = waiters.find((x) => x.pred(m));
    if (w) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } else got.push(m);
  });
});
const info = { application: { font: 'x', language: 'en', platform: 'mac', platformVersion: '14.0', version: '7.1.0.0' }, plugin: { uuid: 'live.moomu.streamdeck', version: '1.0.0.0' }, devicePixelRatio: 2, colors: {}, devices: [{ id: 'DEV', name: 'Deck', size: { columns: 5, rows: 3 }, type: 0 }] };
const child = spawn(process.execPath, ['bin/plugin.js', '-port', String(port), '-pluginUUID', 'live.moomu.streamdeck', '-registerEvent', 'registerPlugin', '-info', JSON.stringify(info)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
process.on('exit', () => child.kill());
let out = '';
child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
for (let i = 0; i < 100 && !plugin; i++) await new Promise((r) => setTimeout(r, 100));
assert.ok(plugin, 'plugin registered: ' + out);

const A = (k) => `live.moomu.streamdeck.${k}`;
const keys = {};
let n = 0;
function appear(kind, settings = {}) {
  const context = `CTX${++n}`;
  keys[kind] = { context, settings };
  plugin.send(JSON.stringify({ event: 'willAppear', action: A(kind), context, device: 'DEV', payload: { controller: 'Keypad', coordinates: { column: n, row: 0 }, isInMultiAction: false, settings, state: 0 } }));
  return context;
}
function press(kind) {
  const { context, settings } = keys[kind];
  plugin.send(JSON.stringify({ event: 'keyDown', action: A(kind), context, device: 'DEV', payload: { controller: 'Keypad', coordinates: { column: 1, row: 0 }, isInMultiAction: false, settings, state: 0 } }));
}
const result = (kind) => waitFor((m) => (m.event === 'showOk' || m.event === 'showAlert') && m.context === keys[kind].context, `${kind} result`);
const step = (s) => console.log('ok  ', s);

appear('shoutout', { login: 'https://twitch.tv/DeckPal/' });
appear('pause-alerts');
appear('chat', { text: 'Back in five' });
appear('ad', { length: 60 });
appear('skip-song');
await new Promise((r) => setTimeout(r, 500));

press('shoutout');
assert.equal((await result('shoutout')).event, 'showAlert');
step('a key pressed before sign in shows the alert');

// Open the settings panel of the shoutout key and press Sign in.
plugin.send(JSON.stringify({ event: 'propertyInspectorDidAppear', action: A('shoutout'), context: keys.shoutout.context, device: 'DEV' }));
let st = await waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload.type === 'status', 'status');
assert.equal(st.payload.signedIn, false);
assert.match(st.payload.last, /Sign in to Moomu first/);
step('the panel shows signed out and the last press');
plugin.send(JSON.stringify({ event: 'sendToPlugin', action: A('shoutout'), context: keys.shoutout.context, payload: { type: 'signin' } }));
const open = await waitFor((m) => m.event === 'openUrl', 'openUrl');
const url = new URL(open.payload.url);
assert.equal(url.origin + url.pathname, `${BASE}/device`);
const code = url.searchParams.get('code');
st = await waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload.pending, 'pending status');
assert.equal(st.payload.pending.code, code);
step(`sign in opens ${BASE}/device with the code ${code}, shown on the panel`);

const lookup = await (await fetch(`${BASE}/v1/device?code=${code}`, { headers: { Cookie: `moomu_session=${session}` } })).json();
assert.equal(lookup.appName ?? lookup.name ?? lookup.app, 'Stream Deck', JSON.stringify(lookup));
const approve = await fetch(`${BASE}/v1/device`, { method: 'POST', headers: { Cookie: `moomu_session=${session}`, Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ userCode: code, approve: true }) });
assert.equal(approve.status, 200);
const decided = await approve.json();
{
  // Approval finishes before the optional Twitch step. Choose it here, then
  // follow the scoped dashboard redirect with the same browser session.
  assert.equal(decided.approved, true);
  const browser = { redirect: 'manual', headers: { Cookie: `moomu_session=${session}` } };
  let startPath = '/auth/twitch/start?scopes=apps&next=%2Fapp';
  if (decided.allowTwitch) {
    assert.equal(decided.allowTwitch, '/app/reconnect?for=apps&channel=' + encodeURIComponent(ownKey));
    const reconnect = await fetch(BASE + decided.allowTwitch, browser);
    assert.equal(reconnect.status, 302);
    startPath = reconnect.headers.get('location');
    assert.match(startPath, /^\/auth\/twitch\/start\?/);
    const q = new URL(startPath, BASE).searchParams;
    assert.ok(q.get('scopes').split(',').includes('apps'));
    assert.equal(new URL(q.get('next'), BASE).searchParams.get('channel'), ownKey);
  }
  // Always renew because an earlier fake Twitch process may have stopped.
  const go = await fetch(BASE + startPath, browser);
  const st2 = cookieOf(go, 'moomu_oauth');
  const tw = await fetch(go.headers.get('location'), { redirect: 'manual' });
  const back = await fetch(tw.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${st2}; moomu_session=${session}` } });
  assert.equal(back.status, 302);
}
st = await waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload.signedIn, 'signed in status', 20000);
assert.equal(st.payload.channel, ownKey);
assert.match(global.token, /^moomu_[0-9a-f]{32}\.[0-9a-f]{64}$/);
const token = global.token;
// The bot posts the shoutout and chat lines, so switch it on (and back after).
const bearer = { Authorization: `Bearer ${global.token}`, 'Content-Type': 'application/json' };
const bot = (await (await fetch(`${BASE}/v1/channels/${ownKey}/bot`, { headers: bearer })).json()).settings;
await fetch(`${BASE}/v1/channels/${ownKey}/bot`, { method: 'POST', headers: bearer, body: JSON.stringify({ ...bot, enabled: true }) });
step(`approved on the site as "${lookup.appName ?? lookup.name}": signed in, channel ${st.payload.channels.map((c) => c.label).join(', ')}`);

// Pause key reads the state when it appears after sign in, then flips.
fake.state.users.set('deckpal', { id: '8311', login: 'deckpal', display_name: 'DeckPal', profile_image_url: '' });
press('shoutout');
let r = await result('shoutout');
assert.equal(r.event, 'showOk');
st = await waitFor((m) => m.event === 'sendToPropertyInspector' && /DeckPal/.test(m.payload.last), 'the shoutout line on the panel');
assert.equal(fake.state.chatSent.at(-1)?.message, st.payload.last);
step('shoutout key shouts out the streamer from a pasted link');

press('pause-alerts');
r = await result('pause-alerts');
assert.equal(r.event, 'showOk');
const s1 = await waitFor((m) => m.event === 'setState' && m.context === keys['pause-alerts'].context && m.payload.state === 1, 'paused state');
step('pause key pauses alerts and turns light');
const state1 = await (await fetch(`${BASE}/v1/channels/${ownKey}/state`, { headers: { Authorization: `Bearer ${global.token}` } })).json();
assert.equal(state1.paused, true);
press('pause-alerts');
assert.equal((await result('pause-alerts')).event, 'showOk');
await waitFor((m) => m.event === 'setState' && m.context === keys['pause-alerts'].context && m.payload.state === 0, 'resumed state');
step('pressing again lets alerts play and the key goes dark');

const before = fake.state.chatSent.length;
press('chat');
assert.equal((await result('chat')).event, 'showOk');
assert.equal(fake.state.chatSent.at(-1).message, 'Back in five');
assert.equal(fake.state.chatSent.length, before + 1);
step('chat key sends its line');
press('ad');
assert.equal((await result('ad')).event, 'showOk');
assert.deepEqual(fake.state.commercials.at(-1), { broadcaster_id: FAKE_USER.id, length: 60 });
step('ad key runs a 60 second ad');
press('skip-song');
assert.equal((await result('skip-song')).event, 'showAlert');
step('skip song with nothing playing shows the alert');
await fetch(`${BASE}/v1/channels/${ownKey}/bot`, { method: 'POST', headers: bearer, body: JSON.stringify(bot) });

// Removing the app on the site signs the deck out on the next press.
const apps = await (await fetch(`${BASE}/v1/apps`, { headers: { Cookie: `moomu_session=${session}` } })).json();
const mine = apps.find((a) => a.name === 'Stream Deck');
assert.ok(mine, 'listed under Connected apps');
await fetch(`${BASE}/v1/apps/${mine.id}/revoke`, { method: 'POST', headers: { Cookie: `moomu_session=${session}`, Origin: BASE } });
press('chat');
assert.equal((await result('chat')).event, 'showAlert');
assert.deepEqual(global, {});
st = await waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload.signedIn === false && m.payload.error, 'signed out status');
assert.match(st.payload.error, /Sign in again/);
step('removing Stream Deck under Connected apps signs the deck out');

const logs = readdirSync(dir + '/logs').map((f) => readFileSync(`${dir}/logs/${f}`, 'utf8')).join('');
assert.match(logs, /Signed in to Moomu/);
assert.ok(!logs.includes(token) && !/moomu_[0-9a-f]{32}\./.test(logs), 'no token in the log');
step('the token never reaches the plugin log');
child.kill(); wss.close(); rmSync(path.dirname(dir), { recursive: true, force: true }); process.exit(0);
