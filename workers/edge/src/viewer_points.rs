//! A viewer can find their recent creators without running a channel. The
//! directory keeps only a bounded list of verified account/channel pairs.
//! Balances and history always come from the creator's own channel object.
use crate::{auth, channel::ChannelDo, wallets};
use futures_util::{stream, StreamExt};
use moomu_core::Platform;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};
use worker::*;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS viewer_point_channels (
    account_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, channel)
);
CREATE INDEX IF NOT EXISTS viewer_point_creator ON viewer_point_channels(channel);
";

const KEEP: i64 = 12;
const HISTORY: usize = 10;
pub(crate) type Pending = Rc<RefCell<BTreeMap<String, i64>>>;

#[derive(Deserialize, Serialize)]
pub(crate) struct Activity {
    channel: String,
    people: Vec<(String, i64)>,
}

impl ChannelDo {
    /// Scheduling one task per synchronous batch keeps even a full watch
    /// payment off the critical path. A missed update can be recovered by a
    /// ranking refresh or a manual @handle lookup.
    pub(crate) fn note_points(&self, id: &str, at: i64) {
        if id.is_empty() || at <= 0 {
            return;
        }
        let mut pending = self.point_activity.borrow_mut();
        let start = pending.is_empty();
        let last = pending.entry(id.to_owned()).or_default();
        *last = (*last).max(at);
        if !start {
            return;
        }
        let Some(key) = self.key().filter(|k| crate::valid_key(k)) else {
            pending.clear();
            return;
        };
        let Ok(dir) = self
            .env
            .durable_object("DIRECTORY")
            .and_then(|ns| ns.get_by_name("directory"))
        else {
            pending.clear();
            return;
        };
        drop(pending);
        let queue = self.point_activity.clone();
        self.state.wait_until(async move {
            let people: Vec<_> = std::mem::take(&mut *queue.borrow_mut())
                .into_iter()
                .collect();
            for chunk in people.chunks(1000) {
                let body = Activity {
                    channel: key.clone(),
                    people: chunk.to_vec(),
                };
                // During a rolling upgrade the prior directory may not yet
                // serve this endpoint. It cannot block a game or a payment.
                let sent = auth::post(&dir, "/points/activity", &body).await;
                if !matches!(sent, Ok(res) if res.status_code() == 204) {
                    return;
                }
            }
        });
    }
}

#[derive(Deserialize)]
struct AccountRow {
    account_id: String,
}

/// Only channel-internal activity reaches this route. Do not build an
/// audience graph for chatters who have never signed in.
pub(crate) fn record(sql: &SqlStorage, activity: Activity) -> Result<Response> {
    if activity.people.len() > 1000 || !crate::valid_key(&activity.channel) {
        return Response::error("Invalid activity", 400);
    }
    let by_id: BTreeMap<_, _> = activity.people.into_iter().collect();
    let ids: Vec<_> = by_id.keys().cloned().collect();
    let mut rows = Vec::new();
    for (account, members) in wallets::groups(sql, &ids)? {
        if let Some(at) = members.iter().filter_map(|m| by_id.get(m)).max() {
            rows.push((account, *at));
        }
    }
    if !rows.is_empty() {
        // Register one channel per account regardless of how many identities
        // were paid together. No bumps from simply visiting the viewer page.
        let changed: Vec<AccountRow> = sql
            .exec(
                "INSERT INTO viewer_point_channels(account_id,channel,updated_at)
             SELECT json_extract(value,'$[0]'),?2,json_extract(value,'$[1]') FROM json_each(?1)
             WHERE EXISTS(SELECT 1 FROM public_profiles WHERE channel=?2)
             ON CONFLICT(account_id,channel) DO UPDATE SET updated_at=excluded.updated_at
             WHERE excluded.updated_at>updated_at
             RETURNING account_id",
                vec![
                    serde_json::to_string(&rows)?.into(),
                    activity.channel.into(),
                ],
            )?
            .to_array()?;
        if !changed.is_empty() {
            let accounts: Vec<_> = changed.into_iter().map(|r| r.account_id).collect();
            sql.exec("DELETE FROM viewer_point_channels WHERE rowid IN (
                   SELECT row_id FROM (
                     SELECT rowid AS row_id, ROW_NUMBER() OVER
                         (PARTITION BY account_id ORDER BY updated_at DESC,channel) AS position
                     FROM viewer_point_channels WHERE account_id IN (SELECT value FROM json_each(?1))
                   ) WHERE position>?2
                 )",vec![serde_json::to_string(&accounts)?.into(),KEEP.into()])?;
        }
    }
    Response::empty().map(|r| r.with_status(204))
}

