// Temporary: pictures and click-through checks of Home for review. Removed
// before merge. Needs `npm run dev:test` running, and Playwright with Chromium.
//
// Two channels: a filled one (the stats call answered from a made-up but
// realistic fixture, so the page shows what a streamer with history sees,
// including a stream that is live now) and a brand new one (the real Worker,
// nothing recorded yet).
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE } from './lib.mjs';
import { startFakeTwitch } from './fake-twitch.mjs';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const LABEL = process.env.LABEL || 'after';
const fake = await startFakeTwitch();
const browser = await chromium.launch();
let problems = 0;
const bad = (msg) => { problems++; console.log('PROBLEM ' + msg); };

/* ------------------------------------------------------------- the fixture */
const DAY = 86_400_000;
const HOUR = 3_600_000;
function rnd(seed) { let x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
const CHATTERS = ['maplesyrup', 'Juniper_', 'aspenwood', 'RowanPlays', 'hazelnutz', 'willowisp', 'BirchBark', 'cedar_ttv', 'Fernly', 'mossy_rock', 'lark', 'quillon'];
const COMMANDS = ['!lurk', '!discord', '!song', '!so', '!ask', '!uptime', '!points', '!socials', '!specs', '!hug'];
function zero() { return { follows: 0, subs: 0, gifted: 0, bits: 0, raids: 0, raiders: 0, tips: 0, redemptions: 0, chat: 0, chatters: 0 }; }

function dayAt(start, tzMs, live) {
  const local = new Date(start - tzMs + 12 * HOUR); // noon, so the weekday is the local one
  const wd = local.getUTCDay();
  const n = Math.floor(start / DAY);
  const growth = 0.6 + Math.min(1, Math.max(0, (n - 20200) / 400));
  const streamed = wd !== 4 && rnd(n) > 0.12;
  const t = zero();
  if (!streamed && !live) { t.follows = rnd(n + 1) < 0.4 ? 1 : 0; return { t, streamed: false, growth }; }
  t.follows = Math.round((2 + rnd(n + 2) * 11) * growth);
  t.subs = Math.round(rnd(n + 3) * 4 * growth);
  t.gifted = rnd(n + 4) > 0.78 ? 5 : 0;
  t.bits = rnd(n + 5) > 0.45 ? Math.round(rnd(n + 6) * 900 * growth / 50) * 50 : 0;
  t.raids = rnd(n + 7) > 0.7 ? 1 : 0;
  t.raiders = t.raids ? Math.round(6 + rnd(n + 8) * 40) : 0;
  t.tips = rnd(n + 9) > 0.65 ? Math.round(rnd(n + 10) * 25) : 0;
  t.redemptions = Math.round(4 + rnd(n + 11) * 20);
  t.chat = Math.round((300 + rnd(n + 12) * 900) * growth);
  t.chatters = Math.round((18 + rnd(n + 13) * 30) * growth);
  return { t, streamed: true, growth };
}

function stats(url) {
  const q = new URL(url).searchParams;
  let days = Number(q.get('days')) || 0;
  const end = Number(q.get('end')) || 0;
  const tz = Number(q.get('tz')) || 0;
  const tzMs = tz * 60_000;
  const now = Date.now();
  const today = Math.floor((now - tzMs) / DAY) * DAY + tzMs;
  if (days <= 0) days = 400;
  const from = today - (end + days - 1) * DAY;
  const prev = from - days * DAY;
  const series = [], previousSeries = [], streams = [], viewers = [];
  const totals = zero(), previous = zero();
  const before = { newChatters: 0, streams: 0, liveMs: 0, peakViewers: 0, avgViewers: 0 };
  let prevSum = 0, prevN = 0;
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (let i = 0; i < 2 * days; i++) {
    const start = prev + i * DAY;
    const isToday = start === today && end === 0;
    const { t, streamed, growth } = dayAt(start, tzMs, isToday);
    const cur = i >= days;
    (cur ? series : previousSeries).push({ start, ...t });
    for (const k of Object.keys(t)) (cur ? totals : previous)[k] += t[k];
    if (!streamed) continue;
    const n = Math.floor(start / DAY);
    const at = start + 17 * HOUR + Math.round(rnd(n + 20) * 4) * 15 * 60_000;
    const len = isToday ? 2 * HOUR + 13 * 60_000 : (3.5 + rnd(n + 21) * 2.5) * HOUR;
    const startedAt = isToday ? now - len : at;
    const endedAt = isToday ? null : at + len;
    const base = (14 + rnd(n + 22) * 18) * growth;
    let peak = 0, sum = 0, c = 0;
    for (let s = startedAt; s < (endedAt ?? now); s += 5 * 60_000) {
      const f = (s - startedAt) / len;
      const v = Math.max(1, Math.round(base * (0.55 + 0.75 * Math.sin(Math.PI * Math.min(1, f * 1.15))) + (rnd(s / 1000) - 0.5) * 6));
      peak = Math.max(peak, v); sum += v; c++;
      if (cur) viewers.push({ at: s, viewers: v });
      else { prevSum += v; prevN++; before.peakViewers = Math.max(before.peakViewers, v); }
    }
    if (cur) {
      const wd = new Date(startedAt - tzMs).getUTCDay();
      for (let h = 0; h < Math.ceil(len / HOUR); h++) {
        const hr = (new Date(startedAt - tzMs).getUTCHours() + h) % 24;
        heat[(wd + Math.floor((new Date(startedAt - tzMs).getUTCHours() + h) / 24)) % 7][hr] += Math.round(t.chat / Math.ceil(len / HOUR) * (0.7 + rnd(n + h) * 0.6));
      }
      const top = (k) => ({ name: CHATTERS[Math.floor(rnd(n + k) * CHATTERS.length)], amount: Math.round(20 + rnd(n + k + 1) * 80) });
      streams.push({
        startedAt, endedAt, follows: t.follows, subs: t.subs, gifted: t.gifted, bits: t.bits, raids: t.raids, raiders: t.raiders,
        tips: t.tips, redemptions: t.redemptions, chatLines: t.chat, chatters: t.chatters,
        topChatter: top(30), topCheerer: t.bits ? { name: CHATTERS[n % 12], amount: t.bits } : null, topGifter: t.gifted ? { name: CHATTERS[(n + 3) % 12], amount: t.gifted } : null,
        peakViewers: peak, avgViewers: Math.round(sum / Math.max(1, c)),
      });
    } else {
      before.streams++; before.liveMs += len;
    }
  }
  streams.sort((a, b) => b.startedAt - a.startedAt);
  before.avgViewers = prevN ? Math.round(prevSum / prevN) : null;
  if (!prevN) before.peakViewers = null;
  totals.chatters = Math.round(totals.chatters * (days > 1 ? 0.45 : 1));
  previous.chatters = Math.round(previous.chatters * (days > 1 ? 0.45 : 1));
  const scale = Math.max(1, totals.chat / 4000);
  const ranked = (amounts) => CHATTERS.slice(0, amounts.length).map((name, i) => ({ name, amount: Math.round(amounts[i] * scale) })).filter((r) => r.amount > 0);
  return {
    days, end, from, series, totals, previous, previousSeries,
    topChatters: ranked([412, 388, 301, 254, 220, 187, 150, 122, 96, 80]),
    topCheerers: totals.bits ? [{ name: 'RowanPlays', amount: Math.round(totals.bits * 0.31) }, { name: 'hazelnutz', amount: Math.round(totals.bits * 0.22) }, { name: 'Fernly', amount: Math.round(totals.bits * 0.12) }, { name: 'lark', amount: Math.round(totals.bits * 0.06) }] : [],
    topGifters: totals.gifted ? [{ name: 'aspenwood', amount: Math.max(1, Math.round(totals.gifted * 0.5)) }, { name: 'cedar_ttv', amount: Math.max(1, Math.round(totals.gifted * 0.3)) }] : [],
    topRaiders: totals.raids ? [{ name: 'Fernly', amount: 44 }, { name: 'quillon', amount: 27 }, { name: 'mossy_rock', amount: 9 }] : [],
    commands: COMMANDS.map((name, i) => ({ name, amount: Math.round((240 - i * 21) * scale * (0.6 + rnd(i) * 0.6)) })).sort((a, b) => b.amount - a.amount),
    heatmap: heat, viewers, streams,
    newChatters: Math.round(totals.chatters * 0.28),
    before: { ...before, newChatters: Math.round(previous.chatters * 0.25) },
  };
}

/* --------------------------------------------------------------- sessions */
async function session(theme, viewport, filled) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme, timezoneId: 'America/Los_Angeles' });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') bad(`console: ${m.text()}`); });
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
  if (filled) await page.route('**/v1/channels/*/stats?**', (r) => r.fulfill({ json: stats(r.request().url()) }));
  // Who signs in: Josh's channel name for the filled one, a fresh account for the empty one.
  const who = filled ? { login: 'haruxee', id: '700100200', name: 'haruxee' } : { login: 'brandnew', id: String(800000000 + Math.floor(Math.random() * 1e8)), name: 'BrandNew' };
  await fetch(`http://localhost:8788/_test/as?login=${who.login}&id=${who.id}&name=${who.name}`, { method: 'POST' });
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function shot(page, path, name, { full = false, prep, wait = 1800 } = {}) {
  try {
    if (path) await page.goto(BASE + path);
    await page.waitForSelector('.shell:not(.boot) .main', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(wait);
    if (prep) await prep(page);
    const file = `${LABEL}-${name}.png`;
    await page.screenshot({ path: out + file, fullPage: full });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (wide) bad(`${name} scrolls sideways`);
    console.log(`saved ${file}  at ${page.url().replace(BASE, '')}`);
  } catch (x) {
    bad(`${name}: ${x.message.split('\n')[0]}`);
  }
}

async function step(name, fn) {
  try { await fn(); console.log('ok ' + name); } catch (x) { bad(`step ${name}: ${x.message.split('\n')[0]}`); }
}

/** Use every control on Home once, so a broken one shows as an error. */
async function exercise(page) {
  page.setDefaultTimeout(8000);
  await page.goto(BASE + '/app');
  await page.waitForTimeout(1500);
  await step('ranges', async () => {
    for (const r of ['Today', 'This week', 'This month', 'This year', 'All time', 'This month']) {
      const b = page.getByRole('button', { name: r, exact: true }).first();
      if (await b.count()) { await b.click(); await page.waitForTimeout(700); } else bad(`no range button ${r}`);
    }
  });
  await step('metrics', async () => {
    const tabs = page.getByRole('tab');
    const n = await tabs.count();
    console.log('metric tabs: ' + (await tabs.allInnerTexts()).map((t) => t.split('\n')[0]).join(' | '));
    for (let i = 0; i < n; i++) { await tabs.nth(i).click(); await page.waitForTimeout(250); }
    if (n) { await tabs.first().focus(); await page.keyboard.press('ArrowRight'); }
  });
  await step('chart hover', async () => {
    const svg = page.locator('svg.chart').first();
    const box = await svg.boundingBox();
    if (box) { await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6); await page.waitForTimeout(300); }
  });
  await step('table', async () => {
    const t = page.getByRole('button', { name: /Show as table/ }).first();
    if (await t.count()) { await t.click(); await page.waitForTimeout(300); await page.getByRole('button', { name: /Show as chart/ }).first().click(); }
  });
  await step('people tabs', async () => {
    for (const name of ['Bits', 'Gifted subs', 'Raids', 'Chatters']) {
      const b = page.locator('.home-people').getByRole('button', { name, exact: true });
      if (await b.count()) await b.click();
    }
  });
  await step('all streams', async () => {
    const b = page.getByRole('button', { name: /Show all/ }).first();
    if (await b.count()) await b.click();
  });
  await step('custom dates', async () => {
    await page.getByRole('button', { name: 'Custom dates' }).first().click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Show these dates' }).click();
    await page.waitForTimeout(800);
  });
}

