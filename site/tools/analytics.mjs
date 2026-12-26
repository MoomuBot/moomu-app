// Run after npm run build:site with playwright-core and a local Chromium.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer, stats } from './fixtures.mjs';

const origin = 'https://moomu.test';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({
    serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC',
    viewport: { width: 1366, height: 800 }, hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  let empty = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin || req.method() !== 'GET') return route.abort();
    if (path.startsWith('/v1/')) {
      const json = answer(path + url.search);
      if (path.endsWith('/stats')) {
        if (empty) {
          for (const row of [...json.series, ...json.previousSeries, json.totals, json.previous]) {
            for (const key of Object.keys(row)) if (key !== 'start') row[key] = 0;
          }
          Object.assign(json, { streams: [], topChatters: [], topGifters: [], topRaiders: [], newChatters: 0 });
        } else if (json.days === 0) {
          // The same month and day in consecutive years must stay separate.
          Object.assign(json, stats(400));
        } else if (json.days === 7) {
          // A quiet Tuesday is a real day. Only chat lacks a previous period.
          const counts = [41, 0, 9, 13, 32, 8, 117];
          json.series.forEach((day, i) => {
            day.start = Date.UTC(2026, 11, 14 + i);
            day.chat = counts[i];
            json.previousSeries[i].start = Date.UTC(2026, 11, 7 + i);
            json.previousSeries[i].chat = 0;
          });
          json.totals.chat = counts.reduce((sum, n) => sum + n);
          json.previous.chat = 0;
        }
      }
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });

  const chart = page.locator('.daily-chart');
  const bars = chart.locator('.daily-bar[data-index]');
  const previous = chart.getByRole('button', { name: 'Previous period' });
  const chat = page.getByRole('slider', { name: 'Chat messages per day' });
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const range = async (label, length, compare) => {
    await page.getByRole('tab', { name: label, exact: true }).click();
    await chat.and(page.locator('[aria-valuemax="' + length + '"]')).waitFor();
    assert.equal(await bars.count(), length, label);
    assert.equal(await bars.locator('.daily-current').count(), length);
    assert.equal(await bars.locator('.daily-prior').count(), compare ? length : 0);
    assert.equal(await previous.isVisible(), compare);
    await fits();
  };

  await page.goto(origin + '/app/analytics');
  await chat.waitFor();
  await range('30 days', 30, true);
  for (const enabled of [false, true]) {
    await previous.click();
    assert.equal(await previous.getAttribute('aria-pressed'), String(enabled));
    assert.equal(await bars.locator('.daily-prior').count(), enabled ? 30 : 0);
    assert.equal(await bars.locator('.daily-current').count(), 30);
  }

  await page.setViewportSize({ width: 320, height: 720 });
  await fits();
  assert.ok(await chat.evaluate(el => el.scrollWidth === el.clientWidth));
  await range('90 days', 90, true);
  const earlier = chart.getByRole('button', { name: 'Earlier days' });
  const later = chart.getByRole('button', { name: 'Later days' });
  await earlier.click();
  await later.and(page.locator(':enabled')).waitFor();
  await later.click();
  await later.and(page.locator(':disabled')).waitFor();
  await chat.focus();
  await page.keyboard.press('Home');
  assert.equal(await chat.evaluate(el => el.scrollLeft), 0);
  await range('All time', 400, false);
  assert.equal(await chart.locator('tbody tr').count(), 400);
  await chat.focus();
  await page.keyboard.press('Home');
  assert.match(await chat.getAttribute('aria-valuetext'), /2025/);
  await page.keyboard.press('End');
  assert.match(await chat.getAttribute('aria-valuetext'), /2026/);
  await range('7 days', 7, false);

  const checkDay = async (index, count) => {
    assert.equal(await chat.getAttribute('aria-valuenow'), String(index));
    assert.equal(await chat.getAttribute('aria-valuetext'), `This period, Dec ${13 + index}, 2026, ${count}`);
    await fits();
  };
  await chat.scrollIntoViewIfNeeded();
  const bar = await bars.nth(4).locator('.daily-current').boundingBox();
  await page.touchscreen.tap(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await checkDay(5, 32);
  await chat.focus();
  for (const [key, index, count] of [['Home', 1, 41], ['ArrowRight', 2, 0], ['ArrowLeft', 1, 41], ['End', 7, 117]]) {
    await page.keyboard.press(key);
    await checkDay(index, count);
  }

  await page.getByRole('button', { name: /New followers/ }).click();
  await page.getByRole('slider', { name: 'New followers per day' }).waitFor();
  assert.equal(await bars.locator('.daily-prior').count(), 7);
  empty = true;
  await page.reload();
  await page.getByText(/No recorded chat/).waitFor();
  assert.equal(await chart.count(), 0);
  assert.deepEqual(errors, []);
  console.log('Daily bars, comparisons, touch and keyboard inspection, mobile layout and empty analytics passed');
} finally {
  await browser.close();
}
