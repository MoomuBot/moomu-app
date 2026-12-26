// End to end checks against a running Worker: Twitch webhooks in, alerts and
// replay out, overlay links, and signing in with Twitch.
//
// Run `npm run dev:test` in one terminal and `npm run test:e2e` in another.
// dev:test points the Worker at a fake Twitch that this script starts on
// :8788, so the sign in checks run too. Against plain `npm run dev` they are
// skipped. Set SKIP_SLOW=1 to skip the 40 second alarm test.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { ADMIN, BASE, admin, chat, chatLine, Client, follow, getJson, randomChannelId, sendEventSub, sleep } from './lib.mjs';
import { FAKE_PORT, FAKE_USER, LOYALTY_SCOPES, startFakeTwitch } from './fake-twitch.mjs';
import { loginChecks } from './e2e-login.mjs';

const results = [];
async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`ok    ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`FAIL  ${name}\n      ${e.stack}`);
  }
}

const id = randomChannelId();
const key = `twitch:${id}`;
console.log(`channel ${key}`);

await check('webhook verification answers the challenge as plain text', async () => {
  const res = await sendEventSub({ type: 'webhook_callback_verification', subType: 'channel.follow',
                                   condition: { broadcaster_user_id: id }, challenge: 'abc-123' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'abc-123');
  assert.match(res.headers.get('content-type'), /text\/plain/);
});

await check('the website sends its security headers and versioned files', async () => {
  const res = await fetch(`${BASE}/app`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/]+=*'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  const html = await res.text();
  const js = html.match(/\/assets\/chunks\/app-[\w-]+\.js/)?.[0];
  assert.ok(js, 'index.html links a versioned JS module');
  const asset = await fetch(BASE + js);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control'), /immutable/);
  assert.match(asset.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(BASE + '/assets/chunks/missing.js')).status, 404);
  assert.equal((await fetch(BASE + '/assets/index.css')).headers.get('cache-control'), 'public, max-age=60');
  for (const file of ['inter-latin-wght.woff2', 'jetbrains-mono-wght.woff2']) {
    const face = await fetch(BASE + '/fonts/' + file);
    assert.equal(face.status, 200);
    assert.match(face.headers.get('content-type'), /font\/woff2/);
    assert.equal(Buffer.from(await face.arrayBuffer()).toString('ascii', 0, 4), 'wOF2');
  }
});

// Link unfurlers read the initial response without executing JavaScript.
const publicOrigin = 'https://moomu.live';
const shareImage = '/assets/moomu-share.jpg?v=cut-glass-1';
async function shareHead(path) {
  const url = BASE + path + '?token=privatePreviewMarker&next=https%3A%2F%2Fexample.invalid';
  const res = await fetch(url, { redirect: 'manual' });
  assert.equal(res.status, 200, path);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await res.text();
  assert.doesNotMatch(html, /privatePreviewMarker|example\.invalid/);
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1];
  assert.ok(head, path);
  const tags = new Map();
  for (const [tag] of head.matchAll(/<(?:meta|link)\s[^>]*>/gi)) {
    const a = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
    const key = a.rel === 'canonical' ? 'canonical' : a.name ?? a.property;
    if (!key || !/^(?:canonical|robots|description|og:.*|twitter:.*)$/.test(key)) continue;
    assert.ok(!tags.has(key), `Duplicate ${key} on ${path}`);
    tags.set(key, key === 'canonical' ? a.href : a.content);
  }
  return Object.fromEntries(tags);
}

await check('social previews arrive in the public HTML with clean canonical links', async () => {
  const titles = new Set();
  for (const path of ['/', '/marketplace', '/c', '/@maple/commands']) {
    const tags = await shareHead(path);
    assert.equal(tags.canonical, publicOrigin + path);
    assert.equal(tags['og:url'], tags.canonical);
    assert.doesNotMatch(tags.robots || '', /noindex/i);
    for (const key of ['og:type', 'og:title', 'og:description', 'og:image:alt']) {
      assert.ok(tags[key]?.trim(), `Missing ${key} on ${path}`);
    }
    assert.equal(tags['og:image'], publicOrigin + shareImage);
    assert.equal(tags['og:image:secure_url'], tags['og:image']);
    assert.equal(tags['twitter:image:alt'], tags['og:image:alt']);
    assert.equal(tags['og:image:width'], '1200');
    assert.equal(tags['og:image:height'], '630');
    assert.equal(tags['twitter:card'], 'summary_large_image');
    for (const key of ['title', 'description', 'image']) {
      assert.equal(tags['twitter:' + key], tags['og:' + key], path);
    }
    titles.add(tags['og:title']);
  }
  assert.equal(titles.size, 4, 'Shared public pages should have distinct titles');
  const encoded = await shareHead('/%40Maple/commands/');
  assert.equal(encoded.canonical, publicOrigin + '/@maple/commands');
});

await check('private pages have generic previews without session details', async () => {
  const home = await shareHead('/');
  for (const path of ['/app', '/app/site-stats', '/viewer/security', '/signin', '/device']) {
    const tags = await shareHead(path);
    assert.match(tags.robots || '', /noindex/i, path);
    for (const key of ['canonical', 'og:url']) {
      if (tags[key]) assert.equal(tags[key], home.canonical, path);
    }
    for (const key of ['og:title', 'twitter:title']) assert.match(tags[key], /moomu/i, path);
    for (const key of ['og:image', 'twitter:image']) assert.equal(tags[key], home['og:image'], path);
  }
  const res = await fetch(BASE + '/signin?code=privatePreviewMarker', { method: 'HEAD', redirect: 'manual' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.doesNotMatch(JSON.stringify([...res.headers]), /privatePreviewMarker/);
  assert.equal(await res.text(), '');
});

await check('the share image is a public 1200 by 630 JPEG', async () => {
  for (const method of ['HEAD', 'GET']) {
    const res = await fetch(BASE + shareImage, { method, redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg\b/);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (method === 'HEAD') {
      assert.equal(bytes.length, 0);
      continue;
    }
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
    // Skip APP and table segments to the baseline or progressive frame header.
    for (let i = 2; i + 9 < bytes.length;) {
      const marker = bytes.readUInt16BE(i);
      if (marker === 0xffc0 || marker === 0xffc2) {
        assert.equal(bytes.readUInt16BE(i + 5), 630);
        assert.equal(bytes.readUInt16BE(i + 7), 1200);
        return;
      }
      if (marker === 0xffda) break;
      i += 2 + bytes.readUInt16BE(i + 2);
    }
    assert.fail('No JPEG frame header');
  }
});

await check('a bad signature is rejected with 403', async () => {
  const res = await sendEventSub({ ...follow(id, 0), secret: 'wrong-secret' });
  assert.equal(res.status, 403);
});

await check('a message older than 10 minutes is rejected with 403', async () => {
  const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  const res = await sendEventSub({ ...follow(id, 0), timestamp: old });
  assert.equal(res.status, 403);
});

await check('revocation is accepted with 204', async () => {
  const res = await sendEventSub({ type: 'revocation', subType: 'channel.follow', status: 'authorization_revoked',
                                   condition: { broadcaster_user_id: id } });
  assert.equal(res.status, 204);
});

await check('notifications are stored once even when Twitch retries', async () => {
  const msg = randomUUID();
  for (let i = 0; i < 3; i++) assert.equal((await sendEventSub(follow(id, 1, msg))).status, 204);
  const events = await getJson(`/v1/channels/${key}/events?after=0`);
  assert.equal(events.length, 1);
  assert.equal(events[0].seq, 1);
  assert.equal(events[0].kind, 'follow');
  assert.equal(events[0].actor.displayName, 'Viewer1');
});

await check('alerts wait in the queue while no overlay is connected', async () => {
  await sendEventSub(follow(id, 2));
  await sendEventSub(chat(id, 1)); // chat is logged but never queued
  await sendEventSub(follow(id, 3));
  const state = await getJson(`/v1/channels/${key}/state`);
  assert.equal(state.queued, 3);
  assert.equal(state.playing, null);
  assert.equal(state.overlaysConnected, 0);
});

await check('a feed client replays everything after lastSeq, in order, then goes live', async () => {
  const feed = new Client(key, 'feed', 1);
  await feed.opened;
  const ready = await feed.ready();
  assert.equal(ready.headSeq, 4);
  assert.equal(ready.replayTruncated, false);
  const seqs = feed.frames.filter((f) => f.type === 'event').map((f) => f.seq);
  assert.deepEqual(seqs, [2, 3, 4]);
  await sendEventSub(chat(id, 2));
  const live = await feed.next((f) => f.type === 'event' && f.seq === 5);
  assert.equal(live.kind, 'chat');
  await feed.close();
});

let firstAlert;
await check('an overlay gets the oldest alert when it connects', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  const play = await overlay.next((f) => f.type === 'play');
  firstAlert = play.alertId;
  assert.equal(play.event.seq, 1);
  assert.equal(play.muted, false);
  await overlay.close();
});

await check('an OBS reload mid alert shows the same alert again (no loss)', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  const play = await overlay.next((f) => f.type === 'play');
  assert.equal(play.alertId, firstAlert);
  overlay.ack(play.alertId);
  const next = await overlay.next((f) => f.type === 'play' && f.alertId !== firstAlert);
  assert.equal(next.event.seq, 2);
  overlay.ack(next.alertId);
  const third = await overlay.next((f) => f.type === 'play' && f.event.seq === 4);
  overlay.ack(third.alertId);
  await overlay.next((f) => f.type === 'state' && f.playing === null && f.queued === 0);
  await overlay.close();
});

await check('a stale or repeated ack does not skip the next alert', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  await overlay.ready();
  await sendEventSub(follow(id, 4));
  const play = await overlay.next((f) => f.type === 'play');
  overlay.ack(firstAlert); // old alert id: must be ignored
  await sleep(300);
  assert.equal((await getJson(`/v1/channels/${key}/state`)).playing, play.alertId);
  overlay.ack(play.alertId);
  await overlay.next((f) => f.type === 'state' && f.playing === null);
  await overlay.close();
});

await check('pause holds alerts, resume plays them, mute is passed to the overlay', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  await overlay.ready();
  assert.equal((await admin(`/v1/channels/${key}/alerts/pause`)).paused, true);
  await sendEventSub(follow(id, 5));
  await sleep(300);
  assert.equal(overlay.plays().length, 0);
  await admin(`/v1/channels/${key}/alerts/mute`);
  const state = await admin(`/v1/channels/${key}/alerts/resume`);
  assert.equal(state.paused, false);
  const play = await overlay.next((f) => f.type === 'play');
  assert.equal(play.muted, true);
  await admin(`/v1/channels/${key}/alerts/unmute`);
  overlay.ack(play.alertId);
  await overlay.next((f) => f.type === 'state' && f.playing === null);
  await overlay.close();
});

await check('skip stops the alert on screen and moves on', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  await overlay.ready();
  await sendEventSub(follow(id, 6));
  await sendEventSub(follow(id, 7));
  const first = await overlay.next((f) => f.type === 'play');
  const skip = `/v1/channels/${key}/alerts/skip`;
  await admin(skip, { expectedSeq: first.alertId });
  const stop = await overlay.next((f) => f.type === 'stop');
  assert.equal(stop.alertId, first.alertId);
  const second = await overlay.next((f) => f.type === 'play' && f.alertId !== first.alertId);
  assert.equal(second.event.actor.displayName, 'Viewer7');
  await assert.rejects(admin(skip, { expectedSeq: first.alertId }), /409/);
  await assert.rejects(admin(skip, { expectedSeq: null }), /400/);
  assert.equal((await getJson(`/v1/channels/${key}/state`)).playing, second.alertId);
  overlay.ack(second.alertId);
  await overlay.next((f) => f.type === 'state' && f.playing === null);
  await overlay.close();
});

await check('replay puts an old event back on screen ahead of the queue', async () => {
  const overlay = new Client(key, 'overlay');
  await overlay.opened;
  await overlay.ready();
  await admin(`/v1/channels/${key}/alerts/replay/1`);
  const play = await overlay.next((f) => f.type === 'play');
  assert.equal(play.event.seq, 1);
  assert.notEqual(play.alertId, firstAlert);
  overlay.ack(play.alertId);
  await overlay.next((f) => f.type === 'state' && f.playing === null);
  await overlay.close();
});

await check('test event route needs the owner or the admin token', async () => {
  const res = await fetch(`${BASE}/v1/channels/${key}/test-event`, { method: 'POST' });
  assert.equal(res.status, 401);
  const ok = await admin(`/v1/channels/${key}/test-event`, { kind: 'raid', name: 'Tester', amount: 42 });
  assert.equal(ok.duplicate, false);
});

await check('a percent-encoded channel key works (browsers encode the colon)', async () => {
  const state = await getJson(`/v1/channels/${encodeURIComponent(key)}/state`);
  assert.equal(typeof state.queued, 'number');
});

await check('bad channel keys are refused', async () => {
  const res = await fetch(`${BASE}/v1/channels/evil:../state`, { headers: { Authorization: `Bearer ${ADMIN}` } });
  assert.equal(res.status, 404);
});

await check('channel reads need the owner or the admin token', async () => {
  for (const path of ['state', 'events?after=0', 'history', 'summary', 'overlay', 'ws']) {
    const res = await fetch(`${BASE}/v1/channels/${key}/${path}`);
    assert.equal(res.status, 401, path);
  }
  // A client cannot claim access by sending the Worker's internal header.
  const spoof = await fetch(`${BASE}/v1/channels/${key}/state`, { headers: { 'X-Moomu-Access': 'owner' } });
  assert.equal(spoof.status, 401);
});

await check('history is newest first and filters chat from alerts', async () => {
  const all = await getJson(`/v1/channels/${key}/history?limit=500`);
  const seqs = all.events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => b - a));
  assert.equal(all.headSeq, seqs[0]);
  const alerts = await getJson(`/v1/channels/${key}/history?filter=alerts`);
  assert.ok(alerts.events.length > 0 && alerts.events.every((e) => e.kind !== 'chat'));
  const chats = await getJson(`/v1/channels/${key}/history?filter=chat`);
  assert.equal(chats.events.length, 2);
  assert.ok(chats.events.every((e) => e.kind === 'chat'));
  const older = await getJson(`/v1/channels/${key}/history?before=3&limit=1`);
  assert.deepEqual(older.events.map((e) => e.seq), [2]);
});

await check('history search matches names and messages, literally', async () => {
  const tester = await getJson(`/v1/channels/${key}/history?filter=alerts&q=tEsTeR`);
  assert.ok(tester.events.length >= 1);
  assert.ok(tester.events.every((e) => e.actor.displayName === 'Tester'));
  const viewer = await getJson(`/v1/channels/${key}/history?filter=alerts&q=${encodeURIComponent('Viewer7')}`);
  assert.deepEqual(viewer.events.map((e) => e.actor.displayName), ['Viewer7']);
  // % and _ are not wildcards.
  const wild = await getJson(`/v1/channels/${key}/history?q=${encodeURIComponent('%')}`);
  assert.equal(wild.events.length, 0);
  const blank = await getJson(`/v1/channels/${key}/history?filter=alerts&q=${encodeURIComponent('  ')}`);
  const plain = await getJson(`/v1/channels/${key}/history?filter=alerts`);
  assert.equal(blank.events.length, plain.events.length);
});

await check('alert settings: defaults, validation, switches, minimums and the view', async () => {
  const sid = randomChannelId();
  const skey = `twitch:${sid}`;
  const defaults = await getJson(`/v1/channels/${skey}/alert-settings`);
  assert.deepEqual(defaults.kinds.map((k) => k.kind),
    ['follow', 'subscriber', 'communityGift', 'cheer', 'raid', 'tip', 'redemption', 'charity', 'hypeTrain']);
  assert.ok(defaults.kinds.every((k) => k.enabled && k.durationMs === 5000));

  const post = (body) => fetch(`${BASE}/v1/channels/${skey}/alert-settings`, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const tooLong = await post({ kinds: defaults.kinds.map((k) => ({ ...k, durationMs: 60000 })) });
  assert.equal(tooLong.status, 400);
  assert.match(await tooLong.text(), /2 to 20 seconds/);

  // Uploaded media: kept by its bytes, served publicly, and an alert can use it.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c10000000049454e44ae426082', 'hex');
  const up = await fetch(`${BASE}/v1/channels/${skey}/media?name=star.png`, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/octet-stream' }, body: png,
  });
  assert.equal(up.status, 200);
  const file = await up.json();
  assert.match(file.id, /^[0-9a-f]{16}\.png$/);
  const bad = await fetch(`${BASE}/v1/channels/${skey}/media?name=x.svg`, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}` }, body: '<svg onload=alert(1)>',
  });
  assert.equal(bad.status, 400);
  const served = await fetch(`${BASE}/media/${skey}/${file.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
  const coverPath = `/v1/channels/${skey}/channel-cover`;
  const chooseCover = (cover) => fetch(BASE + coverPath, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cover }),
  });
  assert.equal((await chooseCover('0000000000000000.png')).status, 400);
  assert.equal((await chooseCover('plain')).status, 200);
  assert.equal((await chooseCover(file.id)).status, 200);
  assert.equal((await getJson(coverPath)).cover, file.id);
  const withArt = await post({ kinds: defaults.kinds.map((k) => (k.kind === 'follow' ? { ...k, image: file.id } : k)) });
  assert.equal(withArt.status, 200);
  assert.equal((await post({ kinds: defaults.kinds.map((k) => (k.kind === 'follow' ? { ...k, sound: file.id } : k)) })).status, 400, 'an image is not a sound');
  await fetch(`${BASE}/v1/channels/${skey}/media/${file.id}/delete`, { method: 'POST', headers: { Authorization: `Bearer ${ADMIN}` } });
  assert.equal((await getJson(coverPath)).cover, 'auto');
  const after = await getJson(`/v1/channels/${skey}/alert-settings`);
  assert.equal(after.kinds.find((k) => k.kind === 'follow').image, undefined, 'a deleted file leaves the alert');
  assert.equal((await fetch(`${BASE}/media/${skey}/${file.id}`)).status, 404);
  assert.equal((await post('nonsense')).status, 400);

  const kinds = defaults.kinds.map((k) => {
    if (k.kind === 'follow') return { ...k, enabled: false };
    if (k.kind === 'cheer') return { ...k, minAmount: 100, durationMs: 8000, label: 'Bits!', template: '{name} gave {amount}' };
    return k;
  });
  const saved = await post({ kinds });
  assert.equal(saved.status, 200);
  const again = await getJson(`/v1/channels/${skey}/alert-settings`);
  assert.equal(again.kinds.find((k) => k.kind === 'cheer').minAmount, 100);

  const overlay = new Client(skey, 'overlay', undefined, { headers: { Authorization: `Bearer ${ADMIN}` } });
  await overlay.opened;
  await overlay.ready();
  const follow = await admin(`/v1/channels/${skey}/test-event`, { kind: 'follow', name: 'Quiet' });
  assert.equal(follow.alert, false, 'follows are off');
  const small = await admin(`/v1/channels/${skey}/test-event`, { kind: 'cheer', name: 'Small', amount: 99 });
  assert.equal(small.alert, false, 'under the minimum');
  const big = await admin(`/v1/channels/${skey}/test-event`, { kind: 'cheer', name: 'Big', amount: 12000 });
  assert.equal(big.alert, true);
  const play = await overlay.next((f) => f.type === 'play');
  assert.equal(play.event.seq, big.seq, 'only the cheer over the minimum plays');
  assert.deepEqual(play.view, { label: 'Bits!', name: 'Big', detail: 'Big gave 12,000', durationMs: 8000, volume: 70 });
  overlay.ack(play.alertId);
  await overlay.close();
  const feed = await getJson(`/v1/channels/${skey}/history?filter=alerts`);
  assert.equal(feed.events.length, 3, 'everything still reaches the activity feed');
});

await check('a gift of 2 subs plays one alert, not three', async () => {
  const gid = randomChannelId();
  const gkey = `twitch:${gid}`;
  await sendEventSub({ subType: 'channel.subscription.gift', condition: { broadcaster_user_id: gid },
    event: { user_id: '9', user_login: 'giver', user_name: 'Giver', broadcaster_user_id: gid,
             total: 2, tier: '1000', cumulative_total: 2, is_anonymous: false } });
  for (const n of [1, 2]) {
    await sendEventSub({ subType: 'channel.subscribe', condition: { broadcaster_user_id: gid },
      event: { user_id: String(n), user_login: `r${n}`, user_name: `R${n}`, broadcaster_user_id: gid,
               tier: '1000', is_gift: true } });
  }
  const state = await getJson(`/v1/channels/${gkey}/state`);
  assert.equal(state.queued, 1);
  const sum = await getJson(`/v1/channels/${gkey}/summary`);
  assert.deepEqual(sum.counts, { communityGift: 1, giftedSub: 2 });
});

await check('summary counts by kind and adds up bits', async () => {
  const sid = randomChannelId();
  for (const bits of [100, 250]) {
    await sendEventSub({ subType: 'channel.cheer', condition: { broadcaster_user_id: sid },
      event: { is_anonymous: true, user_id: null, user_login: null, user_name: null,
               broadcaster_user_id: sid, message: 'yay', bits } });
  }
  await sendEventSub(follow(sid, 1));
  const sum = await getJson(`/v1/channels/twitch:${sid}/summary`);
  assert.equal(sum.bits, 350);
  assert.deepEqual(sum.counts, { cheer: 2, follow: 1 });
  const none = await getJson(`/v1/channels/twitch:${sid}/summary?since=${Date.now() + 60000}`);
  assert.deepEqual(none.counts, {});
});

let overlayToken;
await check('an overlay link connects as an overlay only, never as a feed', async () => {
  const { url } = await getJson(`/v1/channels/${key}/overlay`);
  assert.match(url, new RegExp(`/overlay/${key}\\?token=[0-9a-f]{48}$`));
  overlayToken = new URL(url).searchParams.get('token');
  assert.equal((await getJson(`/v1/channels/${key}/overlay`)).url, url, 'the link is stable');

  const overlay = new Client(key, 'overlay', 0, { token: overlayToken });
  await overlay.opened;
  const ready = await overlay.ready();
  // lastSeq is ignored for overlay links: no history is sent.
  assert.equal(overlay.frames.filter((f) => f.type === 'event').length, 0);
  assert.ok(ready.headSeq > 0);
  await overlay.close();

  const feed = new Client(key, 'feed', 0, { token: overlayToken });
  await feed.opened;
  const err = await feed.next((f) => f.type === 'error');
  assert.match(err.message, /only works as an overlay/);
  const closed = await feed.closed;
  assert.equal(closed.code, 4003);
  assert.equal(feed.frames.filter((f) => f.type === 'event').length, 0);
});

await check('widgets get their data, follow events live, and never play alerts', async () => {
  const post = (body) => fetch(`${BASE}/v1/channels/${key}/widget-settings`, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.deepEqual(await getJson(`/v1/channels/${key}/widget-settings`), { goal: null });
  assert.equal((await post({ goal: { title: ' ', kind: 'bits', target: 10, since: 0 } })).status, 400);
  assert.equal((await post({ goal: { title: 'Bits', kind: 'bits', target: 0, since: 0 } })).status, 400);
  const since = Date.now() - 1000;
  const saved = await post({ goal: { title: ' Sub goal ', kind: 'subs', target: 1000, since } });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).goal.title, 'Sub goal');

  const before = await getJson(`/v1/channels/${key}/state`);
  const widget = new Client(key, 'widget', 0, { token: overlayToken });
  await widget.opened;
  const data = await widget.next((f) => f.type === 'widgets');
  assert.equal(widget.frames.filter((f) => f.type === 'event').length, 0, 'no history replay');
  assert.ok(data.recent.length > 0 && data.recent.every((e) => e.kind !== 'chat' && e.kind !== 'other'));
  assert.ok(data.recent.every((e, i, a) => i === 0 || a[i - 1].seq > e.seq), 'newest first');
  assert.ok(data.chat.every((e) => e.kind === 'chat'));
  assert.ok(data.latest.some((e) => e.kind === 'follow'));
  assert.equal(new Set(data.latest.map((e) => e.kind)).size, data.latest.length, 'one per kind');
  assert.equal(data.goal.title, 'Sub goal');
  const start = data.goal.current;

  const state = await getJson(`/v1/channels/${key}/state`);
  assert.equal(state.overlaysConnected, before.overlaysConnected, 'a widget is not an alert box');

  // A gifted sub's recipient counts toward a sub goal but plays no alert of its own.
  // It comes from Twitch, because Try it tests never count toward a goal.
  await sendEventSub({ subType: 'channel.subscribe', condition: { broadcaster_user_id: id },
    event: { user_id: '7301', user_login: 'widgetfan', user_name: 'Widgetfan', broadcaster_user_id: id,
             tier: '1000', is_gift: true } });
  const live = await widget.next((f) => f.type === 'event' && f.actor?.displayName === 'Widgetfan');
  assert.equal(live.kind, 'giftedSub');
  assert.equal(widget.frames.filter((f) => f.type === 'play').length, 0);

  // Saving settings pushes fresh data to widgets on screen, with the gift counted.
  await post({ goal: { title: 'Sub goal', kind: 'subs', target: 2000, since } });
  const pushed = await widget.next((f) => f.type === 'widgets' && f.goal?.target === 2000);
  assert.equal(pushed.goal.current, start + 1);
  await post({ goal: null });
  const cleared = await widget.next((f) => f.type === 'widgets' && !f.goal);
  assert.ok(cleared);
  await widget.close();
});

await check('the overlay editor saves drafts, publishes versions and pushes the layout', async () => {
  const post = (path, body) => fetch(`${BASE}/v1/channels/${key}/scene${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: body === undefined ? '{}' : JSON.stringify(body),
  });
  const item = (id, widget, extra = {}) => ({ id, widget, x: 10.4, y: 20, w: 400, h: 120, ...extra });
  const fresh = await getJson(`/v1/channels/${key}/scene`);
  assert.deepEqual(fresh.draft, { items: [] });
  assert.equal(fresh.published, undefined);
  assert.deepEqual(fresh.versions, []);

  // Refused layouts.
  assert.equal((await post('', { items: [item('a', 'alerts'), item('b', 'alerts')] })).status, 400);
  assert.equal((await post('', { items: [item('a', 'feed'), item('a', 'chat')] })).status, 400);
  assert.equal((await post('', { items: [item('a', 'top', { kind: 'follow' })] })).status, 400);
  assert.equal((await post('', { items: [item('a b', 'goal')] })).status, 400);
  assert.equal((await post('', { items: [item('a', 'sparkles')] })).status, 400);
  assert.equal((await post('', { items: Array.from({ length: 25 }, (_, i) => item(`i${i}`, 'goal')) })).status, 400);
  // Custom code: fields must be JSON, and only one thing on a scene plays alerts.
  const custom = (id, code) => item(id, 'custom', { code: { name: 'Mine', html: '<b>hi</b>', css: '', js: '', fields: '', values: {}, alerts: false, ...code } });
  assert.equal((await post('', { items: [custom('c', { fields: 'nope' })] })).status, 400);
  assert.equal((await post('', { items: [custom('c', { alerts: true }), item('a', 'alerts')] })).status, 400);
  const withCode = await (await post('', { items: [custom('c', { alerts: true, fields: '{"x":{"type":"text","value":"1"}}' })] })).json();
  assert.equal(withCode.draft.items[0].code.alerts, true);
  const frame = await fetch(`${BASE}/overlay-frame`);
  assert.equal(frame.status, 200);
  assert.match(frame.headers.get('content-security-policy'), /sandbox allow-scripts/);
  assert.doesNotMatch(frame.headers.get('content-security-policy'), /connect-src 'none'/);
  assert.match(await frame.text(), /window\.Moomu = /);
  const sellerFrame = await fetch(`${BASE}/overlay-frame?market=1`);
  assert.equal(sellerFrame.status, 200);
  assert.equal(sellerFrame.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(sellerFrame.headers.get('cache-control'), 'no-store');
  assert.equal(sellerFrame.headers.get('x-dns-prefetch-control'), 'off');
  const isolation = sellerFrame.headers.get('content-security-policy').split(';').map(s => s.trim());
  assert.ok(isolation.includes('sandbox allow-scripts'));
  assert.ok(isolation.includes("frame-ancestors 'self'"));
  assert.ok(isolation.includes("script-src 'unsafe-inline'"));
  for (const directive of ['default-src', 'connect-src', 'media-src', 'worker-src',
    'frame-src', 'child-src', 'object-src', 'base-uri', 'form-action']) {
    assert.ok(isolation.includes(`${directive} 'none'`), `seller frame blocks ${directive}`);
  }
  assert.match(await sellerFrame.text(), /new MessageChannel\(\)/);
  await post('', { items: [] });

  // A draft is tidied and kept, but overlays do not see it yet.
  const widget = new Client(key, 'widget', 0, { token: overlayToken });
  await widget.opened;
  const first = await widget.next((f) => f.type === 'widgets');
  assert.equal(first.scene, undefined, 'nothing published yet');
  assert.ok(Array.isArray(first.top));
  const draft = { items: [item('box', 'alerts'), item('top', 'top', { x: 5000 }), item('feed', 'feed', { limit: 99 })] };
  const saved = await (await post('', draft)).json();
  assert.equal(saved.draft.items[0].x, 10);
  assert.equal(saved.draft.items[1].x, 1920 - 400);
  assert.equal(saved.draft.items[1].kind, 'cheer');
  assert.equal(saved.draft.items[2].limit, 20);
  assert.ok(saved.draftSavedAt > 0);
  assert.equal(saved.published, undefined);

  // Publishing makes version 1 and pushes it to the overlay on screen.
  const one = await (await post('/publish')).json();
  assert.equal(one.published.version, 1);
  assert.deepEqual(one.published.scene, saved.draft);
  const pushed = await widget.next((f) => f.type === 'widgets' && f.scene?.version === 1);
  assert.deepEqual(pushed.scene.scene, saved.draft);

  // A second version, then restore the first into the draft.
  await post('', { items: [item('chat', 'chat')] });
  const two = await (await post('/publish')).json();
  assert.equal(two.published.version, 2);
  assert.deepEqual(two.versions.map((v) => [v.version, v.items]), [[2, 1], [1, 3]]);
  const restored = await (await post('/restore/1')).json();
  assert.deepEqual(restored.draft, saved.draft);
  assert.equal(restored.published.version, 2, 'restoring does not publish');
  assert.equal((await post('/restore/99')).status, 404);

  await widget.close();

  // A new widget socket gets the published scene straight away.
  const again = new Client(key, 'widget', 0, { token: overlayToken });
  await again.opened;
  assert.equal((await again.next((f) => f.type === 'widgets')).scene.version, 2);
  await again.close();
});

