// Run after worker-build. The real Worker handles sessions, authorization,
// direct charges and webhooks. Only outbound Stripe calls are simulated.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';

const account = 'acct_tipfixture';
const secret = 'whsec_localfixture';
const key = 'kick:421';
const channel = '/v1/channels/' + encodeURIComponent(key);
const tips = channel + '/tips';
const payments = new Map();
const refunds = new Map();
const site = 'https://moomu.test';
const card = { type: 'card', currency: 'USD', amount: 5.25, minor: 525, status: 'succeeded' };
// These represent methods already selected by Stripe for the checkout.
const localPayments = [
  { type: 'ideal', currency: 'EUR', amount: 5.25, minor: 525, status: 'requires_action' },
  { type: 'sepa_debit', currency: 'EUR', amount: 5.25, minor: 525, status: 'processing' },
  { type: 'us_bank_account', currency: 'USD', amount: 5.25, minor: 525, status: 'processing' },
  { type: 'pix', currency: 'BRL', amount: 25, minor: 2_500, status: 'requires_action' },
  { type: 'promptpay', currency: 'THB', amount: 150, minor: 15_000, status: 'requires_action' },
  { type: 'blik', currency: 'PLN', amount: 25, minor: 2_500, status: 'requires_action' },
  { type: 'link', currency: 'USD', amount: 5.25, minor: 525, status: 'succeeded' },
  { type: 'card', currency: 'IDR', amount: 50_000, minor: 5_000_000, status: 'succeeded' },
];
const byToken = new Map(localPayments.map(method => ['ctoken_' + method.type, method]));
const methodFor = token => byToken.get(token) ?? card;
let base;
let returnAddress;
let accountCreations = 0;
let linkAttempts = 0;
let refundCalls = 0;
let disputeDrafts = 0;
let refundResult = 'succeeded';
let mockError;
let refundBarrier;
let intentLookups = 0;

