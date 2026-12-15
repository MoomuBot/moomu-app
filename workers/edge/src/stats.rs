//! Channel stats over time: day by day totals, the period before for
//! comparison, leaderboards, command usage, when chat is busiest, viewer
//! counts and each stream in the range. Everything is worked out from the
//! event log when asked, except viewer counts, which the channel samples
//! from every platform it is live on every few minutes.

use moomu_core::Platform;
use serde::{Deserialize, Serialize};
use worker::*;

use crate::channel::{ChannelDo, EVENT_SUM, REAL_EVENTS};
use crate::streams::Recap;
use crate::twitch_api::App;

const DAY: i64 = 86_400_000;
/// How often viewer counts are sampled while live.
const VIEWER_EVERY_MS: i64 = 5 * 60_000;
/// Viewer samples older than this are dropped.
const VIEWER_KEEP_MS: i64 = 400 * DAY;

/// What happened in one day, or in a whole period.
#[derive(Serialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Totals {
    pub follows: u64,
    pub subs: u64,
    pub gifted: u64,
    pub bits: u64,
    pub raids: u64,
    pub raiders: u64,
    pub tips: f64,
    pub redemptions: u64,
    pub chat: u64,
    pub chatters: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Day {
    /// Local midnight, in UTC milliseconds.
    start: i64,
    #[serde(flatten)]
    totals: Totals,
}

#[derive(Serialize, Deserialize)]
struct Ranked {
    name: String,
    amount: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    platform: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Sample {
    at: f64,
    viewers: f64,
    /// Each platform's part of `viewers`, where it was counted. Samples
    /// from before Kick and YouTube were counted have only the total.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    twitch: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kick: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    youtube: Option<f64>,
}

#[derive(Deserialize)]
struct KindRow {
    #[serde(default)]
    platform: Option<String>,
    d: f64,
    kind: String,
    n: f64,
    amount: f64,
}

#[derive(Deserialize)]
struct CountRow {
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    lines: f64,
    d: f64,
    n: f64,
}

#[derive(Deserialize)]
struct FirstAt {
    at: Option<f64>,
}

#[derive(Deserialize)]
struct CellRow {
    w: f64,
    h: f64,
    n: f64,
}

#[derive(Deserialize)]
struct NameRow {
    name: Option<String>,
    amount: f64,
    #[serde(default)]
    platform: Option<String>,
}

#[derive(Deserialize)]
struct BodyRow {
    body: String,
}

#[derive(Deserialize)]
struct FirstRow {
    platform: Option<String>,
    current_count: f64,
    previous_count: f64,
    now: f64,
    before: f64,
}

#[derive(Deserialize)]
struct PeakRow {
    peak: Option<f64>,
    avg: Option<f64>,
}

fn add(t: &mut Totals, kind: &str, n: u64, amount: f64) {
    match kind {
        "follow" => t.follows += n,
        "subscriber" => t.subs += n,
        "communityGift" => t.gifted += amount.max(n as f64) as u64,
        "cheer" => t.bits += amount as u64,
        "raid" => {
            t.raids += n;
            t.raiders += amount as u64;
        }
        "tip" => t.tips += amount,
        "redemption" => t.redemptions += n,
        "chat" => t.chat += n,
        _ => {}
    }
}

/// Add one day's counts to a total. Chatters are left out: people who
/// chatted on two days count once, so totals take their own query.
fn sum_into(t: &mut Totals, d: &Totals) {
    t.follows += d.follows;
    t.subs += d.subs;
    t.gifted += d.gifted;
    t.bits += d.bits;
    t.raids += d.raids;
    t.raiders += d.raiders;
    t.tips += d.tips;
    t.redemptions += d.redemptions;
    t.chat += d.chat;
}

impl ChannelDo {
    /// How many different people chatted between two times.
    fn distinct_chatters(&self, chat: &str, from: i64, to: i64) -> Result<u64> {
        Ok(self
            .sql
            .exec(
                &format!(
                    "SELECT 0 AS d, COUNT(DISTINCT json_extract(body, '$.actor.id')) AS n
                 FROM {chat} AND received_at >= ? AND received_at < ?"
                ),
                vec![(from as f64).into(), (to as f64).into()],
            )?
            .to_array::<CountRow>()?
            .first()
            .map_or(0, |c| c.n as u64))
    }

