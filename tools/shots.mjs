// Temporary: pictures of the dashboard's side panels at desktop and phone
// sizes in both themes, saved to ./shots. Removed before merge.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { BASE } from './lib.mjs';
import { startFakeTwitch } from './fake-twitch.mjs';

const out = new URL(`../shots/${process.env.SHOTS_SET || 'after'}/`, import.meta.url).pathname;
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

async function panel(page, path, name, open) {
  try {
    await page.goto(BASE + path);
    await page.waitForSelector('.shell:not(.boot) .main');
    await page.waitForTimeout(1200);
    if (open) await open(page);
    await page.waitForSelector('.drawer');
    await page.waitForTimeout(500);
    await page.locator('.drawer').screenshot({ path: `${out}${name}.png` });
    const cover = await page.evaluate(() => {
      const h = document.querySelector('.drawer-head h2, .drawer-head');
      if (!h) return 'no head';
      const r = h.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
      return `head top ${Math.round(r.top)} scrollY ${scrollY} hit ${el ? el.className || el.tagName : 'none'} inDrawer ${!!el?.closest('.drawer')}`;
    });
    console.log(`HEAD ${name}: ${cover}`);
    const ctxs = await page.evaluate(() => {
      const out = [];
      for (let el = document.querySelector('.drawer')?.parentElement; el; el = el.parentElement) {
        const c = getComputedStyle(el);
        const bits = [];
        if (c.opacity !== '1') bits.push('opacity ' + c.opacity);
        if (c.transform !== 'none') bits.push('transform');
        if (c.filter !== 'none') bits.push('filter');
        if (c.backdropFilter && c.backdropFilter !== 'none') bits.push('backdrop');
        if (c.isolation === 'isolate') bits.push('isolate');
        if (c.contain !== 'none') bits.push('contain ' + c.contain);
        if (c.willChange !== 'auto') bits.push('will-change ' + c.willChange);
        if (c.zIndex !== 'auto') bits.push('z ' + c.zIndex + ' ' + c.position);
        if (c.containerType && c.containerType !== 'normal') bits.push('container ' + c.containerType);
        if (c.animationName !== 'none') bits.push('anim ' + c.animationName + ' ' + c.animationPlayState);
        if (bits.length) out.push(`${el.tagName.toLowerCase()}.${el.className}: ${bits.join(', ')}`);
      }
      return out.join(' | ');
    });
    console.log(`CTX ${name}: ${ctxs}`);
    if (name.startsWith('reward') || name.startsWith('timer')) await page.screenshot({ path: `${out}${name}-viewport.png` });
    const wide = await page.evaluate(() => {
      const b = document.querySelector('.drawer-body');
      return b ? b.scrollWidth > b.clientWidth : false;
    });
    console.log(`saved ${name}.png${wide ? '  WARN panel scrolls sideways' : ''}`);
  } catch (x) { console.log(`FAILED ${name}: ${x.message.split('\n')[0]}`); }
}

const tabThen = (tab, button) => async (p) => {
  await p.locator('.page-head').getByRole('button', { name: tab, exact: true }).click();
  await p.waitForTimeout(600);
  await p.getByRole('button', { name: button }).first().click();
};

for (const theme of ['light', 'dark']) {
  for (const [size, viewport] of [['desktop', { width: 1440, height: 1400 }], ['phone', { width: 390, height: 1400 }]]) {
    const { ctx, page } = await session(theme, viewport);
    await panel(page, '/app/commands?new=1', `command-${size}-${theme}`);
    await panel(page, '/app/commands', `timer-${size}-${theme}`, tabThen('Timers', 'New timer'));
    await panel(page, '/app/commands', `so-${size}-${theme}`, async (p) => { await p.getByRole('button', { name: 'Edit !so' }).click(); });
    await panel(page, '/app/points', `reward-${size}-${theme}`, async (p) => { await p.getByRole('button', { name: 'New reward' }).click(); });
    await panel(page, '/app/alerts', `alert-${size}-${theme}`, async (p) => { await p.getByRole('button', { name: 'Edit Follow' }).click(); });
    await ctx.close();
  }
}

await browser.close();
fake.close?.();
process.exit(0);
