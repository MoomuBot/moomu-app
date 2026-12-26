// Run after npm run build:site with playwright-core and Chromium installed.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin = 'https://moomu.test';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [], writes = [], imports = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/v1/channels/demo/import/other' && req.method() === 'POST') {
      imports.push(req.postDataJSON());
      if (imports.at(-1).points?.length) return route.fulfill({ json: { points: 1, watchtime: 1, prepared: [], skipped: [] } });
      return route.fulfill({ json: { commands: 1, skipped: [], prepared: [
        { name: 'tea', reply: 'Jasmine', level: 'everyone', aliases: [], enabled: true, cooldown: 0, userCooldown: 0 },
      ] } });
    }
    if (req.method() !== 'GET') {
      writes.push(path);
      return route.abort();
    }
    if (path.endsWith('/checks')) return route.fulfill({ json: {
      connections: [], bot: { enabled: true }, alerts: { enabled: 1, connected: 0 },
    } });
    if (path.startsWith('/v1/')) {
      const json = answer(path + url.search);
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of ['site/dist', 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: 'site/dist/index.html' });
  });

  const guide = page.locator('.setup-guide');
  const step = name => guide.getByRole('navigation').getByRole('link', { name });
  const select = name => guide.getByRole('checkbox', { name });
  const review = name => guide.getByRole('link', { name: 'Review import from ' + name });
  await page.goto(origin + '/app/setup');
  await guide.getByRole('link', { name: /Next.*Tools/ }).click();
  assert.equal(await guide.locator('.setup-imports').count(), 0);
  for (const name of ['StreamElements', 'Streamlabs', 'Nightbot', 'Fossabot', 'Another bot or file']) {
    await select(name).click();
  }
  assert.match(await guide.innerText(), /Enabled commands and timers can run immediately/);
  await page.reload();
  await review('StreamElements').waitFor();
  assert.equal(await guide.getByRole('checkbox', { checked: true }).count(), 5);
  for (const [name, id, expected] of [
    ['StreamElements', 'streamelements', 'Your StreamElements token'],
    ['Streamlabs', 'streamlabs', 'Your exported files'],
    ['Nightbot', 'nightbot', 'Your channel on Nightbot'],
    ['Fossabot', 'fossabot', 'Your channel on Fossabot'],
    ['CSV or JSON file', 'other', 'Your exported files'],
  ]) {
    await review(name).click();
    await page.getByText(expected, { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('from'), id);
    if (id === 'streamelements') {
      await page.getByText(/Spent points stay spent/).waitFor();
      await page.getByText(/keeps the messages Moomu has already counted/).waitFor();
    }
    await page.getByRole('link', { name: 'Back to setup' }).click();
    await review(name).waitFor();
  }
  assert.deepEqual(imports, [], 'opening the guide and importers never starts an import');
  await review('Nightbot').click();
  await page.getByRole('button', { name: 'Review commands' }).click();
  await page.getByText('!tea', { exact: true }).waitFor();
  assert.deepEqual(imports.map(i => i.source), ['preview']);
  assert.equal(imports[0].preview, 'nightbot');
  await page.getByRole('button', { name: 'Import 1 command' }).click();
  await page.getByRole('link', { name: 'Preview a reply in private' }).click();
  await guide.getByText(/Enter a command you brought over/).waitFor();
  assert.deepEqual(imports.map(i => i.source), ['preview', 'apply']);
  assert.equal(imports[1].commands[0].name, 'tea');
  await step('Tools').click();
  await review('Nightbot').waitFor();
  for (const [source, label] of [['Streamlabs', 'Streamlabs'], ['CSV or JSON file', 'file']]) {
    await review(source).click();
    await page.locator('.import-tool input[type=file]').setInputFiles({
      name: 'points.csv', mimeType: 'text/csv', buffer: Buffer.from('login,points,minutes\nmira,75,25'),
    });
    await page.locator('#import-platform').click();
    await page.getByRole('option', { name: /Twitch/ }).click();
    await page.getByRole('button', { name: 'Review import' }).click();
    const preview = page.getByRole('group', { name: 'Review import' });
    await preview.getByText(/Spent points stay spent/).waitFor();
    assert.match(await preview.innerText(), /adds these points to each viewer’s current balance/);
    assert.match(await preview.innerText(), /increase over that viewer’s highest previous import/);
    assert.match(await preview.innerText(), /longer watch time/);
    assert.equal(imports.at(-1).source, 'preview');
    await preview.getByRole('button', { name: 'Confirm import' }).click();
    await page.getByRole('heading', { name: 'Import complete' }).waitFor();
    const sent = imports.at(-1);
    assert.equal(sent.source, 'apply');
    assert.equal(sent.label, label);
    assert.equal(sent.viewerPlatform, 'twitch');
    assert.equal(sent.points[0].n, 75);
    await page.getByRole('link', { name: 'Back to setup' }).click();
  }
  await page.setViewportSize({ width: 320, height: 750 });
  assert.ok(await guide.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await step('Alerts').click();
  await guide.getByText(/StreamElements alert widget/).waitFor();
  await guide.getByText(/Recreate Streamlabs alerts/).waitFor();
  await step('Tools').click();
  await guide.getByRole('button', { name: 'Start fresh' }).click();
  await guide.getByText(/Preview a viewer/).waitFor();
  await step('Tools').click();
  await select('Streamlabs').waitFor();
  assert.equal(await guide.getByRole('checkbox', { checked: true }).count(), 0);
  await page.goto(origin + '/app/setup?step=tools&channel=demo2');
  await guide.getByText('Where do you stream?').waitFor();
  assert.equal(await step('Tools').count(), 0, 'moderators cannot import');
  assert.deepEqual(writes, [], 'no other writes');
  assert.deepEqual(errors, []);
  console.log('Setup guide passed');
} finally {
  await browser.close();
}
