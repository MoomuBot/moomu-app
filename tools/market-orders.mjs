// Run after worker-build. No production credentials or external calls are used.
// Miniflare (pinned by Wrangler) intercepts all outbound requests.
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, Response as WorkerResponse, convertV4MiniflareOptions } from 'miniflare';
import { startFakeTwitch, CLIENT_ID, CLIENT_SECRET } from './fake-twitch.mjs';
import { checkGallery, testCover } from './market-gallery.mjs';

const shop = 's' + createHash('sha256').update('moomu:market:seller:shop').digest('hex').slice(0, 24);
const base = 'http://127.0.0.1:8793';
const twitch = 'http://localhost:8794';
const signingSecret = 'fixture';
const account = 'acct_demo';
let checkout;
let redirect = true;

async function outboundService(req) {
  const body = await req.text();
  if (req.url.startsWith(twitch + '/')) {
    const res = await fetch(req.url, {
      method: req.method, redirect: 'error', body: body || undefined,
      headers: Object.fromEntries(req.headers.entries()),
    });
    return new WorkerResponse(await res.text(), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }
  assert.equal(req.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(req.headers.get('Stripe-Account'), account);
  const data = new URLSearchParams(body);
  assert.equal(data.get('payment_intent_data[application_fee_amount]'), '200');
  assert.equal(data.get('line_items[0][price_data][unit_amount]'), '2000');
  const ref = data.get('client_reference_id');
  assert.equal(data.get('metadata[market_order]'), ref);
  if (redirect) return new WorkerResponse('', { status: 302, headers: { Location: 'https://example.invalid/' } });
  checkout = {
    object: 'checkout.session', id: 'cs_test_demo', url: 'https://checkout.stripe.com/fixture',
    mode: 'payment', livemode: false, currency: 'usd', amount_total: 2000, client_reference_id: ref,
    metadata: { market_order: ref }, status: 'complete', payment_status: 'paid', payment_intent: 'pi_demo',
  };
  return WorkerResponse.json(checkout);
}

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', port: 8793,
  workers: [{
    name: 'fixture', compatibilityDate: '2026-11-01',
    modules: [
      { type: 'ESModule', path: resolve('workers/edge/build/index.js') },
      { type: 'CompiledWasm', path: resolve('workers/edge/build/index_bg.wasm') },
    ],
    durableObjects: {
      ACCOUNT: { className: 'AccountDo', useSQLite: true },
      CHANNEL: { className: 'ChannelDo', useSQLite: true },
      DIRECTORY: { className: 'DirectoryDo', useSQLite: true },
    },
    bindings: {
      MOOMU_SITE: '', TWITCH_CLIENT_ID: CLIENT_ID, TWITCH_CLIENT_SECRET: CLIENT_SECRET,
      MOOMU_TOKEN_KEY: '01'.repeat(32), TWITCH_AUTH_URL: twitch + '/oauth2', TWITCH_API_URL: twitch + '/helix',
      MOOMU_MARKET_STRIPE_KEY: 'sk_test_fixture', MOOMU_MARKET_WEBHOOK_SECRET: signingSecret,
      MOOMU_MARKET_TEST_ACCOUNTS: JSON.stringify({ [shop]: account }),
      MOOMU_OPERATOR_IDS: '919191',
    },
    outboundService,
  }],
}));

const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
const api = '/v1/marketplace/';
async function buyerSession() {
  const start = await get('/auth/twitch/start');
  const location = start.headers.get('location');
  assert.ok(location.startsWith(twitch + '/'));
  const approved = await fetch(location, { redirect: 'manual' });
  const callback = new URL(approved.headers.get('location'));
  const cb = await get(callback.pathname + callback.search, start.headers.get('set-cookie').split(';')[0]);
  const cookie = cb.headers.getSetCookie().find(c => c.startsWith('moomu_session='))?.split(';')[0];
  assert.ok(cookie, 'Failed to sign in a test buyer');
  return cookie;
}

async function hook(type, object, seller = account) {
  const body = JSON.stringify({ livemode: false, account: seller, type, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', signingSecret).update(t + '.' + body).digest('hex');
  const res = await fetch(base + api + 'webhook', {
    method: 'POST', headers: { 'Stripe-Signature': 't=' + t + ',v1=' + signature }, body,
  });
  assert.equal(res.status, 200, await res.text());
}

const fake = await startFakeTwitch(8794);
try {
  await mf.ready;
  const ns = await mf.getDurableObjectNamespace('DIRECTORY');
  const dir = ns.get(ns.idFromName('directory'));
  const post = async (op, value) => {
    const res = await dir.fetch('https://account/market/' + op, { method: 'POST', body: JSON.stringify(value) });
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  };
  const product = {
    title: 'Sale test', seller: 'Example', description: 'A fixture for test orders.', priceCents: 2000, parts: ['alert'],
    gallery: [await testCover(mf)],
    sources: { alert: { format: 'moomu', html: '<h1>Paid version</h1>', js: '', css: '', fields: '{}' } },
  };
  const { id } = await post('save', { actor: 'shop', product });
  await post('submit', { id, actor: 'shop', revision: 1 });
  await post('approve', { id, actor: 'reviewer', revision: 2, operator: true, codeReviewed: true });
  const cookie = await buyerSession();
  const purchases = async () => (await (await get(api + 'purchases', cookie)).json()).listings;
  const card = (await (await get(api + 'catalog')).json()).listings[0];
  assert.ok(card && !card.product.sources && !card.product.creative);
  assert.deepEqual(card.product.codedParts, ['alert']);
  assert.deepEqual(card.product.formats, { alert: 'moomu' });
  assert.deepEqual(card.product.gallery, product.gallery);
  const cover = api + 'media?id=' + id + '&revision=3&file=' + card.product.gallery[0].id;
  assert.equal((await get(cover)).headers.get('Content-Type'), 'image/png');
  assert.equal((await get(api + 'design?id=' + id + '&revision=3')).status, 404);

  const buy = () => fetch(base + api + 'checkout', {
    method: 'POST', headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, revision: 3 }),
  });
  assert.equal((await buy()).status, 502, 'Refuse upstream redirects');
  redirect = false;
  const response = await buy();
  assert.equal(response.status, 200, await response.text());
  assert.equal((await purchases()).length, 0);
  await hook('checkout.session.completed', checkout, 'acct_other');
  assert.equal((await purchases()).length, 0);
  await hook('checkout.session.completed', checkout);
  await hook('checkout.session.completed', checkout);
  assert.equal((await purchases()).length, 1);
  assert.equal((await buy()).status, 409);
  await post('archive', { id, actor: 'shop', revision: 3 });
  assert.equal((await get(cover)).status, 404);
  assert.deepEqual((await purchases())[0].product, product);
  const sales = await post('billing/sales', { actor: 'shop' });
  assert.equal(sales.sales[0].feeCents, 200);
  await hook('charge.refunded', { object: 'charge', livemode: false, payment_intent: 'pi_demo', refunded: true });
  assert.equal((await purchases()).length, 0);
  console.log('Mock checkout, account isolation, duplicate prevention, delivery after unpublishing, fees and refund passed.');
  await checkGallery({base,twitch,buyerSession,buyer:cookie});
} finally {
  await mf.dispose();
  await fake.close();
}
