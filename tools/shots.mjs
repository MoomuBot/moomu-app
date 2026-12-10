// Temporary: the dashboard picture for the landing page hero, and before and
// after pictures of the hero. Removed before merge. Needs `npm run dev:test`
// and Playwright. Every number on the dashboard is made up here, for a
// stand-in channel called Juniper; nothing comes from a real account.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE } from './lib.mjs';
import { startFakeTwitch } from './fake-twitch.mjs';

const label = process.env.LABEL || 'after';
const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const fake = await startFakeTwitch();
const browser = await chromium.launch();
let problems = 0;
const bad = (msg) => { problems++; console.log('PROBLEM ' + msg); };

// The moment the pictures show: a Wednesday evening, live since 5:02 PM.
// TZ=America/Los_Angeles is set for this script, as for the browser.
const NOW = new Date(2026, 11, 9, 21, 16).getTime();
const LIVE_START = new Date(2026, 11, 9, 17, 2).getTime();
const DAY = 86_400_000;
const mid = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const TODAY = mid(NOW);

/** A steady pseudo random number for a key, so every run draws the same. */
function rnd(key) {
  let h = 2166136261;
  for (const c of String(key)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** One local day: streamed or not, and what happened. Thursdays are off. */
function day(start) {
  const d = new Date(start);
  const k = d.toISOString().slice(0, 10);
  const streamed = d.getDay() !== 4 && rnd(k + 's') > 0.12;
  // Viewers grow over two years, with a lift each December.
  const age = (start - new Date(2025, 0, 1).getTime()) / (365 * DAY);
  const base = 9 + 21 * Math.max(0, age) + 6 * Math.max(0, age - 1) + (d.getMonth() === 11 ? 4 : 0);
  const avg = Math.round(base * (0.8 + 0.45 * rnd(k + 'v')));
  const live = start === TODAY;
  const begin = live ? LIVE_START : start + (17 * 60 + Math.floor(rnd(k + 'b') * 20)) * 60_000;
  const end = live ? null : begin + (5 * 60 + Math.floor(rnd(k + 'l') * 140)) * 60_000;
  const viewers = [];
  if (streamed) {
    const stop = end ?? NOW;
    for (let t = begin + 5 * 60_000, i = 0; t <= stop; t += 10 * 60_000, i++) {
      const x = (t - begin) / ((end ?? begin + 6 * 3_600_000) - begin);
      const curve = 0.55 + 0.6 * Math.sin(Math.min(1, x) * Math.PI) ** 0.7;
      viewers.push({ at: t, viewers: Math.max(1, Math.round(avg * curve * (0.92 + 0.16 * rnd(k + i)))) });
    }
  }
  const peak = viewers.length ? Math.max(...viewers.map((v) => v.viewers)) : null;
  const realAvg = viewers.length ? Math.round(viewers.reduce((a, v) => a + v.viewers, 0) / viewers.length) : null;
  const f = streamed ? 1 : 0.06;
  const totals = {
    follows: Math.round(avg * (0.35 + 0.3 * rnd(k + 'f')) * f),
    subs: Math.round(avg * (0.05 + 0.05 * rnd(k + 'u')) * f),
    gifted: rnd(k + 'g') > 0.7 && streamed ? Math.round(1 + avg * 0.12 * rnd(k + 'gg')) : 0,
    bits: streamed ? Math.round(avg * 14 * rnd(k + 'i')) * 10 : 0,
    raids: streamed && rnd(k + 'r') > 0.6 ? 1 : 0,
    raiders: 0,
    tips: streamed && rnd(k + 't') > 0.45 ? Math.round((3 + 22 * rnd(k + 'tt')) * 100) / 100 : 0,
    redemptions: streamed ? Math.round(avg * 0.8 * rnd(k + 'd')) : 0,
    chat: streamed ? Math.round(avg * (28 + 12 * rnd(k + 'c'))) : 0,
    chatters: streamed ? Math.round(avg * (1.1 + 0.5 * rnd(k + 'h'))) : 0,
  };
  totals.raiders = totals.raids ? Math.round(4 + 30 * rnd(k + 'rr')) : 0;
  const recap = streamed ? {
    startedAt: begin, endedAt: end, ...totals, chatLines: totals.chat,
    topChatter: null, topCheerer: null, topGifter: null, peakViewers: peak, avgViewers: realAvg,
  } : null;
  if (recap) delete recap.chat;
  return { start, totals, viewers, recap };
}

const KEYS = ['follows', 'subs', 'gifted', 'bits', 'raids', 'raiders', 'tips', 'redemptions', 'chat', 'chatters'];
const sum = (list) => {
  const t = Object.fromEntries(KEYS.map((k) => [k, 0]));
  for (const d of list) for (const k of KEYS) t[k] += d.totals[k];
  t.tips = Math.round(t.tips * 100) / 100;
  // Chatters are people, not a sum of days.
  t.chatters = Math.round(t.chatters * (list.length > 2 ? 0.42 : 1));
  return t;
};
function range(days, end) {
  const last = TODAY - end * DAY;
  const n = days || 700;
  const list = [];
  for (let i = n - 1; i >= 0; i--) list.push(day(mid(last - i * DAY + 12 * 3_600_000)));
  return list;
}

const PEOPLE = ['mossyfrog', 'pixelpine', 'quietkettle', 'saltandsage', 'lowtidelou', 'bramblebyte', 'nightowl_ren', 'tinyteapot', 'copperfern', 'drizzlecat'];
const ranked = (seed, scale) => PEOPLE.map((name, i) => ({ name, amount: Math.round(scale * (1 - i * 0.085) * (0.85 + 0.3 * rnd(seed + name))) }))
  .sort((a, b) => b.amount - a.amount);

function stats(days, end) {
  const list = range(days, end);
  const prev = range(days || 1, end + (days || 1));
  const streams = list.filter((d) => d.recap).map((d) => d.recap).reverse();
  const allViewers = list.flatMap((d) => d.viewers);
  const prevViewers = prev.flatMap((d) => d.viewers);
  const heatmap = Array.from({ length: 7 }, (_, w) => Array.from({ length: 24 }, (_, h) => {
    if (w === 4) return Math.round(20 * rnd(`h${w}${h}`));
    const on = h >= 17 && h <= 23 ? 1 : h === 0 ? 0.4 : 0.03;
    return Math.round(list.length * 9 * on * (0.6 + 0.8 * rnd(`h${w}${h}`)) * (w === 5 || w === 6 ? 1.3 : 1));
  }));
  const span = list.length / 30;
  const avgOf = (v) => (v.length ? Math.round(v.reduce((a, x) => a + x.viewers, 0) / v.length) : null);
  return {
    days, end, from: list[0].start,
    series: list.map((d) => ({ start: d.start, ...d.totals })),
    totals: sum(list), previous: sum(prev),
    previousSeries: prev.map((d) => ({ start: d.start, ...d.totals })),
    topChatters: ranked('c', 1400 * span), topCheerers: ranked('b', 3200 * span), topGifters: ranked('g', 14 * span).slice(0, 6),
    topRaiders: ranked('r', 22 + 6 * span).slice(0, 5),
    commands: [['!lurk', 610], ['!discord', 340], ['!so', 260], ['!uptime', 190], ['!song', 150], ['!followage', 120], ['!clip', 96], ['!ask', 74]]
      .map(([name, n]) => ({ name, amount: Math.round(n * span) })),
    heatmap, viewers: allViewers, streams,
    newChatters: Math.round(list.length * 3.4),
    before: {
      newChatters: Math.round(prev.length * 2.6), streams: prev.filter((d) => d.recap).length,
      liveMs: prev.reduce((a, d) => a + (d.recap ? (d.recap.endedAt - d.recap.startedAt) : 0), 0),
      peakViewers: prevViewers.length ? Math.max(...prevViewers.map((v) => v.viewers)) : null, avgViewers: avgOf(prevViewers),
    },
  };
}

/** Stand-in numbers and a stand-in name for everything the home page reads. */
async function dress(ctx) {
  await ctx.route('**/v1/**', async (r) => {
    const url = new URL(r.request().url());
    if (/\/stats$/.test(url.pathname)) {
      const days = Number(url.searchParams.get('days') || 0);
      const end = Number(url.searchParams.get('end') || 0);
      return r.fulfill({ json: stats(days, end) });
    }
    const res = await r.fetch();
    const type = res.headers()['content-type'] || '';
    if (!type.includes('json')) return r.fulfill({ response: res });
    const text = (await res.text()).replaceAll('MoomuTester', 'Juniper').replaceAll('moomutester', 'juniper');
    return r.fulfill({ response: res, body: text });
  });
}

async function signIn(theme, viewport, scale) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme, timezoneId: 'America/Los_Angeles', locale: 'en-US' });
  await ctx.addInitScript((t) => {
    try { localStorage.setItem('moomu.theme', t); localStorage.setItem('moomu.homeRange', 'year'); localStorage.setItem('moomu.homeMetric', 'viewers'); } catch {}
  }, theme);
  await dress(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(NOW);
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function report(page, name) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  if (wide) bad(`${name} scrolls sideways`);
  console.log(`saved ${name}.png at ${page.url().replace(BASE, '')}`);
}

