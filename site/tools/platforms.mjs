// Run from the project root after npm run build:site. Requires playwright-core
// and a local browser, e.g. BROWSER_CHANNEL=msedge. Nothing leaves the machine.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
const origin = 'https://moomu.test';
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(4500);
  const errors = [];
  let cover = 'auto';
  let scenario, platform, queued = 0, fault, checks = 0, repairs = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, ws => ws.onMessage(msg => {
    if (JSON.parse(msg).type === 'hello') ws.send(JSON.stringify({
      type: 'ready', state: { overlaysConnected: 0, paused: false, muted: false, playing: null, queued }
    }));
  }));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/v1/')) {
      let json = structuredClone(answer(path + url.search));
      if (path.endsWith('/channel-cover')) {
        if (route.request().method() === 'POST') cover = route.request().postDataJSON().cover;
        json = { cover };
      }
      if (path.endsWith('/profile')) {
        json.cover = cover.includes('.') ? '/media/demo/' + cover : cover;
        if (scenario === 'offline') {
          Object.assign(json, { live: false, points: false, bot: false, games: false, tips: false,
            banner: 'https://example.invalid/broken.webp', description: '', name: 'VeryLongStreamerNameWithoutSpaces' });
          json.platforms = json.platforms.map(p => ({ ...p, live: false }));
        }
        if (scenario === 'multi') json.platforms = json.platforms.map(p => ({ ...p, live: true }));
        if (scenario === 'single') json.platforms = json.platforms.filter(p => p.platform === 'kick').map(p => ({ ...p, live: true }));
      }
      if (path.endsWith('/platforms')) {
        for (const p of json) {
          p.home = p.enabled = p.platform === platform;
          if (!p.enabled) delete p.account;
        }
      }
      if (path.endsWith('/twitch')) {
        checks++;
        if (fault === 'network') return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        if (fault === 'subscription') json.features[0].on = false;
      }
      if (path.endsWith('/twitch/subscribe')) {
        repairs++;
        assert.equal(route.request().method(), 'POST');
        json = answer(path.replace('/subscribe', ''));
      }
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });
  const visit = async path => {
    await page.goto(origin + path);
    await page.locator('h1').waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(errors, []);
    return page.locator('main').innerText();
  };
  for (platform of ['kick', 'youtube', 'twitch']) {
    checks = 0;
    assert.doesNotMatch(await visit('/app/settings'), /Twitch events|event subscriptions/i);
    assert.equal(checks, 0);
    const connections = await visit('/app/platforms');
    assert.doesNotMatch(connections, /restore event|disconnected|check Twitch event/i);
    assert.equal(checks, platform === 'twitch' ? 1 : 0);
    const announcements = await visit('/app/announcements');
    assert.equal(announcements.includes('Follow'), platform !== 'youtube');
    assert.equal(announcements.includes('Bits'), platform === 'twitch');
    assert.match(announcements, /sub|membership/i);
    // The signed-in account has a Twitch identity even for a different channel.
    const commands = await visit('/app/commands');
    assert.equal(commands.includes('Allow on Twitch'), platform === 'twitch');
    for (const path of ['commands?tab=chatbot', 'points?tab=earning', 'moderation']) {
      const body = await visit('/app/' + path);
      if (platform !== 'twitch') assert.doesNotMatch(body, /Allow on Twitch|Twitch replies|Twitch filters|your Twitch chat/);
    }
    console.log(platform, 'passed');
  }
  platform = 'twitch';
  fault = 'network';
  await visit('/app/platforms');
  fault = 'subscription';
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  const restore = page.getByRole('button', { name: 'Restore event subscriptions' });
  await restore.waitFor();
  assert.equal(repairs, 0);
  await restore.click();
  await restore.waitFor({ state: 'hidden' });
  assert.equal(repairs, 1);
  assert.doesNotMatch(await visit('/app'), /Alerts are waiting|source disconnected/i);
  queued = 1;
  assert.match(await visit('/app'), /Alerts are waiting/);
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Find a page, tool or setting').fill('Timers');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/commands?tab=timers');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('dialog').getByText('Analytics', { exact: true }).click();
  await page.waitForURL('**/analytics');
  assert.equal(await page.getByRole('dialog').count(), 0);
  await visit('/');
  await page.getByRole('button', { name: 'Moomu Control', exact: true }).click();
  await page.getByRole('button', { name: 'Enlarge Moomu Control screenshot' }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await visit('/app/settings?section=cover');
  await page.getByText('No image', { exact: true }).click();
  await page.getByRole('button', { name: 'Save cover' }).click();
  await page.getByText('Channel cover saved', { exact: true }).waitFor();
  assert.equal(cover, 'plain');
  await visit('/maplestream');
  assert.equal(await page.locator('.channel-landscape').count(), 0);
  cover = 'confetti.webp';
  await page.route('**/media/demo/confetti.webp', route => route.fulfill({ path: 'site/public/assets/dusk.webp' }));
  await visit('/maplestream');
  assert.equal(await page.locator('.channel-landscape').getAttribute('src'), '/media/demo/confetti.webp');
  cover = 'auto';
  console.log('Cover settings and live channel override passed');
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (scenario of ['offline', 'multi', 'single']) {
      await visit('/maplestream');
      const body = await page.locator('.channel-page').innerText();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, scenario + ' ' + width);
      if (scenario === 'offline') {
        assert.doesNotMatch(body, /Live now|Now playing|Send a tip|Channel rewards/);
        assert.equal(await page.locator('.channel-landscape').getAttribute('src'), '/assets/dusk.webp');
      } else if (scenario === 'multi') {
        assert.match(body, /Now playing/);
        const watch = page.locator('.watch-picker summary');
        await watch.click();
        assert.deepEqual(await page.locator('.watch-picker a').evaluateAll(as => as.map(a => a.hostname)), ['kick.com','twitch.tv','youtube.com']);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.watch-picker[open]').count(), 0);
      } else {
        assert.match(body, /Watch on Kick/);
        assert.doesNotMatch(body, /Watch on Twitch/);
      }
    }
  }
  console.log('Channel cover, multiple live destinations, offline and narrow screens passed');
  assert.deepEqual(errors, []);
  console.log('Recovery, alert queue, quick search, mobile navigation and desktop showcase passed');
} finally {
  await browser.close();
}
