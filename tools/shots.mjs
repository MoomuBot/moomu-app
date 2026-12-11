import { chromium } from 'playwright';
import fs from 'node:fs';
const frame = fs.readFileSync('workers/edge/overlay/frame.html', 'utf8');
const out = process.argv[2] || '/tmp/shots/out';
fs.mkdirSync(out, { recursive: true });
const ID = { platform: 'twitch', id: '1', login: 'juniper', displayName: 'Juniper', avatar: '', scopes: [] };
let overlays = [
  { id: 'alerts', name: 'Alerts', builtin: 'alerts', sounds: [], tags: ['Main'] },
  { id: 'o2', name: 'Royal alerts', builtin: 'alerts', values: { cardColor: '#2F56D6' }, sounds: [] },
  { id: 'chat', name: 'Chat', builtin: 'chat', sounds: [] },
  { id: 'o3', name: 'Latest follower', code: { name: 'x', html: '<div style="color:#fff;font:600 40px sans-serif;padding:40px">Latest follower: Willow</div>', css: '', js: '', fields: '{}', values: {}, alerts: false }, sounds: [] },
];
const kinds = ['follow','subscriber','communityGift','cheer','raid','tip','redemption'].map((k) => ({ kind: k, enabled: true, minAmount: 0, durationMs: 5000, label: '', template: '', showMessage: true, volume: 50 }));
const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const browser = await chromium.launch();
for (const scheme of ['light', 'dark']) {
  for (const [vw, vh, tag] of [[1440, 1000, ''], [390, 844, '-phone']]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, colorScheme: scheme, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    await page.route('**/overlay-frame', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: frame }));
    await page.route('**/v1/**', async (route) => {
      const u = new URL(route.request().url()); const p = u.pathname; const m = route.request().method();
      if (p === '/v1/me') return json(route, { accountId: 'a', identities: [ID], channels: [{ key: 'twitch:1', role: 'owner', name: 'Juniper', login: 'juniper', avatar: '' }] });
      if (p.endsWith('/history')) return json(route, { events: [], headSeq: 0 });
      if (p.endsWith('/summary')) return json(route, { since: 0, counts: {}, bits: 0 });
      if (p.endsWith('/overlays') && m === 'GET') return json(route, overlays);
      if (p.endsWith('/overlays') && m === 'POST') { const b = JSON.parse(route.request().postData()); console.log('SAVED', JSON.stringify(b.map((o) => [o.id, !!o.active, o.tags]))); return json(route, b); }
      if (p.endsWith('/overlay')) return json(route, { url: 'https://moomu.live/overlay/twitch:1?token=abc' });
      if (p.endsWith('/alert-settings')) return json(route, { kinds });
      if (p.endsWith('/media')) return json(route, []);
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"stub"}' });
    });
    const shot = async (path, name, act) => {
      await page.goto('http://localhost:4173' + path);
      await page.waitForTimeout(1500);
      if (act) { await act(); await page.waitForTimeout(800); }
      console.log(name, page.url());
      await page.screenshot({ path: `${out}/${name}${tag}-${scheme}.png`, fullPage: !tag });
    };
    await shot('/app/alerts', 'alerts');
    await shot('/app/overlays', 'overlays');
    if (!tag && scheme === 'light') {
      await shot('/app/overlays?o=alerts', 'old-link-redirect');
      await shot('/app/alerts', 'alerts-switched', async () => { await page.getByRole('button', { name: 'Show on stream' }).first().click(); });
      await shot('/app/alerts?o=o2&tab=overlay', 'alert-source');
      await shot('/app/alerts', 'alerts-new-menu', async () => { await page.getByRole('button', { name: 'New alert' }).click(); });
      await shot('/app/overlays', 'overlays-new-menu', async () => { await page.getByRole('button', { name: 'New overlay' }).click(); });
      await shot('/app/overlays?o=chat&tab=overlay', 'chat-source');
    }
    await ctx.close();
  }
}
await browser.close();
