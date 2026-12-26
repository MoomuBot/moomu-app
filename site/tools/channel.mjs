// Run after npm run build:site with playwright-core and local Chromium.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
const origin = 'https://moomu.test';
try {
  const page = await browser.newPage();
  const errors = [];
  let closed = false;
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.routeWebSocket(/.*/, ws => ws.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/v1/')) {
      const json = structuredClone(answer(path + url.search));
      if (!json) return route.fulfill({ status: 404, json: {} });
      if (path.endsWith('/profile')) json.schedule = {
        timeZone: 'America/Los_Angeles', slots: [{ day: 0, start: 1080, end: 1200 }],
      };
      if (path === '/v1/public/maplestream') {
        Object.assign(json.top[0], { id: 'se:fixture-1', imported: true });
        if (closed) Object.assign(json, { storeOn: false, items: [] });
      }
      if (path.endsWith('/chatstats')) {
        // Also exercise older responses containing a separate source summary.
        json.since = null;
        json.imported = { messages: 820_000, chatters: 6400 };
        Object.assign(json.chatters[0], { platform: null, login: 'se:fixture-2', imported: true });
        json.chatters[1].platform = 'twitch';
      }
      return route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });
  const nav = page.locator('.channel-sections');
  const panel = page.locator('.channel-panel:not([inert])');
  const noOverflow = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, page.url());
  };
  const stacked = async (a, b) => {
    const card = title => panel.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const first = await card(a).boundingBox(), next = await card(b).boundingBox();
    assert.ok(first.y + first.height <= next.y && first.width === next.width, a + ' above ' + b);
  };
  for (const width of [1440, 768, 320]) {
    const reduce = width !== 1440;
    await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
    await page.setViewportSize({ width, height: 800 });
    closed = false;
    await page.goto(origin + '/maplestream');
    await page.getByRole('link', { name: 'Stream schedule' }).waitFor();
    const cover = await page.locator('.channel-cover').elementHandle();
    const supported = await page.evaluate(() => {
      if (!document.startViewTransition) return false;
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (...args) => {
        const transition = start(...args);
        window.coverTransition = transition.finished;
        return transition;
      };
      return true;
    });
    await page.getByRole('link', { name: 'Song requests' }).click();
    await panel.getByRole('progressbar', { name: 'Song progress' }).waitFor();
    assert.equal(await page.evaluate(() => !!window.coverTransition), supported && !reduce);
    await page.evaluate(() => window.coverTransition);
    assert.ok(await cover.evaluate(el => el.isConnected && el.dataset.compact === 'true'));
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.match(await panel.innerText(), /Holocene/);
    await noOverflow();
    const open = async name => {
      await nav.getByRole('link', { name, exact: true }).click();
      assert.equal(await nav.locator('[aria-current="page"]').innerText(), name);
    };
    await open('Rewards');
    await panel.getByText('Hydrate').waitFor();
    assert.match(await panel.innerText(), /Sold out/);
    await stacked('Rewards', 'Most moos');
    await panel.getByText('mossy_moss', { exact: true }).waitFor();
    assert.doesNotMatch(await panel.ariaSnapshot(), /Imported|se:fixture/i);
    await noOverflow();
    await open('Chat stats');
    await panel.getByText('Top chatters').waitFor();
    await stacked('Top chatters', 'Twitch emotes');
    for (const item of ['mossy_moss', 'quietfox', 'mapleTea', 'catJAM', '!lurk', '#cozy']) assert.ok((await panel.innerText()).includes(item));
    assert.doesNotMatch(await panel.ariaSnapshot(), /Imported|se:fixture|counted before|starts counting|counted since/i);
    await noOverflow();
    closed = true;
    await page.goto(origin + '/s/maplestream');
    await panel.getByText(/rewards are closed/).waitFor();
    await stacked('Rewards', 'Most moos');
    assert.equal(await panel.locator('ol > li').count(), 10);
    await panel.getByPlaceholder('Name or @handle').fill('@MapleFriend');
    await panel.locator('form button[type=submit]').click();
    await panel.getByText('MapleFriend', { exact: true }).waitFor();
    assert.match(await panel.innerText(), /57/);
    await noOverflow();
    await nav.getByRole('link', { name: 'Channel', exact: true }).click();
    await page.locator('.community').waitFor();
    assert.equal(await page.locator('.channel-cover').getAttribute('data-compact'), 'false');
    await noOverflow();
  }
  assert.deepEqual(errors, []);
  console.log('Public channel, navigation, songs, rewards, viewer lookup and chat rankings passed');
} finally {
  await browser.close();
}