    /// `GET .../stats?days=30&tz=300`. `tz` is the browser's
    /// `getTimezoneOffset()`, so days and hours follow the streamer's clock.
    /// `end` is how many days before today the range stops (0 is up to
    /// now), for custom ranges such as last month.
    pub(crate) fn stats(
        &self,
        days: i64,
        tz: i64,
        end: i64,
        overview: bool,
    ) -> Result<serde_json::Value> {
        // Keep chat metadata in a narrow covering index. Building it lazily
        // avoids a full history migration on unrelated cold starts. Every
        // query still works on the event log if indexing isn't available.
        let indexed = self
            .sql
            .exec(
                "CREATE INDEX IF NOT EXISTS chat_analytics ON events(received_at,
                json_extract(body, '$.actor.id'), json_extract(body, '$.actor.displayName'),
                json_extract(body, '$.platform'))
             WHERE kind = 'chat' AND instr(event_id, ':test:') = 0",
                None,
            )
            .is_ok();
        let chat = if indexed {
            "events INDEXED BY chat_analytics WHERE kind = 'chat' AND instr(event_id, ':test:') = 0"
        } else {
            "events WHERE kind = 'chat' AND instr(event_id, ':test:') = 0"
        };
        let mut split = std::collections::BTreeMap::<String, Totals>::new();
        let end = end.clamp(0, 3660);
        let tz_ms = tz.clamp(-24 * 60, 24 * 60) * 60_000;
        let now = Date::now().as_millis() as i64;
        let today = (now - tz_ms).div_euclid(DAY) * DAY + tz_ms;
        // 0 days means all time: from the first day anything happened.
        let days = if days <= 0 {
            let first: Vec<FirstAt> = self
                .sql
                .exec(
                    &format!(
                        "SELECT MIN(at) AS at FROM (SELECT MIN(received_at) AS at FROM {REAL_EVENTS}
                         UNION ALL SELECT MIN(at) AS at FROM history_events)"
                    ),
                    None,
                )?
                .to_array()?;
            first.first().and_then(|f| f.at).map_or(1, |at| {
                (today - ((at as i64 - tz_ms).div_euclid(DAY) * DAY + tz_ms)) / DAY + 1
            })
        } else {
            days
        }
        .clamp(1, 3660);
        let from = today - (end + days - 1) * DAY;
        let prev = from - days * DAY;
        let to = if end == 0 {
            now + 1
        } else {
            today - (end - 1) * DAY
        };

