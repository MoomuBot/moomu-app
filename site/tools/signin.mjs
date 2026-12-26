// Run after npm run build:site. Exercise sign-in without contacting identity providers.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = 'https://moomu.test';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/v1/login/options') return route.fulfill({ json: { platforms: ['kick', 'twitch', 'youtube'], email: true } });
    if (path === '/v1/login/password') return route.fulfill({ json: { twoFactor: true } });
    if (path === '/v1/login/email') return route.fulfill({ json: { ok: true } });
    if (path.startsWith('/v1/')) return route.fulfill({ status: 401, json: {} });
    if (req.isNavigationRequest()) return route.fulfill({ path: 'site/dist/index.html' });
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.abort();
  });

  const link = name => page.getByRole('link', { name, exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const device = '/device?code=DEMO-CODE';
  const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await page.goto(origin + device);
  await link('Sign in').click();
  await button('Email me a link instead').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('next'), device);
  for (const name of ['Kick', 'Twitch', 'YouTube']) {
    const href = await link('Continue with ' + name).getAttribute('href');
    assert.equal(href, '/auth/viewer/' + name.toLowerCase() + '/start?next=' + encodeURIComponent(device));
  }
  await fits();
  await page.setViewportSize({ width: 320, height: 780 });
  await fits();
  await button('Switch to dark mode').click();
  await button('Switch to light mode').waitFor();
  await button('Sign in').click();
  await page.getByRole('alert').waitFor();
  await page.getByLabel('Username or email').fill('fixture@example.com');
  await button('Email me a link instead').click();
  await button('Email me a link').click();
  await button('Use another address').click();
  await button('Back to all ways in').click();
  await page.getByLabel('Password', { exact: true }).fill('fixture');
  await button('Sign in').click();
  await button('Use a recovery code').click();
  await page.getByLabel('Recovery code').waitFor();
  await fits();
  await button('Use my authenticator app').click();
  await button('Use a recovery code').waitFor();
  assert.deepEqual(errors, []);
  console.log('Sign-in return path, providers, theme, validation, email, password and two-factor forms passed');
} finally {
  await browser.close();
}
