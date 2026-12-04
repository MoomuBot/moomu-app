// Screenshots of the dashboard for review: signs in through the fake Twitch,
// sends a few events so the pages have something in them, and saves pictures
// at desktop and phone sizes in both themes to ./shots.
//
// Needs `npm run dev:test` running, and Playwright with Chromium.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE, chatLine, follow, sendEventSub } from './lib.mjs';
import { FAKE_USER, startFakeTwitch } from './fake-twitch.mjs';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const fake = await startFakeTwitch();
const browser = await chromium.launch();

async function session(theme, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('sylva.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function shoot(page, path, name, prep) {
  await page.goto(BASE + path);
  await page.waitForSelector('.shell:not(.boot) .main');
  await page.waitForTimeout(1200);
  if (prep) await prep(page);
  await page.screenshot({ path: `${out}${name}.png` });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (wide) console.log(`WARN  ${name} scrolls sideways`);
  console.log(`saved ${name}.png`);
}

// A first sign in makes the channel; then some activity to show.
{
  const { ctx } = await session('light', { width: 1440, height: 900 });
  for (let i = 1; i <= 4; i++) await sendEventSub(follow(FAKE_USER.id, i));
  const names = ['Maple', 'Juniper', 'Rowan', 'Hazel'];
  for (const [i, n] of names.entries()) await sendEventSub(chatLine(FAKE_USER.id, { text: 'hello from chat ' + (i + 1), id: String(7100 + i), name: n }));
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  await shoot(page, '/app', `home-${theme}`);
  await shoot(page, '/app/commands', `commands-${theme}`);
  await shoot(page, '/app/songs', `songs-${theme}`);
  await shoot(page, '/app/commands', `search-${theme}`, async (p) => { await p.keyboard.press('Control+k'); await p.waitForTimeout(400); });
  await shoot(page, '/app/alerts', `folded-${theme}`, async (p) => {
    await p.locator('.side-nav').getByRole('button', { name: 'Chat', exact: true }).click();
    await p.locator('.side-nav').getByRole('button', { name: 'Community', exact: true }).click();
    await p.keyboard.press('Tab');
    await p.waitForTimeout(300);
  });
  await page.evaluate(() => localStorage.removeItem('sylva.nav.folded'));
  await shoot(page, '/app/commands', `rail-${theme}`, async (p) => { await p.getByRole('button', { name: 'Shrink the sidebar' }).click(); await p.waitForTimeout(300); });
  await page.evaluate(() => localStorage.removeItem('sylva.nav.rail'));
  await ctx.close();

  const tab = await session(theme, { width: 900, height: 900 });
  await shoot(tab.page, '/app/commands', `tablet-${theme}`);
  await tab.ctx.close();

  const phone = await session(theme, { width: 390, height: 844 });
  await shoot(phone.page, '/app/commands', `phone-${theme}`);
  await shoot(phone.page, '/app/commands', `phone-menu-${theme}`, async (p) => { await p.getByRole('button', { name: 'Open menu' }).click(); await p.waitForTimeout(400); });
  await phone.ctx.close();
}

await browser.close();
fake.close?.();
process.exit(0);
