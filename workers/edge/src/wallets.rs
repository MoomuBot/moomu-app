//! Verified account membership, scoped to the channel's existing points data.
//! Grouping is reversible. Each native ID retains its own ledger and unspent
//! contributions, so linking repeatedly cannot mint points or copy a balance.
use crate::channel::ChannelDo;
use moomu_core::Platform;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use worker::*;

#[derive(Deserialize)]
struct Owner {
    platform: String,
    platform_user_id: String,
    account_id: String,
}

#[derive(Serialize, Deserialize)]
struct Link {
    user_id: String,
    wallet: String,
}

#[derive(Deserialize)]
struct Key {
    value: String,
}

fn native(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !Platform::native_user_id(id).contains(':')
        && !Platform::native_user_id(id).is_empty()
        && matches!(
            Platform::of_user_id(id),
            Platform::Twitch | Platform::Kick | Platform::Youtube
        )
}

// Internal Directory operation only. Match the same ownership paths as sign-in.
// A direct login takes precedence over a channel connection. No account IDs,
// tokens or names are returned to the channel.
pub(crate) fn directory(sql: &SqlStorage, ids: Vec<String>) -> Result<Response> {
    if ids.len() > 1000 {
        return Response::error("Too many identities", 400);
    }
    let mut links = Vec::new();
    for (account, members) in groups(sql, &ids)? {
        if members.len() < 2 {
            continue;
        }
        let wallet = group_key(&account);
        for user_id in members {
            links.push(Link {
                user_id,
                wallet: wallet.clone(),
            });
        }
    }
    Response::from_json(&links)
}

pub(crate) fn group_key(account: &str) -> String {
    format!(
        "m:{}",
        moomu_core::auth::hash_secret(&format!("points/{account}"))
    )
}

/// Only the directory can associate an account with its verified native IDs.
pub(crate) fn groups(
    sql: &SqlStorage,
    ids: &[String],
) -> Result<BTreeMap<String, BTreeSet<String>>> {
    let requested: Vec<_> = ids
        .iter()
        .filter(|id| native(id))
        .map(|id| {
            (
                Platform::of_user_id(id).as_str(),
                Platform::native_user_id(id),
            )
        })
        .collect();
    let members = sql.exec(
        "WITH requested(p, uid) AS (
           SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?1)
         ), owners AS (
           SELECT i.account_id FROM requested r
             JOIN identities i ON i.platform=r.p AND i.platform_user_id=r.uid
           UNION
           SELECT home.account_id FROM requested r
             JOIN platform_links l ON l.platform=r.p AND l.platform_user_id=r.uid
             JOIN identities home ON home.platform=substr(l.channel,1,instr(l.channel,':')-1)
                 AND home.platform_user_id=substr(l.channel,instr(l.channel,':')+1)
             WHERE NOT EXISTS (SELECT 1 FROM identities i WHERE i.platform=r.p AND i.platform_user_id=r.uid)
         )
         SELECT i.platform, i.platform_user_id, i.account_id FROM owners o
           JOIN identities i ON i.account_id=o.account_id
           WHERE i.platform IN ('kick','twitch','youtube')
         UNION
         SELECT l.platform, l.platform_user_id, h.account_id FROM owners o
           JOIN identities h ON h.account_id=o.account_id
           JOIN platform_links l ON l.channel=h.platform||':'||h.platform_user_id
           WHERE l.platform IN ('kick','twitch','youtube')
             AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.platform=l.platform AND i.platform_user_id=l.platform_user_id)",
        vec![serde_json::to_string(&requested)?.into()])?.to_array::<Owner>()?;
    let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for m in members {
        if let Some(p) = Platform::parse(&m.platform) {
            let id = p.user_id(&m.platform_user_id);
            if native(&id) {
                groups.entry(m.account_id).or_default().insert(id);
            }
        }
    }
    Ok(groups)
}

impl ChannelDo {
    pub(crate) fn wallet_key(&self, id: &str) -> Result<String> {
        if !native(id) {
            return Ok(id.to_owned());
        }
        Ok(self
            .sql
            .exec(
                "SELECT wallet AS value FROM points_links WHERE user_id=?",
                vec![id.into()],
            )?
            .to_array::<Key>()?
            .into_iter()
            .next()
            .map_or_else(|| id.to_owned(), |k| k.value))
    }

    pub(crate) fn point_ids(&self, id: &str) -> Result<Vec<String>> {
        if !native(id) {
            return Ok(vec![id.to_owned()]);
        }
        let rows = self.sql.exec("SELECT user_id AS value FROM points_links
           WHERE wallet=(SELECT wallet FROM points_links WHERE user_id=?1) AND user_id != ?1 ORDER BY user_id",
            vec![id.into()])?.to_array::<Key>()?;
        Ok(std::iter::once(id.to_owned())
            .chain(rows.into_iter().map(|r| r.value))
            .collect())
    }

