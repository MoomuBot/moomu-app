// Run after npm run build:site with playwright-core and a local Chromium.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin = 'https://moomu.test';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({
    serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/Los_Angeles',
    viewport: { width: 1420, height: 800 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin || req.method() !== 'GET') return route.abort();
    if (path.startsWith('/v1/')) {
      const json = answer(path + url.search);
      if (json?.topChatters?.length) Object.assign(json.topChatters[0], { id: 'se:fixture-1', imported: true, platform: null });
      if (path.endsWith('/loyalty/viewers')) Object.assign(json.viewers[0], { id: 'se:fixture-2', imported: true });
      if (path.endsWith('/stats') && url.searchParams.get('days') === '7') {
        // Monday through Sunday, in the same fixed offset used by the API.
        const offset = Number(url.searchParams.get('tz')) * 60000;
        const counts = [1, 0, 3, 5, 0, 12, 7];
        json.series.forEach((d, i) => {
          d.start = Date.UTC(2026, 11, 14 + i) + offset;
          d.chat = counts[i];
        });
        json.totals.chat = 28;
      }
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });

  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const summary = page.getByRole('region', { name: 'Message summary' });
  const cell = n => page.locator('[data-return-cell="0-' + n + '"]');
  const tab = name => page.getByRole('tab', { name, exact: true });
  const main = page.locator('#workspace-content');
  await page.goto(origin + '/app/analytics');
  await summary.waitFor();
  await main.getByText('quietfox', { exact: true }).waitFor();
  assert.doesNotMatch(await main.ariaSnapshot(), /Imported|se:fixture/i);
  await tab('7 days').click();
  await summary.getByText('Full range · 7 days').waitFor();
  assert.deepEqual(await summary.locator('dd').allTextContents(), ['28', '4', 'Sat, Dec 19, 2026 · 12']);
  assert.doesNotMatch(await main.innerText(), /projected growth/i);
  await cell(3).click();
  await cell(1).click();
  assert.deepEqual(await summary.locator('dd').allTextContents(), ['8', '2.7', 'Thu, Dec 17, 2026 · 5']);
  await page.keyboard.press('Escape');
  await summary.getByText('Full range · 7 days').waitFor();
  await cell(7).click();
  await summary.getByText('Selection · 7 days').waitFor();
  await summary.getByRole('button', { name: 'Clear selection' }).click();
  await cell(1).click();
  assert.match(await summary.innerText(), /No messages/);
  await tab('90 days').click();
  await summary.getByText('Full range · 90 days').waitFor();
  await summary.getByText('Average messages by weekday').waitFor();
  await page.locator('[data-return-cell="1-0"]').click();
  assert.equal(await summary.getByText('–', { exact: true }).count(), 6);
  await tab('All time').click();
  await summary.getByText('Busiest month').waitFor();
  await page.setViewportSize({ width: 320, height: 720 });
  await fits();
  await page.setViewportSize({ width: 1420, height: 800 });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.getByRole('link', { name: 'Moderation', exact: true }).click();
  await page.getByRole('button', { name: 'Adjust Links' }).waitFor();
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.ok(await main.evaluate(el => el === document.activeElement));
  const preset = page.locator('.mod-profile');
  const filters = main.locator('.field-group').first();
  for (const width of [1420, 1030, 320]) {
    await page.setViewportSize({ width, height: 780 });
    const a = await preset.boundingBox(), b = await filters.boundingBox();
    assert.ok(Math.abs(a.x - b.x) < 1 && Math.abs(a.width - b.width) < 1);
    await fits();
  }
  await page.getByRole('button', { name: 'Adjust Links' }).click();
  await filters.getByRole('button', { name: 'Done adjusting Links' }).waitFor();
  assert.match(await filters.innerText(), /Never checks/);
  await fits();
  await page.getByRole('button', { name: 'Done adjusting Links' }).click();
  await tab('Log').click();
  await preset.waitFor({ state: 'detached' });
  await page.goto(origin + '/app/points?tab=viewers');
  await main.getByText('hazelnut', { exact: true }).waitFor();
  assert.doesNotMatch(await main.ariaSnapshot(), /Imported|se:fixture/i);
  assert.deepEqual(errors, []);
  console.log('Calendar totals, row selection, range reset, navigation and filter layout passed');
} finally {
  await browser.close();
}
