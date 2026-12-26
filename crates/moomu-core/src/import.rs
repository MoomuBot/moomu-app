//! Moving from StreamElements: their bot's commands, timers and loyalty
//! points, read with the streamer's own StreamElements JWT (it is used for
//! the one import and never stored).
//!
//! StreamElements' API is not part of Moomu, so everything here reads it
//! loosely: a missing field gets a sensible default, and anything Moomu
//! cannot keep is skipped with a reason the dashboard shows.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bot::{BotSettings, Command, Timer, UserLevel, MAX_COMMANDS, MAX_TIMERS};

pub const SE_API: &str = "https://api.streamelements.com/kappa/v2";
/// The most viewers whose points one import brings over, the top first.
pub const MAX_POINT_USERS: usize = 1000;

/// One thing the import left out, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Skipped {
    pub what: String,
    pub why: String,
}

/// StreamElements' access levels: 100 everyone, 250 subscriber, 300
/// regular, 400 VIP, 500 moderator, 1000 super moderator, 1500 broadcaster.
pub fn level(access: i64) -> UserLevel {
    match access {
        ..=249 => UserLevel::Everyone,
        250..=399 => UserLevel::Subscriber,
        400..=499 => UserLevel::Vip,
        500..=1499 => UserLevel::Moderator,
        _ => UserLevel::Broadcaster,
    }
}

/// StreamElements variables Moomu has under another name.
pub fn translate(reply: &str) -> String {
    [
        ("${user.name}", "${user}"),
        ("${sender}", "${user}"),
        ("${source}", "${user}"),
        ("${user.display_name}", "${user}"),
        ("${touser.name}", "${touser}"),
        ("${channel.display_name}", "${channel}"),
        ("${channel.name}", "${channel}"),
        ("${0}", "${args}"),
        ("${1:}", "${args}"),
    ]
    .iter()
    .fold(reply.to_string(), |s, (from, to)| s.replace(from, to))
}

fn num(v: &Value) -> i64 {
    v.as_i64()
        .or_else(|| v.as_f64().map(|f| f as i64))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        .unwrap_or(0)
}

