//! One pending Mines board and one pending Crash flight per channel and
//! viewer. The synchronous settlement path is shared by the alarm and page.
use super::{actor, Board, ChannelDo, Flight, Viewer};
use moomu_core::games::arcade::FlightView;
use serde::Deserialize;
use worker::*;

#[derive(Deserialize)]
struct CrashRow {
    user_id: String,
    due: Option<f64>,
    body: String,
}

#[derive(Deserialize)]
struct Deadline {
    due: f64,
}

impl ChannelDo {
    pub(super) fn mine_board(&self, id: &str) -> Result<Option<Board>> {
        self.config(&format!("mines:{id}"))?
            .map(|raw| serde_json::from_str(&raw).map_err(Into::into))
            .transpose()
    }

    pub(super) fn keep_board(&self, id: &str, board: &Board) -> Result<()> {
        // Capture the exact whole-point amount collectible at this pick so
        // switching off the game can settle every viewer in one SQL statement.
        let mut saved = serde_json::to_value(board)?;
        saved["back"] = board.active().back.into();
        self.set_config(&format!("mines:{id}"), &serde_json::to_string(&saved)?)
    }

    pub(super) fn end_board(&self, v: &Viewer, bet: i64, back: i64, now: i64) -> Result<()> {
        let changed = self
            .sql
            .exec(
                "DELETE FROM config WHERE key = ?",
                vec![format!("mines:{}", v.id).into()],
            )?
            .rows_written();
        if changed != 0 && back > 0 {
            self.change_points(&actor(v), back, bet, "Mines", now)?;
        }
        Ok(())
    }

    /// Return unplayed stakes or collect safe picks for every account, even
    /// if its browser is closed. As in change_points, only profit is earned.
    /// Consume the board, pay it and write the ledger in the same DELETE.
    pub(crate) fn close_mine_boards(&self, now: i64) -> Result<()> {
        if self
            .sql
            .exec(
                "SELECT key FROM config WHERE key GLOB 'mines:*' LIMIT 1",
                None,
            )?
            .raw()
            .next()
            .transpose()?
            .is_none()
        {
            return Ok(());
        }
        self.sql.exec(&format!(
            "CREATE TRIGGER IF NOT EXISTS settle_mine_board AFTER DELETE ON config
             WHEN old.key GLOB 'mines:*' AND EXISTS (SELECT 1 FROM points WHERE user_id = substr(old.key,7))
             BEGIN
                UPDATE points SET balance = balance + COALESCE(json_extract(old.value,'$.back'),json_extract(old.value,'$.bet')),
                   earned = earned + MAX(0, COALESCE(json_extract(old.value,'$.back'),0) - json_extract(old.value,'$.bet')),
                   updated_at = {now} WHERE user_id = substr(old.key,7);
                INSERT INTO points_ledger(user_id,delta,reason,at)
                   VALUES(substr(old.key,7),COALESCE(json_extract(old.value,'$.back'),json_extract(old.value,'$.bet')),'Mines',{now});
             END"
        ), None)?;
        let settled = self
            .sql
            .exec("DELETE FROM config WHERE key GLOB 'mines:*'", None);
        self.sql.exec("DROP TRIGGER settle_mine_board", None)?;
        settled?;
        Ok(())
    }

    pub(super) fn start_flight(&self, id: &str, flight: &Flight) -> Result<()> {
        self.sql.exec(
            "INSERT INTO page_crash (user_id,due,body) VALUES (?,?,?)
             ON CONFLICT(user_id) DO UPDATE SET due=excluded.due,body=excluded.body",
            vec![
                id.into(),
                flight.due().into(),
                serde_json::to_string(flight)?.into(),
            ],
        )?;
        Ok(())
    }

    pub(crate) fn next_flight_at(&self) -> Result<Option<i64>> {
        let rows = self
            .sql
            .exec(
                "SELECT due FROM page_crash WHERE due IS NOT NULL ORDER BY due LIMIT 1",
                None,
            )?
            .to_array::<Deadline>()?;
        Ok(rows.first().map(|r| r.due as i64))
    }

    /// Bound work in an alarm. Any remaining due flights schedule the next alarm.
    pub(crate) fn settle_flights(&self, now: i64) -> Result<()> {
        let due = self
            .sql
            .exec(
                "SELECT user_id,due,body FROM page_crash WHERE due <= ? ORDER BY due LIMIT 100",
                vec![now.into()],
            )?
            .to_array::<CrashRow>()?;
        for row in due {
            let flight = serde_json::from_str::<Flight>(&row.body)?;
            let result = flight.view(now);
            self.finish_flight(&row.user_id, &result, now)?;
        }
        Ok(())
    }

    /// A null due date replaces the hidden round with its immutable public
    /// receipt. Retries and racing tabs can read that result but cannot pay twice.
    fn finish_flight(&self, id: &str, receipt: &FlightView, now: i64) -> Result<()> {
        let changed = self
            .sql
            .exec(
                "UPDATE page_crash SET due=NULL, body=? WHERE user_id=? AND due IS NOT NULL",
                vec![serde_json::to_string(receipt)?.into(), id.into()],
            )?
            .rows_written();
        if changed != 0 && receipt.back != 0 {
            if let Some(v) = self.viewer(id)? {
                self.change_points(&actor(&v), receipt.back, receipt.bet, "Crash", now)?;
            }
        }
        Ok(())
    }

    /// A page request can see the deadline before the alarm runs.
    pub(super) fn flight(&self, id: &str, now: i64) -> Result<Option<FlightView>> {
        let row = self
            .sql
            .exec(
                "SELECT user_id,due,body FROM page_crash WHERE user_id=?",
                vec![id.into()],
            )?
            .to_array::<CrashRow>()?
            .into_iter()
            .next();
        let Some(row) = row else {
            return Ok(None);
        };
        if row.due.is_none() {
            return Ok(Some(serde_json::from_str(&row.body)?));
        }
        let flight = serde_json::from_str::<Flight>(&row.body)?;
        let receipt = flight.view(now);
        if receipt.outcome.is_some() {
            self.finish_flight(id, &receipt, now)?;
        }
        Ok(Some(receipt))
    }

    pub(super) fn collect_flight(
        &self,
        id: &str,
        receipt: &mut FlightView,
        now: i64,
    ) -> Result<()> {
        if receipt.collect() {
            self.finish_flight(id, receipt, now)?;
        }
        Ok(())
    }
}
