// Temporary: screenshots of the Moomu rename for review. Removed before merge.
// Needs `npm run dev:test` running, and Playwright with Chromium.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE, chatLine, follow, sendEventSub } from './lib.mjs';
import { FAKE_USER, startFakeTwitch } from './fake-twitch.mjs';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const fake = await startFakeTwitch();
const browser = await chromium.launch();

async function session(theme, viewport, signIn = true) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  if (signIn) {
    await page.goto(`${BASE}/auth/twitch/start`);
    await page.waitForURL(/\/app/);
    await page.waitForSelector('.shell:not(.boot)');
  }
  return { ctx, page };
}

async function shoot(page, path, name, { wait = '.shell:not(.boot) .main', full = false, prep } = {}) {
  await page.goto(BASE + path);
  if (wait) await page.waitForSelector(wait).catch(() => console.log(`WARN  ${name}: no ${wait}`));
  await page.waitForTimeout(1500);
  if (prep) await prep(page);
  await page.screenshot({ path: `${out}${name}.png`, fullPage: full });
  console.log(`saved ${name}.png  title=${await page.title()}`);
}

{
  const { ctx } = await session('light', { width: 1440, height: 900 });
  for (let i = 1; i <= 4; i++) await sendEventSub(follow(FAKE_USER.id, i));
  const names = ['Maple', 'Juniper', 'Rowan', 'Hazel'];
  for (const [i, n] of names.entries()) await sendEventSub(chatLine(FAKE_USER.id, { text: 'hello from chat ' + (i + 1), id: String(7100 + i), name: n }));
  await ctx.close();
}

const anon = await session('dark', { width: 1440, height: 900 }, false);
await shoot(anon.page, '/', 'landing', { wait: null });
await shoot(anon.page, '/', 'landing-full', { wait: null, full: true });
await shoot(anon.page, `/tip/${FAKE_USER.login}`, 'tip-dark', { wait: null });
await shoot(anon.page, '/device', 'device-dark', { wait: null });
await anon.ctx.close();
const anonLight = await session('light', { width: 1440, height: 900 }, false);
await shoot(anonLight.page, `/tip/${FAKE_USER.login}`, 'tip-light', { wait: null, full: true });
await shoot(anonLight.page, '/device', 'device-light', { wait: null });
await anonLight.ctx.close();
const anonPhone = await session('dark', { width: 390, height: 844 }, false);
await shoot(anonPhone.page, '/', 'landing-phone', { wait: null, full: true });
await anonPhone.ctx.close();
for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 160, height: 160 }, deviceScaleFactor: 2, colorScheme: theme });
  const page = await ctx.newPage();
  for (const f of ['favicon.svg', 'logo.svg', 'apple-touch-icon.png']) {
    await page.goto(`${BASE}/${f}`);
    await page.screenshot({ path: `${out}file-${f.replace(/\W/g, '-')}-${theme}.png` });
    console.log(`saved file ${f} ${theme}`);
  }
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  await shoot(page, '/app', `home-${theme}`);
  await page.locator('.side-brand').first().screenshot({ path: `${out}brand-${theme}.png` });
  await shoot(page, '/app/moderation', `moderation-${theme}`);
  await shoot(page, '/app/commands', `commands-${theme}`);
  await shoot(page, '/app/settings', `settings-${theme}`);
  await ctx.close();
}
const phone = await session('light', { width: 390, height: 844 });
await shoot(phone.page, '/app', 'phone-menu-light', { prep: async (p) => { await p.getByRole('button', { name: 'Open menu' }).click(); await p.waitForTimeout(400); } });
await phone.ctx.close();

await browser.close();
fake.close?.();
process.exit(0);
