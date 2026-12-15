//! A linked balance is the sum of the viewer's native rows. Never replace a
//! public identity with a wallet id or with a name from a different platform.
use super::{on_platform, ChannelDo, Platform, Viewer, ViewerList, ViewerRow};
use serde::Deserialize;
use worker::*;

/// The input id always participates, including before any directory lookup.
/// A wallet key supplied in a URL cannot be used to look up its members.
pub(super) const MEMBERS: &str = "SELECT ?1 UNION ALL
    SELECT user_id FROM points_links
    WHERE wallet = (SELECT wallet FROM points_links WHERE user_id = ?1) AND user_id != ?1";

#[derive(Deserialize)]
struct Identity {
    user_id: String,
}

impl ChannelDo {
    pub(crate) fn viewer(&self, user_id: &str) -> Result<Option<Viewer>> {
        Ok(self
            .sql
            .exec(
                &format!(
                    "SELECT ?1 AS user_id,
                 COALESCE(MAX(CASE WHEN p.user_id = ?1 THEN login END), '') AS login,
                 COALESCE(MAX(CASE WHEN p.user_id = ?1 THEN name END), '') AS name,
                 SUM(balance) AS balance, SUM(earned) AS earned
             FROM points p WHERE p.user_id IN ({MEMBERS}) HAVING COUNT(*) > 0"
                ),
                vec![user_id.into()],
            )?
            .to_array::<ViewerRow>()?
            .into_iter()
            .next()
            .map(Viewer::from))
    }

    /// Prefer the exact login on this chat's platform, then the most recent.
    pub(crate) fn viewer_by_login(
        &self,
        login: &str,
        prefer: Option<Platform>,
    ) -> Result<Option<Viewer>> {
        let first = prefer.map_or("1 = 0", on_platform);
        let rows = self
            .sql
            .exec(
                &format!(
                    "SELECT user_id FROM points WHERE login = ?
                 ORDER BY ({first}) DESC, updated_at DESC, user_id LIMIT 1"
                ),
                vec![login.into()],
            )?
            .to_array::<Identity>()?;
        match rows.first() {
            Some(r) => self.viewer(&r.user_id),
            None => Ok(None),
        }
    }

