//! A receipt remembers how much a service has already contributed to a
//! native identity. It is never queried as a balance, even after unlinking.
use crate::channel::ChannelDo;
use moomu_core::event::Actor;
use worker::*;

/// Record actual credits from older versions before the rolling ledger can
/// discard them. Earlier imports only credited the gap to the source amount.
/// Do not award anything on upgrade or guess a missing historical balance.
pub(crate) fn seed_previous_credits(sql: &SqlStorage) -> Result<()> {
    #[derive(serde::Deserialize)]
    struct Marker {
        _done: f64,
    }
    if !sql
        .exec(
            "SELECT 1 AS _done FROM config WHERE key='points_receipts_v1'",
            None,
        )?
        .to_array::<Marker>()?
        .is_empty()
    {
        return Ok(());
    }
    sql.exec(
        "INSERT OR IGNORE INTO points_imports(user_id,source,highest,applied_at)
         SELECT user_id, CASE lower(trim(substr(reason,15)))
                  WHEN 'your old bot' THEN 'file' ELSE lower(trim(substr(reason,15))) END AS source,
                SUM(delta), MAX(at)
         FROM points_ledger WHERE reason GLOB 'Imported from *' AND delta > 0
         GROUP BY user_id,source",
        None,
    )?;
    sql.exec(
        "INSERT OR IGNORE INTO config(key,value) VALUES ('points_receipts_v1','1')",
        None,
    )?;
    Ok(())
}

impl ChannelDo {
    /// Add only the increase over the last source snapshot. Spending, earning,
    /// linking accounts or replaying a smaller export cannot reset a receipt.
    pub(crate) async fn merge_points(
        &self,
        label: &str,
        users: Vec<(Actor, i64)>,
    ) -> Result<usize> {
        if users.is_empty() {
            return Ok(0);
        }
        let mut source = label.trim().to_ascii_lowercase();
        if source.is_empty() || source == "your old bot" {
            source = "file".into();
        }
        let ids: Vec<_> = users.iter().map(|(actor, _)| actor.id.clone()).collect();
        self.sync_wallets(&ids).await?;
        let now = Date::now().as_millis() as i64;
        // The conditional update and its trigger are one SQLite statement.
        // If either the credit or ledger insert fails, the receipt also rolls
        // back. No separate pool of funds or second pass over linked aliases.
        self.sql.exec(
            "CREATE TRIGGER IF NOT EXISTS apply_point_receipt
             AFTER UPDATE OF highest ON points_imports WHEN NEW.highest > OLD.highest
             BEGIN
                UPDATE points SET balance=balance+(NEW.highest-OLD.highest),
                                  earned=earned+(NEW.highest-OLD.highest),
                                  updated_at=NEW.applied_at
                 WHERE user_id=NEW.user_id;
                INSERT INTO points_ledger(user_id,delta,reason,at)
                VALUES (NEW.user_id,NEW.highest-OLD.highest,'Starting points',NEW.applied_at);
             END",
            None,
        )?;
        let mut done = 0;
        for (who, amount) in users {
            if amount <= 0 || amount > 9_007_199_254_740_991 {
                continue;
            }
            let id = who.id.as_str();
            // An old export must never rename a known viewer.
            self.sql.exec(
                "INSERT OR IGNORE INTO points(user_id,login,name,updated_at) VALUES(?,?,?,?)",
                vec![
                    id.into(),
                    who.login.as_str().into(),
                    who.display_name.as_str().into(),
                    now.into(),
                ],
            )?;
            self.sql.exec(
                "INSERT OR IGNORE INTO points_imports(user_id,source) VALUES(?,?)",
                vec![id.into(), source.as_str().into()],
            )?;
            let changed = self.sql.exec(
                "UPDATE points_imports SET highest=?3, applied_at=?4
                 WHERE user_id=?1 AND source=?2 AND highest < ?3
                   AND ?3-highest <= 9007199254740991 -
                       (SELECT MAX(balance,earned) FROM points WHERE user_id=?1)",
                vec![id.into(), source.as_str().into(), amount.into(), now.into()],
            )?;
            if changed.rows_written() > 0 {
                self.note_points(id, now);
                done += 1;
            }
        }
        Ok(done)
    }
}