/// Add StreamElements commands to `settings`, one at a time so a bad one
/// is skipped rather than failing them all. Commands Moomu already has by
/// that name are left as they are.
pub fn add_commands(settings: &mut BotSettings, list: &Value) -> (usize, Vec<Skipped>) {
    let mut added = 0;
    let mut skipped = Vec::new();
    for c in list.as_array().into_iter().flatten() {
        let name = c["command"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .trim_start_matches('!')
            .to_lowercase();
        let what = format!("!{name}");
        if name.is_empty() {
            continue;
        }
        if settings.find(&name).is_some() {
            skipped.push(Skipped {
                what,
                why: "Moomu already has a command with this name".into(),
            });
            continue;
        }
        if settings.commands.len() >= MAX_COMMANDS {
            skipped.push(Skipped {
                what,
                why: format!("A channel can have up to {MAX_COMMANDS} commands"),
            });
            continue;
        }
        let aliases = c["aliases"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| a.as_str())
            .map(|a| a.trim_start_matches('!').to_lowercase())
            .filter(|a| settings.find(a).is_none())
            .collect();
        let mut next = settings.clone();
        next.commands.push(Command {
            name,
            aliases,
            reply: translate(c["reply"].as_str().unwrap_or_default()),
            level: level(num(&c["accessLevel"])),
            cooldown: num(&c["cooldown"]["global"]).max(0) as u32,
            user_cooldown: num(&c["cooldown"]["user"]).max(0) as u32,
            enabled: c["enabled"].as_bool().unwrap_or(true),
            count: 0,
        });
        match next.validated(settings) {
            Ok(ok) => {
                *settings = ok;
                added += 1;
            }
            Err(e) => skipped.push(Skipped { what, why: e.0 }),
        }
    }
    (added, skipped)
}

/// Add StreamElements timers. A StreamElements timer can rotate several
/// messages; each becomes its own Moomu timer.
pub fn add_timers(settings: &mut BotSettings, list: &Value) -> (usize, Vec<Skipped>) {
    let mut added = 0;
    let mut skipped = Vec::new();
    for t in list.as_array().into_iter().flatten() {
        let name = t["name"].as_str().unwrap_or("Timer").trim().to_string();
        let messages: Vec<&str> = t["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m.as_str())
            .filter(|m| !m.trim().is_empty())
            .collect();
        let many = messages.len() > 1;
        for (i, m) in messages.iter().enumerate() {
            let label = if many {
                format!("{name} {}", i + 1)
            } else {
                name.clone()
            };
            if settings.timers.len() >= MAX_TIMERS {
                skipped.push(Skipped {
                    what: label,
                    why: format!("A channel can have up to {MAX_TIMERS} timers"),
                });
                continue;
            }
            let interval = num(&t["onlineInterval"]).max(num(&t["interval"]));
            let mut next = settings.clone();
            next.timers.push(Timer {
                id: String::new(),
                name: label.chars().take(crate::bot::MAX_TIMER_NAME).collect(),
                message: translate(m),
                interval: interval.max(1) as u32,
                lines: num(&t["chatLines"]).max(0) as u32,
                live_only: true,
                enabled: t["enabled"].as_bool().unwrap_or(true),
            });
            match next.validated(settings) {
                Ok(ok) => {
                    *settings = ok;
                    added += 1;
                }
                Err(e) => skipped.push(Skipped {
                    what: label,
                    why: e.0,
                }),
            }
        }
    }
    (added, skipped)
}

/// `(login, points)` from a page of StreamElements' points list.
pub fn point_rows(page: &Value) -> Vec<(String, i64)> {
    rows(page, "points")
}

/// `(login, minutes)` from a page of StreamElements' watch time list.
pub fn watch_rows(page: &Value) -> Vec<(String, i64)> {
    rows(page, "minutes")
}

fn rows(page: &Value, field: &str) -> Vec<(String, i64)> {
    page["users"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| {
            let login = u["username"].as_str()?.trim().to_lowercase();
            let points = num(&u[field]);
            (!login.is_empty() && points > 0).then_some((login, points))
        })
        .collect()
}

/// One follow, sub, gift, cheer, raid or tip from StreamElements' activity
/// history, kept so the Stats page can show streams from before Moomu.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryRow {
    /// `se:<activity id>`, so importing twice keeps one copy.
    pub id: String,
    /// Moomu's event kind: `follow`, `subscriber`, `communityGift`,
    /// `cheer`, `raid` or `tip`.
    pub kind: &'static str,
    /// Unix milliseconds.
    pub at: i64,
    pub amount: f64,
    pub name: Option<String>,
}

/// The activity types asked for, as StreamElements names them.
pub const HISTORY_TYPES: [&str; 5] = ["follow", "subscriber", "cheer", "raid", "tip"];
/// Activities per page; StreamElements allows up to 500.
pub const HISTORY_PAGE: usize = 500;

fn list(page: &Value) -> &[Value] {
    page.as_array()
        .or_else(|| page["docs"].as_array())
        .map_or(&[], |v| v.as_slice())
}

fn ms(v: &Value) -> Option<i64> {
    crate::twitch::timestamp_ms(v.as_str()?)
}

fn amount(v: &Value) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        .filter(|n| n.is_finite() && *n > 0.0)
        .unwrap_or(0.0)
}

/// Rows from one page of `GET /activities/{channel}`. A sub gifted to one
/// person counts as their sub plus one gifted sub for the giver; a bundle
/// of gifts counts once as gifted subs, since each person who got one has
/// their own row.
pub fn history_rows(page: &Value) -> Vec<HistoryRow> {
    let mut out = Vec::new();
    for a in list(page) {
        let (Some(id), Some(at)) = (a["_id"].as_str(), ms(&a["createdAt"])) else {
            continue;
        };
        let d = &a["data"];
        let name = d["displayName"]
            .as_str()
            .or_else(|| d["username"].as_str())
            .map(String::from);
        let row = |kind, amount, name| HistoryRow {
            id: format!("se:{id}"),
            kind,
            at,
            amount,
            name,
        };
        match a["type"].as_str().unwrap_or("") {
            "follow" => out.push(row("follow", 0.0, name)),
            "cheer" => out.push(row("cheer", amount(&d["amount"]), name)),
            "raid" => out.push(row("raid", amount(&d["amount"]), name)),
            "tip" => out.push(row("tip", amount(&d["amount"]), name)),
            "subscriber" => {
                let sender = d["sender"].as_str().map(String::from);
                if d["bulkGifted"].as_bool() == Some(true) {
                    out.push(row(
                        "communityGift",
                        amount(&d["amount"]).max(1.0),
                        sender.or(name),
                    ));
                    continue;
                }
                out.push(row("subscriber", 0.0, name));
                if d["gifted"].as_bool() == Some(true)
                    && d["communityGifted"].as_bool() != Some(true)
                {
                    let mut gift = row("communityGift", 1.0, sender);
                    gift.id.push_str(":gift");
                    out.push(gift);
                }
            }
            _ => {}
        }
    }
    out
}

