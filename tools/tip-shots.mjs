// TEMPORARY: pictures of the tip page remake for review. Removed before merge.
//
// Serves the built page (vite preview) and answers its API calls, pictures
// and Stripe.js with stand-ins, so every state can be shown without a Worker
// or a Stripe account. The payment box is a stand-in for Stripe's own form,
// drawn from the same appearance settings the page hands Stripe.
import { mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const BASE = 'http://localhost:4173';
const server = spawn('npx', ['vite', 'preview', 'web', '--port', '4173', '--strictPort'], { stdio: 'inherit' });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(BASE)).ok) break; } catch { /* not yet */ }
  await new Promise((r) => setTimeout(r, 500));
}

const svg = (a, b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 200" preserveAspectRatio="none"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="600" height="200" fill="url(#g)"/><circle cx="470" cy="60" r="90" fill="#ffffff22"/><circle cx="120" cy="190" r="120" fill="#00000018"/></svg>`;
const avatar = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#2f4858"/><circle cx="50" cy="40" r="18" fill="#f6ae2d"/><rect x="22" y="64" width="56" height="40" rx="20" fill="#f6ae2d"/></svg>`;

const FULL = {
  open: true, account: 'acct_test', currency: 'USD', baseCurrency: 'USD',
  currencies: [
    { code: 'USD', decimals: 2, min: 1, max: 500, suggested: [3, 5, 10, 25, 50] },
    { code: 'EUR', decimals: 2, min: 1, max: 500, suggested: [3, 5, 10, 25, 50] },
    { code: 'GBP', decimals: 2, min: 1, max: 500, suggested: [3, 5, 10, 25, 50] },
  ],
  excluded: [], allowed: ['card'], order: ['card', 'apple_pay', 'google_pay', 'link'], messageMax: 255, nameMax: 25,
  note: 'Thanks for hanging out. Every tip goes toward a better mic and more digging streams.',
  login: 'haruxee', name: 'haruxee', avatar: 'https://img.test/avatar.svg', publishableKey: 'pk_test_stand_in', testMode: false,
  top: [{ name: 'Maple', amount: 50 }, { name: 'Juniper', amount: 25 }, { name: 'Rowan', amount: 15 }, { name: 'Hazel', amount: 10 }, { name: 'Willow', amount: 5 }],
  key: 'ch_test', banner: 'https://img.test/banner.svg',
  look: { avatar: '', banner: '', background: '', bgColor: '', bgTile: false, tileSize: 128 },
};

// Stripe.js stand-in: draws tabs and card fields with the appearance it is given.
const STRIPE = `
window.Stripe = function () {
  return {
    elements(opts) {
      let look = opts.appearance, draw = null;
      const els = {
        create() {
          let ready = null;
          return {
            on(ev, cb) { if (ev === 'ready') ready = cb; },
            mount(node) {
              draw = () => {
                const v = { ...look.variables, fontFamily: look.variables.fontFamily.replace(/"/g, "'") }, r = look.rules;
                const tab = (label, on) => '<div style="flex:1;height:64px;display:flex;flex-direction:column;justify-content:center;gap:4px;padding:0 12px;border-radius:4px;font:500 14px/18px ' + v.fontFamily + ';background:' + (on ? r['.Tab--selected'].backgroundColor : r['.Tab'].backgroundColor) + ';color:' + (on ? r['.Tab--selected'].color : v.colorText) + '"><span style="width:20px;height:14px;border:2px solid currentColor;border-radius:3px"></span>' + label + '</div>';
                const field = (label, ph) => '<label style="display:flex;flex-direction:column;gap:6px;flex:1;font:500 14px/18px ' + v.fontFamily + ';color:' + r['.Label'].color + '">' + label + '<span style="height:44px;display:flex;align-items:center;padding:0 12px;border-radius:4px;border:' + r['.Input'].border + ';background:' + r['.Input'].backgroundColor + ';color:' + v.colorTextPlaceholder + ';font:400 16px/20px ' + v.fontFamily + '">' + ph + '</span></label>';
                node.innerHTML = '<div style="display:flex;flex-direction:column;gap:16px"><div style="display:flex;gap:12px">' + tab('Card', true) + tab('Apple Pay', false) + tab('Link', false) + '</div>' + field('Card number', '1234 1234 1234 1234') + '<div style="display:flex;gap:12px">' + field('Expiration date', 'MM / YY') + field('Security code', 'CVC') + '</div>' + field('Country', 'United States') + '</div>';
              };
              draw();
              setTimeout(() => ready && ready(), 30);
            },
          };
        },
        update(o) { if (o.appearance) { look = o.appearance; draw && draw(); } },
        submit: async () => ({}),
      };
      return els;
    },
    createConfirmationToken: async () => ({ confirmationToken: { id: 'ctoken_test' } }),
    handleNextAction: async () => ({}),
  };
};`;

const browser = await chromium.launch();
let failures = 0;

async function open(theme, viewport, { body = FULL, status = 200, tip = 'pending', path = '/tip/haruxee', dsf = 1 } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dsf, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('sylva.theme', t); } catch {} }, theme);
  await ctx.route('https://js.stripe.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: STRIPE }));
  await ctx.route('https://img.test/avatar.svg', (r) => r.fulfill({ contentType: 'image/svg+xml', body: avatar }));
  await ctx.route('https://img.test/banner.svg', (r) => r.fulfill({ contentType: 'image/svg+xml', body: svg('#3a5a40', '#a3b18a') }));
  await ctx.route('**/media/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: svg('#22223b', '#9a8c98') }));
  await ctx.route('**/v1/public/*/tip', (r) => (status === 200 ? r.fulfill({ json: body }) : r.fulfill({ status, body: 'Not found' })));
  await ctx.route('**/v1/public/*/tip/*', (r) => r.fulfill({ json: { status: tip } }));
  await ctx.route('**/v1/me', (r) => r.fulfill({ status: 401, body: 'Signed out' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { failures++; console.log(`ERROR on ${path}: ${e.message}`); });
  await page.goto(BASE + path);
  await page.waitForTimeout(900);
  return { ctx, page };
}

async function shot(page, name, full = false) {
  await page.screenshot({ path: `${out}${name}.png`, fullPage: full });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (wide) { failures++; console.log(`WARN  ${name} scrolls sideways`); }
  console.log(`saved ${name}.png`);
}

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

for (const theme of ['light', 'dark']) {
  let s = await open(theme, DESK);
  await shot(s.page, `desktop-${theme}`);
  await s.ctx.close();

  s = await open(theme, PHONE, { dsf: 2 });
  await shot(s.page, `phone-${theme}`, true);
  await s.ctx.close();

  s = await open(theme, DESK, { path: '/tip/haruxee?tip=tip_test', tip: 'paid' });
  await s.page.waitForSelector('.tip-done');
  await shot(s.page, `success-desktop-${theme}`);
  await s.ctx.close();

  s = await open(theme, PHONE, { path: '/tip/haruxee?tip=tip_test', tip: 'paid', dsf: 2 });
  await s.page.waitForSelector('.tip-done');
  await shot(s.page, `success-phone-${theme}`);
  await s.ctx.close();
}

// Typing an amount, and a tip with no name: the field in focus and the error.
{
  const s = await open('light', DESK);
  await s.page.getByRole('button', { name: 'Other' }).click();
  await s.page.keyboard.type('12,5');
  await s.page.getByRole('checkbox').check();
  await s.page.getByRole('button', { name: /^Tip / }).click();
  await s.page.getByLabel('Your tip in USD').focus();
  await s.page.waitForTimeout(200);
  await shot(s.page, 'typing-and-error-light');
  await s.ctx.close();
}

// A streamer's own background colour and uploaded banner, in both themes.
for (const theme of ['light', 'dark']) {
  const s = await open(theme, DESK, { body: { ...FULL, testMode: true, look: { ...FULL.look, bgColor: '#1f3b4d', banner: 'banner.png' } } });
  await shot(s.page, `own-background-${theme}`);
  await s.ctx.close();
}

// Not taking tips, and the oldest settings: fields missing must not crash.
{
  let s = await open('light', DESK, { status: 404 });
  await shot(s.page, 'missing-light');
  await s.ctx.close();
  s = await open('dark', PHONE, { body: { open: true, account: 'acct_test', currency: 'USD', currencies: [{ code: 'USD', min: 1, max: 100 }], login: 'oldchannel', publishableKey: 'pk_test_stand_in' }, dsf: 2 });
  await shot(s.page, 'old-settings-phone-dark', true);
  await s.ctx.close();
  s = await open('light', PHONE, { body: { open: true, login: 'brokenchannel' } });
  await shot(s.page, 'no-currencies-light');
  await s.ctx.close();
}

// The narrowest phones must not scroll sideways.
{
  const s = await open('light', { width: 320, height: 700 }, { body: { ...FULL, name: 'AVeryLongStreamerNameIndeed' } });
  await shot(s.page, 'narrow-320-light', true);
  await s.ctx.close();
}

await browser.close();
server.kill();
console.log(failures ? `FAILURES ${failures}` : 'all clear');
process.exit(failures ? 1 : 0);
