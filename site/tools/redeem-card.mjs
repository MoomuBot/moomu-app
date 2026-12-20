// Run after build:site. The preview uses the real frame with local fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
const origin = 'https://moomu.test';
const dist = process.env.SITE_DIST ?? 'site/dist';
const saved = [], errors = [], tests = [];
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.playback = [];
    addEventListener('message', ({ data }) => {
      if (data?.moomuFrame && ['shown', 'done'].includes(data.type)) window.playback.push([data.type, data.id]);
    });
  });
  await page.routeWebSocket(/.*/, ws => ws.onMessage(msg => {
    if (JSON.parse(msg).type === 'hello') ws.send(JSON.stringify({
      type: 'ready', state: { paused: false, muted: false, queued: 0, redeemOverlaysConnected: 1 },
    }));
  }));
  await page.route('**/*', route => {
    const req = route.request();
    const { origin: host, pathname: path } = new URL(req.url());
    if (host !== origin) return route.abort();
    if (path === '/overlay-frame') return route.fulfill({ path: 'workers/edge/overlay/frame.html' });
    if (path.startsWith('/v1/')) {
      const json = structuredClone(answer(path));
      if (path.endsWith('/redeems/test')) tests.push(path);
      if (path.endsWith('/redeems')) {
        if (req.method() === 'POST') saved.push(req.postDataJSON());
        if (saved.length) Object.assign(json.settings, saved.at(-1));
      }
      return route.fulfill({ json: json ?? {} });
    }
    if (path.startsWith('/fonts/')) return route.fulfill({ path: 'workers/edge/static' + path });
    return route.fulfill({ path: dist + (path.startsWith('/assets/') ? path : '/index.html') });
  });
  await page.goto(origin + '/app/redeems?tab=overlay');
  const frame = page.frameLocator('iframe[title="Redeems overlay preview"]');
  const card = frame.locator('#card');
  const style = () => card.evaluate(el => {
    const css = getComputedStyle(el);
    return [el.dataset.font, css.backgroundColor, css.getPropertyValue('--radius').trim()];
  });
  await frame.locator('#card.reading .said').first().waitFor();
  assert.deepEqual(await style(), ['moomu', 'rgb(17, 18, 20)', '0.5em']);
  await page.getByLabel('Card background', { exact: true }).click();
  await page.getByLabel('Card background hex').fill('ffffff');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByLabel('Typeface', { exact: true }).click();
  await page.getByRole('option', { name: 'Monospace' }).click();
  const save = radius => page.waitForResponse(r => r.url().endsWith('/redeems') && r.request().method() === 'POST'
    && r.request().postDataJSON().overlay.card.radius === radius);
  const changed = save(24);
  await page.getByRole('slider', { name: 'Corner radius' }).press('End');
  await changed;
  assert.deepEqual(saved.at(-1).overlay.card, { font: 'mono', radius: 24, background: '#ffffff' });
  assert.deepEqual(await style(), ['mono', 'rgb(255, 255, 255)', '1.5em']);
  assert.equal(await frame.locator('#name').evaluate(el => getComputedStyle(el).color), 'rgb(0, 0, 0)');
  await page.reload();
  await frame.locator('#card.in').waitFor();
  assert.deepEqual(await style(), ['mono', 'rgb(255, 255, 255)', '1.5em']);
  await page.getByRole('button', { name: 'Hydrate' }).click();
  await frame.locator('#card.solo.in').waitFor();
  assert.equal(await frame.locator('#msg').isVisible(), false);
  await page.waitForFunction(() => window.playback.at(-1)?.[0] === 'done');
  const playback = await page.evaluate(() => window.playback);
  const id = playback.at(-1)[1];
  assert.deepEqual(playback.filter(([, event]) => event === id), [['shown', id], ['done', id]]);
  const reset = save(8);
  await page.getByRole('button', { name: 'Reset appearance' }).click();
  await reset;
  await frame.locator('#card.solo.in').waitFor();
  assert.deepEqual(await style(), ['moomu', 'rgb(17, 18, 20)', '0.5em']);
  assert.equal(saved.at(-1).overlay.sound, 'chime.mp3');
  assert.equal(saved.at(-1).overlay.durationMs, 6000);
  await page.setViewportSize({ width: 320, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(tests, []);
  assert.deepEqual(errors, []);
  console.log('Reward card preview, saved styles, icon-only rewards and reset passed');
} finally {
  await browser.close();
}