        // Day by day, counted from the start of the period before: days
        // 0..days are the period before, days..2*days this one.
        let rows: Vec<KindRow> = self
            .sql
            .exec(
                &format!("SELECT CAST((received_at - ?1) / 86400000 AS INTEGER) AS d,
                        kind, json_extract(body,'$.platform') AS platform, COUNT(*) AS n, COALESCE({EVENT_SUM}, 0) AS amount
                 FROM {REAL_EVENTS} WHERE received_at >= ?1 AND received_at < ?2
                   AND kind IN ('follow', 'subscriber', 'communityGift', 'cheer', 'raid', 'tip', 'redemption')
                   AND (?3 = 0 OR kind NOT IN ('cheer','tip'))
                 GROUP BY d, kind, platform"),
                vec![(prev as f64).into(), (to as f64).into(), i64::from(overview).into()],
            )?
            .to_array()?;
        // Both periods in one list (from = prev + days * DAY), split below.
        let mut all: Vec<Day> = (0..2 * days)
            .map(|i| Day {
                start: prev + i * DAY,
                totals: Totals::default(),
            })
            .collect();
        // Activity brought over from StreamElements, from before Moomu.
        let history: Vec<KindRow> = self
            .sql
            .exec(
                "SELECT CAST((at - ?1) / 86400000 AS INTEGER) AS d,
                        kind, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount
                 FROM history_events WHERE at >= ?1 AND at < ?2
                 GROUP BY d, kind",
                vec![(prev as f64).into(), (to as f64).into()],
            )?
            .to_array()?;
        for r in rows.iter().chain(&history) {
            if let Some(d) = all.get_mut(r.d.max(0.0) as usize) {
                add(&mut d.totals, &r.kind, r.n as u64, r.amount);
                if r.d >= days as f64 {
                    if let Some(p) = &r.platform {
                        add(
                            split.entry(p.clone()).or_default(),
                            &r.kind,
                            r.n as u64,
                            r.amount,
                        );
                    }
                }
            }
        }
        // OFFSET 0 prevents SQLite from flattening these projections into
        // GROUP BY. Otherwise its sorter copies the entire raw event JSON for
        // every message, even though the index supplies all the fields.
        let identities = format!(
            "SELECT received_at, json_extract(body,'$.platform') AS platform,
                json_extract(body,'$.actor.id') AS actor FROM {chat}"
        );
        let chatters: Vec<CountRow> = self
            .sql
            .exec(
                &format!(
                    "SELECT CAST((received_at - ?1) / 86400000 AS INTEGER) AS d,
                        platform, COUNT(*) AS lines, COUNT(DISTINCT actor) AS n
                 FROM ({identities} AND received_at >= ?1 AND received_at < ?2 LIMIT -1 OFFSET 0)
                 GROUP BY d, platform"
                ),
                vec![(prev as f64).into(), (to as f64).into()],
            )?
            .to_array()?;
        for c in &chatters {
            if let Some(d) = all.get_mut(c.d.max(0.0) as usize) {
                d.totals.chatters += c.n as u64;
                d.totals.chat += c.lines as u64;
                if c.d >= days as f64 {
                    if let Some(p) = &c.platform {
                        split.entry(p.clone()).or_default().chat += c.lines as u64;
                    }
                }
            }
        }
        let series = all.split_off(days as usize);
        let before = all;
        let mut previous = Totals::default();
        for d in &before {
            sum_into(&mut previous, &d.totals);
        }
        let mut totals = Totals::default();
        for d in &series {
            sum_into(&mut totals, &d.totals);
        }

        // One pass over compact chat identities supplies unique viewers in
        // both periods and the number whose first ever line was in each one.
        let firsts: Vec<FirstRow> = self
            .sql
            .exec(
                &format!(
                    "SELECT platform, SUM(first_at >= ?1) AS now,
                SUM(first_at >= ?2 AND first_at < ?1) AS before,
                SUM(current_count) AS current_count, SUM(previous_count) AS previous_count
             FROM (SELECT platform,
                      MIN(received_at) AS first_at, MAX(received_at >= ?1) AS current_count,
                      MAX(received_at >= ?2 AND received_at < ?1) AS previous_count
                FROM ({identities} AND received_at < ?3 LIMIT -1 OFFSET 0)
                WHERE actor IS NOT NULL GROUP BY platform, actor)
             GROUP BY platform"
                ),
                vec![from.into(), prev.into(), to.into()],
            )?
            .to_array()?;
        let (mut new_chatters, mut prev_new_chatters) = (0u64, 0u64);
        for r in firsts {
            totals.chatters += r.current_count as u64;
            previous.chatters += r.previous_count as u64;
            new_chatters += r.now as u64;
            prev_new_chatters += r.before as u64;
            if let Some(p) = r.platform {
                split.entry(p).or_default().chatters = r.current_count as u64;
            }
        }
        let range = || vec![(from as f64).into(), (to as f64).into()];
        let ranked = |kind: &str, sum: bool, limit: u32| -> Result<Vec<Ranked>> {
            let (source, what) = if kind == "chat" {
                (chat.to_string(), "1")
            } else {
                (format!("{REAL_EVENTS} WHERE kind = ?1"), "COALESCE(json_extract(body,'$.raw.baseAmount'),json_extract(body,'$.amount'),0)")
            };
            let aggregate = if sum { "SUM(value)" } else { "COUNT(*)" };
            let rows: Vec<NameRow> = self
                .sql
                .exec(
                    &format!(
                        "SELECT MAX(display_name) AS name, platform, {aggregate} AS amount
                     FROM (SELECT json_extract(body,'$.actor.displayName') AS display_name,
                             json_extract(body,'$.actor.id') AS actor,
                             json_extract(body,'$.platform') AS platform, {what} AS value
                           FROM {source} AND received_at >= ?2 AND received_at < ?3
                           LIMIT -1 OFFSET 0)
                     WHERE actor IS NOT NULL GROUP BY platform, actor
                     ORDER BY amount DESC, platform, actor LIMIT {limit}"
                    ),
                    vec![kind.into(), from.into(), to.into()],
                )?
                .to_array()?;
            Ok(rows
                .into_iter()
                .filter_map(|r| {
                    Some(Ranked {
                        name: r.name?,
                        amount: r.amount,
                        platform: r.platform,
                    })
                })
                .filter(|r| r.amount > 0.0)
                .collect())
        };

        if overview {
            // Only the eight visible recaps. Live metrics used to trigger a
            // second request and two full recaps, including unused rankings.
            let live_start = if end == 0 {
                self.live_session()?.map(|s| s.started_at)
            } else {
                None
            };
            let mut streams = Vec::with_capacity(8);
            if let Some(started_at) = live_start {
                let mut live = Recap {
                    started_at,
                    chatters: self.distinct_chatters(chat, started_at, to)?,
                    follows: self
                        .sql
                        .exec(
                            &format!(
                                "SELECT 0 AS d, COUNT(*) AS n FROM {REAL_EVENTS}
                       WHERE kind='follow' AND received_at>=? AND received_at<?"
                            ),
                            vec![started_at.into(), to.into()],
                        )?
                        .one::<CountRow>()?
                        .n as u64,
                    ..Recap::default()
                };
                self.add_viewers(&mut live, None)?;
                streams.push(live);
            }
            for item in self.sql.exec(
                "SELECT body FROM stream_recaps WHERE started_at>=? AND started_at<? ORDER BY started_at DESC LIMIT ?",
                vec![from.into(),to.into(),(8_i64-streams.len() as i64).into()])?.to_array::<BodyRow>()? {
                if let Ok(mut s)=serde_json::from_str::<Recap>(&item.body) {
                    if s.peak_viewers.is_none() { self.add_viewers(&mut s, None)?; }
                    streams.push(s);
                }
            }
            let by_platform = split
                .into_iter()
                .filter(|(p, _)| {
                    Platform::parse(p).is_some_and(|p| Platform::SWITCHABLE.contains(&p))
                })
                .map(|(p, t)| {
                    let mut v = serde_json::json!(t);
                    v["platform"] = serde_json::Value::String(p);
                    v
                })
                .collect::<Vec<_>>();
            return Ok(serde_json::json!({
              "days":days,"end":end,"from":from,"series":series,"previousSeries":before,
              "totals":totals,"previous":previous,"newChatters":new_chatters,
              "topChatters":ranked("chat",false,10)?,"topGifters":ranked("communityGift",true,10)?,
              "topRaiders":ranked("raid",true,10)?,"streams":streams,"byPlatform":by_platform
            }));
        }

        // The first word of chat lines that start with "!".
        let commands: Vec<Ranked> = self
            .sql
            .exec(
                &format!("SELECT lower(CASE WHEN instr(m, ' ') > 0 THEN substr(m, 1, instr(m, ' ') - 1) ELSE m END) AS name,
                        COUNT(*) AS amount
                 FROM (SELECT ltrim(json_extract(body, '$.message')) AS m FROM {REAL_EVENTS}
                       WHERE kind = 'chat' AND received_at >= ? AND received_at < ?)
                 WHERE m LIKE '!_%'
                 GROUP BY name ORDER BY amount DESC LIMIT 12"),
                range(),
            )?
            .to_array::<NameRow>()?
            .into_iter()
            .filter_map(|r| {
                Some(Ranked {
                    name: r.name?,
                    amount: r.amount,
                    platform: None,
                })
            })
            .collect();

        // Chat lines by local weekday (0 is Sunday) and hour.
        let cells: Vec<CellRow> = self
            .sql
            .exec(
                &format!(
                    "SELECT (CAST((received_at - ?1) / 86400000 AS INTEGER) + 4) % 7 AS w,
                        CAST((received_at - ?1) / 3600000 AS INTEGER) % 24 AS h, COUNT(*) AS n
                 FROM {REAL_EVENTS} WHERE kind = 'chat' AND received_at >= ?2 AND received_at < ?3
                 GROUP BY w, h"
                ),
                vec![
                    (tz_ms as f64).into(),
                    (from as f64).into(),
                    (to as f64).into(),
                ],
            )?
            .to_array()?;
        let mut heat = vec![vec![0u64; 24]; 7];
        for c in cells {
            let (w, h) = (c.w as usize, c.h as usize);
            if w < 7 && h < 24 {
                heat[w][h] = c.n as u64;
            }
        }

        // The period before, for streams and viewers.
        let prev_viewers = self
            .sql
            .exec(
                "SELECT MAX(viewers) AS peak, AVG(viewers) AS avg FROM viewer_samples WHERE at >= ? AND at < ?",
                vec![(prev as f64).into(), (from as f64).into()],
            )?
            .to_array::<PeakRow>()?;
        let prev_streams: Vec<Recap> = self
            .sql
            .exec(
                "SELECT body FROM stream_recaps WHERE started_at >= ? AND started_at < ?",
                vec![(prev as f64).into(), (from as f64).into()],
            )?
            .to_array::<BodyRow>()?
            .into_iter()
            .filter_map(|b| serde_json::from_str(&b.body).ok())
            .collect();
        let prev_ms: i64 = prev_streams
            .iter()
            .map(|r| r.ended_at.unwrap_or(r.started_at) - r.started_at)
            .sum();

        let viewers: Vec<Sample> = self
            .sql
            .exec(
                "SELECT at, viewers, twitch, kick, youtube FROM viewer_samples
                 WHERE at >= ? AND at < ? ORDER BY at",
                range(),
            )?
            .to_array()?;

        let mut streams: Vec<Recap> = self
            .sql
            .exec(
                "SELECT body FROM stream_recaps WHERE started_at >= ? AND started_at < ? ORDER BY started_at DESC LIMIT 500",
                range(),
            )?
            .to_array::<BodyRow>()?
            .into_iter()
            .filter_map(|b| serde_json::from_str(&b.body).ok())
            .collect();
        if let Some(ms) = self.uptime_ms()?.filter(|_| end == 0) {
            streams.insert(0, self.recap(now - ms, None)?);
        }
        for s in streams.iter_mut().filter(|s| s.peak_viewers.is_none()) {
            self.add_viewers(s, None)?;
        }

        Ok(serde_json::json!({
            "days": days,
            "end": end,
            "from": from,
            "series": series,
            "totals": totals,
            "previous": previous,
            "previousSeries": before,
            "topChatters": ranked("chat", false, 10)?,
            "topCheerers": ranked("cheer", true, 10)?,
            "topGifters": ranked("communityGift", true, 10)?,
            "topRaiders": ranked("raid", true, 10)?,
            "commands": commands,
            "heatmap": heat,
            "viewers": viewers,
            "streams": streams,
            "newChatters": new_chatters,
            "before": {
                "newChatters": prev_new_chatters,
                "streams": prev_streams.len(),
                "liveMs": prev_ms,
                "peakViewers": prev_viewers.first().and_then(|p| p.peak),
                "avgViewers": prev_viewers.first().and_then(|p| p.avg.map(f64::round)),
            },
        }))
    }

    /// Peak and average viewers for a stream, from the samples.
    pub(crate) fn add_viewers(&self, r: &mut Recap, platforms: Option<&[Platform]>) -> Result<()> {
        let viewers = if let Some(platforms) = platforms {
            let cols: Vec<_> = Platform::SWITCHABLE
                .into_iter()
                .filter(|p| platforms.contains(p))
                .map(Platform::as_str)
                .collect();
            if cols.is_empty() {
                return Ok(());
            }
            let sum = cols
                .iter()
                .map(|c| format!("COALESCE({c},0)"))
                .collect::<Vec<_>>()
                .join("+");
            let have = cols
                .iter()
                .map(|c| format!("{c} IS NOT NULL"))
                .collect::<Vec<_>>()
                .join(" OR ");
            format!("CASE WHEN {have} THEN {sum} END")
        } else {
            "viewers".to_string()
        };
        let end = r.ended_at.unwrap_or(i64::MAX / 2);
        let row = self
            .sql
            .exec(
                &format!(
                    "SELECT MAX({viewers}) AS peak, AVG({viewers}) AS avg FROM viewer_samples
                 WHERE at >= ? AND at <= ?"
                ),
                vec![(r.started_at as f64).into(), (end as f64).into()],
            )?
            .to_array::<PeakRow>()?;
        if let Some(p) = row.first() {
            r.peak_viewers = p.peak.map(|v| v as u64);
            r.avg_viewers = p.avg.map(|v| v.round() as u64);
        }
        Ok(())
    }

    /// When the next viewer count is due, while live on any platform.
    pub(crate) fn next_viewers_at(&self) -> Result<Option<i64>> {
        if self.uptime_ms()?.is_none() {
            return Ok(None);
        }
        Ok(Some(
            self.config("viewers_tick")?
                .and_then(|v| v.parse().ok())
                .unwrap_or(0),
        ))
    }

    /// The stream went live: take the first count a minute in.
    pub(crate) fn restart_viewers(&self, now: i64) -> Result<()> {
        self.set_config("viewers_tick", &(now + 60_000).to_string())
    }

    /// Ask every platform the channel is live on how many people are
    /// watching, and keep each count and their total.
    pub(crate) async fn run_viewers(&self, now: i64) -> Result<()> {
        let Some(due) = self.next_viewers_at()? else {
            return Ok(());
        };
        if now < due {
            return Ok(());
        }
        // Move the clock first, so a failure cannot retry in a tight loop.
        self.set_config("viewers_tick", &(now + VIEWER_EVERY_MS).to_string())?;
        let Some(session) = self.live_session()? else {
            return Ok(());
        };
        let mut counts: [Option<f64>; 3] = [None; 3];
        for (i, p) in [Platform::Twitch, Platform::Kick, Platform::Youtube]
            .into_iter()
            .enumerate()
        {
            if !session.has(p) {
                continue;
            }
            counts[i] = match self.viewer_count(p).await {
                Ok(c) => c,
                Err(e) => {
                    console_error!("{} viewers could not be read: {e}", p.label());
                    None
                }
            };
        }
        if counts.iter().all(Option::is_none) {
            return Ok(());
        }
        let total: f64 = counts.iter().flatten().sum();
        self.sql.exec(
            "INSERT OR REPLACE INTO viewer_samples (at, viewers, twitch, kick, youtube)
             VALUES (?, ?, ?, ?, ?)",
            vec![
                (now as f64).into(),
                total.into(),
                counts[0].into(),
                counts[1].into(),
                counts[2].into(),
            ],
        )?;
        self.sql.exec(
            "DELETE FROM viewer_samples WHERE at < ?",
            vec![((now - VIEWER_KEEP_MS) as f64).into()],
        )?;
        Ok(())
    }

    /// How many are watching on one platform, or `None` when it did not say.
    async fn viewer_count(&self, p: Platform) -> Result<Option<f64>> {
        match p {
            Platform::Twitch => {
                let Some(id) = self.broadcaster_id() else {
                    return Ok(None);
                };
                let app = App::new(&self.env).await?;
                let (status, v) = app
                    .helix(Method::Get, &format!("/streams?user_id={id}"), None)
                    .await?;
                if status != 200 {
                    return Err(Error::RustError(format!("Twitch answered {status}")));
                }
                Ok(v["data"][0]["viewer_count"].as_f64())
            }
            Platform::Kick => {
                let Some(a) = self.linked(p)? else {
                    return Ok(None);
                };
                let url = format!(
                    "{}/channels?broadcaster_user_id={}",
                    self.kick_api(),
                    moomu_core::auth::encode(&a.id)
                );
                Ok(match self.platform_api(p, Method::Get, &url, None).await? {
                    Some((200, v)) => {
                        let stream = &v["data"][0]["stream"];
                        stream["is_live"]
                            .as_bool()
                            .unwrap_or(true)
                            .then(|| stream["viewer_count"].as_f64())
                            .flatten()
                    }
                    Some((status, _)) => {
                        return Err(Error::RustError(format!("Kick answered {status}")))
                    }
                    None => None,
                })
            }
            Platform::Youtube => {
                let state = self.youtube_state()?;
                let id = state.broadcast_id;
                if id.is_empty()
                    || state.daily
                    || state.limited_until > Date::now().as_millis() as i64
                {
                    return Ok(None);
                }
                // One quota unit.
                let url = format!(
                    "{}/videos?part=liveStreamingDetails&id={}",
                    self.youtube_api(),
                    moomu_core::auth::encode(&id)
                );
                Ok(match self.platform_api(p, Method::Get, &url, None).await? {
                    Some((200, v)) => moomu_core::youtube::concurrent_viewers(&v),
                    Some((status, _)) => {
                        return Err(Error::RustError(format!("YouTube answered {status}")))
                    }
                    None => None,
                })
            }
            _ => Ok(None),
        }
    }
}