async function stripe(req) {
  const url = new URL(req.url);
  assert.equal(url.origin, 'https://api.stripe.com');
  assert.equal(req.headers.get('Authorization'), 'Bearer sk_test_localfixture');
  const path = req.method + ' ' + url.pathname;
  if (path === 'POST /v2/core/accounts') {
    accountCreations++;
    const data = await req.json();
    assert.equal(data.metadata.moomu_channel, key);
    assert.equal(data.dashboard, 'full');
    assert.equal(data.configuration.merchant.capabilities.card_payments.requested, true);
    return Reply.json({ id: account, livemode: false });
  }
  if (path === 'POST /v2/core/account_links') {
    // Endive infers configurations from the account and rejects them on links.
    assert.equal(req.headers.get('Stripe-Version'), '2026-11-18.endive');
    assert.deepEqual(await req.json(), {
      account,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          refresh_url: base + '/app/tips?tab=payouts&stripe=again&channel=' + encodeURIComponent(key),
          return_url: base + '/app/tips?tab=payouts&stripe=back&channel=' + encodeURIComponent(key),
          collection_options: { fields: 'eventually_due', future_requirements: 'include' },
        },
      },
    });
    if (++linkAttempts === 1) {
      return Reply.json({ error: { message: 'Could not issue onboarding link' } }, { status: 400 });
    }
    return Reply.json({ url: 'https://connect.stripe.com/setup/fixture' });
  }
  if (path === 'GET /v2/core/accounts/' + account) {
    return Reply.json({
      id: account, livemode: false, identity: { country: 'us' }, requirements: { entries: [] },
      configuration: { merchant: { capabilities: { card_payments: { status: 'active' } } } },
    });
  }
  if (path === 'GET /v1/accounts/' + account) {
    return Reply.json({
      id: account, country: 'US', charges_enabled: true, payouts_enabled: true, details_submitted: true,
      capabilities: { card_payments: 'active' }, requirements: { currently_due: [], past_due: [] },
    });
  }

  // Every payment operation, including reads, must use the creator's account.
  assert.equal(req.headers.get('Stripe-Account'), account);
  const form = new URLSearchParams(await req.text());
  if (path === 'POST /v1/payment_method_domains') return Reply.json({ id: 'pmd_demo' });
  if (path.startsWith('GET /v1/confirmation_tokens/')) {
    const id = url.pathname.split('/').at(-1);
    const type = id.startsWith('ctoken_excluded_') ? id.slice('ctoken_excluded_'.length) : methodFor(id).type;
    return Reply.json({
      id: id === 'ctoken_wrongid' ? 'ctoken_different' : id,
      livemode: id === 'ctoken_live',
      return_url: 'https://wrong.invalid/return',
      payment_method_preview: id === 'ctoken_incomplete' ? null
        : type === 'card' ? { type, card: { country: 'US', fingerprint: id } } : { type, [type]: {} },
    });
  }
  if (path === 'POST /v1/payment_intents') {
    assert.ok(req.headers.get('Idempotency-Key'));
    const token = form.get('confirmation_token');
    const { type, currency: code, minor: amount, status } = methodFor(token);
    const currency = code.toLowerCase();
    assert.equal(form.get('metadata[moomu_channel]'), key);
    assert.equal(form.get('currency'), currency);
    assert.equal(form.get('amount'), String(amount));
    assert.equal(form.get('confirm'), 'true');
    assert.equal(form.get('automatic_payment_methods[enabled]'), 'true');
    assert.equal(form.get('use_stripe_sdk'), 'true');
    assert.ok(!form.has('payment_method_types[]'));
    assert.equal(form.get('payment_method_options[card][request_three_d_secure]'), type === 'card' ? 'any' : null);
    assert.ok(!form.has('application_fee_amount') && !form.has('transfer_data[destination]'));
    const tip = form.get('metadata[moomu_tip]');
    assert.match(tip, /^tip_test_/);
    if (returnAddress) {
      assert.equal(form.get('return_url'), returnAddress + '?tip=' + tip);
      assert.notEqual(form.get('automatic_payment_methods[allow_redirects]'), 'never');
    } else {
      assert.ok(!form.has('return_url'));
      assert.equal(form.get('automatic_payment_methods[allow_redirects]'), 'never');
    }
    if (token === 'ctoken_declined') {
      return Reply.json({ error: { type: 'card_error', message: 'Card declined' } }, { status: 402 });
    }
    const intent = {
      id: 'pi_' + tip, object: 'payment_intent', livemode: false, amount, currency,
      status, metadata: { moomu_tip: tip, moomu_channel: key },
    };
    const charge = {
      id: 'ch_' + tip, object: 'charge', livemode: false, payment_intent: intent.id, metadata: intent.metadata,
      status: 'succeeded', paid: true, captured: true, currency, amount, amount_captured: amount,
      refunded: false, amount_refunded: 0, outcome: { risk_level: 'normal' },
      payment_method_details: type === 'card' ? {
        type, card: { country: 'US', fingerprint: token, three_d_secure: { result: 'authenticated' } },
      } : { type, [type]: {} },
    };
    assert.equal(req.headers.get('Idempotency-Key'), tip);
    assert.ok(!payments.has(tip), 'Only one intent per confirmation token');
    payments.set(tip, { charge, intent, form });
    if (token === 'ctoken_lost') return Reply.json({}, { status: 500 });
    if (token === 'ctoken_auth' || status === 'requires_action') {
      return Reply.json({ ...intent, status: 'requires_action', client_secret: 'fixture_action' });
    }
    return Reply.json(intent);
  }
  if (path.startsWith('GET /v1/payment_intents/')) {
    const {intent,charge} = payments.get(url.pathname.split('/pi_')[1]);
    if (!url.search) return Reply.json(intent);
    assert.equal(url.searchParams.get('expand[]'), 'latest_charge');
    intentLookups++;
    return Reply.json({amount_received:intent.amount,latest_charge:charge,...intent});
  }
  if (path === 'POST /v1/refunds') {
    refundCalls++;
    const chargeId = form.get('charge');
    const payment = payments.get(chargeId.slice(3));
    assert.equal(chargeId, payment.charge.id);
    assert.equal(form.get('amount'), String(payment.charge.amount));
    assert.ok(req.headers.get('Idempotency-Key'));
    if (refundBarrier) await refundBarrier();
    if (refundResult === 'error') {
      return Reply.json({ error: { message: 'Refund unavailable' } }, { status: 400 });
    }
    return Reply.json(recordRefund(payment.charge, refundResult));
  }
  if (path === 'GET /v1/refunds') {
    const charge = url.searchParams.get('charge');
    assert.ok(charge);
    return Reply.json({ object: 'list', has_more: false, data: refunds.get(charge) || [] });
  }
  if (path === 'POST /v1/disputes/dp_draft') {
    disputeDrafts++;
    assert.equal(form.get('submit'), 'false');
    assert.equal(form.has('evidence[customer_name]'), false);
    assert.match(form.get('evidence[uncategorized_text]'), /voluntary tip/i);
    assert.ok(req.headers.get('Idempotency-Key'));
    return Reply.json({ id: 'dp_draft', status: 'needs_response' });
  }
  assert.fail('Unexpected Stripe call ' + path);
}