// The dashboard itself, for the hero. Dark, as the landing page is.
for (const theme of label === 'before' ? ['dark', 'light'] : []) {
  const { ctx, page } = await signIn(theme, { width: 1280, height: 800 }, 2);
  await page.goto(`${BASE}/app`);
  await page.waitForSelector('.home-live', { timeout: 15000 }).catch(() => bad('no live band'));
  await page.waitForSelector('.home-chart svg', { timeout: 15000 }).catch(() => bad('no chart'));
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1279, 799);
  await page.waitForTimeout(2500);
  const notes = await page.locator('.main .notice, .perm-note').allInnerTexts().catch(() => []);
  console.log('notices: ' + JSON.stringify(notes));
  await page.screenshot({ path: `${out}dashboard-${theme}.png` });
  await page.screenshot({ path: `${out}dashboard-full-${theme}.png`, fullPage: true });
  await report(page, `dashboard-${theme}`);
  await ctx.close();
}

// The landing page hero, signed out.
for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: 'dark', locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
  await page.goto(`${BASE}/`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(2500);
  await page.evaluate(() => { const h = document.querySelector('section'); window.scrollTo(0, 0); return h?.getBoundingClientRect().height; })
    .then((h) => console.log(`hero height ${name}: ${h}`));
  const img = page.locator('.lp-hero-shot img');
  if (await img.count()) {
    const ok = await img.evaluate((el) => el.complete && el.naturalWidth > 0 ? `${el.currentSrc} ${el.naturalWidth}x${el.naturalHeight} shown ${el.clientWidth}x${el.clientHeight}` : null);
    if (!ok) bad(`${name}: hero picture did not load`); else console.log(`hero picture ${name}: ${ok}`);
  }
  await page.screenshot({ path: `${out}${label}-landing-${name}.png` });
  const hero = page.locator('section').first();
  await hero.screenshot({ path: `${out}${label}-hero-${name}.png` });
  await report(page, `${label}-landing-${name}`);
  await ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
