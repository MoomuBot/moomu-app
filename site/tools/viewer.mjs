// Run after npm run build:site. Profiles and points are local fixtures.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = 'https://moomu.test';
const back = '/viewer?channel=%40maple&back=%2F%40maple%2Fgames';
const twitch = { platform: 'twitch', id: '111', login: 'fern', displayName: 'Fern' };
const kick = { platform: 'kick', id: '111', login: 'leaf', displayName: 'Leaf' };
const youtube = { platform: 'youtube', id: 'UC' + 'A'.repeat(22), login: 'aloe', displayName: 'Aloe' };
const user = { accountId: 'mine', channels: [], identities: [twitch] };
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4500);
  const errors = [], writes = [];
  let response, balance = 300;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const req = route.request();
    const { pathname, origin: host } = new URL(req.url());
    if (host !== origin) return route.abort();
    if (req.method() === 'POST') {
      writes.push([pathname, req.postDataJSON()]);
      return response(route);
    }
    if (pathname === '/v1/me') return route.fulfill({ json: user });
    if (pathname === '/v1/viewer/points') return route.fulfill({ json: {
      channels: [{ login: '@maple', name: 'Maple', avatar: '', balance, pointsName: 'leaves', entries: [] }],
    } });
    for (const dir of [process.env.SITE_DIST || 'site/dist', 'workers/edge/static']) {
      const path = dir + (pathname === '/viewer' ? '/index.html' : pathname);
      if (existsSync(path) && statSync(path).isFile()) return route.fulfill({ path });
    }
    return route.abort();
  });

  const visit = async () => {
    await page.goto(origin + back);
    await page.getByRole('region', { name: 'Linked accounts' }).waitFor();
  };
  const button = name => page.getByRole('button', { name });
  const unlink = button(/Unlink Kick profile Leaf/);
  const dialog = page.getByRole('dialog', { name: 'Unlink Kick?' });
  const confirm = dialog.getByRole('button', { name: 'Unlink Kick' });
  await visit();
  assert.equal(await button(/Unlink/).count(), 0);
  await page.getByText(/link another platform first/i).waitFor();
  user.identities = [twitch, kick, youtube];
  user.channels = [{ key: 'twitch:111', role: 'owner' }];
  await visit();
  assert.equal(await button(/Unlink Twitch/).count(), 0);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 730 });
    await unlink.click();
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /points stay with/i);
    assert.match(await dialog.innerText(), /other browsers and connected apps/i);
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await unlink.evaluate(el => document.activeElement === el));
  }
  await unlink.click();
  await button('Cancel').click();
  assert.deepEqual(writes, []);

  for (const why of ['recent', 'creator', 'changed', 'last', 'owner', 'offline']) {
    response = r => why === 'offline' ? r.abort() : r.fulfill({ status: why === 'recent' ? 403 : 409, json: { why } });
    await unlink.click();
    await confirm.click();
    const message = dialog.getByRole('alert');
    await message.waitFor();
    if (why === 'recent') {
      assert.match(await message.innerText(), /Twitch or YouTube/);
      const href = await dialog.getByRole('link', { name: 'Sign in again' }).getAttribute('href');
      assert.equal(new URL(href, origin).searchParams.get('next'), back);
    }
    if (why === 'creator') assert.equal(await dialog.getByRole('link').getAttribute('href'), '/app/platforms?connect=kick');
    if (why === 'offline') assert.match(await message.innerText(), /couldn’t confirm/);
    await button('Close').click();
    assert.deepEqual(writes.at(-1), ['/auth/viewer/kick/unlink', { accountId: 'mine', id: '111' }]);
  }

  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  response = async r => {
    await gate;
    return r.fulfill({ json: { unlinked: true } });
  };
  await unlink.click();
  await confirm.click();
  await button('Unlinking…').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await dialog.isVisible());
  user.identities = [twitch, youtube];
  balance = 120;
  finish();
  await page.getByText(/Kick unlinked/).waitFor();
  assert.equal(page.url(), origin + back + '&unlinked=kick');
  await page.getByText('120 leaves', { exact: true }).waitFor();
  assert.equal(writes.length, 7);
  response = r => r.fulfill({ json: { url: back + '&linked=kick' } });
  user.identities.push({ ...kick, id: '222', login: 'sun', displayName: 'Sun' });
  await button('Link Kick').click();
  await button(/Unlink Kick profile Sun/).waitFor();
  assert.deepEqual(writes.at(-1), ['/auth/viewer/kick/link', { next: back }]);
  assert.deepEqual(errors, []);
  console.log('Viewer unlink confirmation, protected profiles, recovery, points refresh and replacement passed.');
} finally {
  await browser.close();
}