await check('a cheer updates top labels on screen', async () => {
  // Its own channel, so the cheer's alert does not join this channel's queue.
  const tid = randomChannelId();
  const tkey = `twitch:${tid}`;
  const widget = new Client(tkey, 'widget', 0);
  await widget.opened;
  assert.deepEqual((await widget.next((f) => f.type === 'widgets')).top, []);
  // Cheers from Twitch, because Try it tests never count toward top labels.
  const cheer = (name, bits) => sendEventSub({ subType: 'channel.cheer', condition: { broadcaster_user_id: tid },
    event: { is_anonymous: false, user_id: name === 'Topfan' ? '7401' : '7402', user_login: name.toLowerCase(),
             user_name: name, broadcaster_user_id: tid, message: 'yay', bits } });
  await cheer('Small', 100);
  await cheer('Topfan', 500);
  await cheer('Topfan', 600);
  const top = await widget.next((f) => f.type === 'top' && f.top.some((t) => t.name === 'Topfan' && t.amount === 1100));
  assert.deepEqual(top.top, [{ kind: 'cheer', name: 'Topfan', amount: 1100 }], 'cheers add up per viewer');
  await widget.close();
  const again = new Client(tkey, 'widget', 0);
  await again.opened;
  assert.deepEqual((await again.next((f) => f.type === 'widgets')).top, top.top);
  await again.close();
});

await check('slurs and their disguises never reach overlays or widgets, while the dashboard still sees them', async () => {
  // Its own channel, so the follow's alert does not join this channel's queue.
  const bid = randomChannelId();
  const bkey = `twitch:${bid}`;
  // The words are kept ROT13-encoded here, as in the server's list.
  const rot13 = (s) => s.replace(/[a-z]/gi, (c) => {
    const b = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
  });
  const slur = rot13('avttre');
  const disguised = `${slur.slice(0, 3).replace('i', '1')} ${slur.slice(3).replace('e', '3')}`;
  const feed = new Client(bkey, 'feed');
  const widget = new Client(bkey, 'widget', 0);
  await Promise.all([feed.opened, widget.opened]);
  await feed.ready();
  await widget.next((f) => f.type === 'widgets');

  await sendEventSub(chatLine(bid, { text: `hey ${disguised} lol`, id: '7501', name: 'Rude' }));
  await sendEventSub(chatLine(bid, { text: 'hello chat', id: '7502', name: 'Kind' }));
  await feed.next((f) => f.type === 'event' && f.message === 'hello chat');
  await widget.next((f) => f.type === 'event' && f.message === 'hello chat');
  assert.ok(feed.frames.some((f) => f.type === 'event' && f.message?.includes(disguised)), 'the dashboard sees it');
  assert.ok(!widget.frames.some((f) => f.type === 'event' && f.actor?.displayName === 'Rude'), 'the widget never gets it');

  await sendEventSub({ subType: 'channel.follow', condition: { broadcaster_user_id: bid, moderator_user_id: bid },
    event: { user_id: '7503', user_login: `x${slur}x`, user_name: `x${slur}x`, broadcaster_user_id: bid,
             followed_at: new Date().toISOString() } });
  const shown = await widget.next((f) => f.type === 'event' && f.kind === 'follow');
  assert.equal(shown.actor.displayName, 'Someone');
  assert.equal(shown.raw, null, 'the original payload is not sent on');
  const seen = await feed.next((f) => f.type === 'event' && f.kind === 'follow');
  assert.equal(seen.actor.displayName, `x${slur}x`);

  const again = new Client(bkey, 'widget', 0);
  await again.opened;
  const data = await again.next((f) => f.type === 'widgets');
  assert.deepEqual(data.chat.map((e) => e.message), ['hello chat']);
  assert.ok(data.latest.concat(data.recent).filter((e) => e.kind === 'follow').every((e) => e.actor.displayName === 'Someone'));
  await Promise.all([feed.close(), widget.close(), again.close()]);
});

await check('a wrong overlay token is refused', async () => {
  const bad = new Client(key, 'overlay', undefined, { token: 'f'.repeat(48) });
  await assert.rejects(bad.opened);
});

await check('a new overlay link disconnects the old one and refuses it', async () => {
  const overlay = new Client(key, 'overlay', undefined, { token: overlayToken });
  await overlay.opened;
  await overlay.ready();
  const { url } = await admin(`/v1/channels/${key}/overlay/rotate`);
  const closed = await overlay.closed;
  assert.equal(closed.code, 4001);
  const fresh = new URL(url).searchParams.get('token');
  assert.notEqual(fresh, overlayToken);
  const old = new Client(key, 'overlay', undefined, { token: overlayToken });
  await assert.rejects(old.opened);
  const ok = new Client(key, 'overlay', undefined, { token: fresh });
  await ok.opened;
  await ok.ready();
  await ok.close();
});

// ---------- signing in with Twitch (needs `npm run dev:test`) ----------

