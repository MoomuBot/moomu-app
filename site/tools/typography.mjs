// Run after npm run build:site. No network, signed-in accounts or live checkout.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin = 'https://moomu.test';
const settings = '/app/settings?section=appearance';
const mono = '/fonts/jetbrains-mono-wght.woff2';
const inter = '/fonts/inter-latin-wght.woff2';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(6500);
  const errors = [], fonts = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin || req.method() !== 'GET') return route.abort();
    if (req.resourceType() === 'font') fonts.push(path);
    if (path.startsWith('/v1/')) {
      const json = path === '/v1/login/options' ? { platforms: ['kick', 'twitch', 'youtube'], email: true }
        : answer(path + url.search);
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    if (req.isNavigationRequest()) return route.fulfill({ path: 'site/dist/index.html' });
    for (const dir of ['site/dist', 'workers/edge/static']) {
      const file = dir + path;
      if (existsSync(file) && statSync(file).isFile()) return route.fulfill({ path: file });
    }
    return route.abort();
  });

  const width = w => page.setViewportSize({ width: w, height: 830 });
  const font = page.getByRole('button', { name: 'Interface font' });
  const reset = page.getByRole('button', { name: 'Reset typography' });
  async function check(family) {
    await page.evaluate(() => document.fonts.ready);
    const result = await page.evaluate(name => {
      const controls = document.querySelectorAll('body, h1, h2, a, button, input, textarea, select, kbd, code, figure');
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        mismatches: [...controls].filter(el => {
          const css = getComputedStyle(el);
          return css.fontFamily.split(',')[0].replaceAll('"', '') !== name || css.fontVariantLigatures !== 'none';
        }).map(el => el.tagName),
      };
    }, family);
    assert.deepEqual(result, { overflow: 0, mismatches: [] }, page.url() + ' at ' + page.viewportSize().width);
  }
  async function visit(path, family, file) {
    fonts.length = 0;
    await page.goto(origin + path);
    await (path === settings ? font : page.locator('h1').first()).waitFor();
    await check(family);
    const expected = file ? [file] : [];
    const preload = await page.locator('link[rel=preload][as=font]').evaluateAll(nodes => nodes.map(n => n.getAttribute('href')));
    assert.deepEqual(preload, expected);
    assert.deepEqual(fonts, expected, 'Only the selected face should load on ' + path);
    if (file) {
      assert.ok(await page.evaluate(name => [400, 600].every(weight =>
        [...document.fonts].some(f => f.status === 'loaded' && f.family.replaceAll('"', '') === name)
        && document.fonts.check(weight + ' 16px "' + name + '"')), family));
    }
  }
  async function pick(label, family) {
    await font.click();
    await page.getByRole('option', { name: label, exact: true }).click();
    await check(family);
  }

  await visit(settings, 'JetBrains Mono', mono);
  await page.getByRole('figure', { name: 'Preview' }).waitFor();
  assert.ok(await reset.isDisabled());
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await pick('Inter', 'Inter');
  await width(320);
  await visit('/signin', 'Inter', inter);
  await visit(settings, 'Inter', inter);
  await pick('System sans', 'system-ui');
  await visit(settings, 'system-ui');
  await reset.click();
  await check('JetBrains Mono');
  assert.equal(await page.evaluate(() => localStorage.getItem('moomu.theme')), 'dark');
  assert.ok(await reset.isDisabled());
  for (const path of ['/', '/signin', '/maplestream', '/tip/maplestream', '/app', '/missing/page']) {
    await visit(path, 'JetBrains Mono', mono);
  }
  await page.evaluate(() => localStorage.setItem('moomu.font.v1', 'obsolete'));
  await visit(settings, 'JetBrains Mono', mono);
  for (const w of [390, 768, 1024, 1440]) {
    await width(w);
    await check('JetBrains Mono');
  }
  assert.deepEqual(errors, []);
  console.log('Interface font loading, control typography, preview, persistence, reset and responsive layout passed');
} finally {
  await browser.close();
}