function recordRefund(charge, status, amount = charge.amount) {
  const refund = {
    id: 're_' + charge.id, object: 'refund', charge: charge.id, payment_intent: charge.payment_intent,
    livemode: false, currency: charge.currency, amount, status,
  };
  refunds.set(charge.id, [refund]);
  return refund;
}

const options = (overrides = {}) => convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0,
  workers: [{
    name: 'tip-checkout', compatibilityDate: '2026-11-01',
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
      MOOMU_SITE: site, MOOMU_TOKEN_KEY: '01'.repeat(32), STRIPE_SECRET_KEY: 'sk_test_localfixture',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_localfixture', STRIPE_WEBHOOK_SECRET: secret, ...overrides,
    },
    async outboundService(req) {
      // The Worker can recover from some Stripe errors. Never let a mock
      // assertion get swallowed by such a fallback.
      try { return await stripe(req); }
      catch (error) {
        mockError ??= error;
        return Reply.json({ error: { message: 'Unexpected mock request' } }, { status: 500 });
      }
    },
  }],
});
const mf = new Miniflare(options());

try {
  base = (await mf.ready).origin;
  const directory = await mf.getDurableObjectNamespace('DIRECTORY');
  const accounts = await mf.getDurableObjectNamespace('ACCOUNT');
  const dir = directory.get(directory.idFromName('directory'));
  async function seed(stub, path, data) {
    const r = await stub.fetch('https://internal.invalid/' + path, { method: 'POST', body: JSON.stringify(data) });
    assert.ok(r.ok, await r.text());
  }
  async function signIn(identityKey, login) {
    const [platform, platformUserId] = identityKey.split(':');
    const accountId = randomBytes(16).toString('hex');
    const session = randomBytes(32).toString('hex');
    const stub = accounts.get(accounts.idFromName('account:' + accountId));
    const identity = {
      platform, platformUserId, login, displayName: login, avatar: '', scopes: [],
      accessToken: 'hidden', refreshToken: '', expiresAt: 0,
    };
    await seed(dir, 'resolve', { platform, platformUserId, newAccountId: accountId });
    await seed(stub, 'link', { accountId, identity, channel: identityKey });
    await seed(stub, 'sessions', {
      hash: createHash('sha256').update(session).digest('hex'), expiresAt: Date.now() + 60_000,
    });
    return 'moomu_session=' + accountId + '.' + session;
  }
  async function request(path, data, expected = 200, cookie = '', origin = base) {
    const res = await fetch(base + path, {
      method: data === undefined ? 'GET' : 'POST', body: JSON.stringify(data), redirect: 'error',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    });
    const body = await res.text();
    assert.ifError(mockError);
    assert.equal(res.status, expected, path + ' returned ' + res.status + ' ' + body.slice(0, 160));
    if (res.ok && res.headers.get('content-type')?.includes('json')) return JSON.parse(body);
  }
  async function hook(type, object, overrides = {}, signingKey = secret, expected = 200) {
    const event = { id: 'evt_' + type + '_' + object.id, type, account, livemode: false, data: { object }, ...overrides };
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', signingKey).update(t + '.' + body).digest('hex');
    const res = await fetch(base + '/stripe/webhook', {
      method: 'POST', body, headers: { 'Stripe-Signature': 't=' + t + ',v1=' + signature },
    });
    assert.ifError(mockError);
    assert.equal(res.status, expected, type + ' ' + await res.text());
  }

  const owner = await signIn(key, 'teststream');
  const own = (path, data, expected) => request(path, data, expected, owner);
  const profile = (await own('/v1/me')).channels.find(c => c.key === key).profile;
  returnAddress = site + '/tip/@' + profile.handle;
  const page = '/v1/public/@' + profile.handle + '/tip';
  const view = () => own(tips + '?test=1');
  const row = async id => (await view()).tips.find(t => t.id === id);
  const events = async () => (await own(channel + '/events?after=0')).filter(e => e.kind === 'tip');
  const checkout = {
    amount: 5.25, currency: 'USD', name: 'Pepper', message: 'Thanks!', agreed: true,
    confirmationToken: 'ctoken_initial', email: 'viewer@example.com', account, testMode: true,
  };
  const pay = async label => {
    const { id } = await request(page, { ...checkout, confirmationToken: 'ctoken_' + label });
    const { charge } = payments.get(id);
    await hook('charge.succeeded', charge);
    return { id, charge, path: tips + '/' + id };
  };

  assert.equal((await request(page)).open, false);
  // A failed onboarding link must be retryable without creating a second account.
  await own(tips + '/connect', { country: 'US' }, 502);
  assert.equal((await request(page)).open, false);
  const retry = await own(tips + '/connect', { country: 'US' });
  assert.equal(retry.url, 'https://connect.stripe.com/setup/fixture');
  assert.equal(accountCreations, 1);
  assert.equal(linkAttempts, 2);
  const connected = await view();
  assert.equal(connected.account.chargesEnabled, true);
  assert.equal(connected.testMode, true);
  assert.equal(connected.settings.autoEvidence, false);
  assert.equal(connected.settings.ttsGuard, true);
  const check = (name, message, guard) => own(tips + '/speech-check', {
    name, message, settings: { ...connected.settings, tts: true, ttsGuard: guard, ttsTemplate: '{name} says {message}' }
  });
  assert.deepEqual(await check('N.G.A', 'hello chat', true), { nameHidden:true, messageHidden:false, script:'Someone says hello chat' });
  assert.deepEqual(await check('Sam', 'n g a', true), { nameHidden:false, messageHidden:true, script:'Sam says' });
  const discussion = 'when people say white power they dont mean it';
  assert.equal((await check('Sam', discussion, true)).script, 'Sam says ' + discussion);
  assert.equal((await check('Sam','nga',false)).script, 'Sam says nga');
  assert.equal((await view()).settings.ttsGuard, true, 'preview never saves settings');
  assert.equal(connected.settings.refundOnWarning, false);
  assert.equal(connected.settings.enabled, false);
  await request(page, checkout, 400);
  const settings = {
    ...connected.settings, reviewedAccount: account, enabled: true, tts: false, mismatch: 'allow',
    hold: 'approve', holdFirst: true, holdOver: 5,
  };
  await own(tips + '/settings', { ...settings, reviewedAccount:'acct_stale' }, 400);
  await own(tips + '/settings', settings);
  const config = await request(page);
  assert.equal(config.open, true);
  assert.equal(config.testMode, true);
  assert.equal(config.account, account);
  assert.equal(config.publishableKey, 'pk_test_localfixture');
  assert.equal(config.currencies.length, 132);
  const idr = config.currencies.find(c => c.code === 'IDR');
  assert.equal(idr.decimals, 0);
  assert.equal(idr.minorFactor, 100);
  assert.ok(idr.countries.includes('ID'));
  assert.ok(idr.suggested.every(Number.isInteger));
  const indonesia = await mf.dispatchFetch(base + page, { cf: { country: 'ID' } });
  assert.equal((await indonesia.json()).currency, 'IDR');
  for (const method of ['klarna', 'acss_debit', 'customer_balance']) {
    assert.ok(config.excludedPaymentMethodTypes.includes(method));
  }
  for (const { type, status } of localPayments) {
    assert.ok(!config.excludedPaymentMethodTypes.includes(type));
    assert.equal(config.delayedPaymentMethodTypes.includes(type), status === 'processing');
  }
  await request(page, { ...checkout, testMode: false }, 409);
  await request(page, { ...checkout, account: 'acct_stale' }, 409);
  for (const invalid of [
    { agreed: false }, { amount: 0 }, { amount: 501 }, { email: 'bad' },
    { currency: 'IDR', amount: 50_000.55 }, { currency: 'IDR', amount: idr.min - 1 },
    { confirmationToken: 'invalid' }, { confirmationToken: 'ctoken_wrongid' },
    { confirmationToken: 'ctoken_live' }, { confirmationToken: 'ctoken_incomplete' },
    ...config.excludedPaymentMethodTypes.map(type => ({ confirmationToken: 'ctoken_excluded_' + type })),
  ]) {
    await request(page, { ...checkout, ...invalid }, 400);
  }
  assert.equal(payments.size, 0);
  await request(page, { ...checkout, confirmationToken: 'ctoken_declined' }, 402);

  // A retried submission must never create another charge, even if edited.
  const { id } = await request(page, checkout);
  await request(page, checkout, 409);
  await request(page, { ...checkout, amount: 7 }, 409);
  assert.equal(payments.size, 1);
  const first = payments.get(id);
  assert.equal(first.form.get('receipt_email'), checkout.email);
  const status = async () => (await request(page + '/' + id)).status;
  await hook('charge.succeeded', first.charge, {}, 'invalid', 400);
  await hook('charge.succeeded', first.charge, { account: 'acct_another' });
  await hook('charge.succeeded', { ...first.charge, livemode: true }, { livemode: true });
  await hook('charge.succeeded', { ...first.charge, amount: 50, amount_captured: 50 });
  await hook('charge.succeeded', { ...first.charge, currency: 'eur' });
  assert.equal(await status(), 'pending');

  await hook('charge.succeeded', first.charge);
  await hook('charge.succeeded', first.charge);
  assert.equal(await status(), 'paid');
  assert.equal((await row(id)).status, 'held');
  assert.equal((await own(tips + '/held')).length, 1);
  assert.equal((await events()).length, 0);
  await own(tips + '/' + id + '/approve', {});
  await own(tips + '/' + id + '/approve', {}, 409);
  await hook('charge.succeeded', first.charge);
  assert.equal((await row(id)).status, 'shown');
  assert.equal((await row(id)).test, true);
  assert.equal((await events()).length, 1);
  assert.equal((await own(channel + '/stats')).totals.tips, 0);

  // A challenge needs action. After an ambiguous network failure, the
  // webhook can recover the missing intent ID via Stripe's metadata.
  const auth = await request(page, { ...checkout, confirmationToken: 'ctoken_auth', email: '' });
  assert.equal(auth.status, 'requires_action');
  assert.equal(auth.clientSecret, 'fixture_action');
  const challenge = payments.get(auth.id);
  assert.equal(challenge.form.has('receipt_email'), false);
  await hook('payment_intent.payment_failed', { ...challenge.intent, status: 'requires_payment_method' });
  const failedStatus = await request(page + '/' + auth.id);
  assert.equal(failedStatus.status, 'failed');
  assert.ok(!('clientSecret' in failedStatus || 'email' in failedStatus || 'message' in failedStatus));
  const lost = await request(page, { ...checkout, confirmationToken: 'ctoken_lost' });
  assert.equal(lost.status, 'processing');
  assert.equal((await request(page + '/' + lost.id)).status, 'pending');
  await hook('charge.succeeded', payments.get(lost.id).charge);
  assert.equal((await row(lost.id)).status, 'held');
  await own(tips + '/' + lost.id + '/hide', {});

  // Moderation does not give someone access to the creator's money.
  const held = await pay('hide');
  const invite = async (userKey, role) => {
    const cookie = await signIn(userKey, role);
    const team = '/v1/channels/' + encodeURIComponent(userKey) + '/team';
    const { teamId } = await request(team, undefined, 200, cookie);
    await own(channel + '/team', { teamId, role });
    return cookie;
  };
  const editor = await invite('twitch:422', 'editor');
  const moderator = await invite('kick:423', 'moderator');
  await request(held.path + '/refund', {}, 401);
  await request(held.path + '/reject', {}, 403, owner, 'https://wrong.invalid');
  for (const member of [editor, moderator]) {
    await request(tips, undefined, 403, member);
    for (const action of ['refund', 'reject']) {
      await request(held.path + '/' + action, {}, 403, member);
    }
    for (const action of ['settings', 'disconnect', 'connect']) {
      await request(tips + '/' + action, {}, 403, member);
    }
  }
  const [queueItem] = await request(tips + '/held', undefined, 200, moderator);
  const hidden = await request(held.path + '/hide', {}, 200, moderator);
  for (const tip of [queueItem, hidden]) {
    assert.equal(tip.id, held.id);
    assert.ok(!tip.canRefund && !tip.paymentIntent && !tip.email && !tip.country);
  }
  assert.equal((await row(held.id)).status, 'hidden');
  assert.equal((await own(tips + '/held')).length, 0);
  await own(held.path + '/approve', {}, 409);
  assert.equal(refundCalls, 0);
  assert.equal((await events()).length, 1);

  // Successful, pending, failed and partial refunds have distinct states.
  const refundPath = tips + '/' + id + '/refund';
  const full = await own(refundPath, {});
  assert.equal(full.status, 'refunded');
  assert.equal(full.refundedAmount, 5.25);
  await own(refundPath, {}, 409);
  assert.equal(await status(), 'refunded');
  assert.equal(refundCalls, 1);

  refundResult = 'pending';
  const pending = await own(held.path + '/refund', {});
  assert.equal(pending.status, 'refund_pending');
  await own(held.path + '/refund', {}, 409);
  const succeeded = recordRefund(held.charge, 'succeeded');
  await hook('refund.updated', succeeded);
  await hook('refund.updated', succeeded);
  await hook('refund.created', { ...succeeded, status: 'pending' });
  assert.equal((await row(held.id)).status, 'refunded');
  assert.equal(refundCalls, 2);

  const failed = await pay('failed');
  // Hold Stripe's reply until a competing approval and refund are rejected.
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  refundBarrier = () => {
    refundBarrier = undefined;
    started.resolve();
    return release.promise;
  };
  const failSafe = setTimeout(release.resolve, 5000);
  const inFlight = own(failed.path + '/refund', {});
  try {
    await Promise.race([started.promise, inFlight]);
    await own(failed.path + '/approve', {}, 409);
    await own(failed.path + '/refund', {}, 409);
  } finally {
    clearTimeout(failSafe);
    release.resolve();
    await inFlight;
  }
  await hook('refund.failed', recordRefund(failed.charge, 'failed'));
  assert.equal((await row(failed.id)).status, 'refund_failed');
  await own(failed.path + '/refund', {}, 409);

  refundResult = 'error';
  const refused = await pay('refused');
  await own(refused.path + '/refund', {}, 502);
  assert.equal((await row(refused.id)).status, 'refund_failed');
  await own(refused.path + '/refund', {}, 409);
  assert.equal(refundCalls, 4);

  const partial = await pay('partial');
  recordRefund(partial.charge, 'succeeded', 100);
  await hook('charge.refunded', { ...partial.charge, amount_refunded: 100 });
  const adjusted = await row(partial.id);
  assert.equal(adjusted.status, 'partially_refunded');
  assert.equal(adjusted.refundedAmount, 1);
  await own(partial.path + '/refund', {}, 409);

  // An early warning or dispute must not submit evidence or issue money by default.
  const dispute = await pay('dispute');
  await hook('radar.early_fraud_warning.created', {
    id: 'issfr_fake', charge: dispute.charge.id, payment_intent: dispute.charge.payment_intent,
    livemode: false, actionable: true,
  });
  await hook('charge.dispute.created', {
    id: 'dp_fake', charge: dispute.charge.id, payment_intent: dispute.charge.payment_intent,
    livemode: false, status: 'needs_response',
  });
  const disputed = await row(dispute.id);
  assert.equal(disputed.status, 'disputed');
  assert.equal(disputed.evidenceSent, false);
  await own(dispute.path + '/refund', {}, 409);
  assert.equal(refundCalls, 4);
  assert.equal((await events()).length, 1);

  // Automated action requires opt-in. Reordered webhooks cannot overwrite a
  // dispute draft or reopen a closed case. No evidence is sent to a bank.
  await own(tips + '/settings', { ...settings, refundOnWarning: true, autoEvidence: true });
  const draft = await pay('draft');
  const claim = {
    id: 'dp_draft', charge: draft.charge.id, payment_intent: draft.charge.payment_intent,
    livemode: false, status: 'needs_response', evidence_details: { has_evidence: false },
  };
  await hook('charge.dispute.created', claim);
  await hook('charge.dispute.created', claim);
  assert.equal((await row(draft.id)).evidenceSent, true);
  await hook('charge.dispute.closed', { ...claim, status: 'won' });
  await hook('charge.dispute.updated', { ...claim, status: 'under_review' });
  await hook('charge.dispute.created', claim);
  assert.equal((await row(draft.id)).disputeStatus, 'won');
  assert.equal(disputeDrafts, 1);

  refundResult = 'pending';
  const warned = await pay('warning');
  const warning = {
    id: 'issfr_warning', charge: warned.charge.id, payment_intent: warned.charge.payment_intent,
    livemode: false, actionable: true,
  };
  await hook('radar.early_fraud_warning.created', warning);
  await hook('radar.early_fraud_warning.created', warning);
  assert.equal((await row(warned.id)).status, 'refund_pending');
  assert.equal(refundCalls, 5);
  assert.equal((await events()).length, 1);

  // An intent response or bank redirect can never release an alert on its own.
  // Settle each local method by signed webhook, then replay it before and after
  // moderation to exercise deduplication and original-currency refunds.
  await own(tips + '/settings', settings);
  refundResult = 'succeeded';
  for (const { type, amount, currency, status } of localPayments) {
    const body = {
      ...checkout, amount, currency, confirmationToken: 'ctoken_' + type,
      returnUrl: 'https://wrong.invalid/checkout',
    };
    const tip = await request(page, body);
    assert.equal(tip.status, status);
    assert.equal(tip.clientSecret, status === 'requires_action' ? 'fixture_action' : undefined);
    await request(page, body, 409);
    const receipt = () => request(page + '/' + tip.id);
    const path = tips + '/' + tip.id;
    const { charge } = payments.get(tip.id);
    const unpaid = await receipt();
    assert.equal(unpaid.status, 'pending');
    assert.equal(unpaid.delayed, status === 'processing');
    assert.equal(unpaid.currency, currency);
    assert.equal(unpaid.amount, amount);
    assert.ok(!('clientSecret' in unpaid));
    assert.equal((await own(tips + '/held')).some(item => item.id === tip.id), false);
    assert.equal((await events()).length, 1);
    await hook('charge.succeeded', charge);
    await hook('charge.succeeded', charge);
    const paid = await receipt();
    assert.equal(paid.status, 'paid');
    assert.equal(paid.delayed, false);
    const item = await row(tip.id);
    assert.equal(item.status, 'held');
    assert.equal(item.method, type);
    assert.equal(item.currency, currency);
    assert.equal(item.amount, amount);
    if (type === 'sepa_debit' || currency === 'IDR') {
      const refund = await own(path + '/refund', {});
      assert.equal(refund.status, 'refunded');
      assert.equal(refund.refundedAmount, amount);
      assert.equal(refund.currency, currency);
      await hook('charge.succeeded', charge);
      assert.equal((await receipt()).status, 'refunded');
      await own(path + '/refund', {}, 409);
    } else {
      await own(path + '/hide', {});
      await hook('charge.succeeded', charge);
      assert.equal((await row(tip.id)).status, 'hidden');
    }
  }
  assert.equal(refundCalls, 7);
  assert.equal((await events()).length, 1);

  // A signed intent event or an old receipt can independently recover a
  // missing charge event. Neither one may create a second charge or alert.
  const startPending=async label=>{
    const {id}=await request(page,{...checkout,confirmationToken:'ctoken_reconcile_'+label});
    const receipt=()=>request(page+'/'+id);
    return {id,receipt,...payments.get(id)};
  };
  const alternate=await startPending('alternate');
  await hook('payment_intent.succeeded',alternate.intent);
  assert.equal((await alternate.receipt()).status,'paid');
  await hook('charge.succeeded',alternate.charge);
  await hook('payment_intent.succeeded',alternate.intent);
  assert.equal((await row(alternate.id)).status,'held');
  const missing=await startPending('missed');
  assert.equal((await row(missing.id)).status,'pending');
  assert.equal((await row(missing.id)).canRefund,false);
  const mismatch=await startPending('different');
  mismatch.intent.metadata={...mismatch.intent.metadata,moomu_channel:'twitch:other'};
  const uncaptured=await startPending('uncaptured');
  uncaptured.charge.captured=false;
  const processing=await startPending('waiting');
  processing.intent.status='processing';
  const challengeMissed=await startPending('bankcheck');
  challengeMissed.intent.status='requires_action';
  const declined=await startPending('declined');
  declined.intent.status='requires_payment_method';
  const wrongMode=await startPending('wrongmode');
  wrongMode.charge.livemode=true;
  const refundedBefore=await startPending('refundedbefore');
  recordRefund(refundedBefore.charge,'succeeded');
  refundedBefore.charge.refunded=true;
  const priorCount=payments.size;
  assert.equal((await missing.receipt()).status,'pending');
  await new Promise(resolve=>setTimeout(resolve,8200));
  const priorReads=intentLookups;
  await Promise.all([missing.receipt(),missing.receipt(),missing.receipt()]);
  assert.equal((await missing.receipt()).status,'paid');
  assert.equal(intentLookups,priorReads+1);
  assert.equal((await row(missing.id)).status,'held');
  await hook('charge.succeeded',missing.charge);
  assert.equal((await mismatch.receipt()).status,'pending');
  assert.equal((await wrongMode.receipt()).status,'pending');
  assert.equal((await uncaptured.receipt()).status,'pending');
  assert.equal((await processing.receipt()).processing,true);
  assert.equal((await challengeMissed.receipt()).actionRequired,true);
  assert.equal((await row(challengeMissed.id)).paymentState,'requires_action');
  assert.equal((await declined.receipt()).status,'failed');
  assert.equal((await refundedBefore.receipt()).status,'refunded');
  assert.equal(payments.size,priorCount);
  assert.equal((await events()).length,1);
  assert.equal(refundCalls,7);

  // No public origin means no redirects. A canceled debit must stop showing
  // the receipt's delayed-payment notice without triggering a tip.
  await mf.setOptions(options({ MOOMU_SITE: '' }));
  base = (await mf.ready).origin;
  returnAddress = null;
  byToken.set('ctoken_cancel', byToken.get('ctoken_us_bank_account'));
  const debit = await request(page, { ...checkout, confirmationToken: 'ctoken_cancel' });
  assert.equal((await request(page + '/' + debit.id)).delayed, true);
  await hook('payment_intent.canceled', { ...payments.get(debit.id).intent, status: 'canceled' });
  const canceled = await request(page + '/' + debit.id);
  assert.equal(canceled.status, 'failed');
  assert.equal(canceled.delayed, false);
  assert.equal((await events()).length, 1);

  await hook('account.application.deauthorized', { id:'ca_app', livemode:false });
  assert.equal((await request(page)).open,false);
  assert.equal((await view()).settings.enabled,false);
  await own(tips + '/settings', settings);

  // Change only the Worker bindings. A previously open page must fail
  // closed without a signing secret, with mixed keys, or before live opt-in.
  for (const overrides of [
    { STRIPE_WEBHOOK_SECRET: '' },
    { STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture' },
    { STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture', STRIPE_SECRET_KEY: 'sk_live_fixture' },
  ]) {
    await mf.setOptions(options(overrides));
    base = (await mf.ready).origin;
    assert.equal((await view()).platformReady, false);
    if(overrides.STRIPE_SECRET_KEY==='sk_live_fixture'){
      assert.deepEqual((await view()).tips,[]);
      assert.deepEqual(await own(tips+'/held'),[]);
    }
    assert.equal((await request(page)).open, false);
    await request(page, checkout, 503);
  }
  console.log('Tip checkout, local methods, delayed payments, signed webhooks, role checks, test isolation, moderation, refunds and disputes passed.');
} finally {
  await mf.dispose();
}
