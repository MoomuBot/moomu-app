// Run after npm run build:site. All browser traffic stays in these fixtures.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin = 'https://moomu.test';
const path = '/app/site-stats';
const endpoint = '/v1/operator/stats';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({
    serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US',
    viewport: { width: 1420, height: 800 },
  });
  page.setDefaultTimeout(5000);
  const errors = [], requests = [];
  const me = answer('/v1/me');
  let user = me;
  let stats = { json: { totalAccounts: 1234567 } };
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === endpoint) {
      requests.push([req.method(), url.search]);
      return route.fulfill(stats);
    }
    if (req.method() !== 'GET') return route.abort();
    if (url.pathname.startsWith('/v1/')) {
      const json = url.pathname === '/v1/me' ? user : answer(url.pathname + url.search);
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      const file = dir + url.pathname;
      if (existsSync(file) && statSync(file).isFile()) return route.fulfill({ path: file });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });

  const main = page.locator('#workspace-content');
  const sidebar = page.locator('aside').getByRole('link', { name: 'Site stats', exact: true });
  const option = page.getByRole('option', { name: 'Site stats', exact: true });
  const search = async () => {
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').getByRole('combobox').fill('Site stats');
  };
  const refresh = main.getByRole('button', { name: 'Refresh', exact: true });

  // A channel owner or teammate cannot discover the page or fetch data via a deep link.
  for (const channel of me.channels) {
    user = { ...me, operator: channel.role === 'owner' ? false : undefined, channels: [channel] };
    await page.goto(origin + path);
    await main.getByText('Page not found', { exact: true }).waitFor();
    assert.equal(await sidebar.count(), 0);
    await search();
    await page.getByText('No results found.', { exact: true }).waitFor();
    assert.equal(await option.count(), 0);
    assert.deepEqual(requests, [], channel.role);
  }

  user = { ...me, operator: true };
  await page.goto(origin + '/app/settings');
  await sidebar.waitFor();
  assert.equal(await sidebar.getAttribute('href'), path);
  const manage = page.locator('aside').getByRole('button', { name: 'Manage', exact: true });
  await manage.click();
  await sidebar.waitFor({ state: 'hidden' });
  await manage.click();
  await sidebar.waitFor();
  await search();
  await option.waitFor();
  assert.deepEqual(requests, [], 'Navigation must not prefetch private statistics');
  await option.click();
  await page.waitForURL(origin + path);
  await main.getByRole('heading', { level: 1, name: 'Site stats', exact: true }).waitFor();
  await main.getByRole('heading', { level: 2, name: 'Total accounts', exact: true }).waitFor();
  await main.getByText('1,234,567', { exact: true }).waitFor();
  assert.equal(await sidebar.getAttribute('aria-current'), 'page');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1420, 1280, 1200, 1024, 901, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    if (width > 900) {
      const fits = await page.locator('.workspace-bar .crumb').evaluate(c =>
        c.scrollWidth <= c.clientWidth && c.getBoundingClientRect().right <= document.querySelector('.finder').getBoundingClientRect().left);
      assert.ok(fits, 'Site stats breadcrumb should fit beside search at ' + width);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Overflow at ' + width);
  }

  stats = { json: { totalAccounts: 0 } };
  await refresh.click();
  await main.getByText('0', { exact: true }).waitFor();

  stats = { status: 503, json: { error: 'Stats temporarily unavailable' } };
  await refresh.click();
  await main.getByRole('alert').waitFor();
  stats = { json: { totalAccounts: 98765 } };
  await main.getByRole('button', { name: 'Try again' }).click();
  await main.getByText('98,765', { exact: true }).waitFor();

  // The browser can still remember operator access after a session changes.
  stats = { status: 403, json: { error: 'Forbidden' } };
  await refresh.click();
  await main.getByRole('alert').filter({ hasText: /operator account/i }).waitFor();
  assert.doesNotMatch(await main.innerText(), /98,?765/);
  assert.deepEqual(requests, Array(5).fill(['GET', '']));
  assert.deepEqual(errors, []);
  console.log('Site stats access, search, account totals, retry, revoked access and layout passed');
} finally {
  await browser.close();
}
