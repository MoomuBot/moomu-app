// Temporary: pictures and click-through checks of the overlay editor, Alerts
// and Chat announcements for review. Removed before merge.
// Needs `npm run dev:test` running, and Playwright with Chromium.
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

async function session(theme, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); localStorage.setItem('sylva.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') { problems++; console.log(`CONSOLE ${m.text()}`); } });
  page.on('pageerror', (e) => { problems++; console.log(`PAGEERROR ${e.message}`); });
  await page.goto(`${BASE}/auth/twitch/start`);
  await page.waitForURL(/\/app/);
  await page.waitForSelector('.shell:not(.boot)');
  return { ctx, page };
}

async function shot(page, path, name, { full = false, prep, wait = 1500 } = {}) {
  try {
    if (path) await page.goto(BASE + path);
    await page.waitForSelector('.shell:not(.boot) .main', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(wait);
    if (prep) await prep(page);
    const file = `${LABEL}-${name}.png`;
    await page.screenshot({ path: out + file, fullPage: full });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (wide) problems++;
    console.log(`saved ${file}${wide ? '  SCROLLS SIDEWAYS' : ''}  at ${page.url().replace(BASE, '')}`);
  } catch (x) {
    problems++;
    console.log(`FAILED ${name}: ${x.message.split('\n')[0]}`);
  }
}

const click = async (page, name) => {
  const b = page.getByRole('button', { name, exact: true }).first();
  if (await b.count()) { await b.click(); return true; }
  return false;
};

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  await shot(page, '/app/overlays', `overlays-${theme}`);
  await shot(page, '/app/overlays?o=alerts', `alerts-editor-${theme}`, { prep: async (p) => { await click(p, 'Sub'); await p.waitForTimeout(2000); } });
  await shot(page, null, `alerts-editor-scrolled-${theme}`, {
    wait: 200,
    prep: async (p) => {
      await p.mouse.move(1200, 600);
      for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, 600); await p.waitForTimeout(100); }
      await click(p, 'Tip');
      await p.waitForTimeout(2000);
    },
  });
  await shot(page, '/app/overlays?o=chat', `chat-editor-${theme}`, { wait: 2500 });
  await shot(page, '/app/alerts', `alerts-${theme}`);
  await shot(page, null, `alerts-drawer-${theme}`, { wait: 200, prep: async (p) => { await p.locator('.ev-open').first().click(); await p.waitForTimeout(2000); } });
  await shot(page, '/app/alerts/style', `alert-style-${theme}`, { wait: 2500 });
  if (LABEL === 'after') {
    await shot(page, '/app/announcements', `announcements-${theme}`);
    await shot(page, null, `announcements-drawer-${theme}`, { wait: 200, prep: async (p) => { await p.locator('.ev-open').first().click(); await p.waitForTimeout(800); } });
  }
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 390, height: 844 });
  await shot(page, '/app/overlays', `overlays-phone-${theme}`);
  await shot(page, '/app/overlays?o=alerts', `alerts-editor-phone-${theme}`, { prep: async (p) => { await click(p, 'Raid'); await p.waitForTimeout(2000); } });
  await shot(page, null, `alerts-editor-phone-scrolled-${theme}`, {
    wait: 200,
    prep: async (p) => { await p.mouse.move(200, 700); for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, 500); await p.waitForTimeout(100); } await p.waitForTimeout(800); },
  });
  await shot(page, '/app/alerts', `alerts-phone-${theme}`);
  await ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
