// Temporary: pictures and click-through checks of alerts as overlays, tags,
// and importing a StreamElements widget, for review. Removed before merge.
// Needs `npm run dev:test` running, and Playwright with Chromium.
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { BASE } from './lib.mjs';
import { startFakeTwitch } from './fake-twitch.mjs';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const fake = await startFakeTwitch();
const browser = await chromium.launch();
let problems = 0;
const bad = (msg) => { problems++; console.log('PROBLEM ' + msg); };

// A StreamElements-style bundle made up here: two widgets, each in the five
// files StreamElements' sellers ship (1-HTML.txt ... 5-DATA.txt).
const ZIP = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'se-'));
  const widget = (folder, js) => {
    const w = join(dir, 'Test-Bundle', folder, 'Widget');
    mkdirSync(w, { recursive: true });
    writeFileSync(join(w, '1-HTML.txt'), '<div id="box"><div id="log">waiting</div><div class="title">{{greeting}}</div></div>');
    writeFileSync(join(w, '2-CSS.txt'), '#box{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:32px 48px;border-radius:24px;background:{{bg}};color:{{textColor}};font:700 56px/1.2 sans-serif;text-align:center}.title{font-size:32px;opacity:.8}');
    writeFileSync(join(w, '3-JS.txt'), js);
    writeFileSync(join(w, '4-FIELDS.txt'), JSON.stringify({
      greeting: { type: 'text', label: 'Greeting', value: 'Hello', group: 'Text' },
      fontName: { type: 'googleFont', label: 'Font', value: 'Roboto', group: 'Text' },
      textColor: { type: 'colorpicker', label: 'Text color', value: '#ffffff', group: 'Colors' },
      bg: { type: 'colorpicker', label: 'Background', value: '#1d2a5c', group: 'Colors' },
      duration: { type: 'slider', label: 'Seconds on screen', value: 6, min: 2, max: 20, step: 1, group: 'Timing' },
      count: { type: 'number', label: 'Most at once', value: 3, min: 1, max: 9, group: 'Timing' },
      style: { type: 'dropdown', label: 'Style', value: 'card', options: { card: 'Card', bar: 'Bar' }, group: 'Behavior' },
      showName: { type: 'checkbox', label: 'Show the name', value: true, group: 'Behavior' },
      alertSound: { type: 'sound-input', label: 'Sound', value: '', group: 'Media' },
      secret: { type: 'hidden', value: 'x' },
      testAlerts: { type: 'button', label: 'Test alerts', value: 'go', group: 'Testing' },
    }, null, 2));
    writeFileSync(join(w, '5-DATA.txt'), JSON.stringify({ greeting: 'Hello from data' }));
    writeFileSync(join(dir, 'Test-Bundle', folder, 'Demo.html'), '<p>demo</p>');
  };
  const js = `let fd = {};
const out = (t) => { document.getElementById('log').textContent = t; };
window.addEventListener('onWidgetLoad', (o) => { fd = o.detail.fieldData; out('loaded ' + o.detail.currency.symbol); });
window.addEventListener('onEventReceived', (o) => {
  const d = o.detail;
  if (d.listener === 'widget-button') return out('button ' + d.event.field);
  if (d.listener === 'alertService:toggleSound') return;
  out(d.listener + ' ' + (d.event.displayName || d.event.name || ''));
});`;
  widget('Test-Alert', js);
  widget('Test-Ticker', js);
  const zip = join(dir, 'test-bundle.zip');
  execSync('zip -qr test-bundle.zip Test-Bundle', { cwd: dir });
  return zip;
})();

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
    const file = `${name}.png`;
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
const at = (page) => page.url().replace(BASE, '');
async function step(name, fn) {
  try { await fn(); console.log('ok ' + name); } catch (x) { bad(`step ${name}: ${x.message.split('\n')[0]}`); }
}
/** The text the preview's widget shows, inside its sandboxed frame. */
async function stageText(page) {
  const f = page.frameLocator('.stage-box iframe').first();
  return (await f.locator('#widget').innerText({ timeout: 5000 }).catch(() => '')).replace(/\s+/g, ' ').trim();
}
const cards = (page) => page.locator('.overlay-card h2').allInnerTexts();