pub(crate) fn forget(sql: &SqlStorage, account: &str) -> Result<()> {
    sql.exec(
        "DELETE FROM viewer_point_channels WHERE account_id=?",
        vec![account.into()],
    )?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Lookup {
    account: String,
    ids: Vec<String>,
    manual: bool,
}

#[derive(Serialize, Deserialize)]
struct Creator {
    channel: String,
    login: String,
    name: String,
    avatar: String,
}

#[derive(Deserialize, Serialize)]
struct Directory {
    ids: Vec<String>,
    creators: Vec<Creator>,
}

/// Authenticated session identities are checked against current ownership
/// before choosing any channels or sending a membership snapshot.
pub(crate) fn channels(sql: &SqlStorage, lookup: Lookup) -> Result<Response> {
    let ids: Vec<_> = wallets::groups(sql, &lookup.ids)?
        .remove(&lookup.account)
        .unwrap_or_default()
        .into_iter()
        .collect();
    let creators = if ids.is_empty() || lookup.manual {
        Vec::new()
    } else {
        sql.exec(
            "SELECT p.channel,'@'||p.handle AS login,p.name,p.avatar
                  FROM viewer_point_channels v JOIN public_profiles p USING(channel)
                  WHERE v.account_id=?1 ORDER BY v.updated_at DESC,p.channel LIMIT ?2",
            vec![lookup.account.into(), KEEP.into()],
        )?
        .to_array::<Creator>()?
    };
    Response::from_json(&Directory { ids, creators })
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Membership {
    ids: Vec<String>,
    wallet: String,
    checked: i64,
    manual: bool,
}

/// A session read can precede an unlink while its request is still in flight.
/// Select only the group that still belongs to that same account, even when
/// one of the submitted IDs has already been linked to somebody else.
async fn membership(env: &Env, lookup: &Lookup) -> Result<(Membership, Vec<Creator>)> {
    let directory = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let checked = Date::now().as_millis() as i64;
    let mut res = auth::post(&directory, "/points/channels", lookup).await?;
    if res.status_code() != 200 {
        return Err(Error::RustError("Could not load linked accounts".into()));
    }
    let Directory { ids, creators } = res.json().await?;
    let group = Membership {
        ids,
        wallet: wallets::group_key(&lookup.account),
        checked,
        manual: lookup.manual,
    };
    Ok((group, creators))
}

impl Membership {
    pub(crate) async fn for_game(
        env: &Env,
        account: String,
        ids: Vec<String>,
    ) -> Result<Option<Self>> {
        let lookup = Lookup {
            account,
            ids,
            manual: true,
        };
        let (group, _) = membership(env, &lookup).await?;
        Ok(lookup
            .ids
            .iter()
            .all(|id| group.ids.contains(id))
            .then_some(group))
    }

    /// An out-of-order snapshot must never operate on another wallet.
    pub(crate) fn apply(&self, ch: &ChannelDo) -> Result<bool> {
        let Some(first) = self.ids.first() else {
            return Ok(false);
        };
        ch.snapshot_members(&self.ids, &self.wallet, self.checked)?;
        let mut actual = ch.point_ids(first)?;
        actual.sort();
        Ok(actual == self.ids && (self.ids.len() == 1 || ch.wallet_key(first)? == self.wallet))
    }
}

// Moderators can type arbitrary descriptions in the internal ledger. Keep
// those notes private, even when the balance change itself is visible.
fn reason(raw: &str) -> &str {
    match raw {
        "Watching"
        | "Followed"
        | "Subscribed"
        | "Gifted subs"
        | "Cheered"
        | "Mines"
        | "Mines bet"
        | "Crash"
        | "Crash bet"
        | "Slide"
        | "Plinko"
        | "Gamble"
        | "Roulette"
        | "Won the raffle"
        | "Blackjack stake returned" => raw,
        s if s.starts_with("Refund") => "Refund",
        s if s.starts_with("Entered the giveaway") => "Giveaway entry",
        s if s.starts_with("Redeemed ") => "Reward redemption",
        s if s.starts_with("Gave to ") => "Gift sent",
        s if s.starts_with("Gift from ") => "Gift received",
        s if s.starts_with("Lost a duel") => "Duel lost",
        s if s.starts_with("Won a duel") => "Duel won",
        s if s.starts_with("Imported from ") => "Imported points",
        _ => "Channel adjustment",
    }
}

/// Channel-internal only. Reject stale membership in either direction and
/// never identify a viewer from a query-string username or client-sent ID.
pub(crate) async fn channel(ch: &ChannelDo, group: Membership) -> Result<Response> {
    let Some(first) = group.ids.first() else {
        return Response::error("No identity", 403);
    };
    let settings = ch.loyalty_settings()?;
    if !settings.enabled {
        return Response::from_json(&Value::Null);
    }
    // Looking up an unfamiliar creator must not save identity links there.
    let updated = ch.count(
        "SELECT MAX(updated_at) AS n FROM points WHERE user_id IN (SELECT value FROM json_each(?))",
        vec![serde_json::to_string(&group.ids)?.into()],
    )?;
    if updated == 0 {
        return Response::from_json(&Value::Null);
    }
    if !group.apply(ch)? {
        return Response::error("Refresh linked accounts", 409);
    }
    let Some(v) = ch.viewer(first)? else {
        return Response::from_json(&Value::Null);
    };
    let entries: Vec<_> = ch
        .ledger(first)?
        .into_iter()
        .take(HISTORY)
        .map(|e| json!({"delta":e.delta,"reason":reason(&e.reason),"at":e.at}))
        .collect();
    if group.manual {
        ch.note_points(first, updated);
    }
    let rank = if v.balance > 0 {
        Some(ch.rank(v.balance)?)
    } else {
        None
    };
    Response::from_json(&json!({
        "pointsName":settings.name,"balance":v.balance,"earned":v.earned,
        "rank":rank,"updatedAt":updated,"entries":entries,
        "games":settings.games.any_page_game(),"rewards":ch.store_settings()?.enabled
    }))
}

async fn details(env: &Env, creator: Creator, group: &Membership) -> Result<Option<Value>> {
    if !crate::valid_key(&creator.channel) {
        return Ok(None);
    }
    let mut res = crate::channel_post(env, &creator.channel, "viewer-points", group).await?;
    if res.status_code() != 200 {
        return Err(Error::RustError("Could not read creator points".into()));
    }
    let Some(mut details) = res.json::<Option<Value>>().await? else {
        return Ok(None);
    };
    details["login"] = json!(creator.login);
    details["name"] = json!(creator.name);
    details["avatar"] = json!(creator.avatar);
    Ok(Some(details))
}

pub(crate) async fn overview(req: &Request, env: &Env) -> Result<Response> {
    crate::no_store(match private_overview(req, env).await {
        Ok(r) => r,
        Err(_) => Response::error("Could not load your points. Try again.", 503)?,
    })
}

async fn private_overview(req: &Request, env: &Env) -> Result<Response> {
    let Some(session) = auth::session(req, env).await? else {
        return Response::error("Sign in to view your points", 401);
    };
    let requested = req
        .url()?
        .query_pairs()
        .find(|(k, _)| k == "channel")
        .map(|(_, v)| v.into_owned());
    let lookup = Lookup {
        account: session.me.account_id,
        ids: session
            .me
            .identities
            .into_iter()
            .filter_map(|i| {
                let p = Platform::parse(&i.platform)?;
                matches!(p, Platform::Kick | Platform::Twitch | Platform::Youtube)
                    .then(|| p.user_id(&i.id))
            })
            .collect(),
        manual: requested.is_some(),
    };
    let (group, mut creators) = membership(env, &lookup).await?;
    if group.ids.is_empty() {
        return Response::from_json(&json!({"channels":[],"partial":false}));
    }
    if let Some(login) = requested {
        let Some(handle) = crate::public_login(login.trim()) else {
            return Response::error("Enter a channel handle", 400);
        };
        let Some(c) = crate::profiles::resolve(env, &handle).await? else {
            return Response::error("No such channel", 404);
        };
        creators = vec![Creator {
            channel: c.key,
            login: c.login,
            name: c.name,
            avatar: c.avatar,
        }];
    }
    let result: Vec<_> = stream::iter(creators)
        .map(|c| details(env, c, &group))
        .buffered(4)
        .collect()
        .await;
    let mut partial = false;
    let mut channels = Vec::new();
    for item in result {
        match item {
            Ok(Some(card)) => channels.push(card),
            Ok(None) => {}
            Err(_) => partial = true,
        }
    }
    channels.sort_by_key(|c| std::cmp::Reverse(c["updatedAt"].as_i64().unwrap_or_default()));
    Response::from_json(&json!({"channels":channels,"partial":partial}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn viewer_notes_do_not_leak_staff_comments() {
        for note in [
            "private dispute #5421",
            "Changed by moderator",
            "Gift from Steve",
            "Redeemed test voucher",
        ] {
            assert_ne!(reason(note), note);
        }
        assert_eq!(reason("Watching"), "Watching");
        assert_eq!(reason("Plinko"), "Plinko");
    }
}
