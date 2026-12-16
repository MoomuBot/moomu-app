//! A public entry represents one released tip. Display names are unverified,
//! so grouping payments by name could attribute them to someone else.
use super::*;

// The owner's payment history must include the same rows even when an
// all-time leader no longer appears among the 200 most recent payments.
pub(super) const RANKED: &str = "FROM tips
    WHERE stripe_account = ? AND livemode = 1 AND policy = 'final-v1'
      AND leaderboard_usd IS NOT NULL AND paid_at >= ?
      AND status = 'shown' AND event_seq IS NOT NULL AND blocked = 0
      AND dispute IS NULL AND refund_status IS NULL AND refunded_amount = 0
      AND COALESCE(risk, '') <> 'warning'
    ORDER BY leaderboard_usd DESC, paid_at, id LIMIT 8";

#[derive(Deserialize)]
struct PublicTip {
    name: String,
    amount: f64,
    currency: String,
}

impl ChannelDo {
    pub(super) fn tip_leaderboard(
        &self,
        settings: &TipSettings,
        account: Option<&AccountState>,
    ) -> Result<Value> {
        let Some(account) = account.filter(|_| !test_mode(&self.env) && platform_ready(&self.env))
        else {
            return Ok(Value::Null);
        };
        // Only new payments with a separate, explicit opt-in get a ranking
        // value. Compare rough USD equivalents, display the actual currency.
        let top = |since: i64| -> Result<Vec<Value>> {
            let rows = self
                .sql
                .exec(
                    &format!("SELECT name, amount, currency {RANKED}"),
                    vec![account.id.as_str().into(), since.into()],
                )?
                .to_array::<PublicTip>()?;
            Ok(rows
                .into_iter()
                .filter_map(|r| {
                    let currency = rules::currency(&r.currency)?;
                    let name = if settings.unsafe_tip_text(&r.name) {
                        moomu_core::blocklist::SOMEONE
                    } else {
                        &r.name
                    };
                    Some(json!({
                        "name": name,
                        "currency": currency.code,
                        "amount": rules::from_minor(r.amount as i64, currency)
                    }))
                })
                .collect())
        };
        Ok(json!({ "all": top(0)?, "month": top(now() - 30 * 86_400_000)? }))
    }

    pub(crate) fn public_tip_leaderboard(&self) -> Result<Response> {
        let open = self.tips_open()?;
        let account = self.stripe_account()?.filter(|_| open);
        let mut res =
            Response::from_json(&self.tip_leaderboard(&self.tip_settings()?, account.as_ref())?)?;
        res.headers_mut().set("Cache-Control", "no-store")?;
        Ok(res)
    }
}
