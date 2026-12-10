// Temporary: pictures of the new toasts.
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

async function session(theme, viewport, allow = true) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme, permissions: allow ? ['clipboard-read', 'clipboard-write'] : [] });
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


async function run(name, theme, viewport, allow, clicks) {
  const { ctx, page } = await session(theme, viewport, allow);
  try {
    await page.goto(BASE + '/app/tips');
    await page.waitForTimeout(1500);
    const btn = page.locator('button:has-text("Copy link")').first();
    for (let i = 0; i < clicks; i++) { await btn.click(); await page.waitForTimeout(250); }
    await page.waitForTimeout(400);
    const n = await page.locator('.toast-card').count();
    console.log(`${name}: ${n} toast(s)`);
    if (!n) bad(`${name}: no toast`);
    await page.screenshot({ path: out + `toast-${name}.png` });
    const box = await page.locator('.toast-card').first().boundingBox();
    console.log(`${name}: box ${JSON.stringify(box)}`);
    if (clicks && !allow) {
      await page.waitForTimeout(6000);
      console.log(`${name}: after 6s ${await page.locator('.toast-card').count()} (error stays)`);
    } else {
      await page.waitForTimeout(5500);
      console.log(`${name}: after 5.5s ${await page.locator('.toast-card').count()} (should be 0)`);
    }
  } catch (x) { bad(`${name}: ${x.message.split('\n')[0]}`); }
  await ctx.close();
}
await run('light-desktop', 'light', { width: 1280, height: 720 }, true, 1);
await run('dark-desktop', 'dark', { width: 1280, height: 720 }, true, 2);
await run('light-error', 'light', { width: 1280, height: 720 }, false, 1);
await run('dark-error', 'dark', { width: 1280, height: 720 }, false, 1);
await run('tablet', 'light', { width: 900, height: 700 }, true, 1);
await run('phone', 'light', { width: 390, height: 780 }, true, 1);
await run('phone-error', 'dark', { width: 390, height: 780 }, false, 1);
await browser.close();
console.log(problems ? `${problems} problem(s)` : 'no problems');