let fake = null;
try {
  fake = await startFakeTwitch();
} catch (e) {
  console.log(`note  could not start the fake Twitch on :${FAKE_PORT} (${e.message})`);
}
const probe = await fetch(`${BASE}/auth/twitch/start`, { redirect: 'manual' });
const usesFake = (probe.headers.get('location') || '').startsWith(`http://localhost:${FAKE_PORT}/`);
if (!fake || !usesFake) {
  console.log('skip  sign in checks: start the Worker with `npm run dev:test` to run them');
} else {
  const cookieOf = (res, name) => {
    const c = res.headers.getSetCookie().find((x) => x.startsWith(name + '='));
    return c ? c.split(';')[0].slice(name.length + 1) : null;
  };
  const ownKey = `twitch:${FAKE_USER.id}`;

  /** The browser's trip: start, Twitch approves, callback. Returns the callback response. */
  async function signIn() {
    const start = await fetch(`${BASE}/auth/twitch/start`, { redirect: 'manual' });
    const state = cookieOf(start, 'moomu_oauth');
    const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
    return fetch(approve.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${state}` } });
  }

  const signInAs = async (user) => {
    fake.state.as = user;
    try { return cookieOf(await signIn(), 'moomu_session'); } finally { fake.state.as = null; }
  };
  // MOOMU_OPERATOR_IDS in wrangler.toml.
  const runner = { id: '122720786', login: 'runner', display_name: 'Runner', profile_image_url: '' };
  fake.state.users.set(runner.login, runner);

  let session;
  const asOwner = (extra = {}) => ({ Cookie: `moomu_session=${session}`, ...extra });

  await check('sign in starts on Twitch with the right scopes and a state cookie', async () => {
    const res = await fetch(`${BASE}/auth/twitch/start`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get('location'));
    assert.equal(loc.pathname, '/oauth2/authorize');
    assert.equal(loc.searchParams.get('client_id'), 't9z14i1qdp044der47bq7lpu5w0eru');
    assert.equal(loc.searchParams.get('redirect_uri'), `${BASE}/auth/twitch/callback`);
    assert.equal(loc.searchParams.get('scope'),
      'moderator:read:followers channel:read:subscriptions bits:read user:read:chat user:bot channel:bot');
    const state = cookieOf(res, 'moomu_oauth');
    assert.match(state, /^[0-9a-f]{32}$/);
    assert.equal(loc.searchParams.get('state'), state);
    assert.match(res.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
  });

  await check('a callback with the wrong state or a cancel goes back with a reason', async () => {
    const wrong = await fetch(`${BASE}/auth/twitch/callback?code=x&state=abc`,
      { redirect: 'manual', headers: { Cookie: 'moomu_oauth=def' } });
    assert.equal(wrong.headers.get('location'), '/?signin=expired&from=twitch');
    const none = await fetch(`${BASE}/auth/twitch/callback?code=x&state=abc`, { redirect: 'manual' });
    assert.equal(none.headers.get('location'), '/?signin=expired&from=twitch');
    const cancel = await fetch(`${BASE}/auth/twitch/callback?error=access_denied&state=abc`, { redirect: 'manual' });
    assert.equal(cancel.headers.get('location'), '/?signin=denied&from=twitch');
    assert.equal(fake.state.tokenRequests.filter((r) => r.grant_type === 'authorization_code').length, 0);
  });

  await check('the chat bot answers commands, with levels, cooldowns and counts', async () => {
    const bid = randomChannelId();
    const bkey = `twitch:${bid}`;
    const path = `/v1/channels/${bkey}/bot`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === bid);
    const say = (text, who = {}) => sendEventSub(chatLine(bid, { text, ...who }));

    assert.equal((await fetch(`${BASE}${path}`)).status, 401, 'owner only');
    const fresh = await getJson(path);
    assert.equal(fresh.settings.enabled, false);
    assert.deepEqual(fresh.settings.commands.map((c) => c.name), ['lurk']);
    assert.ok(fresh.builtins.some((b) => b.name === 'followage'), 'built-in commands are listed');
    assert.deepEqual(fresh.sender, { kind: 'streamer', id: bid });

    await say('!lurk');
    assert.equal(sent().length, 0, 'the bot is off until turned on');

    const hello = { name: '!Hello', aliases: ['hi'], reply: 'Hi ${user}, you are visitor ${count}! ${touser}', cooldown: 30 };
    assert.equal((await post(path, { enabled: true, commands: [{ ...hello, reply: '${nope}' }] })).status, 400);
    assert.equal((await post(path, { enabled: true, commands: [hello, { ...hello, name: 'hi' }] })).status, 400);
    const saved = await (await post(path, { enabled: true, commands: [...fresh.settings.commands, hello] })).json();
    assert.equal(saved.settings.commands[1].name, 'hello');

    await say('!HI @Juniper');
    assert.deepEqual(sent().map((m) => [m.sender_id, m.message]), [[bid, 'Hi Maple, you are visitor 1! Juniper']]);
    await say('!hello', { id: '7002', name: 'Hazel' });
    assert.equal(sent().length, 1, 'cooldown');
    await say('!hello', { id: '7003', name: 'Modly', badges: ['moderator'] });
    assert.equal(sent().at(-1).message, 'Hi Modly, you are visitor 2! Modly', 'moderators skip cooldowns');

    await say('!so @Rowan', { id: '7004', name: 'Viper', badges: ['vip', 'subscriber'] });
    assert.equal(sent().length, 2, 'shoutouts are for moderators');
    fake.state.users.set('rowan', { id: '8201', login: 'rowan', display_name: 'Rowan' });
    await say('!so @Rowan', { id: '7003', name: 'Modly', badges: ['moderator'] });
    const shout = 'Go show Rowan some love at twitch.tv/rowan. They were last playing Just Chatting.';
    assert.equal(sent().at(-1).message, shout);

    // The streamer's own account sends the replies, so their echo must not count.
    await say(shout, { id: bid, name: 'Streamer' });
    await say('!nothing here');
    await say('hello !lurk');
    assert.equal(sent().length, 3);
    await say('!lurk', { id: bid, name: 'Streamer' });
    assert.equal(sent().at(-1).message, 'Streamer is lurking. Enjoy the stream!');

    // Counts are the server's: a save cannot reset or forge them.
    const now = await getJson(path);
    assert.equal(now.settings.commands[1].count, 2);
    const forged = await (await post(path, { ...now.settings, commands: now.settings.commands.map((c) => ({ ...c, count: 999 })) })).json();
    assert.equal(forged.settings.commands[1].count, 2);

    // The sandbox answers without sending.
    const tryIt = async (body) => (await post(`${path}/try`, body)).json();
    assert.deepEqual(await tryIt({ message: '!hello there', level: 'everyone' }),
      { reply: 'Hi Maple, you are visitor 3! there', command: 'hello' });
    assert.deepEqual(await tryIt({ message: '!hello', level: 'everyone', user: 'Rowan' }),
      { reply: 'Hi Rowan, you are visitor 3! Rowan', command: 'hello' });
    assert.deepEqual(await tryIt({ message: '!so x', level: 'subscriber' }), { skip: 'level', command: 'so' });
    assert.deepEqual(await tryIt({ message: 'hi', level: 'everyone' }), { skip: 'notACommand' });
    assert.deepEqual(await tryIt({ message: '!zzz', level: 'everyone' }), { skip: 'unknown' });
    const draft = { enabled: true, commands: [{ name: 'dice', reply: 'You rolled ${random.6-6}' }] };
    assert.deepEqual(await tryIt({ message: '!dice', level: 'everyone', settings: draft }), { reply: 'You rolled 6', command: 'dice' });
    assert.equal((await post(`${path}/try`, { message: '!x', level: 'everyone', settings: { commands: [{ name: 'a b', reply: 'x' }] } })).status, 400);
    assert.equal(sent().length, 4, 'the sandbox sends nothing');

    // Turned off, it stays quiet.
    await post(path, { ...now.settings, enabled: false });
    await say('!lurk');
    assert.equal(sent().length, 4);
  });

  await check('chat alerts post the lines that are on, and a mass gift hides its single gifts', async () => {
    const cid = randomChannelId();
    const path = `/v1/channels/twitch:${cid}/chat-alerts`;
    const post = (body) => fetch(`${BASE}${path}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === cid).map((m) => m.message);
    const view = await getJson(path);
    assert.equal(Object.keys(view.settings.alerts).length, 43);
    assert.ok(Object.values(view.settings.alerts).every((a) => !a.enabled), 'everything starts off');
    const on = (ids) => ({ ...view.settings, alerts: Object.fromEntries(Object.entries(view.settings.alerts)
      .map(([id, a]) => [id, { ...a, enabled: ids.includes(id) }])) });
    const bad = await post({ ...on([]), alerts: { ...view.settings.alerts, raid: { enabled: true, message: '${nope}' } } });
    assert.equal(bad.status, 400);
    assert.equal((await post(on(['follow', 'mass_1', 'gift_1', 'raid']))).status, 200);

    const note = (notice_type, extra) => sendEventSub({
      subType: 'channel.chat.notification',
      condition: { broadcaster_user_id: cid, user_id: cid },
      event: { broadcaster_user_id: cid, chatter_user_id: '55', chatter_user_login: 'gus', chatter_user_name: 'Gus',
               chatter_is_anonymous: false, notice_type, message_id: randomUUID(), message: { text: '', fragments: [] },
               ...extra },
    });
    await note('community_sub_gift', { community_sub_gift: { id: 'c1', total: 5, sub_tier: '1000' } });
    await note('sub_gift', { sub_gift: { sub_tier: '1000', recipient_user_name: 'Rae', community_gift_id: 'c1' } });
    await note('sub_gift', { sub_gift: { sub_tier: '1000', recipient_user_name: 'Lou', community_gift_id: null } });
    const f = follow(cid, 3, `dup-follow-${cid}`);
    await sendEventSub(f);
    await sendEventSub(f);
    await sendEventSub({ subType: 'channel.raid', condition: { to_broadcaster_user_id: cid },
      event: { from_broadcaster_user_id: '9', from_broadcaster_user_login: 'r', from_broadcaster_user_name: 'R',
               to_broadcaster_user_id: cid, to_broadcaster_user_login: 'me', to_broadcaster_user_name: 'Me', viewers: 4 } });
    assert.deepEqual(sent(), ['Gus just gifted 5 subs!', 'Gus just gifted a sub to Lou!',
      'Viewer3 just followed the stream!'], 'a retried follow and a raid under 5 viewers say nothing');
  });

  await check('counters and quotes answer in chat, and only moderators change them', async () => {
    const cid = randomChannelId();
    const path = `/v1/channels/twitch:${cid}/bot`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === cid).map((m) => m.message);
    const say = (text, who = {}) => sendEventSub(chatLine(cid, { text, ...who }));
    const mod = { id: '7101', name: 'Modly', badges: ['moderator'] };

    const base = (await getJson(path)).settings;
    assert.deepEqual(base.quotes, { enabled: true, addLevel: 'moderator' });
    assert.match(await (await post(path, { ...base, counters: [{ name: 'lurk' }] })).text(), /both a command and a counter/);
    const saved = await (await post(path, { ...base, enabled: true, counters: [{ name: '!Deaths' }] })).json();
    assert.deepEqual(saved.settings.counters, [{ name: 'deaths', label: 'Deaths', value: 0, enabled: true }]);

    await say('!deaths');
    await say('!deaths +');
    assert.deepEqual(sent(), ['Deaths: 0'], 'viewers only see it, and not twice in 5 seconds');
    await say('!deaths +', mod);
    await say('!deaths = 10', mod);
    assert.deepEqual(sent().slice(1), ['Deaths: 1', 'Deaths: 10']);
    const now = await getJson(path);
    assert.equal(now.settings.counters[0].value, 10);
    const forged = await (await post(path, { ...now.settings, counters: [{ ...now.settings.counters[0], value: 999 }] })).json();
    assert.equal(forged.settings.counters[0].value, 10, 'a settings save keeps the value');
    const set = await (await post(`${path}/counters/deaths/set`, { value: 3 })).json();
    assert.equal(set.settings.counters[0].value, 3);
    assert.equal((await post(`${path}/counters/nope/set`, { value: 3 })).status, 404);

    await say('!quote');
    assert.equal(sent().at(-1), 'No quotes yet. Moderators can add one with !addquote.');
    const before = sent().length;
    await say('!addquote I am not a moderator');
    assert.equal(sent().length, before, 'viewers cannot add quotes');
    await say('!addquote "Never again"', mod);
    assert.equal(sent().at(-1), 'Added quote #1.');
    await say('!quote 1', mod);
    assert.match(sent().at(-1), /^#1: "Never again" \(This channel, \d{4}-\d{2}-\d{2}\)$/);
    await say('!quote 7', mod);
    assert.equal(sent().at(-1), 'There is no quote #7.');

    const second = await (await post(`${path}/quotes`, { text: 'Second', by: 'Rowan', game: 'Celeste' })).json();
    assert.equal(second.id, 2);
    assert.equal((await post(`${path}/quotes`, { text: '  ' })).status, 400);
    const edited = await (await post(`${path}/quotes/2`, { text: 'Second, edited', by: 'Rowan', game: 'Celeste' })).json();
    assert.equal(edited.text, 'Second, edited');
    assert.equal((await post(`${path}/quotes/2/delete`)).status, 200);
    await say('!addquote third', mod);
    assert.equal(sent().at(-1), 'Added quote #3.', 'numbers are never reused');
    const back = await (await post(`${path}/quotes`, { ...edited, id: 2 })).json();
    assert.equal(back.id, 2, 'Undo puts a quote back under its number');
    await say('!quote celeste', mod);
    assert.match(sent().at(-1), /^#2: "Second, edited" \(Rowan, Celeste, /);
    assert.deepEqual((await getJson(`${path}/quotes`)).quotes.map((q) => q.id), [1, 2, 3]);

    const tryIt = async (body) => (await post(`${path}/try`, body)).json();
    assert.deepEqual(await tryIt({ message: '!deaths +', level: 'moderator' }), { reply: 'Deaths: 4', command: 'deaths' });
    assert.equal((await getJson(path)).settings.counters[0].value, 3, 'the test chat changes nothing');
    assert.deepEqual(await tryIt({ message: '!addquote x', level: 'everyone' }), { skip: 'level', command: 'addquote' });
    assert.deepEqual(await tryIt({ message: '!addquote x', level: 'moderator' }), { reply: 'Added quote #4.', command: 'addquote' });

    await say('!delquote 1', mod);
    assert.equal(sent().at(-1), 'Quote #1 removed.');
    await post(path, { ...(await getJson(path)).settings, quotes: { enabled: false, addLevel: 'moderator' } });
    const quiet = sent().length;
    await say('!quote', mod);
    assert.equal(sent().length, quiet, 'quotes can be turned off');
  });

  /** The stream going live or offline. */
  const streamState = (cid, online, login = 'pointstester', name = 'PointsTester') => sendEventSub({
    subType: online ? 'stream.online' : 'stream.offline', condition: { broadcaster_user_id: cid },
    event: { id: randomUUID(), broadcaster_user_id: cid, broadcaster_user_login: login,
             broadcaster_user_name: name, type: 'live', started_at: new Date().toISOString() },
  });
  /** Wait until `fn` returns something truthy, for up to `ms`. */
  const until = async (fn, ms = 12_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v || Date.now() > end) return v;
      await sleep(250);
    }
  };

  await check('shoutouts: !so, raiders and listed streamers, once a stream', async () => {
    const sid = randomChannelId();
    const base = `/v1/channels/twitch:${sid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === sid).map((m) => m.message);
    const raid = (id, login, viewers) => sendEventSub({ subType: 'channel.raid', condition: { to_broadcaster_user_id: sid },
      event: { from_broadcaster_user_id: id, from_broadcaster_user_login: login, from_broadcaster_user_name: login[0].toUpperCase() + login.slice(1),
               to_broadcaster_user_id: sid, to_broadcaster_user_login: 'me', to_broadcaster_user_name: 'Me', viewers } });
    fake.state.users.set('ashgrove', { id: '8202', login: 'ashgrove', display_name: 'Ashgrove' });
    const ash = { id: '8202', name: 'Ashgrove' };

    const view = await getJson(`${base}/bot`);
    assert.deepEqual(view.shoutout.settings, { message: 'Go show ${name} some love at ${link}. They were last playing ${game}.',
      native: true, onRaid: false, minRaiders: 1, streamers: [] });
    assert.ok(view.builtins.some((b) => b.name === 'so' && b.aliases.includes('shoutout')));
    assert.equal((await post(`${base}/bot/shoutout`, { ...view.shoutout.settings, message: 'Hi ${user}' })).status, 400);
    assert.equal((await post(`${base}/bot/shoutout`, { ...view.shoutout.settings, streamers: ['two words'] })).status, 400);
    await post(`${base}/bot`, { ...view.settings, enabled: true });
    const saved = await (await post(`${base}/bot/shoutout`,
      { ...view.shoutout.settings, onRaid: true, minRaiders: 5, streamers: ['@AshGrove', 'ashgrove'] })).json();
    assert.deepEqual(saved.shoutout.settings.streamers, ['ashgrove']);

    // The test chat says the line and sends nothing.
    const tried = await (await post(`${base}/bot/try`, { message: '!shoutout @ashgrove', level: 'moderator' })).json();
    assert.deepEqual(tried, { reply: 'Go show Ashgrove some love at twitch.tv/ashgrove. They were last playing Just Chatting.', command: 'shoutout' });
    assert.match((await (await post(`${base}/bot/try`, { message: '!so @nobody_here', level: 'moderator' })).json()).reply, /no one called nobody_here/);

    await raid('8203', 'tinyraid', 3);
    await sendEventSub(chatLine(sid, { text: 'hi all', ...ash }));
    assert.deepEqual(sent(), [], 'a small raid, and a listed streamer while offline, get nothing');

    await raid('8202', 'ashgrove', 12);
    assert.deepEqual(sent(), ['Go show Ashgrove some love at twitch.tv/ashgrove. They were last playing Just Chatting.']);

    await streamState(sid, true);
    await sendEventSub(chatLine(sid, { text: 'hello again', ...ash }));
    assert.equal(sent().length, 2, 'the raid was before this stream, so their first line here gets one');
    await sendEventSub(chatLine(sid, { text: 'still here', ...ash }));
    assert.equal(sent().length, 2, 'once a stream');
    // Live, so Twitch's own shoutout was tried; this channel has not allowed it.
    assert.equal((await getJson(`${base}/bot`)).shoutout.native, 'missing');
  });

  await check('!translate puts a replied-to line into English or a named language', async () => {
    const tid = randomChannelId();
    const base = `/v1/channels/twitch:${tid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === tid);
    const last = () => sent().at(-1)?.message;
    const ann = { parent_message_id: 'p-ann', parent_message_body: 'hola a todos catJAM https://x.com/a', parent_user_id: '8301',
                  parent_user_login: 'ann', parent_user_name: 'Ann' };
    const mod = { id: '7003', name: 'Modly', badges: ['moderator'] };
    const say = (text, who = {}) => sendEventSub(chatLine(tid, { text, ...who }));

    const view = await getJson(`${base}/bot`);
    assert.deepEqual(view.translate.settings, { aliases: ['tr', 'english'], engine: 'free' });
    const b = view.builtins.find((x) => x.name === 'translate');
    assert.ok(b, 'listed with the built-in commands');
    assert.ok(view.settings.builtins.find((x) => x.name === 'translate').enabled, 'on in a new channel');
    assert.equal((await post(`${base}/bot/translate`, { aliases: ['so'], engine: 'free' })).status, 400, 'aliases keep off other built-ins');
    assert.equal((await post(`${base}/bot/translate`, { aliases: ['two words'], engine: 'free' })).status, 400);
    await post(`${base}/bot`, { ...view.settings, enabled: true });

    // Twitch puts the @name of whoever is replied to in front of a reply.
    await say('@Ann !translate', { reply: ann });
    assert.equal(last(), 'Ann (Spanish): Hello everyone');
    assert.equal(sent().at(-1).reply_parent_message_id, 'p-ann', 'threaded under the translated line');
    await say('@Ann !tr', { id: '7002', name: 'Hazel', reply: ann });
    assert.equal(sent().length, 1, 'the cooldown holds for viewers');
    await say('@Ann !tr french', { ...mod, reply: ann });
    assert.equal(last(), 'Ann (Spanish → French): Bonjour à tous');
    await say('!english to fr', { ...mod, reply: ann });
    assert.equal(last(), 'Ann (Spanish → French): Bonjour à tous', 'codes and "to" work too');
    await say('@Ann !tr klingon', { ...mod, reply: ann });
    assert.match(last(), /don't know a language called "klingon"/);
    await say('@Ann !tr', { ...mod, reply: { ...ann, parent_message_body: 'good morning chat' } });
    assert.equal(last(), "That's already in English.");
    await say('@Ann !tr', { ...mod, reply: { ...ann, parent_message_body: 'Kappa https://x.com' } });
    assert.match(last(), /nothing to translate there/);
    await say('@Ann thanks', { ...mod, reply: ann });
    assert.equal(sent().length, 6, 'a reply without a command is left alone');

    // Without a reply, the words after the command.
    await say('!translate hola amigos', mod);
    assert.equal(last(), 'Modly (Spanish): Hello everyone');
    assert.equal(sent().at(-1).reply_parent_message_id, undefined);
    await say('!translate', mod);
    assert.match(last(), /^Reply to a message with !translate/);

    // The test chat, and the streamer's own aliases.
    const tried = await (await post(`${base}/bot/try`, { message: '!tr hola', level: 'everyone' })).json();
    assert.deepEqual(tried, { reply: 'Maple (Spanish): Hello everyone', command: 'tr' });
    const saved = await (await post(`${base}/bot/translate`, { aliases: ['!TL', 'tl'], engine: 'free' })).json();
    assert.deepEqual(saved.translate.settings.aliases, ['tl']);
    const before = sent().length;
    await say('!tr hola', mod);
    assert.equal(sent().length, before, 'a removed alias no longer answers');
    await say('!tl hola', mod);
    assert.equal(last(), 'Modly (Spanish): Hello everyone');

    // The streamer's !ask AI, when they choose it.
    const key = 'sk-or-v1-' + 'a'.repeat(40);
    assert.equal((await post(`${base}/bot/ask`, { provider: 'openrouter', model: '', instructions: '', answerOffline: true, key })).status, 200);
    await post(`${base}/bot/translate`, { aliases: ['tl'], engine: 'ai' });
    await say('!tl hola', mod);
    assert.equal(last(), 'Modly (Spanish): Hello from the AI');
    await say('!tl good morning', mod);
    assert.equal(last(), "That's already in English.");
    const atAi = sent().length;

    // Turned off, it stays quiet.
    const off = await getJson(`${base}/bot`);
    await post(`${base}/bot`, { ...off.settings, builtins: off.settings.builtins.map((x) => (x.name === 'translate' ? { ...x, enabled: false } : x)) });
    await say('@Ann !translate', { ...mod, reply: ann });
    assert.equal(sent().length, atAi);
  });

  await check('the AI chatbot keeps !ask and replies to the bot on their own switches', async () => {
    const cid = randomChannelId();
    const base = `/v1/channels/twitch:${cid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === cid).map((m) => m.message);
    const mod = { id: '7103', name: 'Modly', badges: ['moderator'] };
    const say = (text) => sendEventSub(chatLine(cid, { text, ...mod }));
    const setAsk = async (on) => {
      const v = await getJson(`${base}/bot`);
      return (await post(`${base}/bot`, { ...v.settings, enabled: true, builtins: v.settings.builtins.map((x) => (x.name === 'ask' ? { ...x, enabled: on } : x)) })).json();
    };

    // A new channel: replies follow !ask's switch as they did before, then stay put.
    const view = await getJson(`${base}/bot`);
    const askOn = view.settings.builtins.find((x) => x.name === 'ask').enabled;
    assert.deepEqual(view.chatbot, { aliases: [], mentions: askOn });
    assert.equal((await post(`${base}/bot/chatbot`, { aliases: ['so'], mentions: true })).status, 400, 'aliases keep off other built-ins');
    assert.equal((await post(`${base}/bot/chatbot`, { aliases: ['tr'], mentions: true })).status, 400, 'and off !translate');
    assert.equal((await post(`${base}/bot/chatbot`, { aliases: ['two words'], mentions: true })).status, 400);
    const saved = await (await post(`${base}/bot/chatbot`, { aliases: ['!AI', 'ai', 'ask'], mentions: false })).json();
    assert.deepEqual(saved.chatbot, { aliases: ['ai'], mentions: false });
    assert.equal((await post(`${base}/bot/translate`, { aliases: ['ai'], engine: 'free' })).status, 400, '!translate keeps off !ask\'s names');

    // The other name answers like !ask.
    const key = 'sk-or-v1-' + 'b'.repeat(40);
    assert.equal((await post(`${base}/bot/ask`, { provider: 'openrouter', model: '', instructions: '', answerOffline: true, key })).status, 200);
    await setAsk(true);
    await say('!ai what is a fern');
    assert.equal(sent().at(-1), '@Modly SAME');
    const tried = await (await post(`${base}/bot/try`, { message: '!ai hi', level: 'everyone' })).json();
    assert.equal(tried.command, 'ai');
    assert.equal(tried.reply, '@Maple SAME');

    // !ask off leaves the replies switch alone, and the other way round.
    const off = await setAsk(false);
    assert.deepEqual(off.chatbot, { aliases: ['ai'], mentions: false });
    const before = sent().length;
    await say('!ai hello');
    await say('!ask hello');
    assert.equal(sent().length, before, '!ask and its other names stay quiet');
    const replies = await (await post(`${base}/bot/chatbot`, { aliases: ['ai'], mentions: true })).json();
    assert.equal(replies.chatbot.mentions, true);
    assert.equal(replies.settings.builtins.find((x) => x.name === 'ask').enabled, false);
    const on = await setAsk(true);
    assert.equal(on.chatbot.mentions, true);
  });

  await check('a stream gets a summary when it ends', async () => {
    const rid = randomChannelId();
    const spath = `/v1/channels/twitch:${rid}/streams`;
    assert.deepEqual(await getJson(spath), { live: null, past: [] });
    await streamState(rid, true);
    await sendEventSub(chatLine(rid, { text: 'hello', id: '9101', name: 'Rowan' }));
    await sendEventSub(chatLine(rid, { text: 'again', id: '9101', name: 'Rowan' }));
    await sendEventSub(chatLine(rid, { text: 'hi', id: '9102', name: 'Hazel' }));
    const live = await until(async () => { const v = await getJson(spath); return v.live?.chatLines === 3 && v; });
    assert.ok(live, 'the live stream counts as it goes');
    assert.equal(live.live.chatters, 2);
    assert.deepEqual(live.live.topChatter, { name: 'Rowan', amount: 2 });
    await streamState(rid, false);
    const done = await until(async () => { const v = await getJson(spath); return v.past.length === 1 && v; });
    assert.ok(done, 'the ended stream is kept');
    assert.equal(done.live, null);
    assert.equal(done.past[0].chatLines, 3);
    assert.ok(done.past[0].endedAt >= done.past[0].startedAt);
  });

  await check('Overlay fonts stay served to sandboxed frames', async () => {
    for (const f of ['/fonts/inter-latin-wght.woff2', '/fonts/stack-sans-headline-600.woff2', '/fonts/geist-mono-wght.woff2']) {
      const r = await fetch(`${BASE}${f}`);
      assert.equal(r.status, 200, f);
      assert.equal(r.headers.get('content-type'), 'font/woff2', f);
      assert.equal(r.headers.get('access-control-allow-origin'), '*', f);
    }
  });

  await check('Root-level site pictures are files, not channel pages', async () => {
    for (const f of ['/moomubot.png', '/mod-badge.png', '/apple-touch-icon.png']) {
      const r = await fetch(`${BASE}${f}`);
      assert.equal(r.status, 200, f);
      assert.equal(r.headers.get('content-type'), 'image/png', f);
    }
  });

  await check('Discord gets one go-live post, a test post, and never the webhook token', async () => {
    const did = randomChannelId();
    const dpath = `/v1/channels/twitch:${did}/discord`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const hookId = String(4100000000 + Math.floor(Math.random() * 1e8));
    const token = 'tok_' + randomUUID().replaceAll('-', '');

    const first = await getJson(dpath);
    assert.equal(first.connected, false);
    assert.equal((await post(`${dpath}/webhook`, { url: 'https://example.com/api/webhooks/1/abc' })).status, 400);
    const linked = await (await post(`${dpath}/webhook`, { url: `https://discord.com/api/webhooks/${hookId}/${token}` })).json();
    assert.equal(linked.connected, true);
    assert.ok(!JSON.stringify(linked).includes(token), 'the token never comes back');
    assert.deepEqual(linked.roles.map((r) => r.name), ['Mods', 'Stream pings'], 'roles for people, highest first');

    const before = (await (await fetch(`http://localhost:${FAKE_PORT}/_test/discord`)).json()).length;
    assert.equal((await post(`${dpath}/test`)).status, 200);
    const all = async () => (await (await fetch(`http://localhost:${FAKE_PORT}/_test/discord`)).json()).slice(before);
    assert.equal((await all()).length, 1, 'one test post');
    assert.deepEqual((await all())[0].allowed_mentions, { parse: [] }, 'a test post pings nobody');

    await post(`${dpath}/settings`, { ...linked.settings, message: '{name} is live: {title}', mention: 'here' });
    await streamState(did, true);
    const live = await until(async () => (await all()).length === 2 && (await all())[1]);
    assert.ok(live, 'going live posts once');
    assert.match(live.content, /^@here PointsTester is live/);
    assert.deepEqual(live.allowed_mentions, { parse: ['everyone'] });
    assert.equal(live.embeds[0].footer.text, 'Live now');
    await streamState(did, true);
    await sleep(500);
    assert.equal((await all()).length, 2, 'a repeat online event does not post again');

    const roled = await (await post(`${dpath}/settings`, { ...linked.settings, mention: 'role', mentionRole: '611', recapMessage: 'GG {name}' })).json();
    assert.equal(roled.settings.mentionRole, '611');
    assert.equal(roled.settings.recapMessage, 'GG {name}');
    const odd = await (await post(`${dpath}/settings`, { ...linked.settings, mention: 'role', mentionRole: '@everyone' })).json();
    assert.equal(odd.settings.mention, 'none', 'a role that is not a role id pings nobody');

    // New YouTube videos can go to a channel of their own.
    assert.equal(odd.youtube, null, 'no YouTube channel is linked');
    assert.equal(odd.videoHook, null);
    const videoHook = String(Number(hookId) + 1);
    const vtoken = 'tok_' + randomUUID().replaceAll('-', '');
    const withVideo = await (await post(`${dpath}/videos/webhook`, { url: `https://discord.com/api/webhooks/${videoHook}/${vtoken}` })).json();
    assert.ok(withVideo.videoHook, 'the video channel is connected');
    assert.ok(!JSON.stringify(withVideo).includes(vtoken), 'its token never comes back either');
    const vs = await (await post(`${dpath}/settings`, { ...withVideo.settings, videos: true, videoOwnChannel: true, videoMessage: 'New: {title}', videoMention: 'role', videoMentionRole: '613' })).json();
    assert.equal(vs.settings.videoMentionRole, '613');
    assert.deepEqual(vs.videoRoles.map((r) => r.name), ['Mods', 'Stream pings']);
    const n = (await all()).length;
    const rejected = await post(`${dpath}/videos/test`);
    assert.equal(rejected.status, 502);
    assert.match(await rejected.text(), /connect YouTube/);
    assert.equal((await all()).length, n, 'never send an unrelated fallback video');
    const excluded = await (await post(`${dpath}/settings`, { ...vs.settings, platforms: ['kick'] })).json();
    assert.deepEqual(excluded.settings.platforms, ['kick']);
    assert.equal((await post(`${dpath}/test`)).status, 502, 'no fallback to Twitch');
    await streamState(did, true);
    await sleep(400);
    assert.equal((await all()).length, n, 'an excluded platform cannot start the announcement');
    const gone = await (await post(`${dpath}/videos/disconnect`)).json();
    assert.equal(gone.videoHook, null);
    assert.equal(gone.connected, true, 'the go-live channel stays');
  });

  await check('loyalty points pay viewers while live, and chat can check and move them', async () => {
    const lid = randomChannelId();
    const path = `/v1/channels/twitch:${lid}/loyalty`;
    const botPath = `/v1/channels/twitch:${lid}/bot`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === lid).map((m) => m.message);
    const say = (text, who) => sendEventSub(chatLine(lid, { text, ...who }));
    const ev = (subType, event) => sendEventSub({ subType, condition: { broadcaster_user_id: lid },
      event: { broadcaster_user_id: lid, broadcaster_user_login: 'pointstester', broadcaster_user_name: 'PointsTester', ...event } });
    const balance = async (login) => (await getJson(`${path}/viewers?q=${login}`)).viewers.find((v) => v.login === login)?.balance ?? 0;
    const hazel = { id: '8001', name: 'Hazel' };
    const mod = { id: '8009', name: 'Modly', badges: ['moderator'] };

    const first = await getJson(path);
    assert.equal(first.settings.enabled, false);
    assert.equal(first.permission, 'missing');
    assert.equal(first.viewers, 0);
    assert.equal((await post(path, { ...first.settings, name: '<b>' })).status, 400);
    const saved = await (await post(path, { ...first.settings, enabled: true, name: ' Leaves ', give: true })).json();
    assert.equal(saved.settings.name, 'leaves');
    await post(botPath, { ...(await getJson(botPath)).settings, enabled: true });

    // Bonuses arrive whether or not the stream is live.
    await say('hello', hazel);
    const followed = { user_id: '8002', user_login: 'rowan', user_name: 'Rowan', followed_at: new Date().toISOString() };
    await ev('channel.follow', followed);
    await ev('channel.follow', followed);
    await ev('channel.subscribe', { user_id: '8002', user_login: 'rowan', user_name: 'Rowan', tier: '1000', is_gift: false });
    await ev('channel.cheer', { is_anonymous: false, user_id: '8001', user_login: 'hazel', user_name: 'Hazel', message: 'yay', bits: 250 });
    await ev('channel.subscription.gift', { user_id: '8003', user_login: 'giver', user_name: 'Giver', total: 2, tier: '1000', is_anonymous: false });
    await ev('channel.subscribe', { user_id: '8004', user_login: 'lucky', user_name: 'Lucky', tier: '1000', is_gift: true });
    assert.equal(await balance('rowan'), 300, 'one follow bonus, however often they follow');
    assert.equal(await balance('hazel'), 100, '250 bits pay for two hundreds');
    assert.equal(await balance('giver'), 200);
    assert.equal(await balance('lucky'), 0, 'a gifted sub pays the gifter');

    // Live: who chatted since going live earns watch and chat points.
    await streamState(lid, true);
    await say('first!', hazel);
    assert.ok(await until(async () => (await balance('hazel')) === 115), 'Hazel was paid for watching and chatting');
    await streamState(lid, false);
    assert.equal(await balance('rowan'), 300, 'without the chatter list, quiet viewers are not seen');

    await say('!points', hazel);
    assert.equal(sent().at(-1), 'Hazel has 115 leaves (rank 3).');
    await say('!leaves @Rowan', { id: '8005', name: 'Ash' });
    assert.equal(sent().at(-1), 'Rowan has 300 leaves (rank 1).');
    await say('!top', mod);
    assert.equal(sent().at(-1), 'Most leaves: 1. Rowan 300, 2. Giver 200, 3. Hazel 115');
    await say('!give @rowan 1000', hazel);
    assert.equal(sent().at(-1), 'Hazel, you have 115 leaves.');
    await say('!give @rowan 15', hazel);
    assert.equal(sent().at(-1), 'Hazel gave 15 leaves to Rowan.');
    await say('!addpoints @nobody 10', mod);
    assert.equal(sent().at(-1), 'There is no viewer called nobody.');
    fake.state.users.set('newbie', { id: '8010', login: 'newbie', display_name: 'Newbie' });
    await say('!addpoints @newbie 40', mod);
    assert.equal(sent().at(-1), 'Newbie now has 40 leaves.');
    const quiet = sent().length;
    await say('!addpoints @newbie 40', { id: '8006', name: 'Sneaky' });
    assert.equal(sent().length, quiet, 'only moderators add points');
    await say('!addpoints @rowan -1000', mod);
    assert.equal(sent().at(-1), 'Rowan now has 0 leaves.', 'a balance stops at zero');

    const found = await getJson(`${path}/viewers?q=HAZ`);
    assert.equal(found.total, 1);
    assert.equal(found.viewers[0].earned, 115);
    const adjusted = await (await post(`${path}/viewers/8001/adjust`, { delta: 5, reason: 'Prize' })).json();
    assert.equal(adjusted.balance, 105);
    assert.equal((await post(`${path}/viewers/8001/adjust`, { delta: 0 })).status, 400);
    assert.equal((await post(`${path}/viewers/9999/adjust`, { delta: 5 })).status, 404);
    const { entries } = await getJson(`${path}/viewers/8001/ledger`);
    assert.deepEqual(entries.map((e) => [e.delta, e.reason]),
      [[5, 'Prize'], [-15, 'Gave to Rowan'], [15, 'Watching'], [100, 'Cheered']]);
    assert.equal((await getJson(path)).viewers, 4);

    const tryIt = async (body) => (await post(`${botPath}/try`, body)).json();
    assert.deepEqual(await tryIt({ message: '!top', level: 'everyone' }),
      { reply: 'Most leaves: 1. Giver 200, 2. Hazel 105, 3. Newbie 40', command: 'top' });
    assert.deepEqual(await tryIt({ message: '!addpoints rowan 5', level: 'everyone' }), { skip: 'level', command: 'addpoints' });
    // !weather reads odd wording and typos, and leads with °F in the US.
    const austin = 'Weather in Austin, Texas, United States: Partly cloudy, 71°F (21°C), feels like 68°F (20°C). Humidity 55%. Wind 10 mph (16 km/h) from the S.';
    for (const message of ['!weather Austin, TX', "!weather what's the weather in austin tx?", '!weather austn texas', '!temp Austin (Texas)']) {
      assert.equal((await tryIt({ message, level: 'everyone' })).reply, austin, message);
    }
    assert.match((await tryIt({ message: '!weather Nowhereville', level: 'everyone' })).reply, /Could not find a place called Nowhereville/);
    assert.match((await tryIt({ message: '!weather', level: 'everyone' })).reply, /Ask for a place/);
    assert.match((await tryIt({ message: '!weather 30.27, -97.74', level: 'everyone' })).reply, /^Weather in 30\.27, -97\.74: Partly cloudy, 21°C/);

    // Games: on by default, bets checked against the limits.
    const giver = { id: '8003', name: 'Giver' };
    await say('!gamble 5', giver);
    assert.equal(sent().at(-1), 'Giver, the smallest bet is 10 leaves.');
    await say('!roulette 20 red', giver);
    assert.match(sent().at(-1), /Giver bet on red and (won|lost) [\d,]+ leaves/);
    const beforeRetired = sent().length;
    const settledBalance = await balance('giver');
    for (const command of ['!slots 20', '!blackjack 10', '!bj 10', '!hit', '!stand']) {
      await say(command, giver);
    }
    assert.equal(sent().length, beforeRetired, 'removed games stay silent');
    assert.equal(await balance('giver'), settledBalance, 'removed games never move points');
    // Raffle: a moderator starts it, a second start is refused.
    await say('!raffle 50', mod);
    assert.equal(sent().at(-1), 'A raffle has begun for 50 leaves! It ends in 30 seconds. Type !join to enter');
    await say('!raffle', mod);
    assert.match(sent().at(-1), /a raffle is already running/);

    await post(path, { ...saved.settings, enabled: false });
    const off = sent().length;
    await say('!points', { id: '8007', name: 'Late' });
    assert.equal(sent().length, off, 'points can be turned off');
  });

  await check('giveaways take entries from chat and draw winners anyone can check', async () => {
    const gid = randomChannelId();
    const base = `/v1/channels/twitch:${gid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === gid).map((m) => m.message);
    const say = (text, who) => sendEventSub(chatLine(gid, { text, ...who }));
    const hazel = { id: '8201', name: 'Hazel' };
    const rowan = { id: '8202', name: 'Rowan', badges: ['subscriber'] };
    const sha = (s) => createHash('sha256').update(s).digest();

    assert.equal((await getJson(`${base}/giveaways`)).current, undefined);
    await post(`${base}/bot`, { ...(await getJson(`${base}/bot`)).settings, enabled: true });
    assert.match(await (await post(`${base}/giveaways`, { prize: 'Key', keyword: 'quote' })).text(), /Moomu's own chat words/);
    assert.match(await (await post(`${base}/giveaways`, { prize: '  ', keyword: 'join' })).text(), /Name the prize/);
    assert.match(await (await post(`${base}/giveaways`, { prize: 'Key', keyword: 'join', cost: 10 })).text(), /Turn loyalty points on/);
    const started = await (await post(`${base}/giveaways`, { prize: 'A game key', keyword: '!Join', subLuck: 2 })).json();
    const g = started.current;
    assert.deepEqual([g.status, g.settings.keyword, g.settings.subLuck, g.seed], ['open', 'join', 2, undefined]);
    assert.match(g.seedHash, /^[0-9a-f]{64}$/);
    assert.equal(sent().at(-1), 'Giveaway: A game key! Type !join to enter.');
    assert.equal((await post(`${base}/giveaways`, { prize: 'Another', keyword: 'enter' })).status, 409);

    await say('!join', hazel);
    await say('!join', rowan);
    await say('!join', hazel);
    await say('!join', { id: gid, name: 'Streamer' });
    let view = await getJson(`${base}/giveaways`);
    assert.deepEqual([view.current.entries, view.current.tickets], [2, 3], 'one entry each, two tickets for the subscriber, none for the streamer');
    assert.deepEqual(view.entries.map((e) => [e.name, e.tickets]), [['Rowan', 2], ['Hazel', 1]]);

    view = await (await post(`${base}/giveaways/${g.id}/draw`)).json();
    const drawn = view.current;
    assert.equal(drawn.status, 'closed', 'drawing closes entries');
    assert.equal(sha(drawn.seed).toString('hex'), g.seedHash, 'the seed matches the hash shown at the start');
    // Check the draw by hand: first 8 bytes of sha256("seed:1"), modulo the 3 tickets.
    const n = Number(sha(`${drawn.seed}:1`).readBigUInt64BE(0) % 3n);
    const expected = n < 1 ? 'Hazel' : 'Rowan';
    assert.equal(drawn.winners[0].name, expected);
    assert.equal(sent().at(-1), `@${expected} won A game key! Congratulations!`);
    await say('!join', { id: '8203', name: 'Late' });
    assert.equal((await getJson(`${base}/giveaways`)).current.entries, 2, 'no entries once closed');
    view = await (await post(`${base}/giveaways/${g.id}/draw`)).json();
    assert.deepEqual(view.current.winners.map((w) => w.name).sort(), ['Hazel', 'Rowan'], 'a winner cannot win twice');
    assert.match(await (await post(`${base}/giveaways/${g.id}/draw`)).text(), /already won/);
    assert.equal((await post(`${base}/giveaways/${g.id}/close`)).status, 409);
    assert.equal((await post(`${base}/giveaways/${g.id}/cancel`)).status, 409, 'a giveaway with a winner ends instead');
    view = await (await post(`${base}/giveaways/${g.id}/end`)).json();
    assert.equal(view.current, undefined);
    assert.deepEqual([view.past[0].status, view.past[0].winners.length, view.past[0].seed], ['ended', 2, drawn.seed]);
    assert.equal((await post(`${base}/giveaways/${g.id}/draw`)).status, 409);

    // An entry that costs points, refunded when the giveaway is cancelled.
    const points = (await getJson(`${base}/loyalty`)).settings;
    await post(`${base}/loyalty`, { ...points, enabled: true });
    await sendEventSub({ subType: 'channel.follow', condition: { broadcaster_user_id: gid },
      event: { user_id: '8201', user_login: 'hazel', user_name: 'Hazel', broadcaster_user_id: gid, followed_at: new Date().toISOString() } });
    const paid = (await (await post(`${base}/giveaways`, { prize: 'Signed poster', keyword: 'enter', cost: 30, level: 'everyone' })).json()).current;
    assert.equal(sent().at(-1), 'Giveaway: Signed poster! Type !enter to enter. It costs 30 points.');
    await say('!enter', hazel);
    const balance = async () => (await getJson(`${base}/loyalty/viewers?q=hazel`)).viewers[0].balance;
    assert.equal(await balance(), 20);
    await say('!enter', { id: '8204', name: 'Poor' });
    assert.equal(sent().at(-1), 'Poor, entering costs 30 points and you have 0.');
    const before = sent().length;
    await say('!enter', { id: '8204', name: 'Poor' });
    assert.equal(sent().length, before, 'told once, not on every try');
    view = await (await post(`${base}/giveaways/${paid.id}/cancel`)).json();
    assert.equal(await balance(), 50, 'cancelling gives the points back');
    assert.deepEqual([view.past[0].status, typeof view.past[0].seed], ['cancelled', 'string']);
    assert.equal(sent().at(-1), 'The giveaway for Signed poster was cancelled.');
  });

  await check('timers wait for chat and going live, and Send now posts at once', async () => {
    const tid = randomChannelId();
    const path = `/v1/channels/twitch:${tid}/bot`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === tid);
    const status = async (id) => (await getJson(path)).timers.find((t) => t.id === id);

    const base = (await getJson(path)).settings;
    assert.deepEqual(base.timers, []);
    const bad = await post(path, { ...base, enabled: true, timers: [{ name: 'Hi', message: 'Hi ${user}', interval: 10 }] });
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /cannot fill in/);

    const follow = { name: 'Follow reminder', message: 'Enjoying the stream? Follow ${channel}!', interval: 1, lines: 3, liveOnly: false };
    const discord = { name: 'Discord', message: 'Join the Discord', interval: 30, lines: 0 };
    const saved = await (await post(path, { ...base, enabled: true, timers: [follow, discord] })).json();
    assert.deepEqual(saved.settings.timers.map((t) => [t.id, t.interval, t.liveOnly]), [['t1', 5, false], ['t2', 30, true]]);
    assert.deepEqual(saved.timers, [
      { id: 't1', waiting: 'chat', linesNeeded: 3 },
      { id: 't2', waiting: 'live' },
    ]);

    await sendEventSub(chatLine(tid, { text: 'hello' }));
    await sendEventSub(chatLine(tid, { text: 'hi', id: '7002', name: 'Hazel' }));
    assert.deepEqual(await status('t1'), { id: 't1', waiting: 'chat', linesNeeded: 1 });
    await sendEventSub(chatLine(tid, { text: 'gg' }));
    const ready = await status('t1');
    assert.ok(ready.nextAt > Date.now() + 4 * 60_000 && ready.nextAt < Date.now() + 5 * 60_000 + 5_000, 'five minutes after it was saved');

    await sendEventSub({
      subType: 'stream.online', condition: { broadcaster_user_id: tid },
      event: { id: randomUUID(), broadcaster_user_id: tid, broadcaster_user_login: 'timertester',
               broadcaster_user_name: 'TimerTester', type: 'live', started_at: new Date().toISOString() },
    });
    const live = await getJson(path);
    assert.equal(live.live, true);
    assert.ok(live.timers.find((t) => t.id === 't2').nextAt > Date.now() + 29 * 60_000);
    assert.deepEqual(live.timers.find((t) => t.id === 't1'), { id: 't1', waiting: 'chat', linesNeeded: 3 }, 'going live starts every timer again');

    const now = await (await post(`${path}/timers/t1/send`)).json();
    assert.deepEqual(sent().map((m) => m.message), ['Enjoying the stream? Follow TimerTester!']);
    assert.deepEqual(now.timers.find((t) => t.id === 't1'), { id: 't1', waiting: 'chat', linesNeeded: 3 });
    // The bot's own message coming back is not a viewer's line.
    await sendEventSub(chatLine(tid, { text: 'Enjoying the stream? Follow TimerTester!', id: tid, name: 'TimerTester' }));
    assert.equal((await status('t1')).linesNeeded, 3);
    assert.equal((await post(`${path}/timers/t9/send`)).status, 404);
    await post(path, { ...saved.settings, enabled: false });
    assert.equal((await post(`${path}/timers/t1/send`)).status, 409);
    assert.equal((await status('t1')).waiting, 'bot');
  });

  await check('signing in makes an account, subscribes the channel and starts a session', async () => {
    const res = await signIn();
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/app');
    session = cookieOf(res, 'moomu_session');
    assert.match(session, /^[0-9a-f]{32}\.[0-9a-f]{64}$/);
    assert.equal(cookieOf(res, 'moomu_oauth'), '', 'the state cookie is cleared');
    const exchange = fake.state.tokenRequests.find((r) => r.grant_type === 'authorization_code');
    assert.equal(exchange.redirect_uri, `${BASE}/auth/twitch/callback`);

    const types = fake.state.subscriptions.map((s) => s.type).sort();
    assert.deepEqual(types, ['channel.chat.message', 'channel.chat.notification', 'channel.cheer', 'channel.follow',
      'channel.raid', 'channel.subscribe', 'channel.subscription.gift', 'channel.subscription.message',
      'channel.update', 'stream.offline', 'stream.online'], 'chat alert events that need Allow alerts are skipped');
    assert.ok(fake.state.subscriptions.every((s) => s.transport.method === 'conduit'
      && s.transport.conduit_id === 'fake-conduit'));
    const chatSub = fake.state.subscriptions.find((s) => s.type === 'channel.chat.message');
    assert.deepEqual(chatSub.condition, { broadcaster_user_id: FAKE_USER.id, user_id: FAKE_USER.id });
  });

  let accountId;
  let publicAddress;
  await check('/v1/me says who is signed in, and nothing without the cookie', async () => {
    const res = await fetch(`${BASE}/v1/me`, { headers: asOwner() });
    assert.equal(res.status, 200);
    const me = await res.json();
    accountId = me.accountId;
    assert.equal(me.accountId, session.split('.')[0]);
    const { profile, ...ref } = me.channels[0];
    assert.equal(me.channels.length,1);
    assert.deepEqual(ref, { key: ownKey, role: 'owner', name: FAKE_USER.display_name, login: FAKE_USER.login, avatar: '' });
    assert.equal(profile.name, FAKE_USER.display_name);
    assert.match(profile.handle,/^[a-z0-9_.-]{3,30}$/);
    publicAddress = '@' + profile.handle;
    assert.equal((await (await fetch(`${BASE}/v1/public/${publicAddress}/tip`)).json()).key,ownKey);
    assert.equal(me.identities[0].login, FAKE_USER.login);
    assert.equal(me.identities[0].displayName, FAKE_USER.display_name);
    assert.ok(!JSON.stringify(me).includes('user-'), 'tokens never leave the account');
    assert.equal((await fetch(`${BASE}/v1/me`)).status, 401);
    const forged = session.split('.')[0] + '.' + 'a'.repeat(64);
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: { Cookie: `moomu_session=${forged}` } })).status, 401);
  });

  await check('the owner can use their channel and no one else\'s', async () => {
    assert.equal((await fetch(`${BASE}/v1/channels/${ownKey}/state`, { headers: asOwner() })).status, 200);
    assert.equal((await fetch(`${BASE}/v1/channels/${key}/state`, { headers: asOwner() })).status, 403);
  });

  let watcherSession;
  await check('the owner adds a team, and each role can do only its part', async () => {
    const helper = { id: '8301', login: 'helper', display_name: 'Helper', profile_image_url: '' };
    const watcher = { id: '8302', login: 'watcher', display_name: 'Watcher', profile_image_url: '' };
    fake.state.users.set(helper.login, helper);
    fake.state.users.set(watcher.login, watcher);
    const ch = `${BASE}/v1/channels/${ownKey}`;
    const as = (cookie) => (path, body) => fetch(`${ch}/${path}`, body === undefined
      ? { headers: { Cookie: `moomu_session=${cookie}` } }
      : { method: 'POST', headers: { Cookie: `moomu_session=${cookie}`, Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const owner = as(session);
    const me = async (cookie) => (await fetch(`${BASE}/v1/me`, { headers: { Cookie: `moomu_session=${cookie}` } })).json();

    // Start from no team, whatever an earlier run left.
    for (const m of (await (await owner('team')).json()).team) await owner(`team/${m.id}/remove`, {});
    assert.equal((await owner('team', { login: 'nobody_here', role: 'editor' })).status, 404);
    assert.match(await (await owner('team', { login: FAKE_USER.login, role: 'editor' })).text(), /own this channel/);
    assert.equal((await owner('team', { login: 'helper', role: 'owner' })).status, 400);
    assert.equal((await owner('team', { login: 'two words', role: 'editor' })).status, 400);
    let team = (await (await owner('team', { login: '@Helper', role: 'editor' })).json()).team;
    // `joined` may already be true here when an earlier run signed Helper in.
    assert.deepEqual(team.map((m) => [m.login, m.name, m.role]), [['helper', 'Helper', 'editor']]);

    // Helper signs in and finds the channel next to their own.
    const helperSession = await signInAs(helper);
    assert.deepEqual((await me(helperSession)).channels.map((c) => [c.key, c.role, c.name]),
      [['twitch:8301', 'owner', 'Helper'], [ownKey, 'editor', FAKE_USER.display_name]]);
    assert.equal((await (await owner('team')).json()).team[0].joined, true);
    const asHelper = as(helperSession);

    // An editor changes settings, but not the team or the overlay link.
    const alertSettings = (await (await asHelper('alert-settings')).json()).settings;
    assert.equal((await asHelper('alert-settings', alertSettings)).status, 200);
    assert.equal((await asHelper('overlay')).status, 200);
    assert.equal((await asHelper('overlay/rotate', {})).status, 403);
    assert.equal((await asHelper('team')).status, 403);
    assert.equal((await asHelper('team', { login: 'watcher', role: 'editor' })).status, 403);
    assert.equal((await fetch(`${BASE}/v1/channels/twitch:8301/state`, { headers: { Cookie: `moomu_session=${session}` } })).status, 403,
      'the owner cannot open the helper\'s own channel');

    // A moderator runs the live parts only, and the change applies at once.
    await owner('team', { login: 'helper', role: 'moderator' });
    assert.equal((await asHelper('alerts/pause', {})).status, 200);
    assert.equal((await asHelper('alerts/resume', {})).status, 200);
    const bot = await asHelper('bot', (await (await asHelper('bot')).json()).settings);
    assert.equal(bot.status, 403);
    assert.equal(await bot.text(), 'A moderator cannot do that on this channel');
    assert.equal((await asHelper('overlay')).status, 403, 'the overlay link stays with editors');

    // A viewer only looks.
    await owner('team', { login: 'helper', role: 'viewer' });
    assert.equal((await asHelper('history?filter=alerts')).status, 200);
    assert.equal((await asHelper('alerts/pause', {})).status, 403);

    // Someone added before they ever sign in sees the channel when they do.
    team = (await (await owner('team', { login: 'watcher', role: 'viewer' })).json()).team;
    assert.deepEqual(team.map((m) => [m.login, m.role]), [['helper', 'viewer'], ['watcher', 'viewer']]);
    assert.equal(team[0].joined, true);
    watcherSession = await signInAs(watcher);
    assert.deepEqual((await me(watcherSession)).channels.map((c) => [c.key, c.role]), [['twitch:8302', 'owner'], [ownKey, 'viewer']]);

    // Removing someone takes the channel away at once.
    assert.deepEqual((await (await owner('team/8301/remove', {})).json()).team.map((m) => m.login), ['watcher']);
    assert.equal((await owner('team/8301/remove', {})).status, 404);
    assert.equal(await (await asHelper('state')).text(), 'This is not your channel');
    assert.deepEqual((await me(helperSession)).channels.map((c) => c.key), ['twitch:8301']);
    // And signing in again does not bring it back.
    assert.deepEqual((await me(await signInAs(helper))).channels.map((c) => c.key), ['twitch:8301']);
  });

  await check('changes with a cookie must come from Moomu\'s own pages', async () => {
    const path = `${BASE}/v1/channels/${ownKey}/alerts/pause`;
    assert.equal((await fetch(path, { method: 'POST', headers: asOwner() })).status, 403);
    assert.equal((await fetch(path, { method: 'POST', headers: asOwner({ Origin: 'https://evil.example' }) })).status, 403);
    const ok = await fetch(path, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).paused, true);
    await fetch(`${BASE}/v1/channels/${ownKey}/alerts/resume`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
  });

  await check('the owner\'s dashboard socket replays and goes live', async () => {
    await sendEventSub(follow(FAKE_USER.id, 1));
    const feed = new Client(ownKey, 'feed', 0, { headers: asOwner() });
    await feed.opened;
    await feed.next((f) => f.type === 'event' && f.kind === 'follow');
    await sendEventSub(chat(FAKE_USER.id, 1));
    await feed.next((f) => f.type === 'event' && f.kind === 'chat');
    await feed.close();
  });

  await check('the dashboard sees every Twitch event as on', async () => {
    const res = await fetch(`${BASE}/v1/channels/${ownKey}/twitch`, { headers: asOwner() });
    const { features } = await res.json();
    assert.deepEqual(features.map((f) => [f.feature, f.on]),
      [['follows', true], ['subs', true], ['cheers', true], ['chat', true], ['raids', true], ['stream', true]]);
  });

  await check('a missing subscription shows as off, and turning on again fixes it', async () => {
    fake.state.subscriptions = fake.state.subscriptions.filter((s) => s.type !== 'channel.cheer');
    const before = await (await fetch(`${BASE}/v1/channels/${ownKey}/twitch`, { headers: asOwner() })).json();
    const cheers = before.features.find((f) => f.feature === 'cheers');
    assert.equal(cheers.on, false);
    assert.deepEqual(cheers.problems, ['channel.cheer: missing']);
    const res = await fetch(`${BASE}/v1/channels/${ownKey}/twitch/subscribe`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(res.status, 200);
    assert.ok((await res.json()).features.every((f) => f.on));
  });

  await check('when Twitch refuses permission, the dashboard is told to sign in again', async () => {
    fake.state.subscriptions = [];
    fake.state.failSubscriptions = 403;
    try {
      const res = await fetch(`${BASE}/v1/channels/${ownKey}/twitch/subscribe`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { ok: false, needsSignIn: true });
    } finally {
      fake.state.failSubscriptions = null;
    }
  });

  await check('signing in again keeps the same account', async () => {
    const res = await signIn();
    const again = cookieOf(res, 'moomu_session');
    assert.equal(again.split('.')[0], accountId);
    assert.notEqual(again, session);
    assert.equal(fake.state.subscriptions.length, 11, 'subscriptions are made again');
  });

  await check('a sign in without every permission is refused', async () => {
    const all = fake.state.grant;
    fake.state.grant = ['bits:read'];
    try {
      const res = await signIn();
      assert.equal(res.headers.get('location'), '/?signin=scopes&from=twitch');
      assert.equal(cookieOf(res, 'moomu_session'), null);
    } finally {
      fake.state.grant = all;
    }
  });

  await check('moderation deletes, then times out, logs it, and lifts a timeout', async () => {
    const tid = FAKE_USER.id;
    const path = `/v1/channels/twitch:${tid}/moderation`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const log = async () => (await getJson(`${path}/log`)).entries;
    const acts = () => fake.state.modActions.filter((a) => a.broadcaster_id === tid);
    const say = (text, opts = {}) => sendEventSub(chatLine(tid, { text, ...opts }));

    const first = await getJson(path);
    assert.equal(first.settings.preset, 'off');
    assert.equal(first.permission, 'missing', 'a plain sign in does not allow moderation');
    assert.deepEqual(first.presets.map(([p]) => p), ['relaxed', 'standard', 'strict']);

    const bad = await post(path, { ...first.settings, preset: 'custom', allowedLinks: ['not a site'] });
    assert.equal(bad.status, 400);
    const saved = await (await post(path, { ...first.settings, preset: 'standard', words: ['Badword'] })).json();
    assert.equal(saved.settings.preset, 'standard');
    assert.equal(saved.settings.rules.caps.on, true);
    assert.deepEqual(saved.settings.steps, [0, 300, 1800]);
    assert.deepEqual(saved.settings.words, ['badword']);

    const tried = await (await post(`${path}/try`, { message: 'WHY IS EVERYONE SHOUTING TODAY' })).json();
    assert.deepEqual(tried, { rule: 'caps', skipped: false, steps: [0, 300, 1800] });
    const vip = await (await post(`${path}/try`, { message: 'WHY IS EVERYONE SHOUTING TODAY', level: 'vip' })).json();
    assert.equal(vip.skipped, true);

    // Not allowed yet: the line is logged as failed and nothing reaches Twitch.
    await say('cheap followers at spam.xyz', { id: '9001', name: 'Spammy' });
    let entries = await log();
    assert.equal(entries[0].rule, 'links');
    assert.equal(entries[0].result, 'failed');
    assert.match(entries[0].detail, /Allow moderation/);
    assert.deepEqual(acts(), []);

    // Allow moderation. The token is already expired, so Moomu must refresh it.
    const start = await fetch(`${BASE}/auth/twitch/start?scopes=moderation&next=/app/moderation`, { redirect: 'manual' });
    assert.match(new URL(start.headers.get('location')).searchParams.get('scope'), / moderator:manage:chat_messages moderator:manage:banned_users$/);
    fake.state.tokenTtl = 0;
    let done;
    try {
      const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
      done = await fetch(approve.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${cookieOf(start, 'moomu_oauth')}; moomu_next=${cookieOf(start, 'moomu_next')}` } });
    } finally {
      fake.state.tokenTtl = 14000;
    }
    assert.equal(done.headers.get('location'), '/app/moderation');
    const refreshes = () => fake.state.tokenRequests.filter((r) => r.grant_type === 'refresh_token').length;
    const before = refreshes();
    assert.equal((await getJson(path)).permission, 'ok');
    assert.equal(refreshes(), before + 1, 'the expired token was refreshed');
    // A later plain sign in asks for less, but moderation keeps working.
    await signIn();
    assert.equal((await getJson(path)).permission, 'ok');

    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === tid).map((m) => m.message);
    const chatBefore = sent().length;
    await say('cheap followers at spam.xyz', { id: '9001', name: 'Spammy' });
    assert.equal(acts().at(-1).type, 'delete', 'a strike that never reached Twitch does not count');
    await say('this badword here', { id: '9002', name: 'Rude' });
    assert.equal(acts().length, 2);
    assert.equal(acts()[1].type, 'delete');
    assert.ok(acts()[1].message_id);
    assert.deepEqual(sent().slice(chatBefore), ['@Spammy, links are not allowed here (message removed).'],
      'notices are spaced out, so the second one is not sent');

    // Again within the hour: a timeout.
    await say('BUY NOW cheap.xyz', { id: '9002', name: 'Rude' });
    const timeout = acts().at(-1);
    assert.deepEqual([timeout.type, timeout.user_id, timeout.duration], ['timeout', '9002', 300]);
    entries = await log();
    assert.deepEqual([entries[0].action, entries[0].seconds, entries[0].result, entries[0].user], ['timeout', 300, 'done', 'Rude']);

    // Moderators, VIPs and the streamer are left alone; subscribers are not.
    const count = acts().length;
    await say('spam.xyz', { id: '9003', name: 'Mod', badges: ['moderator'] });
    await say('spam.xyz', { id: '9004', name: 'Vippy', badges: ['vip'] });
    await say('spam.xyz', { id: tid, name: FAKE_USER.display_name });
    assert.equal(acts().length, count);
    await say('spam.xyz', { id: '9005', name: 'Subby', badges: ['subscriber'] });
    assert.equal(acts().length, count + 1);

    // Lift the timeout from the log; a deleted message cannot come back.
    const undo = await post(`${path}/log/${entries[0].id}/undo`);
    assert.equal(undo.status, 200);
    assert.ok((await undo.json()).undoneAt);
    assert.deepEqual(acts().at(-1), { type: 'unban', broadcaster_id: tid, moderator_id: tid, user_id: '9002' });
    assert.equal((await post(`${path}/log/${entries[0].id}/undo`)).status, 409);
    const deleted = (await log()).find((e) => e.action === 'delete' && e.result === 'done');
    const irreversible = await post(`${path}/log/${deleted.id}/undo`);
    assert.equal(irreversible.status, 409);
    assert.match(await irreversible.text(), /Deleted messages cannot be restored/);
    assert.equal((await post(`${path}/log/999999/undo`)).status, 404);

    // Each filter can skip its own chatters and act on its own: regulars and
    // subscribers may post links, a link from anyone else is a ban, and caps
    // only ever removes the message.
    const tuned = await (await post(path, {
      ...saved.settings, preset: 'custom', regulars: 1,
      tuning: { links: { skip: 'regular', action: { kind: 'ban' } }, caps: { action: { kind: 'remove' } }, symbols: {} },
    })).json();
    assert.equal(tuned.settings.preset, 'custom');
    assert.deepEqual(tuned.settings.tuning, { links: { skip: 'regular', action: { kind: 'ban' } }, caps: { skip: null, action: { kind: 'remove' } } },
      'tuning that changes nothing is dropped');
    assert.deepEqual(tuned.presets.map(([, p]) => p.tuning), [{}, {}, {}], 'presets carry no tuning');
    const asRegular = await (await post(`${path}/try`, { message: 'spam.xyz', regular: true })).json();
    assert.deepEqual(asRegular, { rule: 'links', skipped: true, steps: [0, 300, 1800] });
    const asNew = await (await post(`${path}/try`, { message: 'spam.xyz' })).json();
    assert.deepEqual(asNew, { rule: 'links', skipped: false, steps: [0, 300, 1800], action: { kind: 'ban' } });

    let n = acts().length;
    await say('spam.xyz', { id: '9005', name: 'Subby', badges: ['subscriber'] });
    assert.equal(acts().length, n, 'subscribers may post links now');
    await say('hello there', { id: '9010', name: 'Known' });
    await say('my clip spam.xyz', { id: '9010', name: 'Known' });
    assert.equal(acts().length, n, 'a regular may post links');
    await say('spam.xyz', { id: '9011', name: 'Stranger' });
    const ban = acts().at(-1);
    assert.deepEqual([ban.type, ban.user_id, ban.duration], ['timeout', '9011', undefined], 'a ban has no duration');
    entries = await log();
    assert.deepEqual([entries[0].action, entries[0].rule, entries[0].user], ['ban', 'links', 'Stranger']);
    for (let i = 0; i < 3; i++) await say('WHY IS EVERYONE SHOUTING TODAY', { id: '9012', name: 'Loud' });
    assert.deepEqual(acts().slice(-3).map((a) => a.type), ['delete', 'delete', 'delete'], 'remove only never times out');
    n = acts().length;

    // Off again, so the rest of the run is not moderated.
    await post(path, { ...saved.settings, preset: 'off' });
    await say('spam.xyz', { id: '9006', name: 'Late' });
    assert.equal(acts().length, n);
  });

  await check('the one-tap link from chat sends the owner to Twitch for what is missing', async () => {
    const out = await fetch(`${BASE}/app/reconnect?for=commands`, { redirect: 'manual' });
    assert.equal(out.status, 302);
    assert.equal(out.headers.get('location'), '/auth/twitch/start?next=%2Fapp%2Freconnect%3Ffor%3Dcommands',
      'signed out, it signs in first and comes back');
    const states = await getJson(`/v1/channels/${ownKey}/permissions`);
    assert.deepEqual(Object.keys(states).sort(), ['alerts', 'apps', 'commands', 'loyalty', 'moderation', 'redeems']);
    const go = async (q) => (await fetch(`${BASE}/app/reconnect${q}`, { redirect: 'manual', headers: asOwner() })).headers.get('location');
    const expired = Object.keys(states).filter((k) => states[k] === 'expired');
    if (!expired.length) assert.equal(await go(''), '/app?allowed=already', 'nothing to fix goes back to the dashboard');
    if (states.commands === 'missing') {
      const to = new URL(await go('?for=commands'), BASE);
      assert.equal(to.pathname, '/auth/twitch/start');
      assert.equal(to.searchParams.get('scopes'), 'commands');
      assert.equal(to.searchParams.get('next'), '/app?allowed=1');
      const twitch = await fetch(`${BASE}${to.pathname}${to.search}`, { redirect: 'manual' });
      assert.match(new URL(twitch.headers.get('location')).searchParams.get('scope'), /clips:edit/);
    }
    assert.equal(await go('?for=nonsense'), expired.length ? (await go('')) : '/app?allowed=already', 'an unknown permission is ignored');
  });
  await check('with the chatter list allowed, viewers who only watch earn too', async () => {
    const tid = FAKE_USER.id;
    const path = `/v1/channels/twitch:${tid}/loyalty`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    assert.equal((await getJson(path)).permission, 'missing');
    const start = await fetch(`${BASE}/auth/twitch/start?scopes=loyalty&next=/app/loyalty`, { redirect: 'manual' });
    assert.ok(new URL(start.headers.get('location')).searchParams.get('scope').endsWith(` ${LOYALTY_SCOPES[0]}`));
    const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
    const done = await fetch(approve.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${cookieOf(start, 'moomu_oauth')}; moomu_next=${cookieOf(start, 'moomu_next')}` } });
    assert.equal(done.headers.get('location'), '/app/loyalty');
    assert.equal((await getJson(path)).permission, 'ok');
    assert.equal((await getJson(`/v1/channels/twitch:${tid}/moderation`)).permission, 'ok', 'moderation is still allowed');

    fake.state.chatters.set(tid, [
      { user_id: '9501', user_login: 'lurker', user_name: 'Lurker' },
      { user_id: tid, user_login: FAKE_USER.login, user_name: FAKE_USER.display_name },
    ]);
    const settings = (await getJson(path)).settings;
    await post(path, { ...settings, enabled: true, watch: 10 });
    await streamState(tid, true, FAKE_USER.login, FAKE_USER.display_name);
    try {
      const paid = await until(async () => (await getJson(`${path}/viewers`)).viewers.find((v) => v.login === 'lurker')?.balance === 10);
      assert.ok(paid, 'the lurker earned watch points');
      const { viewers } = await getJson(`${path}/viewers`);
      assert.ok(!viewers.some((v) => v.id === tid), 'the streamer earns nothing');
    } finally {
      await streamState(tid, false, FAKE_USER.login, FAKE_USER.display_name);
      await post(path, { ...settings, enabled: false });
    }
  });

  await check('the points store sells rewards in chat, queues them, refunds, and shows a public page', async () => {
    const tid = FAKE_USER.id;
    const base = `/v1/channels/twitch:${tid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const sent = () => fake.state.chatSent.filter((m) => m.broadcaster_id === tid).map((m) => m.message);
    const say = (text, who) => sendEventSub(chatLine(tid, { text, ...who }));
    const buyer = { id: '8101', name: 'Buyer' };
    const mod = { id: '8109', name: 'Modly', badges: ['moderator'] };
    const points = (await getJson(`${base}/loyalty`)).settings;
    await post(`${base}/loyalty`, { ...points, enabled: true, name: 'leaves' });
    const bot = (await getJson(`${base}/bot`)).settings;
    await post(`${base}/bot`, { ...bot, enabled: true });
    try {
      // Start empty, whatever an earlier run left.
      const first = await (await post(`${base}/loyalty/store`, { enabled: false, items: [] })).json();
      assert.deepEqual(first.settings, { enabled: false, items: [] });
      for (const r of (await getJson(`${base}/loyalty/redemptions`)).redemptions) await post(`${base}/loyalty/redemptions/${r.id}/refund`);
      assert.equal(first.pointsOn, true);
      assert.equal(first.login, FAKE_USER.login, 'the login comes from Twitch events');
      assert.match(await (await post(`${base}/loyalty/store`, { enabled: true, items: [{ name: '1up', cost: 5 }] })).text(), /starts with a number/);
      const saved = await (await post(`${base}/loyalty/store`, { enabled: true, items: [
        { name: 'Hydrate', cost: 100 },
        { name: 'Song request', cost: 300, input: true, cooldown: 10, description: 'Name a song' },
        { name: 'Shoutout', cost: 50, stock: 1 },
      ] })).json();
      assert.deepEqual(saved.settings.items.map((i) => [i.id, i.name, i.enabled]), [['r1', 'Hydrate', true], ['r2', 'Song request', true], ['r3', 'Shoutout', true]]);

      fake.state.users.set('buyer', { id: '8101', login: 'buyer', display_name: 'Buyer' });
      await say('!addpoints @buyer 1000', mod);
      await say('!store', buyer);
      assert.equal(sent().at(-1), `Rewards for leaves: 1. Hydrate (100), 2. Song request (300), 3. Shoutout (50). Redeem with !redeem and a number. All rewards: ${BASE}/s/${publicAddress}`);
      await say('!redeem 2', buyer);
      assert.equal(sent().at(-1), 'Song request needs a message: !redeem 2 and your message.');
      await say('!redeem song REQUEST Darude Sandstorm', buyer);
      assert.equal(sent().at(-1), 'Buyer redeemed Song request for 300 leaves.');
      await say('!redeem 2 again', buyer);
      assert.equal(sent().at(-1), 'Buyer, you can redeem Song request again in 10 minutes.');
      await say('!redeem shoutout', buyer);
      assert.equal(sent().at(-1), 'Buyer redeemed Shoutout for 50 leaves.');
      await say('!redeem 3', { id: '8102', name: 'Late' });
      assert.equal(sent().at(-1), 'Shoutout is sold out.');
      await say('!redeem 1', { id: '8103', name: 'Poor' });
      assert.equal(sent().at(-1), 'Poor, Hydrate costs 100 leaves and you have 0.');
      await say('!redeem pizza', buyer);
      assert.equal(sent().at(-1), 'There is no reward like that. See them with !store.');
      const balance = async () => (await getJson(`${base}/loyalty/viewers?q=buyer`)).viewers[0].balance;
      assert.equal(await balance(), 650);
      assert.equal((await getJson(`${base}/loyalty/store`)).settings.items[2].stock, 0);

      const queue = (await getJson(`${base}/loyalty/redemptions`)).redemptions;
      assert.deepEqual(queue.map((r) => [r.itemName, r.input, r.name, r.status]),
        [['Song request', 'Darude Sandstorm', 'Buyer', 'pending'], ['Shoutout', '', 'Buyer', 'pending']]);
      const [song, shout] = queue;
      assert.equal((await (await post(`${base}/loyalty/redemptions/${song.id}/done`)).json()).status, 'done');
      assert.equal((await post(`${base}/loyalty/redemptions/${song.id}/done`)).status, 409);
      assert.equal((await (await post(`${base}/loyalty/redemptions/${song.id}/reopen`)).json()).status, 'pending');
      assert.equal((await (await post(`${base}/loyalty/redemptions/${shout.id}/refund`)).json()).status, 'refunded');
      assert.equal((await post(`${base}/loyalty/redemptions/${shout.id}/refund`)).status, 409);
      assert.equal((await post(`${base}/loyalty/redemptions/999999/done`)).status, 404);
      assert.equal(await balance(), 700, 'a refund gives the points back');
      assert.equal((await getJson(`${base}/loyalty/store`)).settings.items[2].stock, 1, 'and the reward back to the stock');
      // History is newest first; earlier runs on this channel may sit below this one.
      assert.deepEqual((await getJson(`${base}/loyalty/redemptions?status=done`)).redemptions.filter((r) => r.id >= song.id).map((r) => [r.id, r.status]), [[shout.id, 'refunded']]);
      assert.equal((await getJson(`${base}/loyalty/store`)).pending, 1);

      const pub = await fetch(`${BASE}/v1/public/${FAKE_USER.login}?viewer=@Buyer`);
      assert.equal(pub.status, 200);
      const page = await pub.json();
      assert.deepEqual(page.items.map((i) => [i.number, i.name, i.cost]), [[1, 'Hydrate', 100], [2, 'Song request', 300], [3, 'Shoutout', 50]]);
      assert.equal(page.pointsName, 'leaves');
      assert.equal(page.channel, FAKE_USER.display_name);
      const place = page.top.findIndex((v) => v.name === 'Buyer') + 1;
      assert.ok(place > 0, 'Buyer is on the leaderboard');
      assert.deepEqual(page.viewer, { name: 'Buyer', balance: 700, rank: place, platform: 'twitch' });
      assert.deepEqual(page.viewers, [page.viewer]);
      assert.equal(page.top[place - 1].platform, 'twitch');
      assert.equal((await fetch(`${BASE}/v1/public/nobody_here`)).status, 404);

      const withVoice = await (await post(`${base}/loyalty/store`, { ...saved.settings, items: [...saved.settings.items, { name: 'Speak', tts: true, cost: 200 }] })).json();
      assert.equal(withVoice.settings.items.at(-1).input, true);
      await say('!tts hello', buyer);
      assert.match(sent().at(-1), /No points spent/);
      await say('!redeem Speak hello', buyer);
      assert.match(sent().at(-1), /No points spent/);
      assert.equal((await (await fetch(`${BASE}/v1/public/${FAKE_USER.login}?viewer=@Buyer`)).json()).viewer.balance, 700);

      const tried = await (await post(`${base}/bot/try`, { message: '!redeem 1', level: 'everyone' })).json();
      assert.deepEqual(tried, { reply: 'Maple redeemed Hydrate for 100 leaves.', command: 'redeem' });

      await post(`${base}/loyalty/store`, { ...saved.settings, enabled: false });
      const quiet = sent().length;
      await say('!redeem 1', mod);
      assert.equal(sent().length, quiet, 'the store can be turned off');
      const closed = await (await fetch(`${BASE}/v1/public/${FAKE_USER.login}`)).json();
      assert.deepEqual([closed.storeOn, closed.items.length], [false, 0]);
    } finally {
      await post(`${base}/loyalty`, { ...points, enabled: false });
      await post(`${base}/bot`, bot);
    }
  });

  const json = (body) => ({ 'Content-Type': 'application/json', ...body });
  const startDevice = async () => {
    const res = await fetch(`${BASE}/v1/device/code`, { method: 'POST', headers: json({}), body: JSON.stringify({ clientName: 'Moomu Control' }) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const poll = async (deviceCode) => {
    const res = await fetch(`${BASE}/v1/device/token`, { method: 'POST', headers: json({}), body: JSON.stringify({ deviceCode }) });
    return { status: res.status, body: await res.json() };
  };

  await check('the games page pays Plinko and Slide with channel points, once per round', async () => {
    const tid = FAKE_USER.id;
    const base = `/v1/channels/twitch:${tid}`;
    const admin = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const say = (text, who) => sendEventSub(chatLine(tid, { text, ...who }));
    const mod = { id: '8109', name: 'Modly', badges: ['moderator'] };
    const gamer = { id: '8121', login: 'gamer', display_name: 'Gamer', profile_image_url: '' };
    fake.state.users.set(gamer.login, gamer);
    const points = (await getJson(`${base}/loyalty`)).settings;
    const bot = (await getJson(`${base}/bot`)).settings;
    const arcade = { crash: true, mines: true, plinko: true, slide: true, minBet: 10, maxBet: 0 };
    const games = { ...points.games, page: true, pageCooldown: 3600, plinkoCooldown: 3600, arcade };
    await admin(`${base}/loyalty`, { ...points, enabled: true, name: 'leaves', games });
    await admin(`${base}/bot`, { ...bot, enabled: true });
    try {
      fake.state.as = gamer;
      let cookie;
      try { cookie = cookieOf(await signIn(), 'moomu_session'); } finally { fake.state.as = null; }
      const look = async (c) => (await fetch(`${BASE}/v1/public/${FAKE_USER.login}/games`, c ? { headers: { Cookie: `moomu_session=${c}` } } : {})).json();
      const anon = await look();
      assert.equal(anon.on, true);
      assert.equal(anon.me, null, 'nobody is signed in');
      assert.equal(anon.key, `twitch:${tid}`);
      assert.equal((await (await fetch(`${BASE}/v1/public/${FAKE_USER.login}/profile`)).json()).games, true);
      const play = (game, body, c = cookie, origin = BASE) => fetch(`${BASE}/v1/games/${anon.key}/${game}`, {
        method: 'POST', headers: { ...(c ? { Cookie: `moomu_session=${c}` } : {}), ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const drop = { platform: 'twitch', bet: 10, rows: 8 };
      assert.equal((await play('plinko', drop, null)).status, 401, 'signed out cannot play');
      assert.equal((await play('plinko', drop, cookie, 'https://evil.example')).status, 403, 'another site cannot play for you');
      for (const name of ['roulette', 'slots', 'blackjack']) {
        assert.equal((await play(name, drop)).status, 404, name + ' is unavailable on the page');
        assert.equal(name in anon, false);
      }
      const none = await play('plinko', drop);
      assert.equal(none.status, 409);
      assert.match((await none.json()).error, /no leaves on this channel yet/);

      const start = (await look(cookie)).me.balance;
      await say(`!addpoints @gamer ${1000 - start}`, mod);
      const me = (await look(cookie)).me;
      assert.equal(me.balance, 1000);
      assert.deepEqual(me.platforms, ['twitch']);
      const small = await play('plinko', { ...drop, bet: 1 });
      assert.equal(small.status, 400);
      assert.match((await small.json()).error, /smallest bet/);
      const big = await play('plinko', { ...drop, bet: me.balance + 1 });
      assert.equal(big.status, 400);
      assert.match((await big.json()).error, /You only have/);

      // The board, its public payout table and the account must agree.
      assert.equal(anon.cooldown, 3600);
      assert.equal(anon.plinko.cooldown, 0);
      const changes = [];
      let balance = me.balance;
      for (let i = 0; i < 3; i++) {
        const response = await play('plinko', drop);
        assert.equal(response.status, 200);
        const { result, view } = await response.json();
        assert.equal(result.path.length, drop.rows);
        assert.ok(result.path.every(step => step === 0 || step === 1));
        assert.equal(result.slot, result.path.reduce((a, b) => a + b, 0));
        assert.equal(result.multiplier, anon.plinko.payouts[drop.rows][result.slot]);
        assert.equal(result.back, Math.floor(drop.bet * result.multiplier / 100));
        balance += result.back - drop.bet;
        if (result.back !== drop.bet) changes.push(result.back - drop.bet);
        assert.equal(view.me.balance, balance);
        assert.equal(view.me.wait.plinko, 0);
      }
      const { entries } = await getJson(`${base}/loyalty/viewers/${gamer.id}/ledger`);
      assert.deepEqual(entries.filter(e => e.reason === 'Plinko').map(e => e.delta), changes.reverse());
      assert.equal(entries.reduce((sum, e) => sum + e.delta, 0), balance);

      // Concurrent all-in requests in a different game must settle just once.
      const slide = { platform: 'twitch', bet: balance, target: 200 };
      const all = await Promise.all(Array.from({ length: 6 }, () => play('slide', slide)));
      assert.equal(all.filter(r => r.status === 200).length, 1);
      assert.ok(all.every(r => r.status === 200 || r.status === 429));
      const settled = (await all.find(r => r.ok).json()).result;
      const after = (await look(cookie)).me.balance;
      assert.equal(after, settled.multiplier >= slide.target ? 2 * balance : 0);
      assert.equal(settled.back, after);

      // Off in the dashboard means off on the page.
      await admin(`${base}/loyalty`, { ...points, enabled: true, name: 'leaves', games: { ...games, page: false } });
      assert.equal((await look(cookie)).on, false);
      assert.equal((await (await fetch(`${BASE}/v1/public/${FAKE_USER.login}/profile`)).json()).games, false);
      assert.equal((await play('plinko', drop)).status, 409);
    } finally {
      await admin(`${base}/loyalty`, points);
      await admin(`${base}/bot`, bot);
    }
  });

  await check('point redeems: text to speech is made on Twitch once allowed, and unsafe messages get points back', async () => {
    const tid = FAKE_USER.id;
    const base = `/v1/channels/twitch:${tid}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const view = await getJson(`${base}/redeems`);
    assert.equal(view.twitch.linked, true);
    assert.equal(view.youtubeLinked, false);
    const tts = view.settings.redeems[0];
    assert.equal(tts.kind, 'tts', 'text to speech is built in and first');
    assert.equal(tts.input, true);

    // Bad input is refused in plain words, and the server's reward ids cannot be forged.
    const tooLong = await post(`${base}/redeems`, { ...view.settings, redeems: [{ ...tts, title: 'x'.repeat(46) }] });
    assert.equal(tooLong.status, 400);
    assert.match(await tooLong.text(), /45/);
    const noTts = await post(`${base}/redeems`, { ...view.settings, redeems: [] });
    assert.equal(noTts.status, 200, 'the built-in redeem cannot be removed, only switched off');
    assert.equal((await noTts.json()).settings.redeems[0].kind, 'tts');

    // Switched on before Twitch allows it: the redeem says what is needed.
    const forged = { ...tts, enabled: true, onTwitch: { id: 'someone-elses-reward', error: '' } };
    let v = await (await post(`${base}/redeems`, { ...view.settings, redeems: [forged] })).json();
    assert.match(v.settings.redeems[0].onTwitch.error, /Allow Moomu on Twitch/);
    assert.notEqual(v.settings.redeems[0].onTwitch.id, 'someone-elses-reward');
    assert.equal(v.twitch.permission, 'missing');

    // Allowing it makes the reward that waited.
    const start = await fetch(`${BASE}/auth/twitch/start?scopes=redeems&next=/app/redeems`, { redirect: 'manual' });
    assert.match(new URL(start.headers.get('location')).searchParams.get('scope'), /channel:manage:redemptions/);
    const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
    const done = await fetch(approve.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${cookieOf(start, 'moomu_oauth')}; moomu_next=${cookieOf(start, 'moomu_next')}` } });
    assert.equal(done.headers.get('location'), '/app/redeems');
    v = await getJson(`${base}/redeems`);
    assert.equal(v.twitch.permission, 'ok');
    const rewardId = v.settings.redeems[0].onTwitch.id;
    assert.ok(rewardId, 'the reward was made on Twitch');
    assert.equal(v.settings.redeems[0].onTwitch.error, '');
    const made = fake.state.rewards.get(rewardId);
    assert.equal(made.title, 'Text to speech');
    assert.equal(made.is_user_input_required, true);
    assert.ok(!made.should_redemptions_skip_request_queue, 'text to speech stays in the queue so points can go back');
    assert.ok(fake.state.subscriptions.some((s) => s.type === 'channel.channel_points_custom_reward_redemption.add'
      && s.condition.broadcaster_user_id === tid), 'Moomu listens for redemptions');

    // A change reaches Twitch; an unchanged save does not call it again.
    v = await (await post(`${base}/redeems`, { ...v.settings, redeems: [{ ...v.settings.redeems[0], cost: 750 }] })).json();
    assert.equal(fake.state.rewards.get(rewardId).cost, 750);

    // A redeem of the channel's own goes straight through the queue, and deleting it removes it from Twitch.
    v = await (await post(`${base}/redeems`, { ...v.settings, redeems: [...v.settings.redeems,
      { id: '', kind: 'plain', title: 'Hydrate', prompt: 'I drink water', cost: 100, enabled: true, input: false, cooldown: 0,
        twitch: true, kick: true, onTwitch: { id: '', error: '' }, onKick: { id: '', error: '' } }] })).json();
    const hydrate = v.settings.redeems.find((r) => r.title === 'Hydrate');
    assert.match(hydrate.id, /^r[0-9a-f]+$/);
    assert.equal(fake.state.rewards.get(hydrate.onTwitch.id)?.should_redemptions_skip_request_queue, true);
    v = await (await post(`${base}/redeems`, { ...v.settings, redeems: v.settings.redeems.filter((r) => r.id !== hydrate.id) })).json();
    assert.ok(!fake.state.rewards.has(hydrate.onTwitch.id), 'a deleted redeem leaves Twitch');

    // Only a link: nothing is read and the viewer gets their points back.
    const redeem = (input) => {
      const rid = randomUUID();
      return { rid, send: () => sendEventSub({ subType: 'channel.channel_points_custom_reward_redemption.add', condition: { broadcaster_user_id: tid },
        event: { id: rid, broadcaster_user_id: tid, broadcaster_user_login: FAKE_USER.login, broadcaster_user_name: FAKE_USER.display_name,
                 user_id: '8301', user_login: 'chatty', user_name: 'Chatty', user_input: input, status: 'unfulfilled',
                 reward: { id: rewardId, title: 'Text to speech', cost: 750, prompt: '' }, redeemed_at: new Date().toISOString() } }) };
    };
    const linkOnly = redeem('check out https://spam.example.com/free');
    assert.equal((await linkOnly.send()).status, 204);
    const settled = await until(() => fake.state.settled.find((s) => s.id === linkOnly.rid));
    assert.deepEqual(settled, { reward_id: rewardId, id: linkOnly.rid, status: 'CANCELED' });
    const played = (await getJson(`${base}/events?after=0&limit=1000`)).find((e) => e.raw?.id === linkOnly.rid);
    assert.equal(played.kind, 'redemption', 'the redemption is still in Activity');

    // The dashboard's preview reads it the same way.
    const tryIt = await post(`${base}/redeems/test`, { message: 'example.com' });
    assert.equal(tryIt.status, 400);
    assert.match(await tryIt.text(), /points back/);

    // A redemption of a reward Moomu did not make shows on the redeems overlay and is left alone.
    const other = randomUUID();
    await sendEventSub({ subType: 'channel.channel_points_custom_reward_redemption.add', condition: { broadcaster_user_id: tid },
      event: { id: other, broadcaster_user_id: tid, broadcaster_user_login: FAKE_USER.login, broadcaster_user_name: FAKE_USER.display_name,
               user_id: '8302', user_login: 'other', user_name: 'Other', user_input: '', status: 'unfulfilled',
               reward: { id: 'not-moomus', title: 'Posture check', cost: 10, prompt: '' }, redeemed_at: new Date().toISOString() } });
    await sleep(300);
    assert.ok(!fake.state.settled.some((s) => s.id === other));

    // Switched off: the reward is paused on Twitch, not deleted.
    v = await (await post(`${base}/redeems`, { ...v.settings, redeems: [{ ...v.settings.redeems[0], enabled: false }] })).json();
    assert.equal(fake.state.rewards.get(rewardId).is_enabled, false);
  });

  await check('point redeems play on their own overlay link, one at a time, never on the alert link', async () => {
    const tid = FAKE_USER.id;
    const key = `twitch:${tid}`;
    const base = `/v1/channels/${key}`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const alerts = new Client(key, 'overlay');
    const redeems = new Client(key, 'redeems');
    await Promise.all([alerts.opened, redeems.opened]);
    await Promise.all([alerts.ready(), redeems.ready()]);

    // The redemption that waited (a reward Moomu did not make) plays on the redeems link.
    const first = await redeems.next((f) => f.type === 'redeem');
    assert.equal(first.view.reward, 'Posture check');
    assert.equal(first.view.platform, 'twitch');
    assert.equal(first.view.icon, 'gem', 'a reward Moomu did not make gets the gem');
    assert.equal(first.view.cost, '10');
    assert.match(first.view.iconSvg, /<(path|circle|polyline|rect|line)/);
    const state = await getJson(`${base}/state`);
    assert.equal(state.redeemPlaying, first.alertId);
    assert.equal(state.redeemOverlaysConnected, 1);
    alerts.ack(first.alertId); // the alert link cannot end a redemption
    await sleep(200);
    assert.equal((await getJson(`${base}/state`)).redeemPlaying, first.alertId);
    redeems.ack(first.alertId);
    await redeems.next((f) => f.type === 'state' && f.redeemPlaying == null);

    // A redeem with its own icon, shown icon only, from the dashboard's Try on stream.
    let v = await getJson(`${base}/redeems`);
    assert.ok(v.icons.some((i) => i.id === 'heart'), 'the page gets the icons to pick from');
    assert.equal(v.settings.overlay.enabled, true, 'redemptions show by default');
    v = await (await post(`${base}/redeems`, { ...v.settings, redeems: [...v.settings.redeems,
      { id: '', kind: 'plain', title: 'Stretch', prompt: '', cost: 50, enabled: true, input: false, cooldown: 0, twitch: true, kick: false,
        onTwitch: { id: '', error: '' }, onKick: { id: '', error: '' }, icon: 'heart', iconOnly: true },
      { id: '', kind: 'plain', title: 'Bad icon', prompt: '', cost: 50, enabled: false, input: false, cooldown: 0, twitch: false, kick: false,
        onTwitch: { id: '', error: '' }, onKick: { id: '', error: '' }, icon: '<script>', iconOnly: false }] })).json();
    const stretch = v.settings.redeems.find((r) => r.title === 'Stretch');
    assert.equal(stretch.icon, 'heart');
    assert.equal(v.settings.redeems.find((r) => r.title === 'Bad icon').icon, '', 'an unknown icon is dropped');
    const tryIt = await post(`${base}/redeems/test`, { message: '', redeem: stretch.id });
    assert.equal(tryIt.status, 200);
    assert.deepEqual(await tryIt.json(), { text: '' }, 'a plain redeem reads nothing');
    const shown = await redeems.next((f) => f.type === 'redeem' && f.view.reward === 'Stretch');
    assert.equal(shown.view.icon, 'heart');
    assert.equal(shown.view.iconOnly, true);
    assert.equal(shown.view.platform, 'moomu');
    assert.equal(shown.muted, false);
    assert.equal((await post(`${base}/alerts/skip-redeem`, { expectedSeq: first.alertId })).status, 409);
    assert.equal((await getJson(`${base}/state`)).redeemPlaying, shown.alertId);
    // The socket can receive the new state before the POST returns.
    const [, skipped] = await Promise.all([
      redeems.next((f) => f.type === 'state' && f.redeemPlaying == null, 5000, false),
      post(`${base}/alerts/skip-redeem`, { expectedSeq: shown.alertId }),
    ]);
    assert.equal(skipped.status, 200);
    assert.equal((await skipped.json()).redeemPlaying, null);

    // Muting alerts silences redemptions too, and the dashboard can see it.
    assert.equal((await post(`${base}/alerts/mute`)).status, 200);
    assert.equal((await post(`${base}/redeems/test`, { message: '', redeem: stretch.id })).status, 200);
    const hushed = await redeems.next((f) => f.type === 'redeem' && f.alertId > shown.alertId);
    assert.equal(hushed.muted, true, 'a muted channel plays redemptions without sound');
    assert.equal((await getJson(`${base}/state`)).muted, true);
    redeems.ack(hushed.alertId);
    await redeems.next((f) => f.type === 'state' && f.redeemPlaying == null, 5000, false);
    assert.equal((await post(`${base}/alerts/unmute`)).status, 200);

    // Text to speech from the dashboard says whether anything on stream heard
    // it, so the dashboard can play the voice itself. Local runs have no voice.
    const spoken = await post(`${base}/redeems/test`, { message: 'hello from the dashboard' });
    if (spoken.status === 200) {
      const body = await spoken.json();
      assert.equal(typeof body.tts, 'string');
      assert.equal(body.overlays, 1);
      assert.equal(body.muted, false);
      redeems.ack((await redeems.next((f) => f.type === 'redeem' && f.view.tts === body.tts)).alertId);
    } else {
      assert.equal(spoken.status, 400);
      assert.match(await spoken.text(), /voice did not answer/);
    }

    // The overlay page asks for a click when a browser tab blocks its sound,
    // instead of staying silent.
    const page = await (await fetch((await getJson(`${base}/overlay`)).url + '&widget=redeems')).text();
    assert.match(page, /NotAllowedError/);
    assert.match(page, /sound-unlock/);

    // Nothing from the redeems queue reached the alert link.
    await sleep(200);
    assert.ok(!alerts.frames.some((f) => f.type === 'redeem' || (f.type === 'play' && f.event?.kind === 'redemption')),
      'the alert link never plays a redemption');

    // Switched off for the stream: tries are refused in plain words.
    v = await (await post(`${base}/redeems`, { ...v.settings, overlay: { ...v.settings.overlay, enabled: false } })).json();
    const off = await post(`${base}/redeems/test`, { message: '', redeem: stretch.id });
    assert.equal(off.status, 400);
    assert.match(await off.text(), /Show on stream/);
    await post(`${base}/redeems`, { ...v.settings, overlay: { ...v.settings.overlay, enabled: true },
      redeems: v.settings.redeems.filter((r) => r.kind === 'tts' || r.title === 'Stretch') });
    await Promise.all([alerts.close(), redeems.close()]);
  });

  await check('sign in can return to the device page, and only to Moomu pages', async () => {
    const next = (n) => fetch(`${BASE}/auth/twitch/start?next=${encodeURIComponent(n)}`, { redirect: 'manual' });
    const ok = await next('/device?code=BCDF-GHJK');
    assert.equal(Buffer.from(cookieOf(ok, 'moomu_next'), 'hex').toString(), '/device?code=BCDF-GHJK');
    for (const bad of ['https://evil.example', '//evil.example', '/auth/sign-out', '/device<script>']) {
      assert.equal(cookieOf(await next(bad), 'moomu_next'), null, bad);
    }
  });

  let apiToken;
  await check('an app signs in with a device code and gets an API token once', async () => {
    const d = await startDevice();
    assert.match(d.user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    assert.match(d.device_code, /^[0-9a-f]{64}$/);
    assert.equal(d.verification_uri, `${BASE}/device`);
    assert.equal(d.verification_uri_complete, `${BASE}/device?code=${d.user_code}`);
    assert.deepEqual([d.expires_in, d.interval], [600, 5]);

    assert.equal((await poll(d.device_code)).body.error, 'authorization_pending');
    assert.equal((await poll(d.device_code)).body.error, 'slow_down', 'polled too fast');
    assert.equal((await poll('f'.repeat(64))).body.error, 'expired_token');

    const lookup = `${BASE}/v1/device?code=${d.user_code.toLowerCase().replace('-', ' ')}`;
    assert.equal((await fetch(lookup)).status, 401, 'needs the browser session');
    const found = await (await fetch(lookup, { headers: asOwner() })).json();
    assert.deepEqual(found, { userCode: d.user_code, appName: 'Moomu Control' });
    assert.equal((await fetch(`${BASE}/v1/device?code=NOPE`, { headers: asOwner() })).status, 400);

    const approve = (code, yes, origin = BASE) => fetch(`${BASE}/v1/device`, {
      method: 'POST', headers: asOwner(json({ Origin: origin })), body: JSON.stringify({ userCode: code, approve: yes }),
    });
    assert.equal((await approve(d.user_code, true, 'https://evil.example')).status, 403);
    const r = await approve(d.user_code, true);
    assert.equal(r.status, 200);
    assert.equal((await approve(d.user_code, true)).status, 404, 'a code is used once');

    const got = await poll(d.device_code);
    assert.equal(got.status, 200);
    assert.match(got.body.access_token, /^moomu_[0-9a-f]{32}\.[0-9a-f]{64}$/);
    assert.equal(got.body.token_type, 'Bearer');
    assert.equal(got.body.account_id, accountId);
    apiToken = got.body.access_token;
    assert.equal((await poll(d.device_code)).body.error, 'expired_token', 'handed out once');
  });

  await check('the API token works like the owner, without cookies or Origin', async () => {
    const bearer = { Authorization: `Bearer ${apiToken}` };
    const me = await (await fetch(`${BASE}/v1/me`, { headers: bearer })).json();
    assert.equal(me.accountId, accountId);
    assert.equal((await fetch(`${BASE}/v1/channels/${ownKey}/state`, { headers: bearer })).status, 200);
    assert.equal((await fetch(`${BASE}/v1/channels/${key}/state`, { headers: bearer })).status, 403);
    const paused = await fetch(`${BASE}/v1/channels/${ownKey}/alerts/pause`, { method: 'POST', headers: bearer });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).paused, true);
    await fetch(`${BASE}/v1/channels/${ownKey}/alerts/resume`, { method: 'POST', headers: bearer });
    const feed = new Client(ownKey, 'feed', 0, { headers: bearer });
    await feed.opened;
    await feed.ready();
    await feed.close();
    assert.equal((await fetch(`${BASE}/v1/apps`, { headers: bearer })).status, 401, 'apps cannot list apps');
    assert.equal((await fetch(`${BASE}/v1/marketplace/studio`, { headers: bearer })).status, 401, 'apps cannot read seller drafts');
    const other = await startDevice();
    const byApp = await fetch(`${BASE}/v1/device`, {
      method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ userCode: other.user_code, approve: true }),
    });
    assert.equal(byApp.status, 401, 'an app cannot approve another app');
    const wrong = apiToken.slice(0, -4) + 'aaaa';
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: { Authorization: `Bearer ${wrong}` } })).status, 401);
  });

  await check('the owner\'s apps get Twitch and Kick tokens from Moomu, which renews them', async () => {
    const bearer = { Authorization: `Bearer ${apiToken}` };
    const token = (p, q = '', headers = bearer) => fetch(`${BASE}/v1/channels/${ownKey}/platforms/${p}/token${q}`, { headers });
    const youtubeChat = (headers, channel = ownKey) => fetch(`${BASE}/v1/channels/${channel}/platforms/youtube/chat`, { headers });
    assert.equal((await youtubeChat({ Authorization: 'Bearer expired' })).status, 401);
    assert.equal((await youtubeChat(asOwner())).status, 403, 'raw YouTube chat is app only');
    assert.equal((await youtubeChat({Authorization: `Bearer ${ADMIN}`})).status, 403);
    assert.equal((await youtubeChat(bearer, key)).status, 403);
    assert.equal((await youtubeChat(bearer)).status, 409, 'no Google link, no feed');
    assert.equal((await fetch(`${BASE}/v1/channels/${ownKey}/youtube-read`, {method:'POST', headers: bearer})).status, 404, 'no direct access to the reader');
    assert.equal((await token('twitch', '', asOwner())).status, 403, 'only an app can ask');
    assert.equal((await token('twitch', '', { Authorization: `Bearer ${ADMIN}` })).status, 403);
    assert.equal((await fetch(`${BASE}/v1/channels/${key}/platforms/twitch/token`, { headers: bearer })).status, 403);

    const before = await token('twitch');
    if (before.status === 409) {
      const body = await before.json();
      assert.equal(body.error, 'needs_permission');
      assert.match(body.url, /\/app\/reconnect\?for=apps$/);
      const start = await fetch(`${BASE}/auth/twitch/start?scopes=apps&next=%2Fapp%3Fallowed%3D1`, { redirect: 'manual' });
      const scope = new URL(start.headers.get('location')).searchParams.get('scope');
      assert.match(scope, /user:write:chat/);
      assert.match(scope, /channel:manage:broadcast/);
      const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const done = await fetch(approve.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_oauth=${cookieOf(start, 'moomu_oauth')}; moomu_next=${cookieOf(start, 'moomu_next')}` } });
      assert.equal(done.headers.get('location'), '/app?allowed=1');
    }
    const got = await token('twitch');
    assert.equal(got.status, 200);
    const t = await got.json();
    assert.equal(t.platform, 'twitch');
    assert.equal(t.clientId, 't9z14i1qdp044der47bq7lpu5w0eru');
    assert.equal(t.userId, FAKE_USER.id);
    assert.ok(t.accessToken && t.expiresAt > Date.now() / 1000);
    assert.ok(!('refreshToken' in t), 'the renewal token stays on Moomu');
    const again = await (await token('twitch')).json();
    assert.equal(again.accessToken, t.accessToken, 'a good token is reused');

    // Twitch forgets the token: a fresh ask renews it once, for both callers at the same time.
    fake.state.userTokens.delete(t.accessToken);
    const [a, b] = await Promise.all([token('twitch', '?fresh=1'), token('twitch', '?fresh=1')]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const [ta, tb] = [await a.json(), await b.json()];
    assert.notEqual(ta.accessToken, t.accessToken);
    assert.equal(ta.accessToken, tb.accessToken, 'one renewal, shared');
    assert.equal((await (await fetch(`${BASE}/v1/channels/${ownKey}/permissions`, { headers: asOwner() })).json()).apps, 'ok');

    const kick = await token('kick');
    assert.equal(kick.status, 409);
    assert.equal((await kick.json()).error, 'not_linked');
    assert.equal((await token('nonsense')).status, 404);
  });

  await check('Stream Deck keys act through the app token, never without it', async () => {
    const bearer = { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' };
    const deck = async (action, body, headers = bearer) => {
      const res = await fetch(`${BASE}/v1/channels/${ownKey}/deck/${action}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
      return { status: res.status, body: res.status === 200 ? await res.json() : null };
    };
    assert.equal((await deck('chat', { text: 'hi' }, { 'Content-Type': 'application/json' })).status, 401, 'needs a sign in');
    assert.equal((await fetch(`${BASE}/v1/channels/${key}/deck/chat`, { method: 'POST', headers: bearer, body: '{}' })).status, 403, 'only own channels');
    assert.equal((await deck('nonsense')).status, 404);

    const base = `/v1/channels/${ownKey}`;
    const bot = (await (await fetch(`${BASE}${base}/bot`, { headers: bearer })).json()).settings;
    const setBot = (enabled) => fetch(`${BASE}${base}/bot`, { method: 'POST', headers: bearer, body: JSON.stringify({ ...bot, enabled }) });
    try {
      await setBot(false);
      assert.equal((await deck('chat', { text: 'hello' })).body.ok, false, 'the bot is off');
      await setBot(true);
      assert.equal((await deck('chat', { text: '   ' })).body.ok, false, 'an empty line');
      const before = fake.state.chatSent.length;
      const said = await deck('chat', { text: 'Be right back\nfolks' });
      assert.deepEqual(said.body, { ok: true, message: 'Sent.' });
      assert.equal(fake.state.chatSent.at(-1).message, 'Be right back folks');
      assert.equal(fake.state.chatSent.length, before + 1);

      const nobody = await deck('shoutout', { login: 'no_such_streamer_here' });
      assert.equal(nobody.body.ok, false);
      assert.match(nobody.body.message, /no one called/);
      assert.equal((await deck('shoutout', {})).body.ok, false, 'needs a name');
      fake.state.users.set('deckpal', { id: '8311', login: 'deckpal', display_name: 'DeckPal', profile_image_url: '' });
      const so = await deck('shoutout', { login: 'https://twitch.tv/DeckPal/' });
      assert.equal(so.body.ok, true);
      assert.match(so.body.message, /DeckPal/);
      assert.equal(fake.state.chatSent.at(-1).message, so.body.message, 'the line goes to chat');

      const ad = await deck('ad', { length: 60 });
      assert.deepEqual(ad.body, { ok: true, message: 'Running a 60 second ad.' });
      assert.deepEqual(fake.state.commercials.at(-1), { broadcaster_id: FAKE_USER.id, length: 60 });
      await deck('ad', { length: 900 });
      assert.equal(fake.state.commercials.at(-1).length, 180, 'kept to Twitch\'s longest');
    } finally {
      await setBot(bot.enabled);
    }
  });

  await check('denying an app, and removing one, both stop it', async () => {
    const d = await startDevice();
    const deny = await fetch(`${BASE}/v1/device`, {
      method: 'POST', headers: asOwner(json({ Origin: BASE })), body: JSON.stringify({ userCode: d.user_code, approve: false }),
    });
    assert.deepEqual(await deny.json(), { approved: false });
    assert.equal((await poll(d.device_code)).body.error, 'access_denied');

    // A local test database may hold apps from earlier runs: use the newest.
    const apps = await (await fetch(`${BASE}/v1/apps`, { headers: asOwner() })).json();
    const app = apps[0];
    assert.equal(app.name, 'Moomu Control');
    assert.ok(app.lastUsedAt > 0, 'last use is recorded');
    assert.ok(!JSON.stringify(apps).includes(apiToken.split('.')[1]), 'the secret is never listed');
    const revoke = (origin) => fetch(`${BASE}/v1/apps/${app.id}/revoke`, { method: 'POST', headers: asOwner({ Origin: origin }) });
    assert.equal((await revoke('https://evil.example')).status, 403);
    assert.equal((await revoke(BASE)).status, 200);
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: { Authorization: `Bearer ${apiToken}` } })).status, 401);
    const after = await (await fetch(`${BASE}/v1/apps`, { headers: asOwner() })).json();
    assert.equal(after.length, apps.length - 1);
    assert.ok(!after.some((x) => x.id === app.id));
  });

  await check('a Kick account links from the dashboard, and its webhooks feed the channel', async () => {
    const k = fake.state.kick;
    const ch = `${BASE}/v1/channels/${ownKey}`;
    const start = () => fetch(`${ch}/platforms/kick/link`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    const approve = async (res) => fetch((await res.json()).url, { redirect: 'manual' });

    const before = await (await fetch(`${ch}/platforms`, { headers: asOwner() })).json();
    const kickRow = before.find((p) => p.platform === 'kick');
    assert.equal(kickRow.ready, true, 'Kick is on when its keys are set');
    assert.equal(before.find((p) => p.platform === 'youtube').ready, false, 'YouTube stays off without keys');
    assert.ok(!before.some((p) => p.platform === 'tiktok'), 'TikTok can no longer be linked');
    assert.equal(kickRow.enabled, true, 'a platform starts switched on');

    // The callback only counts in the browser that started the link.
    const stolen = await approve(await start());
    const noCookie = await fetch(stolen.headers.get('location'), { redirect: 'manual' });
    assert.match(noCookie.headers.get('location'), /link=expired/);

    const res = await start();
    assert.equal(res.status, 200);
    const nonce = cookieOf(res, 'moomu_link');
    assert.ok(nonce, 'a link cookie is set');
    const back = await approve(res);
    assert.match(back.headers.get('location'), /^http:\/\/localhost:8787\/auth\/kick\/callback\?/);
    const loggedOut = await fetch(back.headers.get('location'), { redirect: 'manual', headers: { Cookie: `moomu_link=${nonce}` } });
    assert.match(loggedOut.headers.get('location'), /link=expired/);
    const done = await fetch(back.headers.get('location'), { redirect: 'manual', headers: { Cookie: `${asOwner().Cookie}; moomu_link=${nonce}` } });
    assert.match(done.headers.get('location'), /link=done&platform=kick/);
    assert.equal(cookieOf(done, 'moomu_link'), '', 'the link cookie is cleared');
    assert.ok(k.verifiers.at(-1)?.length >= 43, 'PKCE verifier sent');
    assert.equal(k.subscriptions.length, 8, 'Moomu asks Kick for its events');

    const after = await (await fetch(`${ch}/platforms`, { headers: asOwner() })).json();
    const linked = after.find((p) => p.platform === 'kick').account;
    assert.equal(linked.login, 'kickharu');
    assert.equal(linked.url, 'https://kick.com/kickharu');
    assert.equal(linked.live, true);
    assert.ok(!JSON.stringify(after).includes('kick-token'), 'tokens never leave the channel');
    const refreshed = await fetch(`${ch}/platforms/kick/refresh`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(refreshed.status, 200);
    assert.equal(k.subscriptions.length, 8, 'refreshing does not subscribe twice');

    // A plain link reads the channel; allowing title edits links again with channel:write, and it sticks.
    assert.ok(!k.asked.at(-1).includes('channel:write'), 'a plain link asks for no title edits');
    assert.equal(after.find((p) => p.platform === 'kick').canEditTitle, false);
    const linkAgain = async (q) => {
      const r = await fetch(`${ch}/platforms/kick/link${q}`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
      const n = cookieOf(r, 'moomu_link');
      const b = await approve(r);
      const d = await fetch(b.headers.get('location'), { redirect: 'manual', headers: { Cookie: `${asOwner().Cookie}; moomu_link=${n}` } });
      assert.match(d.headers.get('location'), /link=done&platform=kick/);
    };
    await linkAgain('?edits=1');
    assert.match(k.asked.at(-1), /moderation:ban channel:write$/);
    const edits = await (await fetch(`${ch}/platforms`, { headers: asOwner() })).json();
    assert.equal(edits.find((p) => p.platform === 'kick').canEditTitle, true);
    await linkAgain('');
    assert.match(k.asked.at(-1), /channel:write/, 'linking again keeps title edits');
    assert.equal(k.subscriptions.length, 8, 'linking again does not subscribe twice');

    const hook = async (type, payload, { tamper = false } = {}) => {
      const id = randomUUID();
      const ts = new Date().toISOString();
      const body = JSON.stringify(payload);
      const sig = k.sign(id, ts, tamper ? body + ' ' : body);
      return fetch(`${BASE}/kick/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Kick-Event-Message-Id': id, 'Kick-Event-Subscription-Id': 's',
                   'Kick-Event-Signature': sig, 'Kick-Event-Message-Timestamp': ts, 'Kick-Event-Type': type,
                   'Kick-Event-Version': '1' },
        body,
      });
    };
    const broadcaster = { is_anonymous: false, user_id: k.user.user_id, username: 'KickHaru', is_verified: false,
                          profile_picture: '', channel_slug: 'kickharu' };
    const viewer = { is_anonymous: false, user_id: 990001, username: 'Bramble', is_verified: false, profile_picture: '',
                     channel_slug: 'bramble', identity: { username_color: '#31A2F2',
                       badges: [{ text: 'Moderator', type: 'moderator' }, { text: 'Sub Gifter', type: 'sub_gifter', count: 60 }] } };
    const followBody = { broadcaster, follower: viewer };
    assert.equal((await hook('channel.followed', followBody, { tamper: true })).status, 401, 'a bad signature is refused');
    assert.equal((await hook('channel.followed', followBody)).status, 200);

    // Commands answer in Kick chat.
    const botPath = `/v1/channels/${ownKey}/bot`;
    const bot = await getJson(botPath);
    const saved = await fetch(`${BASE}${botPath}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true,
                             commands: [...bot.settings.commands.filter((c) => c.name !== 'kickhi'),
                                        { name: 'kickhi', reply: 'Hi ${user} from Moomu', cooldown: 0 }] }),
    });
    assert.equal(saved.status, 200);
    const line = { message_id: 'kmsg-1', replies_to: null, broadcaster, sender: viewer,
                   content: '!kickhi [emote:37226:KEKW]', emotes: [{ emote_id: '37226', positions: [{ s: 8, e: 25 }] }],
                   created_at: new Date().toISOString() };
    assert.equal((await hook('chat.message.sent', line)).status, 200);
    const events = await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`);
    const kickEvents = events.filter((e) => e.platform === 'kick');
    const fol = kickEvents.find((e) => e.kind === 'follow');
    assert.equal(fol.actor.id, 'kick:990001', 'Kick ids never mix with Twitch ids');
    const chatLineEv = kickEvents.find((e) => e.kind === 'chat');
    assert.equal(chatLineEv.message, '!kickhi KEKW');
    assert.equal(chatLineEv.chat.color, '#31A2F2');
    assert.equal(chatLineEv.chat.emotes[0].url, 'https://files.kick.com/emotes/37226/fullsize');
    // Kick lines carry Kick's own badges, which Moomu serves.
    assert.deepEqual(chatLineEv.chat.badges.map((b) => b.url), ['/badges/kick/moderator.svg', '/badges/kick/sub_gifter-50.svg']);
    const icon = await fetch(`${BASE}${chatLineEv.chat.badges[0].url}`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.match(await icon.text(), /^<svg/);
    assert.equal((await fetch(`${BASE}/badges/kick/nope.svg`)).status, 404);
    for (let i = 0; i < 20 && !k.chat.length; i++) await sleep(100);
    assert.equal(k.chat.at(-1)?.content, 'Hi Bramble from Moomu');
    assert.equal(k.chat.at(-1)?.type, bot.sender.kind === 'moomu' ? 'bot' : 'user', 'the right Kick account answers');

    // Kick viewers earn points too, with their own balance, and Kick going live alone counts as live.
    const pointsPath = `/v1/channels/${ownKey}/loyalty`;
    const adminPost = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const pointsBefore = (await getJson(pointsPath)).settings;
    await adminPost(pointsPath, { ...pointsBefore, enabled: true, name: 'points' });
    const quill = { ...viewer, user_id: 990002, username: 'Quill', channel_slug: 'quill', identity: { username_color: '#E1B12C', badges: [] } };
    const kickBalance = async () => (await getJson(`${pointsPath}/viewers?q=quill&platform=kick`)).viewers.find((v) => v.id === 'kick:990002')?.balance ?? 0;
    assert.equal((await hook('channel.followed', { broadcaster, follower: quill })).status, 200);
    assert.equal(await kickBalance(), 50, 'a Kick follow pays the follow bonus');
    const kickLive = (live) => hook('livestream.status.updated', { broadcaster, is_live: live, title: 'Kick only',
      started_at: new Date().toISOString(), ended_at: live ? null : new Date().toISOString() });
    assert.equal((await kickLive(true)).status, 200);
    assert.equal((await hook('chat.message.sent', { ...line, message_id: 'kmsg-pts', sender: quill, content: 'hi from kick', emotes: [] })).status, 200);
    assert.ok(await until(async () => (await kickBalance()) >= 65), 'a Kick chatter is paid for watching and chatting');
    const kickPoints = (await getJson(`${pointsPath}/viewers?platform=kick`)).viewers.find((v) => v.id === 'kick:990002');
    assert.equal(kickPoints.platform, 'kick');
    assert.ok(!(await getJson(`${pointsPath}/viewers?platform=twitch`)).viewers.some((v) => v.id.startsWith('kick:')), 'each platform lists its own viewers');
    const { entries: kickLedger } = await getJson(`${pointsPath}/viewers/kick%3A990002/ledger`);
    assert.ok(kickLedger.some((e) => e.reason === 'Watching'));
    const said = k.chat.length;
    assert.equal((await hook('chat.message.sent', { ...line, message_id: 'kmsg-pts2', sender: quill, content: '!points', emotes: [] })).status, 200);
    for (let i = 0; i < 20 && k.chat.length === said; i++) await sleep(100);
    assert.match(k.chat.at(-1)?.content ?? '', /^Quill has \d[\d,]* points/, 'a Kick viewer checks their own balance');
    assert.equal((await kickLive(false)).status, 200);
    await adminPost(pointsPath, { ...pointsBefore });

    // The same title and category set on Twitch and Kick together is one activity row naming both.
    const sameTitle = 'One title for every platform';
    const infoCount = async () => (await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`))
      .filter((e) => e.raw?.moomuInfo?.title === sameTitle);
    assert.equal((await sendEventSub({ subType: 'channel.update', condition: { broadcaster_user_id: FAKE_USER.id },
      event: { broadcaster_user_id: FAKE_USER.id, broadcaster_user_login: FAKE_USER.login, broadcaster_user_name: FAKE_USER.display_name,
               title: sameTitle, language: 'en', category_id: '509658', category_name: 'Just Chatting',
               content_classification_labels: [] } })).status, 204);
    assert.equal((await hook('livestream.metadata.updated', { broadcaster,
      metadata: { title: sameTitle, language: 'en', has_mature_content: false,
                  category: { id: 15, name: 'Just Chatting', thumbnail: '' } } })).status, 200);
    const merged = await infoCount();
    assert.equal(merged.length, 1, 'one row for both platforms');
    assert.deepEqual(merged[0].raw.moomuInfo.platforms, ['twitch', 'kick']);
    assert.equal(merged[0].rawType, 'channel.update');
    // A category change on its own says so.
    await hook('livestream.metadata.updated', { broadcaster,
      metadata: { title: sameTitle, language: 'en', has_mature_content: false, category: { id: 16, name: 'Minecraft', thumbnail: '' } } });
    const catRows = (await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`))
      .filter((e) => e.raw?.moomuInfo?.category === 'Minecraft');
    assert.deepEqual(catRows.map((e) => e.raw.moomuInfo.changed), [['category']]);

    // Allowing rewards links Kick again with channel:rewards:write; text to speech is made there, and a link gets points back.
    await linkAgain('?rewards=1');
    assert.match(k.asked.at(-1), /channel:rewards:write/);
    assert.match(k.asked.at(-1), /channel:write/, 'title edits stay allowed');
    const redeemsPath = `/v1/channels/${ownKey}/redeems`;
    let rv = await getJson(redeemsPath);
    assert.equal(rv.kick.allowed, true);
    rv = await (await fetch(`${BASE}${redeemsPath}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...rv.settings, redeems: [{ ...rv.settings.redeems[0], enabled: true }] }),
    })).json();
    const kickReward = rv.settings.redeems[0].onKick.id;
    assert.ok(kickReward, 'the reward was made on Kick');
    assert.equal(k.rewards.get(kickReward).is_user_input_required, true);
    assert.equal((await hook('channel.reward.redemption.updated', { id: 'kred-1', status: 'pending', user_input: 'www.spam.example',
      reward: { id: kickReward, title: 'Text to speech', cost: 750, description: '' }, redeemer: viewer, broadcaster,
      redeemed_at: new Date().toISOString() })).status, 200);
    for (let i = 0; i < 40 && !k.settled.length; i++) await sleep(100);
    assert.deepEqual(k.settled.at(-1), { action: 'reject', ids: ['kred-1'] });
    await fetch(`${BASE}${redeemsPath}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...rv.settings, redeems: [{ ...rv.settings.redeems[0], enabled: false }] }),
    });

    // Switched off: the link stays, Kick's events are ignored and the apps are told it is off.
    const switched = await fetch(`${ch}/platforms/kick/off`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(switched.status, 200);
    const offRow = (await switched.json()).find((p) => p.platform === 'kick');
    assert.equal(offRow.enabled, false);
    assert.equal(offRow.account.login, 'kickharu', 'switching off keeps the link');
    const offCount = (await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`)).length;
    await hook('channel.followed', followBody);
    assert.equal((await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`)).length, offCount, 'nothing arrives while off');
    assert.equal((await fetch(`${ch}/platforms/kick/on`, { method: 'POST', headers: asOwner({ Origin: BASE }) })).status, 200);
    assert.equal((await (await fetch(`${ch}/platforms`, { headers: asOwner() })).json())
      .find((p) => p.platform === 'kick').enabled, true);

    // Webhooks for a Kick channel nobody linked are accepted and dropped.
    assert.equal((await hook('channel.followed', { broadcaster: { ...broadcaster, user_id: 5 }, follower: viewer })).status, 200);

    const unlinked = await fetch(`${ch}/platforms/kick/unlink`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(unlinked.status, 200);
    assert.equal((await unlinked.json()).find((p) => p.platform === 'kick').account, undefined);
    assert.equal(k.subscriptions.length, 0, 'the webhooks are stopped');
    const count = (await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`)).length;
    await hook('channel.followed', followBody);
    assert.equal((await getJson(`/v1/channels/${ownKey}/events?after=0&limit=1000`)).length, count, 'nothing arrives once unlinked');
  });

  await check('signing in with Kick makes a Kick channel, and Twitch links to it', async () => {
    const k = fake.state.kick;
    const kickKey = `kick:${k.user.user_id}`;
    const kickIn = async () => {
      const start = await fetch(`${BASE}/auth/kick/start`, { redirect: 'manual' });
      assert.equal(start.status, 302);
      const signin = cookieOf(start, 'moomu_signin');
      assert.ok(signin, 'a sign in cookie is set');
      const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const back = approve.headers.get('location');
      assert.match(back, /\/auth\/kick\/callback\?.*state=signin\./);
      const wrong = await fetch(back, { redirect: 'manual' });
      assert.equal(wrong.headers.get('location'), '/?signin=expired&from=kick', 'only the browser that started it');
      return fetch(back, { redirect: 'manual', headers: { Cookie: `moomu_signin=${signin}` } });
    };
    const kickSession = cookieOf(await kickIn(), 'moomu_session');
    assert.ok(kickSession, 'Kick signs in');
    const asKick = (extra = {}) => ({ Cookie: `moomu_session=${kickSession}`, ...extra });
    const me = await (await fetch(`${BASE}/v1/me`, { headers: asKick() })).json();
    assert.ok(me.identities.some((i) => i.platform === 'kick' && i.login === 'kickharu'));
    const own = me.channels.find((c) => c.key === kickKey);
    assert.equal(own?.role, 'owner', 'the Kick account owns a channel of its own');
    assert.equal(own.name, 'KickHaru');

    const ch = `${BASE}/v1/channels/${kickKey}`;
    let rows = await (await fetch(`${ch}/platforms`, { headers: asKick() })).json();
    assert.deepEqual(rows.map((r) => r.platform), ['kick', 'twitch', 'youtube'], 'a neutral order');
    assert.equal(rows.find((r) => r.platform === 'kick').home, true);
    assert.equal(rows.find((r) => r.platform === 'kick').account.login, 'kickharu');
    assert.equal(rows.find((r) => r.platform === 'twitch').account, undefined);
    assert.equal(rows.find((r) => r.platform === 'twitch').ready, true);
    assert.ok(k.subscriptions.length >= 8, 'Kick events are on from the first sign in');
    const home = await fetch(`${ch}/platforms/kick/unlink`, { method: 'POST', headers: asKick({ Origin: BASE }) });
    assert.equal(home.status, 409, 'the platform a channel was made with stays linked');

    // Signing in again finds the same account.
    const again = await (await fetch(`${BASE}/v1/me`, { headers: { Cookie: `moomu_session=${cookieOf(await kickIn(), 'moomu_session')}` } })).json();
    assert.equal(again.accountId, me.accountId);

    // Apps get no Twitch token on a channel without Twitch.
    const noTwitch = await fetch(`${ch}/twitch`, { headers: asKick() });
    assert.equal((await noTwitch.json()).linked, false);

    // Link Twitch from the Platforms page.
    const tw = { id: '555001', login: 'kicktw', display_name: 'KickTw', profile_image_url: '' };
    fake.state.users.set(tw.login, tw);
    fake.state.as = tw;
    try {
      const link = await fetch(`${ch}/platforms/twitch/link`, { method: 'POST', headers: asKick({ Origin: BASE }) });
      assert.equal(link.status, 200);
      const twlink = cookieOf(link, 'moomu_twlink');
      assert.ok(twlink);
      const start = await fetch(`${BASE}${(await link.json()).url}`, { redirect: 'manual', headers: { Cookie: `moomu_twlink=${twlink}` } });
      assert.equal(cookieOf(start, 'moomu_twlink'), null, 'starting the link keeps its cookie');
      const state = cookieOf(start, 'moomu_oauth');
      const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const done = await fetch(approve.headers.get('location'), {
        redirect: 'manual',
        headers: { Cookie: `moomu_oauth=${state}; moomu_twlink=${twlink}; moomu_session=${kickSession}` },
      });
      assert.equal(done.headers.get('location'), '/app/platforms?link=done&platform=twitch');
    } finally {
      fake.state.as = null;
    }
    rows = await (await fetch(`${ch}/platforms`, { headers: asKick() })).json();
    assert.equal(rows.find((r) => r.platform === 'twitch').account.login, 'kicktw');

    // Twitch events for that account land in the Kick channel.
    const before = (await getJson(`/v1/channels/${kickKey}/events?after=0&limit=1000`)).length;
    assert.equal((await sendEventSub(follow(tw.id, 1))).status, 204);
    const evs = await getJson(`/v1/channels/${kickKey}/events?after=0&limit=1000`);
    assert.equal(evs.length, before + 1, 'the follow arrives in the Kick channel');
    assert.equal(evs.at(-1).platform, 'twitch');
    assert.equal(evs.at(-1).channel, kickKey);

    // Signing in with that Twitch account opens the same channel.
    fake.state.as = tw;
    try {
      const twSession = cookieOf(await signIn(), 'moomu_session');
      const twMe = await (await fetch(`${BASE}/v1/me`, { headers: { Cookie: `moomu_session=${twSession}` } })).json();
      assert.equal(twMe.accountId, me.accountId);
      assert.ok(!twMe.channels.some((c) => c.key === `twitch:${tw.id}`), 'no second channel');
    } finally {
      fake.state.as = null;
    }

    // Unlink Twitch: its events stop arriving here.
    const off = await fetch(`${ch}/platforms/twitch/unlink`, { method: 'POST', headers: asKick({ Origin: BASE }) });
    assert.equal(off.status, 200);
    const count = (await getJson(`/v1/channels/${kickKey}/events?after=0&limit=1000`)).length;
    await sendEventSub(follow(tw.id, 2));
    assert.equal((await getJson(`/v1/channels/${kickKey}/events?after=0&limit=1000`)).length, count);
  });

  // Exercise the browser API and the real Directory, including its stored
  // snapshots. This fixture never needs a Stripe account or a payment key.
  const market = async (cookie, op, body, expected = 200, origin = BASE) => {
    const headers = cookie ? { Cookie: `moomu_session=${cookie}` } : {};
    const res = await fetch(`${BASE}/v1/marketplace/${op}`, body === undefined ? { headers } : {
      method: 'POST', headers: json({ ...headers, Origin: origin }), body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, expected, `marketplace/${op} returned ${res.status}: ${text}`);
    return res.ok ? JSON.parse(text) : text;
  };
  const publicListing = async (id) => (await market(null, 'catalog')).listings.find((l) => l.id === id);
  const design = (id, revision, expected = 200) => market(null, `design?id=${id}&revision=${revision}`, undefined, expected);
  const customSource = {
    html: '<section>Good morning</section>', js: 'Moomu.on("alert", () => {});', css: 'section{color:gold}',
    format: 'moomu', fields: JSON.stringify({ text: { type: 'text', value: 'Morning' } }),
  };
  const product = {
    seller: 'Paper Studio', title: 'Daybreak', parts: ['alert'], priceCents: 0,
    description: 'An alert for morning streams.', sources: { alert: customSource },
  };

  await check('marketplace accepts only browser-owned, same-origin designs and validates custom sources', async () => {
    for (const op of ['studio', 'sales', 'purchases']) await market(null, op, undefined, 401);
    await market(null, 'save', { product }, 401);
    await market(session, 'save', { product }, 403, 'https://elsewhere.example');
    await market(session, 'save', { product, actor: 'other', operator: true }, 400);
    await market(session, 'save', { product, padding: 'x'.repeat(800000) }, 413);
    await market(null, 'design', undefined, 400);
    await design('not-a-listing', 1, 400);
    for (const invalid of [
      { title: '../escape' }, { seller: 'Moomu Support' }, { description: '<script>bad()</script>' },
      { parts: ['alert', 'alert'] }, { parts: ['script'] }, { priceCents: 499 }, { priceCents: 15001 },
      { code: 'alert(1)' }, { creative: {} }, { sources: undefined }, { sources: {} },
      { parts: ['alert', 'chat'] }, { sources: { alert: customSource, chat: customSource } },
      { sources: { alert: { ...customSource, a: true } } },
      { sources: { latest: customSource } },
      { sources: { alert: { ...customSource, format: 'other' } } },
      { parts: ['screen'], sources: { screen: { ...customSource, format: 'streamelements' } } },
      { sources: { alert: { ...customSource, html: '', js: '   ' } } },
      { sources: { alert: { ...customSource, html: 'é'.repeat(47500) } } },
      { sources: { alert: { ...customSource, fields: '{"__proto__":{"type":"text"}}' } } },
      { sources: { alert: { ...customSource, fields: '{"test":{"label":{}}}' } } },
      { sources: { alert: { ...customSource, fields: '{"test":{"options":{"k":[]}}}' } } },
    ]) await market(session, 'save', { product: { ...product, ...invalid } }, 400);
  });

  await check('custom sources need explicit review and ship only with the published free revision', async () => {
    const operator = await signInAs(runner);
    const sources = {
      alert: customSource,
      chat: { ...customSource, format: 'streamelements', html: '<div>Chat</div>', js: '', css: ' '.repeat(10000) },
      screen: { ...customSource, html: '<h1>Live shortly</h1>', js: '' },
    };
    const custom = { ...product, parts: ['chat', 'screen', 'alert'], sources };
    const { id } = await market(session, 'save', { product: custom });
    await design(id, 1, 404);
    await design(id, 0, 400);
    await market(null, `design?id=${id}`, undefined, 400);
    await market(session, 'submit', { id, revision: 1, rights: true, codeReviewed: true });
    const review = (await market(operator, 'studio')).review.find((l) => l.id === id);
    assert.deepEqual(review.product, custom);
    await design(id, 2, 404);
    await market(operator, 'approve', { id, revision: 2 }, 400);
    await market(operator, 'approve', { id, revision: 2, codeReviewed: false }, 400);
    await market(operator, 'approve', { id, revision: 2, codeReviewed: true });
    const card = await publicListing(id);
    assert.ok(!('sources' in card.product));
    assert.deepEqual(card.product.codedParts, custom.parts);
    assert.deepEqual(card.product.formats, { chat: 'streamelements', alert: 'moomu', screen: 'moomu' });
    assert.ok(!('creative' in card.product));
    const published = await design(id, 3);
    assert.deepEqual(published, { listing: { ...card, product: custom } });
    await design(id, 2, 404);
    const edit = { ...custom, sources: { ...sources, alert: { ...customSource, html: 'Another revision' } } };
    await market(session, 'save', { id, revision: 3, product: edit });
    await market(session, 'submit', { id, revision: 4, rights: true });
    assert.deepEqual(await design(id, 3), published);
    await design(id, 5, 404);
    await market(operator, 'approve', { id, revision: 5 }, 400);
    await market(operator, 'approve', { id, revision: 5, codeReviewed: true });
    await design(id, 3, 404);
    assert.deepEqual((await design(id, 6)).listing.product, edit);
    await market(session, 'archive', { id, revision: 6 });
    await design(id, 6, 404);
    await market(session, 'delete', { id, revision: 7 });
  });

  await check('marketplace review keeps drafts private, even from operators, and protects approved versions', async () => {
    const operator = await signInAs(runner);
    assert.ok(operator && watcherSession);
    const studio = await market(session, 'studio');
    assert.equal(studio.operator, false);
    assert.match(studio.sellerId, /^s[0-9a-f]{24}$/);
    assert.equal((await market(operator, 'studio')).operator, true);
    const review = async (id) => (await market(operator, 'studio')).review.find((l) => l.id === id);

    const own = await market(operator, 'save', { product });
    await market(operator, 'submit', { ...own, revision: 1, rights: true });
    assert.equal(await review(own.id), undefined);
    await market(operator, 'approve', { ...own, revision: 2 }, 403);
    await market(operator, 'withdraw', { ...own, revision: 2 });
    await market(operator, 'delete', { ...own, revision: 3 });

    const { id } = await market(session, 'save', { product });
    const listing = async () => (await market(session, 'studio')).listings.find((l) => l.id === id);
    const draft = await listing();
    assert.deepEqual([draft.status, draft.revision, draft.published], ['draft', 1, false]);
    assert.equal(await review(id), undefined);
    assert.equal(await publicListing(id), undefined);
    // A channel teammate and a site operator both lack ownership of the listing.
    for (const other of [watcherSession, operator]) {
      assert.ok(!(await market(other, 'studio')).listings.some((l) => l.id === id));
      await market(other, 'save', { id, revision: 1, product }, 404);
      await market(other, 'delete', { id, revision: 1 }, 404);
    }
    await market(session, 'submit', { id }, 400);
    await market(session, 'submit', { id, revision: 1 }, 400);
    await market(session, 'submit', { id, revision: 1, rights: false }, 400);
    await market(session, 'submit', { id, revision: 1, rights: true });
    assert.equal((await review(id)).status, 'pending');
    assert.deepEqual((await market(watcherSession, 'studio')).review, []);
    await market(session, 'save', { id, revision: 2, product }, 409);
    await market(session, 'delete', { id, revision: 2 }, 409);
    await market(watcherSession, 'approve', { id, revision: 2 }, 403);
    await market(operator, 'approve', { id, revision: 1 }, 409);
    assert.equal(await publicListing(id), undefined);
    await market(operator, 'approve', { id, revision: 2, codeReviewed: true });
    const live = await publicListing(id);
    assert.ok(live?.updatedAt > 0);
    const { sources, ...metadata } = product;
    assert.deepEqual(live, { id, sellerId: studio.sellerId, revision: 3, status: 'live', published: true,
      updatedAt: live.updatedAt, product: { ...metadata, codedParts: ['alert'], formats: { alert: sources.alert.format } } });
    await market(session, 'delete', { id, revision: 3 }, 409);

    const edit = { ...product, title: 'Unreleased revision' };
    await market(session, 'save', { id, revision: 3, product: edit });
    await market(session, 'save', { id, revision: 3, product }, 409);
    assert.deepEqual((await listing()).product, edit);
    assert.deepEqual((await review(id)).product, product);
    assert.deepEqual(await publicListing(id), live);
    await market(session, 'submit', { id, revision: 4, rights: true });
    assert.deepEqual((await review(id)).product, edit);
    assert.deepEqual(await publicListing(id), live);
    await market(operator, 'return', { id, revision: 5 }, 400);
    const note = 'Explain the changes in the description.';
    await market(operator, 'return', { id, revision: 5, note });
    assert.equal((await listing()).note, note);
    assert.deepEqual(await publicListing(id), live);
    await market(session, 'save', { id, revision: 6, product: edit }, 409);
    await market(session, 'archive', { id, revision: 6 });
    assert.equal(await publicListing(id), undefined);
    assert.equal(await review(id), undefined);
    assert.equal((await listing()).published, false);
    await market(session, 'delete', { id, revision: 7 });
    assert.equal(await listing(), undefined);
  });

  await check('closed checkout keeps paid designs private and account deletion removes listings', async () => {
    const seller = { id: randomChannelId(), login: 'paperstudio', display_name: 'PaperStudio', profile_image_url: '' };
    fake.state.users.set(seller.login, seller);
    const owner = await signInAs(seller);
    const operator = await signInAs(runner);
    assert.equal((await market(owner, 'studio')).checkout, 'closed');
    const publish = async (design) => {
      const { id } = await market(owner, 'save', { product: design });
      await market(owner, 'submit', { id, revision: 1, rights: true });
      await market(operator, 'approve', { id, revision: 2, codeReviewed: true });
      return { id, revision: 3 };
    };
    const paid = await publish({ ...product, title: 'Nightfall', priceCents: 1200 });
    const free = await publish(product);
    assert.equal(await publicListing(paid.id), undefined);
    await design(paid.id, paid.revision, 404);
    assert.ok(await publicListing(free.id));
    await market(null, 'checkout', paid, 401);
    await market(owner, 'checkout', paid, 403);
    await market(session, 'checkout', free, 409);
    await market(session, 'checkout', { ...paid, revision: 2 }, 409);
    assert.doesNotMatch(await market(session, 'checkout', paid, 503), /Nightfall|sources|Good morning/);
    await market(session, 'offer', paid, 404);
    assert.deepEqual((await market(session, 'purchases')).listings, []);
    assert.deepEqual((await market(owner, 'sales')).sales, []);
    assert.ok(!(await market(session, 'studio')).listings.some((l) => l.id === paid.id));

    const deleted = await fetch(`${BASE}/v1/account/delete`, {
      method: 'POST', headers: json({ Origin: BASE, Cookie: `moomu_session=${owner}` }),
      body: JSON.stringify({ confirm: seller.login }),
    });
    assert.equal(deleted.status, 200);
    await market(owner, 'studio', undefined, 401);
    assert.equal(await publicListing(free.id), undefined);
    await market(session, 'checkout', paid, 404);
    assert.ok(!(await market(operator, 'studio')).review.some((l) => [free.id, paid.id].includes(l.id)));
  });

  await check('signing out ends the session', async () => {
    assert.equal((await fetch(`${BASE}/auth/sign-out`, { method: 'POST', headers: asOwner() })).status, 403);
    const res = await fetch(`${BASE}/auth/sign-out`, { method: 'POST', headers: asOwner({ Origin: BASE }) });
    assert.equal(res.status, 200);
    assert.equal(cookieOf(res, 'moomu_session'), '');
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: asOwner() })).status, 401);
  });

  await check('deleting the account erases it everywhere, and only when confirmed', async () => {
    session = cookieOf(await signIn(), 'moomu_session');
    const me = await (await fetch(`${BASE}/v1/me`, { headers: asOwner() })).json();
    const mine = me.channels[0].key;
    const chUrl = `${BASE}/v1/channels/${encodeURIComponent(mine)}`;
    const ev = await fetch(`${chUrl}/test-event`, {
      method: 'POST', headers: asOwner(json({ Origin: BASE })), body: JSON.stringify({ kind: 'follow', name: 'BeforeDelete' }),
    });
    assert.equal(ev.status, 200);
    // An app connected to the account, to check it stops working too.
    const d = await startDevice();
    await fetch(`${BASE}/v1/device`, { method: 'POST', headers: asOwner(json({ Origin: BASE })), body: JSON.stringify({ userCode: d.user_code, approve: true }) });
    const app = (await poll(d.device_code)).body.access_token;
    assert.match(app, /^moomu_/);

    const del = (headers, confirm = FAKE_USER.login) => fetch(`${BASE}/v1/account/delete`, {
      method: 'POST', headers: json(headers), body: JSON.stringify({ confirm }),
    });
    assert.equal((await del(asOwner())).status, 403, 'needs same origin');
    assert.equal((await del({ Authorization: `Bearer ${app}`, Origin: BASE })).status, 401, 'an app cannot');
    assert.equal((await del(asOwner({ Origin: BASE }), 'someone-else')).status, 400, 'must name the account');

    fake.state.failDeletes = 503;
    const refused = await del(asOwner({ Origin: BASE }));
    fake.state.failDeletes = null;
    assert.equal(refused.status, 502);
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: asOwner() })).status, 200, 'nothing deleted when Twitch fails');

    const before = fake.state.revoked.length;
    const res = await del(asOwner({ Origin: BASE }), FAKE_USER.login.toUpperCase());
    assert.equal(res.status, 200);
    assert.equal(cookieOf(res, 'moomu_session'), '');
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: asOwner() })).status, 401);
    assert.equal((await fetch(`${BASE}/v1/me`, { headers: { Authorization: `Bearer ${app}` } })).status, 401);
    assert.deepEqual(fake.state.subscriptions.filter((x) => Object.values(x.condition).includes(FAKE_USER.id)), []);
    assert.ok(fake.state.revoked.length > before, 'the Twitch token was revoked');
    const hist = await fetch(`${chUrl}/history?filter=alerts`, { headers: { Authorization: `Bearer ${ADMIN}` } });
    assert.deepEqual((await hist.json()).events, []);
    assert.deepEqual((await getJson(`/v1/channels/${encodeURIComponent(mine)}/moderation/log`)).entries, [], 'the moderation log is erased');
    const watcherMe = await (await fetch(`${BASE}/v1/me`, { headers: { Cookie: `moomu_session=${watcherSession}` } })).json();
    assert.deepEqual(watcherMe.channels.map((c) => c.key), ['twitch:8302'], 'teammates lose the deleted channel');
    assert.deepEqual((await getJson(`/v1/channels/${encodeURIComponent(mine)}/team`)).team, [], 'and the team is gone');

    // Signing in again starts a new, empty account.
    session = cookieOf(await signIn(), 'moomu_session');
    const again = await (await fetch(`${BASE}/v1/me`, { headers: asOwner() })).json();
    assert.notEqual(again.accountId, me.accountId);
    assert.equal(again.channels[0].key, mine);
  });

  // Last, because it changes who the bot is for every channel.
  await check('only the account the deploy names becomes the bot, then it is pinned', async () => {
    const approveBot = async (as, session) => {
      fake.state.as = as;
      try {
        const start = await fetch(`${BASE}/auth/twitch/bot`, { redirect: 'manual' });
        const state = cookieOf(start, 'moomu_oauth');
        assert.equal(cookieOf(start, 'moomu_bot'), '1');
        const approve = await fetch(start.headers.get('location'), { redirect: 'manual' });
        const cookies = [`moomu_oauth=${state}`, 'moomu_bot=1', session && `moomu_session=${session}`];
        const done = await fetch(approve.headers.get('location'), {
          redirect: 'manual', headers: { Cookie: cookies.filter(Boolean).join('; ') },
        });
        assert.equal(done.status, 200);
        return done.text();
      } finally {
        fake.state.as = null;
      }
    };
    // The bot also asks for these two, which no streamer sign in needs.
    fake.state.grant.push('user:write:chat', 'moderator:manage:shoutouts');
    const somewhere = `/v1/channels/twitch:${randomChannelId()}/bot`;
    const newBot = { id: '8901', login: 'testbot', display_name: 'TestBot', profile_image_url: '' };
    fake.state.users.set(newBot.login, newBot);

    assert.match(await approveBot(newBot, null), /testbot is not Moomu's bot/);
    assert.match(await approveBot(newBot, session), /is not Moomu's bot/, 'a streamer who does not run Moomu cannot');
    assert.equal((await getJson(somewhere)).sender.kind, 'streamer');

    const runnerSession = await signInAs(runner);
    assert.ok(runnerSession);
    assert.match(await approveBot(runner, runnerSession), /runner is your own account/);
    // Not even whoever runs Moomu changes the bot from the web.
    assert.match(await approveBot(newBot, runnerSession), /testbot is not Moomu's bot/);
    assert.equal((await getJson(somewhere)).sender.kind, 'streamer');

    // MOOMU_BOT_NEXT_LOGIN in wrangler.toml: only the account the deploy
    // chose becomes the bot, on its own sign in, with no Moomu session.
    const chosen = { id: '8902', login: 'moomubot', display_name: 'MoomuBot', profile_image_url: '' };
    fake.state.users.set(chosen.login, chosen);
    assert.match(await approveBot(chosen, null), /moomubot is Moomu's bot now/);
    let sender;
    for (let i = 0; i < 40; i++) {
      sender = (await getJson(somewhere)).sender;
      if (sender.kind === 'moomu') break;
      await sleep(2000);
    }
    assert.deepEqual([sender.kind, sender.id, sender.login], ['moomu', '8902', 'moomubot']);
    // The bot itself renews its approval with no Moomu sign in.
    assert.match(await approveBot(chosen, null), /moomubot is ready/);
    // Then it is pinned to that Twitch user id: nobody else takes it over,
    // not the operator and not another account that gets the same login.
    assert.match(await approveBot(newBot, runnerSession), /testbot is not Moomu's bot/);
    const impostor = { id: '8903', login: 'moomubot', display_name: 'MoomuBot', profile_image_url: '' };
    fake.state.users.set(impostor.login, impostor);
    assert.match(await approveBot(impostor, null), /moomubot is not Moomu's bot/);
    fake.state.users.set(chosen.login, chosen);
    assert.equal((await getJson(somewhere)).sender.id, '8902');

    // !clip is made by the bot and posted by the bot. A channel that does
    // not let the bot clip gets one from the streamer's own permission.
    const cid = randomChannelId();
    const botPath = `/v1/channels/twitch:${cid}/bot`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await post(botPath, { ...(await getJson(botPath)).settings, enabled: true });
    await streamState(cid, true);
    await until(async () => (await getJson(botPath)).live);
    const sentBefore = fake.state.chatSent.length;
    await sendEventSub(chatLine(cid, { text: '!clip what?????', id: '9301', name: 'Clipper' }));
    const reply = await until(() => fake.state.chatSent.slice(sentBefore).find((m) => m.broadcaster_id === cid));
    assert.equal(reply.sender_id, '8902', 'the bot posts the link');
    assert.match(reply.message, /FakeClipSlug/);
    assert.deepEqual(fake.state.clips.at(-1), { broadcaster: cid, by: '8902', title: 'what?????' },
      'and the clip is the bot\'s, titled with what came after !clip');

    fake.state.noClipping.push('8902');
    const sentNext = fake.state.chatSent.length;
    // A moderator, who skips !clip's cooldown.
    await sendEventSub(chatLine(cid, { text: '!clip', id: '9302', name: 'Clipper2', badges: ['moderator'] }));
    const fallback = await until(() => fake.state.chatSent.slice(sentNext).find((m) => m.broadcaster_id === cid));
    assert.equal(fallback.sender_id, '8902');
    assert.match(fallback.message, /has not allowed this yet/, 'without the bot, the streamer\'s permission is asked');
    fake.state.noClipping.length = 0;
  });

  await check('viewer media: videos and clips play on their own overlay, one video at a time', async () => {
    const vkey = `twitch:${randomChannelId()}`;
    const base = `/v1/channels/${vkey}/viewer-media`;
    const post = (p, body) => fetch(`${BASE}${p}`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    let v = await getJson(base);
    assert.equal(v.settings.videos.enabled, false, 'off until the streamer turns it on');
    const tooShort = await post(base, { ...v.settings, videos: { ...v.settings.videos, maxSeconds: 3 } });
    assert.equal(tooShort.status, 400);
    v = await (await post(base, { ...v.settings, videos: { ...v.settings.videos, enabled: true, approve: false, maxSeconds: 30 } })).json();
    assert.equal(v.settings.videos.maxSeconds, 30);

    // Nothing plays to an empty room: the first video waits for the overlay.
    assert.equal((await post(`${base}/add`, { link: 'https://youtu.be/dQw4w9WgXcQ' })).status, 200);
    v = await getJson(base);
    assert.equal(v.queue.length, 1);
    assert.equal(v.playing.length, 0);
    const blocked = await post(`${base}/add`, { link: 'https://youtu.be/nopenope123' });
    assert.equal(blocked.status, 400);
    assert.match(await blocked.text(), /outside YouTube/);
    assert.equal((await post(`${base}/add`, { link: 'not a link' })).status, 400);

    const media = new Client(vkey, 'media');
    await media.opened;
    const control = await media.next((f) => f.type === 'mediaControl');
    assert.equal(control.paused, false);
    const first = await media.next((f) => f.type === 'mediaPlay');
    assert.equal(first.source, 'dQw4w9WgXcQ');
    assert.equal(first.lane, 'video');
    assert.equal(first.youtube, true);
    assert.equal(first.end, 30);
    assert.equal(first.title, 'Video dQw4w9WgXcQ');

    // A second video waits for the first; a clip plays over it right away.
    assert.equal((await post(`${base}/add`, { link: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' })).status, 200);
    const mp3 = Buffer.from('4944330400000000000000', 'hex');
    const up = await fetch(`${BASE}/v1/channels/${vkey}/media?name=bonk.mp3`, {
      method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/octet-stream' }, body: mp3,
    });
    const file = await up.json();
    v = await (await post(base, { ...v.settings, clips: { ...v.settings.clips, enabled: true, list: [{ name: 'Bonk', file: file.id, points: 0, tip: 0, enabled: true }] } })).json();
    assert.equal(v.settings.clips.list[0].name, 'bonk');
    assert.equal((await post(`${base}/bonk/test`)).status, 200);
    const clip = await media.next((f) => f.type === 'mediaPlay' && f.lane === 'clip');
    assert.equal(clip.source, file.id);
    v = await getJson(base);
    assert.equal(v.playing.length, 2);
    assert.equal(v.queue.length, 1, 'the second video waits');

    // The overlay says the first video ended: the next one starts.
    media.send({ type: 'mediaDone', id: first.id });
    const second = await media.next((f) => f.type === 'mediaPlay' && f.source === 'aaaaaaaaaaa');
    media.send({ type: 'mediaDone', id: clip.id });
    // Skip stops what plays, and a moderator's pause reaches the overlay.
    assert.equal((await post(`${base}/skip`)).status, 200);
    await media.next((f) => f.type === 'mediaStop' && f.id === second.id);
    assert.equal((await post(`${base}/pause`)).status, 200);
    await media.next((f) => f.type === 'mediaControl' && f.paused === true);
    v = await getJson(base);
    assert.equal(v.paused, true);
    assert.equal(v.history.length, 3);

    // Deleting the file takes the clip away.
    await fetch(`${BASE}/v1/channels/${vkey}/media/${file.id}/delete`, { method: 'POST', headers: { Authorization: `Bearer ${ADMIN}` } });
    assert.equal((await getJson(base)).settings.clips.list.length, 0);
    await media.close();
  });

  await loginChecks({ check, fake, signIn, cookieOf, BASE });
}
await fake?.close();

if (!process.env.SKIP_SLOW) {
  await check('the alarm advances past an unacknowledged alert after 40 s', async () => {
    const overlay = new Client(key, 'overlay');
    await overlay.opened;
    const stuck = await overlay.next((f) => f.type === 'play'); // the raid test event
    await sendEventSub(follow(id, 8));
    // The Worker deliberately waits 40 seconds. Allow the alarm to run and its
    // socket frame to arrive before the test deadline, including on a busy runner.
    const next = await overlay.next((f) => f.type === 'play' && f.alertId !== stuck.alertId, 50_000);
    assert.equal(next.event.actor.displayName, 'Viewer8');
    overlay.ack(next.alertId);
    await overlay.close();
  });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
