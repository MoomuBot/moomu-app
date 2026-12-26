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
  const designs = [], streamTests = [];
  let delaySave = false;
  const discordRequests = [];
  let scenario, platform, queued = 0, fault, checks = 0, repairs = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, ws => ws.onMessage(msg => {
    if (JSON.parse(msg).type === 'hello') ws.send(JSON.stringify({
      type: 'ready', state: { overlaysConnected: 0, paused: false, muted: false, playing: null, queued }
    }));
  }));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/overlay-frame') return route.fulfill({ path: 'workers/edge/overlay/frame.html' });
    if (path.startsWith('/v1/')) {
      let json = structuredClone(answer(path.replace('/public/@maplestream/', '/public/maplestream/') + url.search));
      if (path === '/v1/me') {
        json.channels[0].profile = { handle: 'maplestream', name: 'Maple', about: '', revision: 1, renameAt: 0 };
      }
      if (path.endsWith('/discord') || path.includes('/discord/')) {
        const base = path.slice(0, path.indexOf('/discord') + 8);
        json = structuredClone(answer(base));
        Object.assign(json, {
          bot: true, botServer: true, botReady: true, error: 'Live card rejected.',
          recapHook: null, recapError: null, videoError: 'Upload post rate-limited.',
          videoHook: { bot: true, name: '#uploads', channelUrl: 'https://discord.com/channels/1/3' },
        });
        const action = path.slice(base.length);
        if (action === '/settings') json.settings = route.request().postDataJSON();
        else if (action) {
          discordRequests.push(action);
          if (action.endsWith('/destination')) {
            assert.deepEqual(route.request().postDataJSON(), { check: true });
            return route.fulfill({ json: { missing: action === '/destination' ? ['Embed Links'] : [] } });
          }
          assert.equal(action, '/videos/test');
          json.settings.videos = true;
          json.videoError = null;
          json.latestVideo = { id: 'example1234', title: 'Baking with Maple', published: Date.now() };
          json.videoCheckedAt = Date.now();
        }
      }
      if (path.endsWith('/overlays')) {
        if (route.request().method() === 'POST') {
          designs.push(route.request().postDataJSON());
          if (delaySave) await new Promise(resolve => setTimeout(resolve, 350));
        }
        json = designs.at(-1) ?? json;
      }
      if (path.endsWith('/test-event')) {
        streamTests.push(route.request().postDataJSON());
        json = { alert: true };
      }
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
      if (path.endsWith('/bot')) json.activeChats = [platform];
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
  // Exercise the real StreamElements bridge before subscribing to dashboard updates.
  await page.goto(origin + '/overlay-frame');
  await page.evaluate(() => {
    const events = [
      { kind: 'redemption', platform: 'kick' },
      { kind: 'redemption', platform: 'twitch' },
      { kind: 'subscriber', platform: 'youtube' },
      { kind: 'chat', platform: 'kick' },
      { kind: 'chat', platform: 'youtube' },
      { kind: 'chat' },
      { kind: 'follow' },
    ];
    window.captured = [];
    window.addEventListener('onEventReceived', ({detail: {listener, event}}) => {
      window.captured.push([listener, event.provider ?? event.service, event.type]);
    });
    window.postMessage({ moomu: true, type: 'load', preview: true, html: '', css: '', fields: '{}', values: {} }, '*');
    for (const event of events) window.postMessage({ moomu: true, type: 'event', event }, '*');
  });
  await page.waitForFunction(() => window.captured.length === 7);
  const received = await page.evaluate(() => window.captured);
  assert.deepEqual(received.map(([listener, provider]) => [listener, provider]), [
    ['event', 'kick'], ['event', 'twitch'], ['sponsor-latest', 'youtube'],
    ['message', 'kick'], ['message', 'youtube'], ['message', 'moomu'], ['follower-latest', 'moomu'],
  ]);
  assert.deepEqual(received.slice(0, 2).map(e => e[2]), ['channelPointsRedemption', 'channelPointsRedemption']);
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
    const marks = await page.locator('nav[aria-label="Moments"] svg title').allTextContents();
    assert.deepEqual([...new Set(marks.map(name => name.toLowerCase()))], [platform]);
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
  assert.match(await visit('/maplestream/leaderboard'), /linked accounts share one balance/i);
  const nav = page.locator('.channel-sections');
  const firstNav = await nav.elementHandle();
  const openSection = async name => {
    // Editing the stake can scroll the field into view. Measure from the
    // position at which a visitor can actually click the next link.
    const link = nav.getByRole('link',{name,exact:true});
    await link.scrollIntoViewIfNeeded();
    const top = (await nav.boundingBox()).y;
    await link.click();
    assert.equal(await link.getAttribute('aria-current'),'page');
    assert.ok(await firstNav.evaluate(el => el.isConnected), 'channel navigation remounted');
    const after = (await nav.boundingBox()).y;
    assert.ok(Math.abs(after-top)<1, name+' moved the navigation from '+top+' to '+after);
  };
  await openSection('Games');
  for (const mode of ['Plane','Tower','Balloon']) {
    await page.locator('.flight-styles').getByText(mode,{exact:true}).click();
    await page.locator('.flight-area[data-mode="'+mode+'"]').waitFor();
  }
  await page.locator('[data-name="plinko"]').click();
  await page.locator('#ball-count').click();
  await page.getByRole('option', { name: '10', exact: true }).click();
  await page.locator('#repeat-count').click();
  await page.getByRole('option', { name: '3 drops', exact: true }).click();
  await page.locator('#stake').fill('20');
  assert.match(await page.locator('.game-projection').innerText(),/200 moos per drop · 600 total/);
  await page.locator('#stake').fill('501');
  assert.ok(await page.locator('.game-primary').isDisabled());
  await openSection('Rewards');
  await openSection('Chat stats');
  await openSection('Leaderboard');
  await page.getByRole('link', { name: 'Link my accounts' }).click();
  await page.waitForURL('**/viewer?channel=maplestream*');
  await page.getByRole('heading',{name:'Your points'}).waitFor();
  await page.getByRole('link',{name:'Back to the leaderboard'}).waitFor();
  await visit('/app/platforms?from=points&channel=demo2');
  await page.waitForURL('**/viewer');
  await page.getByRole('heading',{name:'Your points'}).waitFor();
  assert.doesNotMatch(await visit('/app/points?tab=earning'), /separate balances/i);
  assert.match(await visit('/app/points?tab=viewers'), /Filtering by platform/);
  console.log('Shared per-channel points and viewer connection links passed');
  await visit('/app');
  const streamGroup = page.getByRole('button', { name: 'Stream', exact: true });
  await streamGroup.click();
  await visit('/app');
  assert.equal(await streamGroup.getAttribute('aria-expanded'), 'false');
  await streamGroup.click();
  await page.getByRole('link', { name: /^Review \d+/ }).click();
  await page.waitForURL('**/activity?tab=rewards');
  await visit('/app/commands');
  await page.getByLabel('Which commands').click();
  await page.getByText('Disabled', { exact: true }).click();
  assert.ok(await page.locator('.command-row').count());
  assert.equal(await page.locator('.command-row [aria-checked=true]').count(), 0);
  await visit('/app/moderation');
  await page.getByRole('radiogroup', { name: 'Filter preset' }).waitFor();
  await page.getByRole('tab', { name: 'Log' }).click();
  assert.equal(await page.getByRole('radiogroup', { name: 'Filter preset' }).count(), 0);
  await visit('/app/analytics');
  await page.getByRole('button', { name: /New followers/ }).click();
  await page.getByRole('heading', { name: 'New followers per day' }).waitFor();
  await visit('/app/alerts');
  const chooseEvent = async name => {
    await page.getByLabel('Preview event').click();
    await page.getByText(name, { exact: true }).last().click();
  };
  const providerPicker = page.getByRole('group', { name: 'Preview platform' });
  assert.equal(await providerPicker.getByRole('button').count(), 2); // Follow
  await chooseEvent('Bits, Kicks and Jewels');
  const design = page.frameLocator('.design-preview iframe');
  for (const [name, unit] of [['YouTube', /jewels/i], ['Kick', /kicks/i], ['Twitch', /bits/i]]) {
    await providerPicker.getByRole('button', { name: 'Preview ' + name }).click();
    await design.getByText(unit).first().waitFor();
  }
  await chooseEvent('Raids');
  assert.equal(await providerPicker.count(), 0);
  assert.equal(streamTests.length, 0);
  await page.getByRole('button', { name: 'Start cycle' }).click();
  await page.getByRole('button', { name: 'Stop cycle' }).click();
  await page.getByText('Setup instructions').click();
  await page.getByText(/Add an audio track for the source/).waitFor();
  await page.getByText(/Control audio via OBS/).waitFor();
  await page.getByRole('button', { name: 'Reset private links' }).click();
  await page.getByRole('button', { name: 'Replace all links' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.getByRole('button', { name: 'Replace all links' }).count(), 0);
  console.log('Navigation, rewards, command filtering, moderation, analytics and local alert controls passed');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const preview = page.frameLocator('.studio iframe');
  await click('New alert');
  const gallery = page.getByRole('dialog');
  await gallery.frameLocator('iframe').getByText('Saffron').waitFor();
  await gallery.getByRole('button', { name: /Paper/ }).click();
  await gallery.frameLocator('iframe').getByText(/Pebble/i).first().waitFor();
  await page.keyboard.press('Escape');
  assert.equal(designs.length, 0);
  await click('New alert');
  delaySave = true;
  await click('Create alert');
  await preview.getByText('Pebble').waitFor();
  const title = page.getByRole('textbox', { name: 'Name', exact: true });
  await title.fill('Indigo');
  await page.waitForTimeout(500);
  assert.equal(await title.inputValue(), 'Indigo');
  delaySave = false;
  await page.getByRole('status').filter({ hasText: 'Changes saved automatically' }).waitFor();
  assert.equal(designs.at(-1).at(-1).name, 'Indigo');
  assert.equal(designs.at(-1).find(o => o.active).id, 'spotlight');
  await page.getByRole('tab', { name: 'Events' }).click();
  await page.getByRole('button', { name: /^Raids/ }).click();
  await preview.getByText('Comet').waitFor();
  assert.equal(await page.getByText(/Test on stream/).count(), 0);
  await click('Use for alerts');
  await click('Test on stream…');
  await click('Cancel');
  assert.equal(streamTests.length, 0);
  await click('Test on stream…');
  await click('Send to stream');
  await page.getByText('Test sent', { exact: true }).waitFor();
  assert.deepEqual(streamTests.map(t => t.kind), ['raid']);
  await visit('/app/overlays');
  await click('New overlay');
  await gallery.frameLocator('iframe').getByText('Marlo').waitFor();
  await click('Create overlay');
  await preview.getByText('Pebble').first().waitFor();
  assert.equal(await preview.locator('article').count(), 4);
  await page.getByRole('status').filter({ hasText: 'Changes saved automatically' }).waitFor();
  await visit('/app/overlays');
  await click('New overlay');
  await gallery.getByRole('button', { name: /Live chat/ }).click();
  await click('Create overlay');
  await page.getByRole('status').filter({ hasText: 'Changes saved automatically' }).waitFor();
  const chat = designs.at(-1).at(-1);
  await page.getByRole('tab', { name: 'Setup' }).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async value => { window.copied = value; } }
  }));
  await click('Copy browser source');
  assert.equal(new URL(await page.evaluate(() => window.copied)).searchParams.get('overlay'), chat.id);
  console.log('Design previews, autosave, stream test confirmation and separate chat sources passed');
  await visit('/app/discord');
  const card = page.getByLabel('Preview of the Discord post');
  assert.match(await card.innerText(), /Maple on Kick/);
  assert.match(await card.innerText(), /Cozy mornings/);
  assert.doesNotMatch(await card.innerText(), /Twitch|YouTube/);
  await page.getByText(/Live card rejected/).waitFor();
  await page.getByRole('button', { name: 'Check access' }).click();
  await page.getByText(/Missing permissions.*Embed Links.*No message was sent/).waitFor();
  await page.getByRole('tab', {name:'Recap'}).click();
  await page.getByText(/Recaps are on hold/).waitFor();
  assert.equal(await page.getByText(/Live card rejected|Upload post rate-limited/).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Check access' }).count(), 0);
  await page.getByRole('tab', {name:'YouTube videos'}).click();
  await page.getByText(/Upload post rate-limited/).waitFor();
  assert.equal(await page.getByText(/Live card rejected/).count(), 0);
  await page.getByRole('button', { name: 'Check access' }).click();
  await page.getByText(/Moomu has View Channel.*No message was sent/).waitFor();
  assert.deepEqual(discordRequests, ['/destination', '/videos/destination']);
  assert.equal(await page.getByRole('button',{name:'Send live test'}).count(),0);
  await page.getByRole('switch',{name:'Post each new YouTube video'}).click();
  const testVideo = page.getByRole('button',{name:'Send a test video post'});
  assert.equal(await testVideo.isDisabled(),true);
  await testVideo.click();
  await page.getByRole('region',{name:'Notifications'}).getByText('Test post sent',{exact:true}).waitFor();
  assert.deepEqual(discordRequests, ['/destination', '/videos/destination', '/videos/test']);
  assert.equal(await page.getByText(/Upload post rate-limited/).count(), 0);
  assert.equal(await card.getByRole('link', {name:'Baking with Maple'}).getAttribute('href'), 'https://www.youtube.com/watch?v=example1234');
  await visit('/app/discord?discord=connected&tab=video');
  assert.equal(new URL(page.url()).search,'?tab=video');
  console.log('Discord platform preview, video tests and callback passed');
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
  await page.getByRole('heading', { name: 'Analytics', exact: true }).waitFor();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await visit('/');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const glass = page.locator('.glass-mark');
  const art = glass.locator('img');
  const rendered = glass.locator('canvas[data-ready]');
  await art.evaluate(img => img.decode());
  await art.waitFor();
  const banner = await page.locator('.glass-banner').boundingBox();
  const headline = await page.locator('.intro h1').boundingBox();
  const actions = await page.locator('.hero-actions').boundingBox();
  assert.equal(banner.width, headline.width);
  assert.ok(banner.y >= headline.y + headline.height && banner.y + banner.height <= actions.y);
  assert.equal(await rendered.count(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    await rendered.waitFor();
    await page.mouse.move(190, 200);
    const frames = await Promise.all([0, 500].map(async delay => {
      await page.waitForTimeout(delay);
      return glass.screenshot();
    }));
    assert.ok(!frames[0].equals(frames[1]), 'Glass should move');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await art.waitFor();
  assert.equal(await rendered.count(), 0);
  await page.getByRole('button', { name: 'Search Moomu' }).click();
  await page.getByRole('dialog').getByRole('combobox').fill('download');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/#desktop');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search Moomu…').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('Meld Studio', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('link', { name: 'Product', exact: true }).click();
  await page.waitForURL('**/#tools');
  const tour = page.getByRole('group', { name: 'Choose dashboard screenshot' });
  for (const name of ['Home', 'Chat bot', 'Alerts', 'Analytics']) {
    await tour.getByRole('button', { name, exact: true }).click();
    await page.getByRole('button', { name: 'Enlarge Moomu ' + name + ' screenshot' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('img').evaluate(img => img.decode());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }
  await page.getByLabel('Moving from').click();
  await page.getByRole('option', { name: 'Nightbot', exact: true }).click();
  await page.getByRole('link', { name: 'Review import options' }).click();
  await page.getByLabel('Import from').filter({ hasText: 'Nightbot' }).waitFor();
  console.log('Landing page mobile navigation, tour and import handoff passed');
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
  await visit('/app');
  assert.equal(await page.locator('.desk-cover img').count(), 0);
  await visit('/maplestream');
  assert.equal(await page.locator('.channel-landscape').count(), 0);
  cover = 'confetti.webp';
  await page.route('**/media/demo/confetti.webp', route => route.fulfill({ path: 'site/public/assets/dusk.webp' }));
  await visit('/maplestream');
  assert.equal(await page.locator('.channel-landscape').getAttribute('src'), '/media/demo/confetti.webp');
  await visit('/app');
  assert.equal(await page.locator('.desk-cover img').getAttribute('src'), '/media/demo/confetti.webp');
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