    /// The acting row is already present. Compute all deductions from the
    /// same snapshot and apply them in one statement. In spending order, a
    /// row keeps at most the running balance left after the requested cost.
    pub(super) fn spend_points(&self, id: &str, cost: i64) -> Result<()> {
        self.sql.exec(&format!(
            "WITH funds AS MATERIALIZED (
                SELECT user_id, SUM(balance) OVER (ORDER BY (user_id = ?1) DESC, user_id) AS available
                FROM points WHERE user_id IN ({MEMBERS}) AND balance > 0
             )
             UPDATE points AS p SET balance = MIN(p.balance, MAX(0, funds.available - ?2))
             FROM funds WHERE p.user_id = funds.user_id AND funds.available - p.balance < ?2"
        ), vec![id.into(),cost.into()])?;
        Ok(())
    }

    /// Start from the native count and correct only groups with verified
    /// links. The common case of an unlinked viewer needs no grouping.
    pub(super) fn wallet_count(&self) -> Result<i64> {
        self.count(
            "SELECT (SELECT COUNT(*) FROM points) - COUNT(*) + COUNT(DISTINCT l.wallet) AS n
             FROM points_links l JOIN points p USING(user_id) WHERE l.wallet GLOB 'm:*'",
            vec![],
        )
    }

    pub(crate) fn rank(&self, balance: i64) -> Result<i64> {
        // Keep the native range count on points_balance. Subtract the linked
        // identities counted by it, and add the qualifying wallets once.
        self.count(
            "SELECT 1 + (SELECT COUNT(*) FROM points WHERE balance > ?1)
                 + COALESCE(SUM((total > ?1) - above), 0) AS n
             FROM (SELECT SUM(balance) AS total, SUM(balance > ?1) AS above
                   FROM points_links l JOIN points p USING(user_id)
                   WHERE l.wallet GLOB 'm:*' GROUP BY l.wallet)",
            vec![balance.into()],
        )
    }

    /// Use the points_balance index for unlinked accounts. A filter selects
    /// which name to show for a wallet, never which points to add up.
    fn wallet_page(
        &self,
        pattern: Option<&str>,
        on: Option<Platform>,
        minimum: i64,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Viewer>> {
        let only = on.map_or("1", on_platform);
        let filter = if pattern.is_some() {
            format!("({only}) AND (login LIKE ?1 ESCAPE '\\' OR lower(name) LIKE ?1 ESCAPE '\\')")
        } else {
            only.to_string()
        };
        let rows = self.sql.exec(&format!(
            "WITH single AS (
                 SELECT user_id, login, name, balance, earned, updated_at
                 FROM points p WHERE balance >= ?2 AND ({filter})
                    AND NOT EXISTS (SELECT 1 FROM points_links l
                        WHERE l.user_id = p.user_id AND l.wallet GLOB 'm:*')
                 ORDER BY balance DESC, updated_at, user_id LIMIT ?3 + ?4
             ), linked AS (
                 SELECT user_id, login, name, updated_at, ({filter}) AS matches,
                    SUM(balance) OVER (PARTITION BY wallet) AS balance,
                    SUM(earned) OVER (PARTITION BY wallet) AS earned,
                    ROW_NUMBER() OVER (PARTITION BY wallet
                        ORDER BY ({filter}) DESC, (name != '') DESC, updated_at DESC, user_id) AS preferred
                 FROM points_links l JOIN points p USING(user_id) WHERE wallet GLOB 'm:*'
             )
             SELECT * FROM single
             UNION ALL
             SELECT user_id, login, name, balance, earned, updated_at FROM linked
             WHERE preferred = 1 AND matches AND balance >= ?2
             ORDER BY balance DESC, updated_at, user_id LIMIT ?3 OFFSET ?4"
        ), vec![pattern.unwrap_or_default().into(),minimum.into(),limit.into(),offset.into()])?;
        Ok(rows
            .to_array::<ViewerRow>()?
            .into_iter()
            .map(Viewer::from)
            .collect())
    }

    /// Chat and the public page both use the same competition ranks as rank().
    pub(crate) fn wallet_top(&self, limit: i64) -> Result<Vec<(i64, Viewer)>> {
        let mut rank = 0;
        let mut previous = None;
        Ok(self
            .wallet_page(None, None, 1, limit, 0)?
            .into_iter()
            .enumerate()
            .map(|(i, v)| {
                if previous != Some(v.balance) {
                    rank = i as i64 + 1;
                    previous = Some(v.balance);
                }
                (rank, v)
            })
            .collect())
    }

    /// Keep exact public matches on points_login and points_name. The public
    /// response shows only the matched identity, even for linked aliases.
    pub(crate) fn wallet_search(&self, login: &str, name: &str) -> Result<Vec<Viewer>> {
        let matches = self
            .sql
            .exec(
                "SELECT user_id FROM (
                 SELECT user_id, login, updated_at, ROW_NUMBER() OVER (
                    PARTITION BY COALESCE(l.wallet,p.user_id)
                    ORDER BY (login = ?1) DESC, updated_at DESC, user_id) AS preferred
                 FROM points p LEFT JOIN points_links l USING(user_id)
                 WHERE p.rowid IN (SELECT rowid FROM points WHERE login = ?1
                    UNION SELECT rowid FROM points WHERE name = ?2 COLLATE NOCASE)
             ) WHERE preferred = 1 ORDER BY (login = ?1) DESC, updated_at DESC, user_id LIMIT 10",
                vec![login.into(), name.into()],
            )?
            .to_array::<Identity>()?;
        let mut result = Vec::with_capacity(matches.len());
        for m in matches {
            if let Some(v) = self.viewer(&m.user_id)? {
                result.push(v);
            }
        }
        Ok(result)
    }

    pub(crate) fn loyalty_viewers(
        &self,
        q: &str,
        on: Option<Platform>,
        limit: i64,
        offset: i64,
    ) -> Result<ViewerList> {
        let query = q.trim().trim_start_matches('@').to_lowercase();
        let pattern = (!query.is_empty()).then(|| {
            format!(
                "%{}%",
                query
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            )
        });
        let viewers = self.wallet_page(pattern.as_deref(), on, 0, limit, offset)?;
        let total = if pattern.is_none() && on.is_none() {
            self.wallet_count()?
        } else {
            let only = on.map_or("1", on_platform);
            self.count(
                &format!(
                    "SELECT COUNT(DISTINCT COALESCE(l.wallet,p.user_id)) AS n
                 FROM points p LEFT JOIN points_links l USING(user_id)
                 WHERE ({only}) AND (login LIKE ?1 ESCAPE '\\' OR lower(name) LIKE ?1 ESCAPE '\\')"
                ),
                vec![pattern.as_deref().unwrap_or("%").into()],
            )?
        };
        Ok(ViewerList { viewers, total })
    }
}
