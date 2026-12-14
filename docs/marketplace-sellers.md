# Selling stream designs on Moomu

## Pilot

Anyone can [try the editor layouts](https://moomu.live/marketplace/sell) and change the example price. Sign in to [Seller studio](https://moomu.live/app/marketplace/sell) to make a set. A shop belongs to one account, independent of the channel currently open in the dashboard. Channel staff and connected desktop apps cannot manage it.

1. Choose the pieces to include. Alerts, a stream screen, chat and a latest supporter label can each use a layout or custom code. Preview each piece with sample events.
2. Set a public byline, title, description and price. Keep up to 12 listings. A saved draft is private. The seller must confirm distribution rights for each submission. One creator may customize and use the files on their own channels, including monetized streams. Resale and redistribution are excluded.
3. A different account with operator access checks the submission in **Review**. Check readability, matching descriptions and pieces, copied work, misleading branding, and the price. Inspect the four source tabs of each custom piece before running it. Check for unexpected network access, embedded secrets, hidden actions, obfuscated scripts, resource abuse and unsafe handling of chat. Return questionable code with actionable feedback. Approval requires confirmation of code review. A seller can withdraw a submission. Reviewers can remove published work with a reason.
4. Approved free collections appear in the public catalog. **View shop** opens the shareable shop address. Free standalone ZIPs need no sign-in. The files contain setup instructions, attribution and the usage terms. StreamElements hosts event-driven widgets. The stream screen also runs locally in OBS.
5. Saving an edit leaves the approved version available. Approval replaces it. Unpublish to take a set down before deleting it. Existing local copies remain usable. Installing a new version keeps prior customizations in the original copy.

Paid designs are private by default even after approval. Only test sellers with explicit sandbox configuration have public test offers. Buyers sign in for test checkout. Real charges and payouts are disabled in code.

## Custom code

Select the piece above **Included in the set**. Choose **Write code**, **Import files** or **Edit layout code**. Editing a layout copies its current settings into source for that piece. Other pieces can still use the visual controls. Use up to 95,000 UTF-8 bytes per piece across the four tabs. A submission can be up to 800,000 bytes of JSON.

- Import a single HTML, CSS, JS or JSON file or select all four together. The editor also recognizes HTML.txt, CSS.txt, JS.txt and FIELDS.json. Choose **StreamElements** for native event widgets to preserve their files in the download. Use the [custom widget API](https://docs.streamelements.com/overlays/custom-widget) and test the result on the target platform.
- Choose **Moomu** for code using `Moomu.fields` and `Moomu.on`. **Edit layout code** provides a working sample for each piece. The standalone export adapts supported events to StreamElements. A custom stream screen is an offline Moomu file with no event feed.
- Use one JSON object for field definitions. For example `{"title":{"type":"text","label":"Headline","value":"Starting soon"}}`. Keep fonts, graphics and scripts self-contained. Do not include secrets, private links or data from a real channel.
- Editing source stops its preview. **Run preview** uses sample events in an isolated frame. The catalog and review queue never run code while browsing. Only an approved free revision can be fetched anonymously. A paid purchase carries its own snapshot. Buyers can read the source of any code they receive.
- Seller widgets on Moomu use a separate restricted frame policy. External services have their own execution policies. A code review must consider the exported files as well as the Moomu preview.

## Proposed economics

Start with free sets and one-time USD prices from $5 to $150. The pilot rounds 10% to the nearest cent, with half cents rounded up. Leave tips, listing, free delivery and streaming controls alone. Buying a design should never be necessary to keep a stream working.

| One-time price | Moomu fee | Seller share before processing and taxes |
| ---: | ---: | ---: |
| $5 | $0.50 | $4.50 |
| $10 | $1 | $9 |
| $20 | $2 | $18 |
| $25 | $2.50 | $22.50 |

[Elgato gives makers 70%](https://docs.elgato.com/monetization/revenue-share/) and includes transaction costs in its share. [Gumroad lists 10% plus $0.50 for direct sales and 30% for discovery](https://gumroad.com/pricing) and acts as merchant of record. Their pricing covers different services. For a new catalog with unproven demand, charge the same share on seller links and discovery. Keep the price on the listing and show the designer their share as they type.

The fee is a hypothesis. A $20 sale leaves only $2 to cover Moomu’s costs. Five minutes of support at an illustrative $24/hour would consume all of it. Run a small creator pilot with a free sample, a $10 piece and a $25 coordinated set. Ask sellers to bring a design they would actually sell. Watch them import it and buyers install it in their existing tools. Track successful exports, review and support time, refunds, repeat sellers and margin by price. No traffic, revenue or conversion is assumed.

## Test payments

Use an isolated test environment and a dedicated Stripe Connect sandbox. Configure the following as Worker secrets. Never reuse tip credentials.

- `MOOMU_MARKET_STRIPE_KEY` must be an `sk_test_` key. Live keys cannot enable checkout.
- `MOOMU_MARKET_WEBHOOK_SECRET` signs the sandbox’s connected-account events sent to `/v1/marketplace/webhook`.
- `MOOMU_MARKET_TEST_ACCOUNTS` is a JSON object mapping seller IDs from **Sales** to authorized Stripe test account IDs. Only the operator controls the mapping.

Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `charge.refunded` and `charge.dispute.created`. Exercise the [direct charge](https://docs.stripe.com/connect/direct-charges) path with a separate signed-in buyer. The server checks the approved price, version and seller, reserves an order and applies the fee. Following Stripe’s [fulfillment guidance](https://docs.stripe.com/checkout/fulfillment), a redirect never grants access. A matching signed paid event grants the ordered snapshot. The buyer can retrieve it in **Purchases** even if the seller unpublishes it. Full refunds and new disputes block subsequent retrieval. Expired reservations can be released by webhook or by [retrieving the original session](https://docs.stripe.com/api/checkout/sessions/retrieve) to confirm it expired unpaid.

Verify a successful purchase, failed payment, retry, duplicate event, expiration, full refund and dispute in the sandbox before evaluating a live release. Simulated browser tests and local signatures do not establish that a Stripe account is configured.

## Before real sales

- Validate whether the editor gives independent designers enough creative freedom. Add a useful protected paid preview and buyer support path. Plan catalog and review pagination before scaling.
- Confirm the business selling to the buyer, supported regions, [merchant of record](https://docs.stripe.com/connect/merchant-of-record), fee responsibility and [tax obligations](https://docs.stripe.com/tax/connect) with the relevant advisers. Establish seller and buyer terms, intellectual property reporting, customer service, refund and dispute processes.
- Implement verified seller onboarding, account capability checks, payout status and reporting, reconciliation, partial refunds, application fee refunds and dispute resolution. Verify receipts and margins using the chosen account configuration.
- Require a deliberate production implementation and approval before taking money. No secret change can enable live payments in this pilot.
