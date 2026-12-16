//! Read-only reconciliation of refunds originating in Stripe, including
//! previously initiated ones. Webhooks can arrive out of order, so read the
//! current list for the charge and discard superseded reads.

use super::*;

impl TipRow {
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
    /// A partial refund can coexist with a failed or pending one.
    pub(super) async fn reconcile_refunds(
        &self,
        t: &TipRow,
        account: &AccountState,
        charge: &str,
    ) -> Result<()> {
        let revision = self.begin_reconciliation(t, charge)?;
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

    fn begin_reconciliation(&self, t: &TipRow, charge: &str) -> Result<f64> {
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