async function exercise(page) {
  page.setDefaultTimeout(8000);
  await step('no Alerts page in the sidebar', async () => {
    await page.goto(BASE + '/app/overlays');
    await page.waitForSelector('.overlay-card');
    await expect(page.locator('a[href="/app/alerts"]').count().then((n) => n === 0), 'sidebar still links to /app/alerts');
    console.log('cards: ' + (await cards(page)).join(' | '));
  });
  await step('old links', async () => {
    for (const [from, want] of [['/app/alerts', /\/app\/overlays\?o=alerts/], ['/app/alerts?tab=look', /o=alerts.*tab=look|tab=look.*o=alerts/], ['/app/alerts/style', /tab=look/], ['/app/alerts?tab=canvas', /tab=overlay/], ['/app/alerts?tab=chat', /\/app\/announcements/]]) {
      await page.goto(BASE + from); await page.waitForTimeout(900);
      await expect(Promise.resolve(want.test(at(page))), `${from} went to ${at(page)}`);
    }
    await page.goto(BASE + '/app/alerts?tab=look'); await page.waitForSelector('.studio-tabs');
    await expect(tab(page, 'Look').getAttribute('aria-selected').then((v) => v === 'true'), 'old look link did not open Look');
  });
  await step('alert studio controls', async () => {
    await page.goto(BASE + '/app/overlays?o=alerts'); await page.waitForSelector('.ev-item');
    for (const k of ['Follow', 'Sub', 'Gift', 'Bits', 'Raid', 'Tip', 'Reward']) { await btn(page, k).click(); await page.waitForTimeout(120); }
    await btn(page, 'Play again').click();
    const keep = page.getByRole('switch', { name: 'Keep on screen' }); await keep.click(); await keep.click();
    const snd = page.getByRole('switch', { name: 'Play sounds in the preview' }); await snd.click(); await snd.click();
    for (const b of ['Dark', 'Light', 'Clear']) await btn(page, b).click();
    const heads = page.locator('.ev-open');
    for (let i = 0; i < await heads.count(); i++) {
      await heads.nth(i).click();
      const words = page.locator('.ev-body .input.words');
      if (await words.count()) await words.fill('test words ' + i);
    }
    const sw = page.locator('.ev-item-head [role="switch"]').first(); await sw.click(); await sw.click();
    console.log('alert tabs: ' + (await page.locator('.studio-tabs [role="tab"]').allInnerTexts()).join(' | '));
    for (const t of ['Look', 'Colors', 'Motion', 'Code', 'Overlay', 'Events']) await tab(page, t).click();
    await tab(page, 'Code').click();
    await expect(btn(page, 'Import').count().then((n) => n === 1), 'alert Code tab has no Import');
    await btn(page, 'Open the code').click();
    await page.waitForSelector('.code-dialog');
    console.log('code dialog tabs: ' + (await page.locator('.code-dialog .code-tab').allInnerTexts()).join(' | '));
    await expect(page.getByRole('switch', { name: /Plays alerts/ }).count().then((n) => n === 0), 'alert code dialog still offers the plays-alerts switch');
    await page.keyboard.press('Escape');
  });
  await step('rename and tag', async () => {
    await tab(page, 'Overlay').click();
    const name = page.locator('#ov-name'); await name.fill('Main alerts'); await name.press('Enter');
    const tags = page.locator('#ov-tags');
    for (const t of ['Gameplay', 'Just chatting', 'Alerts', 'extra']) { await tags.fill(t); await tags.press('Enter'); }
    await page.getByRole('button', { name: 'Remove the tag extra' }).click();
    await expect(page.locator('.tags-field .tag').count().then((n) => n === 3), 'tags did not add and remove');
    await btn(page, '1440p').click(); await btn(page, '1080p').click();
    await page.waitForTimeout(1500);
  });
  await step('tags on the list, and the filter', async () => {
    await btn(page, 'All overlays').click(); await page.waitForSelector('.overlay-card');
    await expect(page.locator('.card-tags .tag').count().then((n) => n >= 3), 'card shows no tags');
    await page.locator('.tag-filter .chip', { hasText: 'Gameplay' }).click();
    await expect(cards(page).then((c) => c.length === 1 && c[0] === 'Main alerts'), 'Gameplay filter did not narrow the list');
    await page.locator('.tag-filter .chip', { hasText: 'All' }).click();
  });
  await step('chat tags reuse', async () => {
    await page.goto(BASE + '/app/overlays?o=chat'); await page.waitForSelector('.studio-tabs');
    console.log('chat tabs: ' + (await page.locator('.studio-tabs [role="tab"]').allInnerTexts()).join(' | '));
    await tab(page, 'Overlay').click();
    await page.locator('.tag-ideas .chip', { hasText: 'Gameplay' }).click();
    await expect(page.locator('.tags-field .tag').count().then((n) => n === 1), 'tag idea did not add');
    await btn(page, 'Chat message').click();
  });
  await step('delete the built-in alerts, then make them again', async () => {
    await page.goto(BASE + '/app/overlays'); await page.waitForSelector('.overlay-card');
    await page.getByRole('button', { name: 'More for Main alerts' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('menuitem', { name: 'Click again to delete' }).click();
    await page.waitForTimeout(1200);
    await page.reload(); await page.waitForSelector('.overlay-card');
    await expect(cards(page).then((c) => !c.includes('Main alerts')), 'deleted alerts came back after reload');
    await btn(page, 'New overlay').click();
    console.log('new overlay options: ' + (await page.locator('.add-pop .filter-opt').allInnerTexts()).join(' | '));
    await page.locator('.add-pop .filter-opt', { hasText: 'Moomu' }).click();
    await page.waitForSelector('.ev-item');
    await expect(Promise.resolve(/o=alerts/.test(at(page))), `remade alerts did not take back the first id: ${at(page)}`);
    await expect(page.locator('.page-head h1, .page-head h2').first().innerText().then((t) => t.trim() === 'Alerts'), 'remade alerts are not named Alerts');
  });
  await step('import a StreamElements bundle as a new overlay', async () => {
    await page.goto(BASE + '/app/overlays'); await page.waitForSelector('.overlay-card');
    await btn(page, 'New overlay').click();
    await page.locator('.add-pop .filter-opt', { hasText: 'Import' }).click();
    await page.waitForSelector('.import-dialog');
    await page.locator('.import-dialog input[type="file"]').setInputFiles(ZIP);
    await page.waitForSelector('.import-pick');
    console.log('bundle widgets: ' + (await page.locator('.import-pick .chip').allInnerTexts()).join(' | '));
    await expect(page.locator('.import-pick .chip[aria-pressed="true"]').innerText().then((t) => /alert/i.test(t)), 'did not pick the alert widget');
    await expect(page.getByRole('switch', { name: 'Plays alerts' }).getAttribute('aria-checked').then((v) => v === 'true'), 'plays-alerts is not on for an alert widget');
    console.log('import note: ' + await page.locator('.import-note').innerText());
    for (const t of await page.locator('.import-dialog .code-tab').all()) await t.click();
  });
  await shot(page, null, 'import-dialog-light', { wait: 300 });
  await step('use the imported widget', async () => {
    await btn(page, 'Use this widget').click();
    await page.waitForSelector('.studio-tabs');
    console.log('imported tabs: ' + (await page.locator('.studio-tabs [role="tab"]').allInnerTexts()).join(' | '));
    await page.waitForTimeout(2500);
    const first = await stageText(page);
    console.log('preview says: ' + first);
    await btn(page, 'Sub').click(); await page.waitForTimeout(800);
    const sub = await stageText(page);
    console.log('after Sub: ' + sub);
    await expect(Promise.resolve(/subscriber-latest/.test(sub)), 'imported widget did not hear the sub');
    await btn(page, 'Test alerts').click(); await page.waitForTimeout(500);
    await expect(stageText(page).then((t) => /button testAlerts/.test(t)), 'widget button did not reach the widget');
    await expect(stageText(page).then((t) => /Hello from data/.test(t)), 'data values did not reach the widget');
    await tab(page, 'Settings').click();
    console.log('setting groups: ' + (await page.locator('.grp-nav .chip').allInnerTexts()).join(' | '));
    for (const g of await page.locator('.grp-nav .chip').all()) {
      await g.click();
      const text = page.locator('.studio-body input.text-field').first(); if (await text.count()) await text.fill('Hi there');
      const n = page.locator('.studio-body input[type="number"]').first(); if (await n.count()) { await n.fill('4'); await n.press('Enter'); }
      const sw = page.locator('.studio-body [role="switch"]').first(); if (await sw.count()) await sw.click();
    }
    await page.waitForTimeout(1500);
    await tab(page, 'Code').click();
    await btn(page, 'Edit code').click(); await page.waitForSelector('.code-dialog');
    await page.locator('.code-dialog .code-tab', { hasText: 'Data' }).click();
    await page.keyboard.press('Escape');
  });
  await shot(page, null, 'imported-settings-light', { wait: 300, prep: async (p) => { await tab(p, 'Settings').click(); await p.locator('.grp-nav .chip').nth(1).click(); await p.waitForTimeout(800); } });
}

{
  const { ctx, page } = await session('light', { width: 1440, height: 900 });
  try { await exercise(page); } catch (x) { bad('exercise: ' + x.message.split('\n')[0]); }
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 1440, height: 900 });
  await shot(page, '/app/overlays', `overlays-${theme}`);
  await shot(page, null, `overlays-new-${theme}`, { wait: 200, prep: async (p) => { await btn(p, 'New overlay').click(); await p.waitForTimeout(400); } });
  await shot(page, '/app/overlays?o=alerts', `alerts-events-${theme}`, { wait: 2500 });
  await shot(page, '/app/overlays?o=alerts&tab=code', `alerts-code-${theme}`, { wait: 2000 });
  await shot(page, '/app/overlays?o=alerts&tab=overlay', `alerts-overlay-${theme}`, { wait: 2000 });
  await shot(page, '/app/overlays?o=chat&tab=overlay', `chat-overlay-${theme}`, { wait: 2000 });
  if (theme === 'dark') {
    await shot(page, '/app/overlays', 'import-dialog-dark', { prep: async (p) => {
      await btn(p, 'New overlay').click(); await p.locator('.add-pop .filter-opt', { hasText: 'Import' }).click();
      await p.locator('.import-dialog input[type="file"]').setInputFiles(ZIP); await p.waitForSelector('.import-pick'); await p.waitForTimeout(400);
    } });
  }
  await ctx.close();
}

for (const theme of ['light', 'dark']) {
  const { ctx, page } = await session(theme, { width: 390, height: 844 });
  await shot(page, '/app/overlays', `overlays-phone-${theme}`, { full: true });
  await shot(page, '/app/overlays?o=alerts', `alerts-phone-${theme}`, { wait: 2500 });
  await shot(page, '/app/overlays?o=alerts&tab=overlay', `alerts-overlay-phone-${theme}`, { wait: 2000, prep: async (p) => { await p.mouse.move(200, 700); await p.mouse.wheel(0, 500); await p.waitForTimeout(600); } });
  await shot(page, '/app/overlays', `import-phone-${theme}`, { prep: async (p) => {
    await btn(p, 'New overlay').click(); await p.locator('.add-pop .filter-opt', { hasText: 'Import' }).click();
    await p.locator('.import-dialog input[type="file"]').setInputFiles(ZIP); await p.waitForSelector('.import-pick'); await p.waitForTimeout(400);
  } });
  await ctx.close();
}

await browser.close();
fake.close?.();
console.log(`PROBLEMS ${problems}`);
process.exit(0);
