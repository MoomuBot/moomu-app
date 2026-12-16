# Who should be able to return a tip?

**Release decision** — Tips are final. The product decision supersedes the earlier recommendation below to keep an owner refund button. Moomu no longer initiates refunds or prepares evidence, including for old opt-ins. Use Show and Hide for stream moderation. See [the current operating guide](tipping-launch.md) for exceptional payment errors, embedded Stripe tools and permissions.

## Where the money moves

Moomu creates a PaymentIntent on the connected account. New accounts request the full Stripe Dashboard and set both `fees_collector` and `losses_collector` to `stripe`. Verify the actual account configuration before relying on this for older accounts. With that configuration, refunds and disputes debit the creator’s balance, and the creator pays dispute fees. Stripe taking responsibility for unrecoverable negative balances does not reimburse the creator for ordinary refunds or chargebacks. [Charge types](https://docs.stripe.com/connect/charges), [dispute fee payer](https://docs.stripe.com/connect/disputes) and [negative balances](https://docs.stripe.com/connect/risk-management) explain the distinction.

| Decision | Who should control it | What Moomu should do |
| --- | --- | --- |
| A paid alert contains abuse | Owner, editor or moderator | Show or hide the alert. Filtering TTS or hiding a message keeps the payment. |
| A viewer accidentally tipped twice | Owner | Confirm the exact full amount, currency, recipient and reference from the payment details. Refund to the original method. |
| A partial refund, an open dispute, a failed refund or a different Stripe account | Owner in Stripe | Link to the matching Stripe record and reflect its current status. Never encourage a second refund during reconciliation. |
| Future unwanted tips | Owner | Keep the channel block action separate from a refund or fraud report. |
| Viewer wants their money back | Viewer contacts creator | Put a private support path beside the receipt reference. Never ask for card details in chat. |

Removing in-app refunds would add friction while the owner would retain the same power in Stripe. An accidental duplicate is a common reason to keep the shortcut. [Ko-fi](https://help.ko-fi.com/hc/en-us/articles/7733731935773-How-to-issue-a-refund) also handles full refunds in the creator dashboard and directs partial refunds to the provider. Ordinary processing fees generally stay with Stripe. A refund can be pending or fail, and a completed alert cannot be taken back. See [Stripe refunds](https://docs.stripe.com/refunds).

The web dashboard already separates these powers. The server checks payment state, original account, mode, prior refunds and disputes, and uses an idempotency key. Control still offers **Show / Refund** and sends the legacy `reject` action. The server denies that action to non-owners. Change Control to **Show / Hide** and link the owner to payment details for refunds. Do not reinterpret `reject` as Hide while older clients still label it Refund.

## Automatically refund fraud warnings

**Replace the switch with a high-priority review item.** The current switch defaults off, but enabling it allows a full refund at any eligible amount. Stripe’s [actionable flag](https://docs.stripe.com/api/radar/early_fraud_warnings/object) means the charge has no dispute and has not been fully refunded. It gives no probability of fraud. A warning can arrive after other events, and a refund does not erase the warning.

The benefit is speed, especially for a small tip where the potential dispute fee exceeds the payment. The downsides are irrevocably returning legitimate money, retained processing fees and the current integration’s hidden side effect. Moomu sets `reason=fraudulent` on automated refunds. [Stripe documents](https://docs.stripe.com/api/refunds/create) that this also adds the associated card and email to block lists. Reserve that report for a deliberate, informed decision.

Show the warning, payment amount and any applicable fee known for that specific account. Offer **Review in Stripe** and **Refund** with normal confirmation. Keep the automatic hold on unreleased alerts. If enough creators later want automation, require explicit opt-in, a per-currency ceiling and current charge and warning checks. Skip disputed, refunded and ambiguous cases. Do not infer confirmed fraud. [Stripe’s analysis](https://docs.stripe.com/disputes/how-disputes-work) favors proactive refunds most at or below the applicable dispute fee. There is no universal dollar cutoff.

## Prepare dispute evidence

**Keep the preparation and remove the automatic upload.** Moomu can supply facts Stripe may lack, especially the exact consent shown, when the viewer accepted, the payment reference, and any confirmed overlay completion. Never treat a display name as identity, or playback as proof the cardholder authorized the tip.

Currently, a new actionable dispute with no evidence on the event snapshot can trigger an upload of those facts and purchase IP with [`submit=false`](https://docs.stripe.com/api/disputes/update). That stages evidence. An existing Stripe automation can still affect what is eventually sent. In particular, [Smart Disputes](https://docs.stripe.com/disputes/set-up-smart-disputes) can prioritize manual evidence over a reason-specific response when auto-response is enabled. Eligibility and account configuration vary. A stale webhook can also miss a draft created after the snapshot.

Show a private timeline per case with its reason, response deadline, amount, current status and a link to the matching dispute. Keep open cases above the 200-payment history cutoff. Offer **Copy timeline** without raw IP by default. Leave evidence selection, submission and acceptance to the owner in Stripe. If a draft export is added later, re-read the dispute, check existing evidence and automation immediately before writing, and distinguish drafted, submitted, failed and closed states.

## Evidence to collect before adding more automation

Track review time, warning-to-dispute rate for payments that were kept, amount by currency, actual fees, and missed deadlines. Segment by method and region. Refunded payments cannot tell us how many disputes we prevented. Do not infer an optimal threshold or a higher win rate without outcome data.

Implementation reviewed in `workers/edge/src/tips.rs`, `workers/edge/src/tips/refunds.rs`, `crates/moomu-core/src/team.rs`, `site/src/app/dash/tips/` and Moomu Control’s `app/src/app/home.rs` and `app/src/backend.rs`.
