//! Only the original connected account can refund a payment. Webhooks can
//! arrive before Stripe's POST response or in a different order, so read the
//! current list for the charge and discard superseded reads.

use super::*;

impl TipRow {
    pub(super) fn can_refund(&self, account: &AccountState) -> bool {
        matches!(self.status.as_str(), "held" | "hidden" | "shown")
            && self.paid_at.is_some()
            && self.charge.is_some()
            && self.dispute.is_none()
            && self.refund_status.is_none()
            && self.stripe_account.as_ref() == Some(&account.id)
            && self.livemode.is_some()
            && account.test_mode == Some(self.is_test())
    }

    fn record_refund(
        &self,
        summary: &mut rules::RefundSummary,
        charge: &str,
        refund: &Value,
    ) -> Result<()> {
        if refund["charge"] != charge
            || refund["livemode"]
                .as_bool()
                .is_some_and(|v| v == self.is_test())
            || !refund["currency"]
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case(&self.currency))
        {
            return Err(Error::RustError(
                "Stripe refund did not match this payment".into(),
            ));
        }
        summary
            .record(
                refund["amount"].as_i64().unwrap_or_default(),
                refund["status"].as_str().unwrap_or_default(),
            )
            .map_err(|msg| Error::RustError(msg.into()))
    }
}

impl ChannelDo {
    /// Claim the payment synchronously, before Stripe or another channel
    /// operation can run. Only refunds handled in Stripe can be partial.
    pub(super) async fn refund(
        &self,
        t: &TipRow,
        account: &AccountState,
        fraud: bool,
    ) -> Result<()> {
        let Some(charge) = &t.charge else {
            return Err(Error::RustError("No paid charge".into()));
        };
        if !account.matches_mode(&self.env) || !t.can_refund(account) || !platform_ready(&self.env)
        {
            return Err(Error::RustError("Refund unavailable".into()));
        }
        let revision = self.begin_refund(t, charge)?;
        let mut form = Form::new()
            .add("charge", charge)
            .add("amount", t.amount as i64);
        if fraud {
            form.push("reason", "fraudulent");
        }
        let (status, response) = stripe(
            &self.env,
            Method::Post,
            "/refunds",
            Some(&account.id),
            Some(&form),
            Some(&format!("refund-{}", t.id)),
        )
        .await?;
        if (200..300).contains(&status) {
            let mut summary = rules::RefundSummary::default();
            t.record_refund(&mut summary, charge, &response)?;
            return self.save_refund(t, revision, &summary);
        }
        // Another refund might have started in Stripe before this action.
        // Never translate "already refunded" into a settled full refund.
        if matches!(
            response["error"]["code"].as_str(),
            Some("charge_already_refunded" | "amount_too_large")
        ) {
            if let Some(current) = self.tip(&t.id)? {
                return self.reconcile_refunds(&current, account, charge).await;
            }
        }
        // An ambiguous network/server failure stays pending for reconciliation.
        if (400..500).contains(&status) && !matches!(status, 409 | 429) {
            self.sql.exec(
                "UPDATE tips SET status = 'refund_failed', refund_status = 'failed', note = ?
                 WHERE id = ? AND refund_revision = ? AND status = 'refund_pending'",
                vec![
                    "Stripe declined this refund. Review the payment in Stripe.".into(),
                    t.id.as_str().into(),
                    revision.into(),
                ],
            )?;
            self.tips_changed()?;
        }
        Err(Error::RustError(format!("Stripe refund returned {status}")))
    }

    /// Reconcile all refunds on the charge, including ones issued directly
    /// in Stripe. A partial refund can coexist with a failed or pending one.
    pub(super) async fn reconcile_refunds(
        &self,
        t: &TipRow,
        account: &AccountState,
        charge: &str,
    ) -> Result<()> {
        let revision = self.begin_refund(t, charge)?;
        let mut summary = rules::RefundSummary::default();
        let mut after = None;
        loop {
            let mut query = Form::new().add("charge", charge).add("limit", 100);
            if let Some(id) = &after {
                query.push("starting_after", id);
            }
            let (status, page) = stripe(
                &self.env,
                Method::Get,
                "/refunds",
                Some(&account.id),
                Some(&query),
                None,
            )
            .await?;
            if status != 200 {
                return Err(Error::RustError(format!(
                    "Stripe refund lookup returned {status}"
                )));
            }
            let refunds = page["data"]
                .as_array()
                .filter(|rows| !rows.is_empty())
                .ok_or_else(|| Error::RustError("Missing Stripe refund info".into()))?;
            for refund in refunds {
                t.record_refund(&mut summary, charge, refund)?;
            }
            if page["has_more"] != true {
                break;
            }
            let next = refunds
                .last()
                .and_then(|r| r["id"].as_str())
                .map(str::to_owned);
            if next.is_none() || next == after {
                return Err(Error::RustError("Invalid Stripe refund cursor".into()));
            }
            after = next;
        }
        self.save_refund(t, revision, &summary)
    }

    fn begin_refund(&self, t: &TipRow, charge: &str) -> Result<f64> {
        let revision = t.refund_revision + 1.0;
        self.set_tip(
            &t.id,
            "refund_revision = ?, charge = COALESCE(charge, ?), release_at = NULL,
             status = CASE WHEN status IN ('held','shown','hidden','pending','failed') THEN 'refund_pending' ELSE status END,
             refund_status = COALESCE(refund_status, 'pending')",
            vec![revision.into(), charge.into()],
        )?;
        self.tips_changed()?;
        Ok(revision)
    }

    fn save_refund(&self, t: &TipRow, revision: f64, summary: &rules::RefundSummary) -> Result<()> {
        let (state, status, amount) = summary
            .outcome(t.amount as i64)
            .ok_or_else(|| Error::RustError("Inconsistent Stripe refund amounts".into()))?;
        self.sql.exec(
            "UPDATE tips SET status = CASE WHEN status = 'disputed' THEN status ELSE ? END,
                refund_status = ?, refunded_amount = ?, note = NULL
             WHERE id = ? AND refund_revision = ?",
            vec![
                state.into(),
                status.into(),
                (amount as f64).into(),
                t.id.as_str().into(),
                revision.into(),
            ],
        )?;
        self.tips_changed()
    }
}