/// The time span one page of activities covers, oldest first, and whether
/// it came newest first. `None` for an empty page.
pub fn history_span(page: &Value) -> Option<(i64, i64, bool)> {
    let times: Vec<i64> = list(page)
        .iter()
        .filter_map(|a| ms(&a["createdAt"]))
        .collect();
    let (first, last) = (*times.first()?, *times.last()?);
    let lo = times.iter().copied().min()?;
    let hi = times.iter().copied().max()?;
    Some((lo, hi, first >= last))
}

/// Ways to ask for activities, tried in order until StreamElements takes
/// one and sends something: (page size, `types` as a JSON list, dates as
/// ISO text). StreamElements turns down millisecond dates (seen
/// 2026-11-26), and a JSON `types` list came back empty.
pub const HISTORY_ASKS: [(usize, bool, bool); 5] = [
    (HISTORY_PAGE, false, true),
    (100, false, true),
    (HISTORY_PAGE, true, true),
    (100, true, true),
    (HISTORY_PAGE, false, false),
];

/// The query for `GET /activities/{channel}`, from `after` to `before`
/// (Unix milliseconds).
pub fn activities_query(after: i64, before: i64, ask: (usize, bool, bool)) -> String {
    let (limit, json_types, iso) = ask;
    let date = |ms: i64| {
        if iso {
            chrono::DateTime::from_timestamp_millis(ms)
                .map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
                .unwrap_or_else(|| ms.to_string())
        } else {
            ms.to_string()
        }
    };
    let types = if json_types {
        let list: Vec<String> = HISTORY_TYPES.iter().map(|t| format!("%22{t}%22")).collect();
        format!("&types=%5B{}%5D", list.join("%2C"))
    } else {
        HISTORY_TYPES
            .iter()
            .map(|t| format!("&types={t}"))
            .collect()
    };
    format!(
        "after={}&before={}&limit={limit}{types}",
        date(after),
        date(before)
    )
}

/// When a StreamElements account was made, from its id (a MongoDB object
/// id starts with its creation time in seconds).
pub fn created_ms(id: &str) -> Option<i64> {
    let secs = i64::from_str_radix(id.get(..8)?, 16).ok()?;
    (id.len() == 24).then_some(secs * 1000)
}

/// How many activities a page holds, counted the way StreamElements does.
pub fn history_len(page: &Value) -> usize {
    list(page).len()
}

/// One finished StreamElements stream.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PastStream {
    /// StreamElements' id for it, used to ask for its details.
    pub id: Option<String>,
    /// Unix milliseconds.
    pub start: i64,
    pub end: i64,
    pub chatters: u64,
    pub detail: StreamDetail,
}

/// Viewer and chat numbers for one stream, when StreamElements has them.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct StreamDetail {
    pub peak_viewers: Option<u64>,
    pub avg_viewers: Option<u64>,
    pub messages: Option<u64>,
}

impl StreamDetail {
    /// Fill what is missing here from `other`.
    pub fn or(self, other: StreamDetail) -> StreamDetail {
        StreamDetail {
            peak_viewers: self.peak_viewers.or(other.peak_viewers),
            avg_viewers: self.avg_viewers.or(other.avg_viewers),
            messages: self.messages.or(other.messages),
        }
    }
}

/// Finished streams from `GET /streams/{channel}`, oldest first.
pub fn past_streams(page: &Value) -> Vec<PastStream> {
    let mut out: Vec<PastStream> = list(page)
        .iter()
        .filter_map(|s| {
            let (start, end) = (ms(&s["start"])?, ms(&s["end"])?);
            (end > start).then(|| PastStream {
                id: s["_id"].as_str().map(String::from),
                start,
                end,
                chatters: num(&s["totalChatters"]).max(0) as u64,
                detail: stream_detail(s),
            })
        })
        .collect();
    out.sort_unstable_by_key(|s| s.start);
    out.dedup_by_key(|s| s.start);
    out
}

