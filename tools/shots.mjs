// Temporary: pictures of every dashboard and website page for the UX review.
// Removed before merge. Needs `npm run dev:test` running, and Playwright with Chromium.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE, chat, follow, sendEventSub, sleep } from './lib.mjs';
import { startFakeTwitch } from './fake-twitch.mjs';

const label = process.env.SHOT_LABEL || 'after';
const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
await startFakeTwitch();
const browser = await chromium.launch();
let problems = 0;
const bad = (msg) => { problems++; console.log('PROBLEM ' + msg); };

const now = Date.now();
const settings = (s) => s;
/** The tips page as a channel with Stripe connected and a few tips in. */
function tipsFixture(real) {
  const tip = (id, name, amount, status, mins, extra = {}) => ({
    id, name, message: '', amount, currency: 'USD', base: amount, email: '', method: 'card', status, verified: true,
    needsApproval: status === 'held', createdAt: now - mins * 60000, paidAt: now - mins * 60000, evidenceSent: false, blocked: false, ...extra,
  });
  return {
    ...real,
    platformReady: true, testMode: false,
    account: { id: 'acct_1QxTestAccount', country: 'US', chargesEnabled: true, detailsSubmitted: true, due: 0, domain: '' },
    settings: settings({ ...real.settings, enabled: true }),
    pageUrl: 'https://moomu.live/tip/moomutester',
    testTips: 0,
    tips: [
      tip('t1', 'Maple', 25, 'held', 2, { message: 'First time tipping, love the stream!', holdReason: 'first tip from this person', country: 'US' }),
      tip('t2', 'Juniper', 5, 'shown', 14, { message: 'gg', country: 'CA', cardCountry: 'CA' }),
      tip('t3', 'Rowan', 10, 'shown', 60 * 3, { country: 'GB' }),
      tip('t4', 'Ash', 3, 'refunded', 60 * 26, { message: 'oops' }),
    ],
  };
}

async function session(theme, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
  await ctx.route(/\/v1\/channels\/[^/]+\/tips(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    let real = {};
    try { real = await res.json(); } catch {}
    await route.fulfill({ response: res, json: tipsFixture(real) });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function shot(page, path, name, { full = false, prep, wait = 1500 } = {}) {
  try {
    if (path) await page.goto(BASE + path);
    await page.waitForTimeout(wait);
    if (prep) await prep(page);
    const file = `${label}-${name}.png`;
    await page.screenshot({ path: out + file, fullPage: full });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (wide) bad(`${name} scrolls sideways`);
    console.log(`saved ${file}  at ${page.url().replace(BASE, '')}`);
  } catch (x) {
    bad(`${name}: ${x.message.split('\n')[0]}`);
  }
}

// Something in the feed.
for (let i = 1; i <= 6; i++) await sendEventSub(follow('424242', i));
for (let i = 1; i <= 8; i++) await sendEventSub(chat('424242', i));
await sleep(1000);

const APP = ['', 'activity', 'overlays', 'platforms', 'tips', 'songs', 'commands', 'announcements', 'moderation', 'points', 'giveaways'];
const TIP_TABS = ['page', 'safety', 'voice', 'stripe'];
const SETTINGS = ['Team', 'Connected apps', 'Import from another service', 'Appearance'];
const SITE = [['privacy', '/privacy'], ['terms', '/terms'], ['chatstats-home', '/c'], ['chatstats', '/c/moomutester'], ['channel', '/moomutester'],
  ['channel-leaderboard', '/moomutester/leaderboard'], ['channel-commands', '/moomutester/commands'], ['tip-page', '/tip/moomutester'], ['store', '/s/moomutester'], ['device', '/device']];

for (const theme of ['dark', 'light']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  for (const p of APP) await shot(page, '/app' + (p ? '/' + p : ''), `${theme}-${p || 'home'}`, { full: true });
  for (const t of TIP_TABS) await shot(page, '/app/tips?tab=' + t, `${theme}-tips-${t}`, { full: true });
  await shot(page, '/app/activity', `${theme}-activity-follows`, { prep: async (pg) => { await pg.getByRole('button', { name: 'Follows', exact: true }).first().click().catch(() => {}); await pg.waitForTimeout(500); } });
  await shot(page, '/app/settings', `${theme}-settings-account`);
  for (const s of SETTINGS) {
    await shot(page, null, `${theme}-settings-${s.split(' ')[0].toLowerCase()}`, { wait: 300, prep: async (pg) => {
      await pg.locator('.settings-side nav button', { hasText: s }).first().click();
      await pg.waitForTimeout(800);
    } });
  }
  await page.keyboard.press('Escape');
  for (const [n, p] of SITE) await shot(page, p, `${theme}-site-${n}`, { full: true });
  await ctx.close();
}

{
  const { ctx, page } = await session('dark', { width: 390, height: 844 });
  for (const p of ['', 'activity', 'tips', 'commands']) await shot(page, '/app' + (p ? '/' + p : ''), `phone-${p || 'home'}`, { full: true });
  await shot(page, '/app/settings', 'phone-settings');
  await ctx.close();
}

await browser.close();
console.log(problems ? `${problems} problem(s)` : 'no problems');
process.exit(0);
