// Screenshots of the new site for review, with the server stubbed out.
// Run after `vite preview site --port 4173`: node site/tools/shots.mjs <outdir>
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2] ?? 'shots';
mkdirSync(out, { recursive: true });
const base = 'http://127.0.0.1:4173';

const pages = [
  ['landing', '/'],
  ['signin', '/signin'],
  ['signin-error', '/signin?signin=denied&from=kick'],
  ['signin-2fa', '/signin?step=2fa'],
  ['notfound', '/nothing-here/at-all'],
];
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
      if (url.endsWith('/v1/login/options')) return route.fulfill({ json: { email: true, platforms: ['twitch', 'kick', 'youtube'] } });
      return route.fulfill({ status: 401, json: { error: 'Sign in first.' } });
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    for (const [name, path] of pages) {
      await page.goto(base + path, { waitUntil: 'networkidle' });
      await page.waitForTimeout(2500);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (wide) errors.push(`${name}: wider than the screen`);
      await page.screenshot({ path: `${out}/${name}-${size}-${scheme}.png`, fullPage: true });
    }
    if (errors.length) console.log(`${size} ${scheme}:\n  ${errors.join('\n  ')}`);
    await ctx.close();
  }
}
await browser.close();
