// Run from the project root after npm run build:site. All requests stay in this fixture.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';
import { eventField, eventInstant, upcoming, weeklyPattern } from '../src/app/schedule/times.ts';

const zone = 'America/Los_Angeles';
const now = Date.parse('2026-12-20T18:00:00Z');
const slots = [
  { day: 0, start: 960, end: null, around: true },
  { day: 6, start: 1380, end: 60 },
];
let schedule = { timeZone: zone, published: true, revision: 1, slots };

// Preserve overnight streams, spring-forward duration and the earlier repeated hour.
assert.equal(eventInstant('2027-03-14T02:30', zone), null);
assert.equal(eventInstant('2027-11-07T01:30', zone), Date.parse('2027-11-07T08:30Z'));
assert.equal(eventField(eventInstant('2027-07-05T20:30', zone), 'UTC'), '2027-07-06T03:30');
const [shift] = upcoming({ timeZone: zone, slots: [{ day: 6, start: 150, end: 210 }] }, Date.parse('2027-03-14T09:00Z'));
assert.equal(eventField(shift.start, zone), '2027-03-14T03:30');
assert.equal(shift.end - shift.start, 3_600_000);
const monday = weeklyPattern(schedule, now, 'America/New_York');
assert.equal(monday.length, 1);
assert.deepEqual(monday[0].map(t => t.startOnly), [false, true]);

const origin = 'https://moomu.test';
const dist = process.argv[2] ?? 'site/dist';
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const page = await browser.newPage({
    reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US', timezoneId: 'America/New_York',
  });
  await page.clock.setFixedTime(now);
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/v1/channels/demo/schedule') {
      if (req.method() === 'POST') {
        const change = req.postDataJSON();
        assert.equal(change.revision, schedule.revision);
        schedule = { ...change, revision: change.revision + 1 };
      }
      return route.fulfill({ json: schedule });
    }
    if (req.method() !== 'GET') return route.abort();
    if (path.startsWith('/v1/')) {
      const json = answer(path.replace('/public/@maplestream/', '/public/maplestream/') + url.search);
      if (path.endsWith('/profile')) json.schedule = schedule.published ? schedule : null;
      return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json });
    }
    for (const dir of [dist, 'workers/edge/static']) {
      if (existsSync(dir + path) && statSync(dir + path).isFile()) return route.fulfill({ path: dir + path });
    }
    return route.fulfill({ path: dist + '/index.html' });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const save = () => Promise.all([
    page.waitForResponse(r => r.url().endsWith('/schedule') && r.request().method() === 'POST'),
    button('Save changes').click(),
  ]);
  await page.goto(origin + '/app/schedule');
  await button('Add event').click();
  await page.getByLabel('Event title').fill('Community night');
  const when = page.getByLabel('Date and time', { exact: true });
  await when.fill('2027-03-14T02:30');
  await page.getByText(/time does not exist/).waitFor();
  await when.fill('2027-07-05T20:30');
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(await page.locator('.stream-events').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await save();
  assert.equal(schedule.revision, 2);
  assert.deepEqual(schedule.events, [{ title: 'Community night', startsAt: Date.parse('2027-07-06T03:30Z') }]);
  assert.deepEqual(schedule.slots, slots);
  await button('Remove event Community night').click();
  await button('Discard').click();
  assert.equal(await when.inputValue(), '2027-07-05T20:30');

  await page.goto(origin + '/maplestream/schedule');
  const panel = page.locator('.channel-panel');
  await panel.getByText('Weekly schedule').waitFor();
  const weekly = panel.locator('ol').last();
  assert.match(await weekly.innerText(), /Monday[\s\S]*2:00\s*AM[\s\S]*Around 7:00\s*PM/);
  assert.doesNotMatch(await weekly.innerText(), /Dec|Sunday|2026/);
  assert.equal(await panel.locator('[download], [aria-label*="calendar" i]').count(), 0);
  assert.match(await panel.locator('time').innerText(), /Jul 5, 2027.*11:30\s*PM/);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button('Show channel time').click();
  assert.match(await weekly.innerText(), /Monday[\s\S]*Sunday[\s\S]*11:00\s*PM.*Monday 1:00\s*AM/);
  assert.match(await panel.locator('time').innerText(), /8:30\s*PM/);

  schedule.slots = [];
  await page.goto(origin + '/maplestream');
  await page.getByRole('link', { name: 'Stream schedule' }).click();
  await panel.getByText('Community night').waitFor();
  assert.doesNotMatch(await panel.innerText(), /Weekly schedule/);

  schedule.slots = slots;
  await page.goto(origin + '/app/schedule');
  await page.getByLabel('Event title').fill('Finale');
  await save();
  assert.equal(schedule.events[0].title, 'Finale');

  // A skipped hour can become valid in another zone. Existing instants stay fixed.
  await button('Add event').click();
  const second = page.getByRole('group', { name: 'Event 2', exact: true });
  await second.getByLabel('Event title').fill('Early show');
  await second.getByLabel('Date and time', { exact: true }).fill('2027-03-14T02:30');
  const skipped = page.getByText(/time does not exist/);
  await skipped.waitFor();
  await page.getByRole('combobox', { name: 'Stream time zone' }).click();
  await page.getByRole('option', { name: 'UTC', exact: true }).click();
  await skipped.waitFor({ state: 'hidden' });
  assert.equal(await when.first().inputValue(), '2027-07-06T03:30');
  await save();
  assert.equal(schedule.timeZone, 'UTC');
  assert.deepEqual(schedule.events, [
    { title: 'Finale', startsAt: Date.parse('2027-07-06T03:30Z') },
    { title: 'Early show', startsAt: Date.parse('2027-03-14T02:30Z') },
  ]);
  await button('Remove event Early show').click();
  await button('Remove event Finale').click();
  await save();
  assert.deepEqual(schedule.events, []);
  assert.deepEqual(schedule.slots, slots);
  await page.goto(origin + '/maplestream/schedule');
  await panel.getByText('Weekly schedule').waitFor();
  assert.equal(await panel.locator('time[datetime]').count(), 0);
  assert.doesNotMatch(await panel.innerText(), /Upcoming events|Finale/);
  assert.deepEqual(errors, []);
  console.log('Schedule passed');
} finally {
  await browser.close();
}
