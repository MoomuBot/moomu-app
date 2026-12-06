// Temporary: pictures of the notice for a lost Twitch permission, for
// review. Removed before merge. Needs `npm run dev:test` and Playwright.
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

const LOST = { commands: 'expired', moderation: 'ok', loyalty: 'missing', alerts: 'missing' };

/** Make Twitch's refusal show: the clips and title permission reads as lost. */
async function lose(page, lost = true) {
  await page.unroute('**/v1/channels/*/permissions').catch(() => {});
  await page.unroute('**/v1/channels/*/bot').catch(() => {});
  if (!lost) return;
  await page.route('**/v1/channels/*/permissions', (r) => r.fulfill({ json: LOST }));
  await page.route('**/v1/channels/*/bot', async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    j.permissions.commands = 'expired';
    await r.fulfill({ response: res, json: j });
  });
}

async function session(theme, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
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
    await page.screenshot({ path: `${out}${label}-${name}.png`, fullPage: full });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (wide) bad(`${name} scrolls sideways`);
    const notes = await page.locator('.main .notice').allInnerTexts();
    console.log(`saved ${label}-${name}.png at ${page.url().replace(BASE, '')} notices: ${JSON.stringify(notes)}`);
  } catch (x) {
    bad(`${name}: ${x.message.split('\n')[0]}`);
  }
}

const builtIn = async (p) => { await p.locator('#builtin-title').scrollIntoViewIfNeeded().catch(() => {}); await p.waitForTimeout(300); };

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1280, height: 800 });
  await lose(page);
  await shot(page, '/app', `home-${theme}`);
  await shot(page, '/app/commands', `commands-${theme}`);
  await shot(page, '/app/commands', `commands-builtin-${theme}`, { prep: builtIn });
  if (label === 'after' && theme === 'light') {
    const href = await page.locator('.perm-note a.btn').getAttribute('href').catch(() => null);
    console.log('button goes to ' + href);
    if (!href || !href.includes('scopes=commands') || !href.includes(encodeURIComponent('/app/commands?allowed=1'))) bad('button href ' + href);
    // Press it: the fake Twitch approves, and the page comes back fixed.
    await lose(page, false);
    await page.locator('.perm-note a.btn').click();
    await page.waitForURL(/\/app\/commands/, { timeout: 15000 }).catch((x) => bad('no return ' + x.message));
    await shot(page, null, `back-${theme}`);
    // The one-tap link from chat, signed in.
    await page.goto(`${BASE}/app/reconnect?for=commands`);
    await page.waitForURL(/\/app/, { timeout: 15000 });
    await shot(page, null, `reconnect-link-${theme}`);
  }
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 390, height: 844 });
  await lose(page);
  await shot(page, '/app', `home-phone-${theme}`);
  await shot(page, '/app/commands', `commands-builtin-phone-${theme}`, { prep: builtIn });
  await ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
