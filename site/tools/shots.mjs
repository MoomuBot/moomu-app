// Screenshots of the new site for review, with the server stubbed out.
// Run after `vite preview site --port 4173`: node site/tools/shots.mjs <outdir>
import { mkdirSync, readFileSync } from 'node:fs';

// Only the pages under review this round, desktop light and phone dark.
const keep = (name, size, scheme) => /^(pub-|privacy|terms|device)/.test(name) && (size === 'desktop') === (scheme === 'light');
const frameHtml = readFileSync(new URL('../../workers/edge/overlay/frame.html', import.meta.url), 'utf8');
import { chromium } from 'playwright';
import { answer } from './fixtures.mjs';

const out = process.argv[2] ?? 'shots';
mkdirSync(out, { recursive: true });
const base = 'http://127.0.0.1:4173';

const pages = [
  ['landing', '/'],
  ['signin', '/signin'],
  ['signin-error', '/signin?signin=denied&from=kick'],
  ['signin-2fa', '/signin?step=2fa'],
  ['notfound', '/nothing-here/at-all'],
  ['app-overview', '/app'],
  ['app-analytics', '/app/analytics'],
  ['app-activity', '/app/activity'],
  ['app-rewards', '/app/activity?tab=rewards'],
  ['app-alerts', '/app/alerts'],
  ['app-overlays', '/app/overlays?id=chat'],
  ['app-alert-editor', '/app/alerts/spotlight'],
  ['app-overlay-editor', '/app/overlays/o2card'],
  ['app-media', '/app/media'],
  ['app-media-clips', '/app/media?tab=clips'],
  ['app-media-rules', '/app/media?tab=rules'],
  ['app-songs', '/app/songs'],
  ['app-songs-rules', '/app/songs?tab=rules'],
  ['app-commands', '/app/commands'],
  ['app-commands-new', '/app/commands?new=1'],
  ['app-commands-timers', '/app/commands?tab=timers'],
  ['app-commands-counters', '/app/commands?tab=counters'],
  ['app-commands-quotes', '/app/commands?tab=quotes'],
  ['app-commands-chatbot', '/app/commands?tab=chatbot'],
  ['app-announcements', '/app/announcements'],
  ['app-moderation', '/app/moderation'],
  ['app-moderation-lists', '/app/moderation?tab=lists'],
  ['app-moderation-timeouts', '/app/moderation?tab=timeouts'],
  ['app-moderation-log', '/app/moderation?tab=log'],
  ['app-points', '/app/points'],
  ['app-points-earning', '/app/points?tab=earning'],
  ['app-points-viewers', '/app/points?tab=viewers'],
  ['app-points-games', '/app/points?tab=games'],
  ['app-redeems', '/app/redeems'],
  ['app-redeems-overlay', '/app/redeems?tab=overlay'],
  ['app-redeems-speech', '/app/redeems?tab=speech'],
  ['app-redeems-platforms', '/app/redeems?tab=platforms'],
  ['app-giveaways', '/app/giveaways'],
  ['app-giveaways-past', '/app/giveaways?tab=past'],
  ['app-tips', '/app/tips'],
  ['app-tips-page', '/app/tips?tab=page'],
  ['app-tips-protection', '/app/tips?tab=protection'],
  ['app-tips-voice', '/app/tips?tab=voice'],
  ['app-tips-payouts', '/app/tips?tab=payouts'],
  ['pub-channel', '/maplestream'],
  ['pub-leaderboard', '/maplestream/leaderboard'],
  ['pub-commands', '/maplestream/commands'],
  ['pub-songs', '/maplestream/songs'],
  ['pub-games', '/maplestream/games'],
  ['pub-store', '/s/maplestream'],
  ['pub-stats-top', '/c'],
  ['pub-stats', '/c/maplestream'],
  ['pub-tip', '/tip/maplestream'],
  ['pub-missing', '/nobody'],
  ['privacy', '/privacy'],
  ['terms', '/terms'],
  ['device', '/device'],
  ['app-platforms', '/app/platforms'],
  ['app-discord', '/app/discord'],
  ['app-discord-recap', '/app/discord?tab=recap'],
  ['app-settings', '/app/settings'],
  ['app-settings-security', '/app/settings?section=security'],
  ['app-settings-apps', '/app/settings?section=apps'],
  ['app-settings-appearance', '/app/settings?section=appearance'],
  ['app-settings-cover', '/app/settings?section=cover'],
  ['app-settings-team', '/app/settings?section=team'],
  ['app-settings-import', '/app/settings?section=import'],
];
const signedIn = (name) => name.startsWith('app-');
const sizes = [
  ['desktop', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
];

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const scheme of ['light', 'dark']) {
  for (const [size, viewport] of sizes) {
    const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: size === 'phone' ? 2 : 1 });
    await ctx.route('**/v1/**', (route) => {
      const url = route.request().url();
      if (ctx.signedIn || /\/v1\/(public|chatstats)(\/|$)/.test(new URL(url).pathname)) {
        const a = answer(new URL(url).pathname + new URL(url).search);
        return a === undefined ? route.fulfill({ status: 404, json: { error: 'Not in the screenshot fixtures.' } }) : route.fulfill({ json: a });
      }
      if (url.endsWith('/v1/login/passkey/options')) return route.fulfill({ json: { challenge: 'AAAAAAAAAAAAAAAAAAAAAA', rpId: '127.0.0.1', allowCredentials: [] } });
      if (url.endsWith('/v1/login/options')) return route.fulfill({ json: { email: true, platforms: ['twitch', 'kick', 'youtube'] } });
      return route.fulfill({ status: 401, json: { error: 'Sign in first.' } });
    });
    // The real overlay runtime, so previews run the real designs.
    await ctx.route('**/overlay-frame', (route) => route.fulfill({ contentType: 'text/html', body: frameHtml }));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && !m.text().includes('WebSocket') && errors.push(m.text()));
    for (const [name, path] of pages) {
      // Pages not under review were checked in earlier rounds; SHOTS_ALL=1 checks them all again.
      if (!keep(name, size, scheme) && !process.env.SHOTS_ALL) continue;
      ctx.signedIn = signedIn(name);
      // A page that keeps a request open never goes idle; carry on after 15 seconds.
      await page.goto(base + path, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => undefined);
      await page.waitForTimeout(2500);
      // Scroll down the page once so anything that animates in when seen has drawn.
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) {
          scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 150));
        }
        scrollTo(0, 0);
      });
      await page.waitForTimeout(1200);
      const wide = await page.evaluate(() =>
        document.documentElement.scrollWidth > innerWidth
          ? [...document.querySelectorAll('body *')]
              .filter((el) => {
                if (el.getBoundingClientRect().right <= innerWidth + 1) return false;
                for (let p = el.parentElement; p; p = p.parentElement) {
                  const o = getComputedStyle(p).overflowX;
                  if (o !== 'visible') return false;
                }
                return true;
              })
              .slice(0, 6)
              .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} right=${Math.round(el.getBoundingClientRect().right)}`)
          : [],
      );
      if (wide.length) errors.push(`${name}: wider than the screen:\n    ${wide.join('\n    ')}`);
      const file = `${out}/${name}-${size}-${scheme}.jpg`;
      if (keep(name, size, scheme)) {
        await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 72 });
        // Printed so the images can be read from the job log.
        console.log(`SHOT ${file} ${readFileSync(file).toString('base64')}`);
      }
    }
    if (errors.length) console.log(`${size} ${scheme}:\n  ${errors.join('\n  ')}`);
    await ctx.close();
  }
}
await browser.close();