const PEAK_KEYS: [&str; 7] = [
    "peakviewers",
    "maxviewers",
    "viewerspeak",
    "viewersmax",
    "highestviewers",
    "peak",
    "max",
];
const AVG_KEYS: [&str; 7] = [
    "averageviewers",
    "avgviewers",
    "viewersaverage",
    "viewersavg",
    "averageviewercount",
    "average",
    "avg",
];
const MESSAGE_KEYS: [&str; 8] = [
    "totalmessages",
    "messages",
    "chatmessages",
    "messagecount",
    "chatlines",
    "totalchatmessages",
    "messagestotal",
    "chat",
];
const SAMPLE_KEYS: [&str; 7] = [
    "viewers",
    "viewerhistory",
    "viewershistory",
    "viewercount",
    "samples",
    "graph",
    "timeline",
];

fn whole(v: &Value) -> Option<u64> {
    let n = v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())?;
    (n.is_finite() && n >= 0.0).then(|| n.round() as u64)
}

/// The first number under one of `keys` (case and `_` ignored), looking
/// up to three objects deep.
fn find(v: &Value, keys: &[&str], depth: u8) -> Option<u64> {
    let obj = v.as_object()?;
    for k in keys {
        for (name, val) in obj {
            if name.to_lowercase().replace('_', "") == *k {
                if let Some(n) = whole(val) {
                    return Some(n);
                }
            }
        }
    }
    if depth == 0 {
        return None;
    }
    obj.values().find_map(|val| find(val, keys, depth - 1))
}

/// Peak and average from a list of viewer counts, bare or as objects.
fn samples(v: &Value, depth: u8) -> Option<(u64, u64)> {
    let obj = v.as_object()?;
    for (name, val) in obj {
        if !SAMPLE_KEYS.contains(&name.to_lowercase().replace('_', "").as_str()) {
            continue;
        }
        let Some(list) = val.as_array() else { continue };
        let counts: Vec<u64> = list
            .iter()
            .filter_map(|s| {
                whole(s).or_else(|| {
                    ["viewers", "viewerCount", "value", "count", "y"]
                        .iter()
                        .find_map(|k| whole(&s[*k]))
                })
            })
            .collect();
        if !counts.is_empty() {
            let peak = *counts.iter().max()?;
            let avg = (counts.iter().sum::<u64>() as f64 / counts.len() as f64).round() as u64;
            return Some((peak, avg));
        }
    }
    if depth == 0 {
        return None;
    }
    obj.values().find_map(|val| samples(val, depth - 1))
}

/// Viewer and chat numbers from a stream, as StreamElements sends it.
/// Their API docs do not describe these, so this looks for the usual names.
pub fn stream_detail(v: &Value) -> StreamDetail {
    let v = if v["stream"].is_object() {
        &v["stream"]
    } else {
        v
    };
    let from_samples = samples(v, 2);
    StreamDetail {
        peak_viewers: find(v, &PEAK_KEYS, 2).or(from_samples.map(|s| s.0)),
        avg_viewers: find(v, &AVG_KEYS, 2).or(from_samples.map(|s| s.1)),
        messages: find(v, &MESSAGE_KEYS, 2),
    }
}

/// StreamElements' public chat stats for a channel: all time, the top 100 of
/// each list.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeChatStats {
    pub total: i64,
    pub unique: i64,
    /// (login, messages)
    pub chatters: Vec<(String, i64)>,
    /// Resolved at transfer time. Older snapshots stored only Twitch logins.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub twitch_ids: std::collections::BTreeMap<String, String>,
    /// (provider, id, name, uses), provider as Moomu names it.
    pub emotes: Vec<(String, String, String, i64)>,
    /// (command without `!`, uses)
    pub commands: Vec<(String, i64)>,
    /// (hashtag without `#`, uses)
    pub hashtags: Vec<(String, i64)>,
}

