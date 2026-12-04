// Temporary: screenshots of the dashboard and the website's pages in dark, for
// reviewing the dark theme. Also checks that with nothing chosen the theme
// follows the device. Removed before merge.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE, chatLine, follow, sendEventSub } from './lib.mjs';
import { FAKE_USER, startFakeTwitch } from './fake-twitch.mjs';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const fake = await startFakeTwitch();
const browser = await chromium.launch();
const only = (process.env.SHOTS || 'd-home,d-settings,p-menu,l-').split(',').filter(Boolean);

async function session(scheme, viewport, theme) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: scheme });
  if (theme) await ctx.addInitScript((t) => { try { localStorage.setItem('sylva.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function shoot(page, path, name, prep, full = false) {
  if (only.length && !only.some((o) => name.startsWith(o))) return;
  await page.goto(BASE + path);
  await page.waitForTimeout(1500);
  if (prep) await prep(page);
  await page.screenshot({ path: `${out}${name}.png`, fullPage: full });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (wide) console.log(`WARN  ${name} scrolls sideways`);
  console.log(`saved ${name}.png`);
}

// A first sign in makes the channel; then some activity to show.
{
  const { ctx } = await session('dark', { width: 1440, height: 900 });
  for (let i = 1; i <= 4; i++) await sendEventSub(follow(FAKE_USER.id, i));
  const names = ['Maple', 'Juniper', 'Rowan', 'Hazel'];
  for (const [i, n] of names.entries()) await sendEventSub(chatLine(FAKE_USER.id, { text: 'hello from chat ' + (i + 1), id: String(7100 + i), name: n }));
  await ctx.close();
}

// With nothing chosen, the theme follows the device.
for (const scheme of ['light', 'dark']) {
  const { ctx, page } = await session(scheme, { width: 1280, height: 800 });
  for (const path of ['/app', '/privacy', '/']) {
    await page.goto(BASE + path);
    await page.waitForTimeout(500);
    const got = await page.evaluate(() => [document.documentElement.dataset.theme || 'dark', document.querySelector('meta[name="theme-color"]')?.getAttribute('content'), getComputedStyle(document.body).backgroundColor]);
    console.log(`SYSTEM ${scheme} ${path} -> ${got.join(' ')}`);
  }
  await ctx.close();
}

const login = FAKE_USER.login;
const { ctx, page } = await session('dark', { width: 1440, height: 900 });
const app = [
  ['/app', 'home'], ['/app/activity', 'activity'], ['/app/alerts', 'alerts'], ['/app/alerts/style', 'alert-style'],
  ['/app/overlays', 'overlays'], ['/app/tips', 'tips'], ['/app/songs', 'songs'], ['/app/commands', 'commands'],
  ['/app/moderation', 'moderation'], ['/app/points', 'points'], ['/app/giveaways', 'giveaways'], ['/app/settings', 'settings'],
];
for (const [path, name] of app) await shoot(page, path, `d-${name}`, null, true);
await shoot(page, '/app/commands', 'd-search', async (p) => { await p.keyboard.press('Control+k'); await p.waitForTimeout(400); });
const site = [
  ['/privacy', 'privacy'], ['/c', 'stats-home'], [`/c/${login}`, 'stats'], [`/${login}`, 'channel'],
  [`/${login}/leaderboard`, 'leaderboard'], [`/${login}/commands`, 'channel-commands'], [`/${login}/songs`, 'channel-songs'],
  [`/tip/${login}`, 'tip'], [`/s/${login}`, 'store'], ['/device', 'device'],
];
for (const [path, name] of site) await shoot(page, path, `s-${name}`, null, true);
await ctx.close();

for (const theme of ['light', 'dark']) {
  const w = await session(theme, { width: 1440, height: 900 }, theme);
  await shoot(w.page, '/app/commands', `l-${theme}-wide`);
  await shoot(w.page, '/app/commands', `l-${theme}-rail`, async (p) => { await p.getByRole('button', { name: 'Shrink the sidebar' }).click(); await p.waitForTimeout(300); });
  await w.page.evaluate(() => localStorage.removeItem('sylva.nav.rail'));
  await w.ctx.close();
  const t = await session(theme, { width: 900, height: 900 }, theme);
  await shoot(t.page, '/app/commands', `l-${theme}-tablet`);
  await t.ctx.close();
}

const phone = await session('dark', { width: 390, height: 844 });
await shoot(phone.page, '/app', 'p-home', null, true);
await shoot(phone.page, '/app/commands', 'p-menu', async (p) => { await p.getByRole('button', { name: 'Open menu' }).click(); await p.waitForTimeout(400); });
await phone.ctx.close();

await browser.close();
fake.close?.();
process.exit(0);