    /// One directory request per batch, never one request per viewer. Refresh
    /// before debits, so an unlinked connection can't reuse old permissions.
    pub(crate) async fn sync_wallets(&self, ids: &[String]) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let directory = self
            .env
            .durable_object("DIRECTORY")?
            .get_by_name("directory")?;
        for batch in ids.chunks(1000) {
            let requested: Vec<_> = batch.iter().filter(|id| native(id)).collect();
            if requested.is_empty() {
                continue;
            }
            let stamp = Date::now().as_millis() as i64;
            let mut response = crate::auth::post(&directory, "/points/links", &requested).await?;
            if response.status_code() != 200 {
                return Err(Error::RustError("Couldn't check linked accounts".into()));
            }
            let mut links: Vec<Link> = response.json().await?;
            let linked: BTreeSet<_> = links.iter().map(|l| l.user_id.clone()).collect();
            for id in requested {
                if !linked.contains(id) {
                    links.push(Link {
                        user_id: id.clone(),
                        wallet: id.clone(),
                    });
                }
            }
            self.cache_members(&links, stamp)?;
        }
        Ok(())
    }

    /// The private overview gets one signed-in membership snapshot for all
    /// channels. Avoid a second directory round trip per creator.
    pub(crate) fn snapshot_members(&self, ids: &[String], wallet: &str, stamp: i64) -> Result<()> {
        let links: Vec<_> = ids
            .iter()
            .map(|id| Link {
                user_id: id.clone(),
                wallet: if ids.len() == 1 {
                    id.clone()
                } else {
                    wallet.to_owned()
                },
            })
            .collect();
        self.cache_members(&links, stamp)
    }

    fn cache_members(&self, links: &[Link], stamp: i64) -> Result<()> {
        let records = serde_json::to_string(links)?;
        // A removed connection must leave its old group, including when
        // only the other account has made a request since disconnection.
        // Keep the check time on the now independent native ID. Deleting
        // the row would let a slower, older lookup put it straight back.
        self.sql.exec(
                "WITH fresh(uid,w) AS (SELECT json_extract(value,'$.user_id'),json_extract(value,'$.wallet') FROM json_each(?1))
                 UPDATE points_links SET wallet=user_id,checked_at=?2
                 WHERE wallet GLOB 'm:*' AND checked_at<=?2
                   AND wallet IN (SELECT w FROM fresh)
                   AND user_id NOT IN (SELECT uid FROM fresh)",
                vec![records.as_str().into(),stamp.into()])?;
        self.sql.exec(
                "INSERT INTO points_links(user_id,wallet,checked_at)
                 SELECT json_extract(value,'$.user_id'),json_extract(value,'$.wallet'),?2 FROM json_each(?1)
                 WHERE json_extract(value,'$.wallet') GLOB 'm:*'
                    OR EXISTS (SELECT 1 FROM points WHERE user_id=json_extract(value,'$.user_id'))
                    OR EXISTS (SELECT 1 FROM points_links WHERE user_id=json_extract(value,'$.user_id'))
                 ON CONFLICT(user_id) DO UPDATE SET wallet=excluded.wallet,checked_at=excluded.checked_at
                    WHERE excluded.checked_at >= checked_at AND (excluded.wallet!=wallet OR checked_at < excluded.checked_at-60000)",
                vec![records.into(),stamp.into()])?;
        Ok(())
    }

    // Upgrade inactive legacy viewers too. Bound the work on each visit, with
    // the highest balances first. A signed-in viewer never waits for a scan.
    pub(crate) async fn refresh_rankings(&self) -> Result<()> {
        let now = Date::now().as_millis() as i64;
        if self
            .config("points_checked")?
            .and_then(|s| s.parse::<i64>().ok())
            .is_some_and(|t| t > now - 60_000)
        {
            return Ok(());
        }
        let rows = self
            .sql
            .exec(
                "SELECT p.user_id,p.updated_at FROM points p LEFT JOIN points_links l USING(user_id)
             WHERE l.checked_at IS NULL OR l.checked_at < ?
             ORDER BY l.checked_at,p.balance DESC LIMIT 1000",
                vec![(now - 900_000).into()],
            )?
            .to_array::<PointActivity>()?;
        let ids: Vec<_> = rows.iter().map(|r| r.user_id.clone()).collect();
        self.sync_wallets(&ids).await?;
        for row in rows {
            self.note_points(&row.user_id, row.updated_at as i64);
        }
        self.set_config("points_checked", &now.to_string())
    }
}

#[derive(Deserialize)]
struct PointActivity {
    user_id: String,
    updated_at: f64,
}
