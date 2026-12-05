// Temporary: pictures and click-through checks of Alerts, the overlay editor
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
const bad = (msg) => { problems++; console.log('PROBLEM ' + msg); };

async function session(theme, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: viewport.width < 600 ? 2 : 1, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') bad(`console: ${m.text()}`); });
  page.on('pageerror', (e) => bad(`page error: ${e.message}`));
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
    if (wide) bad(`${name} scrolls sideways`);
    console.log(`saved ${file}  at ${page.url().replace(BASE, '')}`);
  } catch (x) {
    bad(`${name}: ${x.message.split('\n')[0]}`);
  }
}

const btn = (page, name) => page.getByRole('button', { name, exact: true }).first();
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
async function expect(cond, msg) { if (!(await cond)) bad(msg); }

/** Every control on Alerts gets used once, so a broken one shows as an error. */
async function exercise(page) {
  await page.goto(BASE + '/app/alerts');
  await page.waitForSelector('.ev-item');
  for (const k of ['Follow', 'Sub', 'Gift', 'Bits', 'Raid', 'Tip', 'Reward']) { await btn(page, k).click(); await page.waitForTimeout(150); }
  await btn(page, 'Play again').click();
  await page.getByRole('button', { name: 'Keep on screen' }).click();
  await page.getByRole('button', { name: 'Keep on screen' }).click();
  for (const b of ['Dark', 'Light', 'Clear']) await btn(page, b).click();
  // Open each event, change its time on screen and words.
  const heads = page.locator('.ev-open');
  for (let i = 0; i < await heads.count(); i++) {
    await heads.nth(i).click();
    await expect(heads.nth(i).getAttribute('aria-expanded').then((v) => v === 'true'), `event ${i} did not open`);
    const words = page.locator('.ev-body .input.words');
    if (await words.count()) await words.fill('test words ' + i);
    await page.waitForTimeout(200);
  }
  await heads.last().click();
  // Turn one event off and on again.
  const sw = page.locator('.ev-item-head [role="switch"], .ev-item-head .switch').first();
  if (await sw.count()) { await sw.click(); await sw.click(); }

  await tab(page, 'Look').click();
  for (const b of ['Card', 'Banner', 'Pill', 'S', 'M', 'L']) { const x = btn(page, b); if (await x.count()) await x.click(); }
  await tab(page, 'Colors').click();
  for (const b of ['Royal', 'Twitch', 'Night']) { const x = page.locator('.preset', { hasText: b }); await x.click(); await expect(x.getAttribute('aria-pressed').then((v) => v === 'true'), `preset ${b} not picked`); }
  const hex = page.locator('.studio-color .hex').first();
  await hex.fill('#123456'); await hex.press('Enter');
  await tab(page, 'Motion').click();
  for (const b of ['Fade', 'Slide', 'Pop', 'Fast', 'Normal', 'Some', 'Every alert']) { const x = btn(page, b); if (await x.count()) await x.first().click(); }
  await tab(page, 'Canvas').click();
  for (const p of ['Top left', 'Bottom', 'Center']) await page.getByRole('button', { name: p, exact: true }).click();
  await btn(page, '1440p').click(); await btn(page, '1080p').click();
  // Arrow keys move between tabs.
  await tab(page, 'Canvas').focus(); await page.keyboard.press('ArrowLeft');
  await expect(tab(page, 'Motion').getAttribute('aria-selected').then((v) => v === 'true'), 'arrow keys do not move between tabs');
  await page.waitForTimeout(1500);
  await expect(page.locator('.save-state-row').innerText().then((t) => /Saved/.test(t)), 'Alerts did not say Saved');

  // Old addresses land in the right place.
  await page.goto(BASE + '/app/alerts/style'); await page.waitForTimeout(800);
  await expect(Promise.resolve(page.url().includes('/app/alerts?tab=look')), `old style link went to ${page.url()}`);
  await page.goto(BASE + '/app/chat-alerts'); await page.waitForTimeout(800);
  await expect(Promise.resolve(page.url().includes('/app/announcements')), `old chat alerts link went to ${page.url()}`);
  await page.goto(BASE + '/app/overlays?o=alerts'); await page.waitForTimeout(800);
  await expect(Promise.resolve(/\/app\/alerts(\?|$)/.test(page.url().replace(BASE, ''))), `alerts overlay link went to ${page.url()}`);

  // Announcements: open each group and type in its first message.
  await page.goto(BASE + '/app/announcements');
  await page.waitForSelector('.ev-item');
  const groups = page.locator('.ev-open');
  for (let i = 0; i < await groups.count(); i++) {
    await groups.nth(i).click();
    const box = page.locator('.ev-body textarea').first();
    if (await box.count()) await box.fill('Thanks ${user}! ' + i);
    const v = page.locator('.ev-body .var').first();
    if (await v.count()) await v.click();
  }
  await page.waitForTimeout(1500);

  // The chat overlay editor: each tab, the test buttons, sounds.
  await page.goto(BASE + '/app/overlays?o=chat');
  await page.waitForSelector('.studio-tabs');
  await btn(page, 'Chat message').click();
  for (const t of await page.locator('.studio-tabs [role="tab"]').allInnerTexts()) await page.getByRole('tab', { name: t.trim() }).click();
  await tab(page, 'Style').click();
  const num = page.locator('.studio-body input[type="number"]').first();
  if (await num.count()) { await num.fill('4'); await num.press('Enter'); }
  await btn(page, 'All overlays').click();

  // A second alerts design: New overlay, Alerts, then its panels.
  await btn(page, 'New overlay').click();
  await page.locator('.add-pop .filter-opt').first().click();
  await page.waitForSelector('.studio-tabs');
  for (const t of ['Look', 'Colors', 'Motion', 'Words', 'Sounds', 'Overlay']) await expect(tab(page, t).count().then((n) => n === 1), `alerts copy has no ${t} tab`);
  await tab(page, 'Colors').click();
  await page.locator('.preset', { hasText: 'Kick' }).click();
  await page.waitForTimeout(1000);
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  if (theme === 'light') { try { await exercise(page); } catch (x) { bad('exercise: ' + x.message.split('\n')[0]); } }
  await shot(page, '/app/overlays', `overlays-${theme}`);
  await shot(page, '/app/alerts', `alerts-${theme}`, { wait: 2500 });
  await shot(page, null, `alerts-event-${theme}`, { wait: 200, prep: async (p) => { await p.locator('.ev-open').nth(3).click(); await p.waitForTimeout(1500); } });
  await shot(page, null, `alerts-scrolled-${theme}`, {
    wait: 200,
    prep: async (p) => { await p.locator('.ev-open').nth(5).click(); await p.mouse.move(1100, 600); for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, 400); await p.waitForTimeout(100); } await p.waitForTimeout(1200); },
  });
  for (const t of ['look', 'colors', 'motion', 'canvas']) await shot(page, `/app/alerts?tab=${t}`, `alerts-${t}-${theme}`, { wait: 2500 });
  await shot(page, '/app/overlays?o=chat', `chat-editor-${theme}`, { wait: 2500 });
  await shot(page, null, `chat-editor-style-${theme}`, { wait: 200, prep: async (p) => { await tab(p, 'Style').click(); await p.waitForTimeout(600); } });
  await shot(page, null, `chat-editor-overlay-${theme}`, { wait: 200, prep: async (p) => { await tab(p, 'Overlay').click(); await p.waitForTimeout(600); } });
  await shot(page, '/app/announcements', `announcements-${theme}`);
  await shot(page, null, `announcements-open-${theme}`, { wait: 200, prep: async (p) => { await p.locator('.ev-open').nth(6).click(); await p.waitForTimeout(800); } });
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 390, height: 844 });
  await shot(page, '/app/overlays', `overlays-phone-${theme}`);
  await shot(page, '/app/alerts', `alerts-phone-${theme}`, { wait: 2500 });
  await shot(page, null, `alerts-phone-scrolled-${theme}`, {
    wait: 200,
    prep: async (p) => { await p.locator('.ev-open').nth(1).click(); await p.mouse.move(200, 700); for (let i = 0; i < 3; i++) { await p.mouse.wheel(0, 400); await p.waitForTimeout(100); } await p.waitForTimeout(1200); },
  });
  await shot(page, '/app/alerts?tab=colors', `alerts-colors-phone-${theme}`, { wait: 2500 });
  await shot(page, '/app/overlays?o=chat', `chat-editor-phone-${theme}`, { wait: 2500 });
  await shot(page, '/app/announcements', `announcements-phone-${theme}`);
  await ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
