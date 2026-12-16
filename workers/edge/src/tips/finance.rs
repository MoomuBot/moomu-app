//! Single-use Stripe Connect sessions. The browser chooses a surface, never a
//! destination account, bank, payout amount, session policy or platform key.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Surface {
    Payouts,
    Payments,
    PaymentDetails,
    AccountManagement,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionRequest {
    surface: Surface,
    reviewed_account: String,
    test_mode: bool,
}

impl Surface {
    fn component(&self) -> &'static str {
        match self {
            Self::Payouts => "payouts",
            Self::Payments => "payments",
            Self::PaymentDetails => "payment_details",
            Self::AccountManagement => "account_management",
        }
    }

    fn form(&self, account: &str) -> Form {
        let component = self.component();
        let mut form = Form::new()
            .add("account", account)
            .add(&format!("components[{component}][enabled]"), true);
        let mut feature = |name: &str, on: bool| {
            form.push(&format!("components[{component}][features][{name}]"), on);
        };
        match self {
            // Stripe authenticates the account holder and determines eligibility.
            // Enabling the controls doesn't request a payout or change the schedule.
            Self::Payouts => {
                feature("standard_payouts", true);
                feature("instant_payouts", true);
                feature("edit_payout_schedule", true);
                feature("external_account_collection", true);
            }
            Self::Payments | Self::PaymentDetails => {
                feature("capture_payments", false);
                feature("refund_management", false);
                feature("dispute_management", true);
            }
            Self::AccountManagement => feature("external_account_collection", true),
        }
        form
    }
}

impl ChannelDo {
    pub(crate) async fn tips_stripe_session(&self, mut req: Request) -> Result<Response> {
        let Ok(input) = req.json::<SessionRequest>().await else {
            return error("Choose a Stripe section to open.", 400);
        };
        let current = || -> Result<Option<AccountState>> {
            Ok(self.stripe_account()?.filter(|account| {
                account.matches_mode(&self.env)
                    && account.stripe_status != "disconnected"
                    && input.test_mode == test_mode(&self.env)
                    && account.id == input.reviewed_account
                    && account.id.starts_with("acct_")
            }))
        };
        if !platform_ready(&self.env) {
            return error("Stripe is unavailable right now.", 503);
        }
        let Some(account) = current()? else {
            return error("The connected account changed. Refresh Tips.", 409);
        };
        // This is a platform-level API call. Do not send a Stripe-Account header
        // or reuse an idempotency key across client secret refreshes.
        let result = stripe(
            &self.env,
            Method::Post,
            "/account_sessions",
            None,
            Some(&input.surface.form(&account.id)),
            None,
        )
        .await;
        if current()?.is_none() {
            return error("The connected account changed. Refresh Tips.", 409);
        }
        let Ok((status, session)) = result else {
            return error("Couldn’t reach Stripe. Try again in a moment.", 502);
        };
        if !(200..300).contains(&status) {
            // Never log the session body, credentials, or raw Stripe messages.
            console_warn!(
                "Stripe account session for {} returned {status}",
                input.surface.component()
            );
            return match status {
                401 | 403 => error(
                    "Stripe hasn’t granted access to this section in Moomu.",
                    403,
                ),
                429 => error("Stripe is busy. Try again in a minute.", 429),
                400 => error("This section isn’t available for this Stripe account.", 422),
                _ => error("Stripe couldn’t open this section. Try again shortly.", 502),
            };
        }
        let Some(secret) = session["client_secret"].as_str().filter(|s| !s.is_empty()) else {
            return error("Stripe didn’t return a usable session.", 502);
        };
        if session["object"] != "account_session"
            || session["account"] != account.id
            || session["livemode"] != !input.test_mode
            || session["components"][input.surface.component()]["enabled"] != true
        {
            return error("Stripe could not verify this account session.", 502);
        }
        let mut reply = Response::from_json(&json!({
            "publishableKey": self.env.secret("STRIPE_PUBLISHABLE_KEY")?.to_string(),
            "clientSecret": secret,
        }))?;
        reply
            .headers_mut()
            .set("Cache-Control", "private, no-store")?;
        Ok(reply)
    }
}