const hoverChart = async (p) => {
  const svg = p.locator('svg.chart').first();
  const box = await svg.boundingBox();
  if (box) await p.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.7);
  await p.waitForTimeout(400);
};

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 }, true);
  if (theme === 'light') { try { await exercise(page); } catch (x) { bad('exercise: ' + x.message.split('\n')[0]); } }
  await page.evaluate(() => { try { localStorage.setItem('moomu.homeRange', 'month'); localStorage.removeItem('moomu.homeMetric'); } catch {} });
  await shot(page, '/app', `home-${theme}`);
  await shot(page, null, `home-full-${theme}`, { full: true, wait: 200 });
  await shot(page, null, `home-hover-${theme}`, { wait: 200, prep: hoverChart });
  await shot(page, null, `home-week-${theme}`, { wait: 1200, prep: async (p) => { await p.mouse.move(0, 0); const b = p.getByRole('button', { name: 'This week', exact: true }).first(); if (await b.count()) await b.click(); await p.waitForTimeout(1200); } });
  await shot(page, null, `home-year-${theme}`, { full: true, wait: 1200, prep: async (p) => { const b = p.getByRole('button', { name: 'This year', exact: true }).first(); if (await b.count()) await b.click(); await p.waitForTimeout(1500); } });
  await ctx.close();
}
for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1024, height: 768 }, true);
  await page.evaluate(() => { try { localStorage.setItem('moomu.homeRange', 'month'); } catch {} });
  await shot(page, '/app', `home-tablet-${theme}`, { full: true });
  await ctx.close();
}
for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 390, height: 844 }, true);
  await page.evaluate(() => { try { localStorage.setItem('moomu.homeRange', 'month'); } catch {} });
  await shot(page, '/app', `home-phone-${theme}`);
  await shot(page, null, `home-phone-full-${theme}`, { full: true, wait: 200 });
  await ctx.close();
}
for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 }, false);
  await shot(page, '/app', `home-new-${theme}`, { full: true });
  await ctx.close();
  const phone = await session(theme, { width: 390, height: 844 }, false);
  await shot(phone.page, '/app', `home-new-phone-${theme}`, { full: true });
  await phone.ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