/// Reads `GET /chatstats/{login}/stats`.
pub fn se_chat_stats(v: &Value) -> SeChatStats {
    let list = |key: &str, name: &str| -> Vec<(String, i64)> {
        v[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| Some((e[name].as_str()?.trim().to_string(), num(&e["amount"]))))
            .filter(|(n, a)| !n.is_empty() && n.len() <= 100 && *a > 0)
            .collect()
    };
    let mut emotes = Vec::new();
    for (key, provider) in [
        ("twitchEmotes", "twitch"),
        ("sevenTVEmotes", "7tv"),
        ("bttvEmotes", "bttv"),
        ("ffzEmotes", "ffz"),
    ] {
        for e in v[key].as_array().into_iter().flatten() {
            let id = match &e["id"] {
                Value::Number(n) => n.to_string(),
                x => x.as_str().unwrap_or_default().to_string(),
            };
            let name = e["emote"].as_str().unwrap_or_default().to_string();
            let ok_id = !id.is_empty()
                && id.len() <= 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
            if ok_id && !name.is_empty() && name.len() <= 100 {
                emotes.push((provider.to_string(), id, name, num(&e["amount"])));
            }
        }
    }
    SeChatStats {
        total: num(&v["totalMessages"]),
        unique: num(&v["uniqueChatters"]),
        twitch_ids: Default::default(),
        chatters: list("chatters", "name")
            .into_iter()
            .map(|(n, a)| (n.to_lowercase(), a))
            .collect(),
        emotes,
        commands: list("commands", "command")
            .into_iter()
            .map(|(n, a)| (n.trim_start_matches('!').to_lowercase(), a))
            .filter(|(n, _)| !n.is_empty())
            .collect(),
        hashtags: list("hashtags", "hashtag")
            .into_iter()
            .map(|(n, a)| (n.trim_start_matches('#').to_lowercase(), a))
            .filter(|(n, _)| !n.is_empty())
            .collect(),
    }
}

/// Add StreamElements counters (`GET /bot/{se}/counters`) as Moomu counters.
/// A counter or command Moomu already has by that name is left alone.
pub fn add_counters(settings: &mut BotSettings, list: &Value) -> (usize, Vec<Skipped>) {
    let mut added = 0;
    let mut skipped = Vec::new();
    for c in list.as_array().into_iter().flatten() {
        let raw = c["id"].as_str().unwrap_or_default();
        let name: String = raw
            .trim()
            .to_lowercase()
            .chars()
            .filter(|ch| ch.is_alphanumeric() || *ch == '_')
            .take(30)
            .collect();
        if name.is_empty() {
            continue;
        }
        if settings.counters.iter().any(|x| x.name == name) || settings.find(&name).is_some() {
            skipped.push(Skipped {
                what: format!("Counter {raw}"),
                why: "Moomu already has a counter or command by that name".into(),
            });
            continue;
        }
        if settings.counters.len() >= crate::community::MAX_COUNTERS {
            skipped.push(Skipped {
                what: format!("Counter {raw}"),
                why: format!(
                    "A channel can have up to {} counters",
                    crate::community::MAX_COUNTERS
                ),
            });
            continue;
        }
        settings.counters.push(crate::community::Counter {
            name: name.clone(),
            label: raw.trim().chars().take(40).collect(),
            value: num(&c["count"]),
            enabled: true,
        });
        added += 1;
    }
    (added, skipped)
}

/// Moomu's points settings from StreamElements' (`GET /loyalty/{se}`).
/// StreamElements pays `amount` every `interval` minutes; Moomu pays every 5.
pub fn loyalty_from_se(
    v: &Value,
    mut s: crate::loyalty::LoyaltySettings,
) -> crate::loyalty::LoyaltySettings {
    let l = &v["loyalty"];
    if let Some(name) = l["name"].as_str().map(str::trim).filter(|n| !n.is_empty()) {
        s.name = name.to_lowercase().chars().take(20).collect();
    }
    let interval = num(&l["interval"]).max(1);
    let amount = num(&l["amount"]).max(0);
    if amount > 0 {
        s.watch = ((amount * 5 + interval / 2) / interval).clamp(1, 100_000) as u32;
    }
    let bonus = |k: &str| num(&l["bonuses"][k]).clamp(0, 1_000_000) as u32;
    s.follow = bonus("follow");
    s.sub = bonus("subscriber");
    s.cheer = bonus("cheer");
    if l["enabled"].as_bool() == Some(true) {
        s.enabled = true;
    }
    s
}

