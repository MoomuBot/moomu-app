# Launching Moomu tips

## Release decision

Each channel owner manages payments in [Tips](https://moomu.live/app/tips). For a new deployment, confirm eligibility with Stripe before enabling live keys.

Moomu uses Stripe Connect direct charges on each creator’s full-dashboard account. No Moomu application fee is added. Stripe processing charges and any applicable dispute fees still matter. Stripe [ranks eligible payment methods](https://docs.stripe.com/payments/payment-methods/dynamic-payment-methods) for each checkout, including cards, wallets, bank methods and local payment options. Currency conversions for suggestions and limits are estimates. The amount and currency shown on the payment button are the charge requested from Stripe. A viewer’s issuer may apply its own exchange rate or fees.

Tips are final and non-refundable. The checkout requires explicit acceptance of `final-v1`. Earlier tips retain their original consent records. Moomu cannot issue a tip refund, including through older Control builds. A verified processing error such as a duplicate charge, or a refund required by law, is handled in Stripe by the owner. Banks and payment providers may still reverse a charge. Moomu continues to track those changes.

Hide alert keeps the payment. Show alert releases a held alert. Open cases include bank warnings, disputes, response deadlines where available, and a timeline the owner can copy. Moomu never uploads or submits evidence automatically. Existing Stripe automation settings and earlier drafts remain in Stripe.

Public rankings are optional for each payment. The public board ranks up to eight individual released tips from the current connected account over 30 days or all time, ordered by estimated USD value at checkout. Display names do not identify accounts. Only the name, amount and actual currency are published. To honor removal requests, match the private reference in Payments and select **Remove from leaderboard**. This removes the ranking without changing the payment or the stream alert.

## Embedded account tools

- [Balance & payouts](https://moomu.live/app/tips?tab=payouts) loads Stripe’s payout history, upcoming and available funds and eligible payout controls. Open Manage account for business or bank details. These tools apply to the entire connected account, including payments outside Moomu. Stripe might ask the owner to authenticate in a popup.
- Manual payouts require a manual schedule. Instant payouts depend on Stripe eligibility and may incur a fee. Moomu never changes a schedule, bank account or payout on its own. See [Stripe payout controls](https://docs.stripe.com/connect/supported-embedded-components/balances).
- Payments opens the matching [payment details](https://docs.stripe.com/connect/supported-embedded-components/payment-details) for a current-account tip. The owner can manage disputes there. Complete history uses the Stripe payments component. Refund and capture controls are disabled in the embeds. Payment-method settings and unsupported account actions remain in Stripe.
- The signed-in owner’s browser requests a fresh, single-use [Account Session](https://docs.stripe.com/api/account_sessions/create) for each embedded section. A restricted platform key needs write access for Account Sessions. Account sessions and client secrets must never be sent in support requests, cached or logged. If access fails, check permissions and the account in Stripe. Keep the full Dashboard enabled.

## What the platform owner needs

1. **Business review.** Complete Stripe’s business, representative and bank verification for the platform. Describe the creator tipping flow and request an explicit decision on whether it is covered under [Stripe’s restricted-business rules](https://stripe.com/legal/restricted-businesses). Mention the marketplace and the points games separately. Describe actual point sources, redemptions and rewards accurately. No tip buys game entries or a cash-out here. Keep real payments disabled until Stripe confirms coverage. Do not assume approval of one product covers another.
2. **Connect.** Confirm that Stripe Connect, Accounts v2, hosted onboarding, a full creator dashboard and card processing are available in the intended launch countries. Review platform branding, support email, statement descriptors, refund policy, taxes, data retention and incident ownership with the appropriate advisers. Verify that the creator’s business name and contact details are recognizable on receipts and statements.
3. **Support.** Monitor `contact@moomu.live`. Have each creator set a public support address in **Tips → Tip page**. For a payment question, ask for the private tip reference, amount, currency and approximate time. Never ask for card numbers, security codes, credentials or an unredacted statement.
4. **Stripe events.** In Workbench create a connected-account event destination with **snapshot** payloads for `https://moomu.live/stripe/webhook`. Use the platform’s Connect destination, with the appropriate signing secret for the environment. The receiver expects a signed body with `account`, `livemode` and `data.object`. A thin event or platform-only destination does not deliver this flow. Use an API version compatible with the project’s v1 payment integration. Keep sandbox and live destinations and credentials separate.

   Subscribe to these events.

   - `account.updated`, `account.application.deauthorized`
   - `charge.succeeded`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`
   - `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`
   - `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`
   - `radar.early_fraud_warning.created`

5. **Secrets.** In Cloudflare Worker `moomu-edge` configure encrypted secrets. Keep them out of Git, screenshots and chat. These are separate from marketplace settings.

| Worker secret | What belongs there |
| --- | --- |
| `STRIPE_SECRET_KEY` | Platform secret or sufficiently scoped restricted key for the chosen environment |
| `STRIPE_PUBLISHABLE_KEY` | Matching platform publishable key |
| `STRIPE_WEBHOOK_SECRET` | Signing secret from the matching connected-account endpoint |
| `STRIPE_TIPS_LIVE` | Leave unset during testing. Only the literal value `true` with live keys permits live setup and checkout. |

The switch checks key prefixes and intent to launch. It cannot verify that credentials belong to the same Stripe platform, that events arrive or that Stripe has approved Moomu. Changing a key never converts a sandbox account into a live account.

## Local payment options

Review [payment methods for connected accounts](https://dashboard.stripe.com/settings/payment_methods/connected_accounts) in each environment. Check which methods the platform enables and which creators can manage in [their Stripe settings](https://dashboard.stripe.com/settings/payment_methods). Some require additional activation or approval. Test eligibility with the creator’s actual account country, currency, amount and device. A viewer’s local currency alone does not guarantee any particular payment method or creator onboarding in that region.

Checkout excludes installment financing, Canadian pre-authorized debits and transfers into a Stripe customer balance. Stripe currently excludes Connect from [GoPay](https://docs.stripe.com/payments/gopay) and [QRIS](https://docs.stripe.com/payments/qris). [Indonesian virtual account transfers](https://support.stripe.com/questions/stripe-indonesia-support-for-marketplaces) require an Indonesian platform and connected account.

## Sandbox acceptance before launch

Use [Stripe’s sandbox test payment methods](https://docs.stripe.com/testing) and a controlled channel. Avoid sending test alerts to a live broadcast.

- [ ] Sign in as owner. Open **Tips → Stripe & payouts**, connect a test account, complete onboarding and return to the correct channel. Confirm both payments and payouts are ready. Open an expired setup link and resume onboarding.
- [ ] Configure the page, support address, currency, range, review rules and speech. Enable test tips. Verify the test label on the actual public link. Pause tips and confirm an existing checkout fails closed.
- [ ] Try a bank redirect, a delayed debit and a failed debit. Check the private receipt after returning from the bank. Withhold the success webhook in a sandbox and check that the receipt recovers via an authenticated Stripe lookup. Only a verified captured charge can trigger an alert. Replay the event and verify the alert appears once. Verify IDR 50,000 sends 5,000,000 minor units and rejects fractional rupiah. Check the refund in the original currency.
- [ ] Confirm a successful payment, a decline, a canceled bank challenge and successful 3D Secure. Check the request amount, currency, creator account and receipt reference. Verify the signed event in Workbench and exactly one corresponding payment. Try an eligible wallet on a registered domain and compatible device. Sandbox receipt delivery can differ from live delivery.
- [ ] Hide a held alert and confirm the charge remains paid. Approve a second one and verify one alert with the intended audio. Confirm no automatic public clip is created. Test records should stay out of live totals.
- [ ] Check that legacy refund and reject actions leave a held payment unchanged. Confirm that Stripe-originated refunds, including partial and pending ones, are reflected on the dashboard and private receipt. Check editor and moderator access.
- [ ] Confirm a bank warning leaves the payment untouched and an unreleased alert held. Review the timeline and response deadline on a dispute. Confirm Stripe’s own submission settings before choosing how to respond.
- [ ] Check the support inbox, creator support link, Stripe delivery failure notifications and escalation process. Record who owns each alert.

## Go live and rollback

After the review and sandbox checks, pause test pages. Configure the live destination and matching three keys together, then set the live switch. Connect a separate, verified live creator account. In **Tips → Stripe & payouts** check payments and payouts, review the correct public handle, limits, support email and safety settings, then explicitly choose **Enable live tips**. Start with a single invited creator operationally. No creator allowlist is enforced by this switch. Monitor the first genuine customer payment, webhook delivery, settlement and payout. Use Stripe for reconciliation. Stream analytics measures alert activity and is not a payout ledger.

For an incident, choose **Pause tips** for one creator. To halt new payments across Moomu, unset the live switch and keep valid Stripe credentials and webhook signing in place. Keep managing outstanding cases in Stripe while Moomu’s financial controls are unavailable. Do not disconnect accounts as a routine pause. Old refunds and disputes for a disconnected account must be handled directly in Stripe. If a result is unknown, inspect the payment and its events in Stripe before trying anything again.

## Reference and regression checks

Stripe describes [direct charges and responsibility for refunds](https://docs.stripe.com/connect/charges), [v2 account compatibility](https://docs.stripe.com/connect/accounts-v2), [Connect webhook scope](https://docs.stripe.com/connect/webhooks?accounts-namespace=v1), [refund states](https://docs.stripe.com/refunds), [dispute responses](https://docs.stripe.com/disputes/responding) and [wallet domain registration](https://docs.stripe.com/payments/payment-methods/pmd-registration).

After building the site, run `node site/tools/tipping.mjs` and `node site/tools/game-layout.mjs` with Chromium available. After building the Worker, run `node tools/tips.mjs`. Those checks simulate Stripe. They cannot verify a real Stripe account, wallet, webhook destination, receipt, bank challenge or payout.