/// Add StreamElements store items (`GET /store/{se}/items`) as rewards. An
/// item Moomu already has by that name is left alone.
pub fn add_store_items(
    store: &mut crate::store::StoreSettings,
    list: &Value,
) -> (usize, Vec<Skipped>) {
    let mut added = 0;
    let mut skipped = Vec::new();
    for i in list.as_array().into_iter().flatten() {
        let name: String = i["name"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .chars()
            .take(60)
            .collect();
        if name.is_empty() {
            continue;
        }
        if store
            .items
            .iter()
            .any(|x| x.name.eq_ignore_ascii_case(&name))
        {
            skipped.push(Skipped {
                what: format!("Reward {name}"),
                why: "Moomu already has a reward by that name".into(),
            });
            continue;
        }
        if store.items.len() >= crate::store::MAX_ITEMS {
            skipped.push(Skipped {
                what: format!("Reward {name}"),
                why: format!("A store can have up to {} rewards", crate::store::MAX_ITEMS),
            });
            continue;
        }
        let total = num(&i["quantity"]["total"]);
        let user_s = num(&i["cooldown"]["user"])
            .max(num(&i["cooldown"]["global"]))
            .max(0);
        store.items.push(crate::store::StoreItem {
            tts: false,
            id: String::new(),
            name,
            description: i["description"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect(),
            cost: num(&i["cost"]).clamp(0, u32::MAX as i64) as u32,
            enabled: i["enabled"].as_bool().unwrap_or(true),
            stock: (total >= 0).then_some(total.min(u32::MAX as i64) as u32),
            cooldown: ((user_s + 59) / 60).min(u32::MAX as i64) as u32,
            input: i["userInput"].as_array().is_some_and(|a| !a.is_empty()),
        });
        added += 1;
    }
    (added, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn levels_map() {
        assert_eq!(level(100), UserLevel::Everyone);
        assert_eq!(level(250), UserLevel::Subscriber);
        assert_eq!(level(300), UserLevel::Subscriber);
        assert_eq!(level(400), UserLevel::Vip);
        assert_eq!(level(500), UserLevel::Moderator);
        assert_eq!(level(1000), UserLevel::Moderator);
        assert_eq!(level(1500), UserLevel::Broadcaster);
    }

    #[test]
    fn commands_come_over_one_by_one() {
        let mut s = BotSettings::default();
        let list = json!([
            {"command": "!Discord", "reply": "Join us, ${user.name}!", "accessLevel": 100,
             "cooldown": {"global": 30, "user": 60}, "aliases": ["dc", "lurk"], "enabled": true},
            {"command": "lurk", "reply": "dup"},
            {"command": "odd", "reply": "${random.pick 'a' 'b'}"},
            {"command": "mods", "reply": "hi", "accessLevel": "500", "enabled": false}
        ]);
        let (added, skipped) = add_commands(&mut s, &list);
        assert_eq!(added, 2);
        assert_eq!(skipped.len(), 2);
        let d = &s.commands[s.find("discord").unwrap()];
        assert_eq!(d.reply, "Join us, ${user}!");
        assert_eq!(
            d.aliases,
            vec!["dc".to_string()],
            "an alias Moomu uses is dropped"
        );
        assert_eq!((d.cooldown, d.user_cooldown), (30, 60));
        let m = &s.commands[s.find("mods").unwrap()];
        assert_eq!(m.level, UserLevel::Moderator);
        assert!(!m.enabled);
        assert!(skipped.iter().any(|x| x.what == "!odd"));
    }

    #[test]
    fn timers_split_messages() {
        let mut s = BotSettings::default();
        let list = json!([{"name": "Socials", "messages": ["Follow!", "Discord!", ""],
                            "onlineInterval": 15, "chatLines": 10, "enabled": true}]);
        let (added, skipped) = add_timers(&mut s, &list);
        assert_eq!((added, skipped.len()), (2, 0));
        assert_eq!(s.timers[0].name, "Socials 1");
        assert_eq!(s.timers[1].message, "Discord!");
        assert_eq!(s.timers[0].interval, 15);
        assert_eq!(s.timers[0].lines, 10);
    }

    #[test]
    fn watch_time_rows() {
        let page = json!({"users": [{"username": "Maple", "minutes": 90}, {"username": "x", "minutes": 0}]});
        assert_eq!(watch_rows(&page), vec![("maple".to_string(), 90)]);
    }

    #[test]
    fn points_rows() {
        let page = json!({"_total": 3, "users": [
            {"username": "Maple", "points": 1200},
            {"username": "zero", "points": 0},
            {"points": 5}
        ]});
        assert_eq!(point_rows(&page), vec![("maple".to_string(), 1200)]);
    }

    #[test]
    fn history_maps_activities() {
        let page = json!([
            {"_id": "a", "type": "follow", "createdAt": "2024-12-10T23:35:27.941Z", "data": {"username": "mrsim", "displayName": "MrSim"}},
            {"_id": "b", "type": "cheer", "createdAt": "2024-12-09T02:12:05.009Z", "data": {"amount": 100, "username": "MrSim"}},
            {"_id": "c", "type": "subscriber", "createdAt": "2024-12-08T00:00:00Z", "data": {"username": "x", "gifted": true, "sender": "Giver"}},
            {"_id": "d", "type": "subscriber", "createdAt": "2024-12-07T00:00:00Z", "data": {"username": "y", "gifted": true, "communityGifted": true, "sender": "Giver"}},
            {"_id": "e", "type": "subscriber", "createdAt": "2024-12-06T00:00:00Z", "data": {"username": "Giver", "amount": 5, "bulkGifted": true}},
            {"_id": "f", "type": "redemption", "createdAt": "2024-12-05T00:00:00Z", "data": {}},
            {"_id": "g", "type": "raid", "createdAt": "nope", "data": {"amount": 3}}
        ]);
        let rows = history_rows(&page);
        let kinds: Vec<(&str, &str, f64)> = rows
            .iter()
            .map(|r| (r.id.as_str(), r.kind, r.amount))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("se:a", "follow", 0.0),
                ("se:b", "cheer", 100.0),
                ("se:c", "subscriber", 0.0),
                ("se:c:gift", "communityGift", 1.0),
                ("se:d", "subscriber", 0.0),
                ("se:e", "communityGift", 5.0),
            ]
        );
        assert_eq!(rows[0].name.as_deref(), Some("MrSim"));
        assert_eq!(rows[3].name.as_deref(), Some("Giver"));
        assert_eq!(rows[0].at, 1733873727941);
        let (lo, hi, newest_first) = history_span(&page).unwrap();
        assert!(newest_first && lo == 1733356800000 && hi == 1733873727941);
        assert_eq!(
            history_rows(&json!({"total": 1, "docs": [page[0].clone()]})).len(),
            1
        );
    }

    #[test]
    fn activity_queries() {
        assert_eq!(
            activities_query(1, 2, HISTORY_ASKS[4]),
            "after=1&before=2&limit=500&types=follow&types=subscriber&types=cheer&types=raid&types=tip"
        );
        assert_eq!(
            activities_query(1733873727941, 1733873727942, HISTORY_ASKS[3]),
            "after=2024-12-10T23:35:27.941Z&before=2024-12-10T23:35:27.942Z&limit=100&types=%5B%22follow%22%2C%22subscriber%22%2C%22cheer%22%2C%22raid%22%2C%22tip%22%5D"
        );
        assert_eq!(created_ms("68c25f6fc41e0d0d7c530984"), Some(1757568879000));
        assert_eq!(created_ms("nope"), None);
    }

    #[test]
    fn past_streams_need_an_end() {
        let page = json!([
            {"start": "2024-12-16T00:44:41.599Z", "end": "2024-12-16T06:56:56.719Z", "totalChatters": 1251},
            {"start": "2024-12-13T00:58:52.088Z", "end": "2024-12-13T06:28:44.613Z", "totalChatters": 2704},
            {"start": "2024-12-17T02:21:11.311Z", "end": null, "online": true}
        ]);
        let s = past_streams(&page);
        assert_eq!(s.len(), 2);
        assert_eq!(
            (s[0].start, s[0].end, s[0].chatters),
            (1734051532088, 1734071324613, 2704)
        );
        assert_eq!(s[0].detail, StreamDetail::default());
    }

    #[test]
    fn stream_detail_finds_numbers() {
        let d = stream_detail(
            &json!({"peakViewers": 40, "averageViewers": "12.4", "totalMessages": 900}),
        );
        assert_eq!(
            d,
            StreamDetail {
                peak_viewers: Some(40),
                avg_viewers: Some(12),
                messages: Some(900)
            }
        );
        let d = stream_detail(
            &json!({"stats": {"viewers": {"peak": 9, "average": 4}, "chat": {"messages": 50}}}),
        );
        assert_eq!(
            d,
            StreamDetail {
                peak_viewers: Some(9),
                avg_viewers: Some(4),
                messages: Some(50)
            }
        );
        let d =
            stream_detail(&json!({"viewers": [{"viewers": 2}, {"viewers": 6}, {"viewers": 4}]}));
        assert_eq!(
            d,
            StreamDetail {
                peak_viewers: Some(6),
                avg_viewers: Some(4),
                messages: None
            }
        );
    }
}
