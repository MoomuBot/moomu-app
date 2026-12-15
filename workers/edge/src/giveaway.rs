//! Giveaways in the channel's Durable Object (see `moomu_core::giveaway`):
//! entering from chat, closing, drawing with a shown seed, and the history.
//!
//! One giveaway runs at a time. It is `open` (taking entries), `closed`
//! (entries stopped, ready to draw), and then `ended` or `cancelled`.
//! Drawing works while open or closed and closes entries first. Each draw
//! adds a winner; earlier winners cannot win again.

use moomu_core::alerts::Invalid;
use moomu_core::bot::UserLevel;
use moomu_core::giveaway::{pick, seed_hash, GiveawaySettings};
use moomu_core::loyalty::grouped;
use moomu_core::{Actor, Platform};
use serde::{Deserialize, Serialize};
use worker::*;

use crate::channel::ChannelDo;
use crate::util::random_hex;

/// Giveaways kept in the history, besides the current one.
const KEEP: i64 = 50;
/// Entries a giveaway takes, so a huge chat cannot fill the object.
const MAX_ENTRIES: i64 = 50_000;
/// Entries the dashboard is sent at once.
const SHOW_ENTRIES: i64 = 500;

#[derive(Deserialize)]
pub(crate) struct StartGiveaway {
    #[serde(flatten)]
    settings: GiveawaySettings,
    // Confirm both the platforms shown and the actual linked rooms.
    announcements: Option<Vec<Platform>>,
    #[serde(rename = "audienceRevision")]
    audience_revision: Option<String>,
}

/// A new linked account or YouTube broadcast must never inherit a game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct GameChat {
    platform: Platform,
    account: String,
    room: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Audience {
    seed_hash: String,
    chats: Vec<GameChat>,
}

#[derive(Deserialize)]
struct GiveawayRow {
    id: f64,
    prize: String,
    keyword: String,
    level: String,
    cost: f64,
    sub_luck: f64,
    seed: String,
    seed_hash: String,
    status: String,
    opened_at: f64,
    closed_at: Option<f64>,
    ended_at: Option<f64>,
    winners: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Winner {
    pub user_id: String,
    pub name: String,
    pub round: u32,
    pub at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Giveaway {
    pub id: i64,
    pub settings: GiveawaySettings,
    /// `open`, `closed`, `ended` or `cancelled`.
    pub status: String,
    pub seed_hash: String,
    /// Shown once the first winner is drawn, or the giveaway is over.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<String>,
    pub opened_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    pub winners: Vec<Winner>,
    pub entries: i64,
    pub tickets: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub user_id: String,
    pub name: String,
    pub tickets: i64,
    pub at: i64,
}

#[derive(Deserialize)]
struct EntryRow {
    user_id: String,
    name: String,
    tickets: f64,
    at: f64,
}

#[derive(Deserialize)]
struct SumRow {
    n: Option<f64>,
    t: Option<f64>,
}

/// `GET /giveaways`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GiveawaysView {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<Giveaway>,
    /// The newest entries of the current giveaway, newest first.
    pub entries: Vec<Entry>,
    pub past: Vec<Giveaway>,
    pub points_on: bool,
    pub points_name: String,
    pub bot_on: bool,
    pub announcements: Vec<Platform>,
    pub audience_revision: String,
}

fn level_name(l: UserLevel) -> &'static str {
    match l {
        UserLevel::Everyone => "everyone",
        UserLevel::Subscriber => "subscriber",
        UserLevel::Vip => "vip",
        UserLevel::Moderator => "moderator",
        UserLevel::Broadcaster => "broadcaster",
    }
}

fn level_of(s: &str) -> UserLevel {
    serde_json::from_value(serde_json::Value::String(s.into())).unwrap_or(UserLevel::Everyone)
}

impl ChannelDo {
    fn giveaway_from(&self, r: GiveawayRow) -> Result<Giveaway> {
        let id = r.id as i64;
        let sums = self
            .sql
            .exec(
                "SELECT COUNT(*) AS n, SUM(tickets) AS t FROM giveaway_entries WHERE giveaway_id = ?",
                vec![id.into()],
            )?
            .to_array::<SumRow>()?;
        let (entries, tickets) = sums.first().map_or((0, 0), |s| {
            (s.n.unwrap_or(0.0) as i64, s.t.unwrap_or(0.0) as i64)
        });
        let winners: Vec<Winner> = serde_json::from_str(&r.winners).unwrap_or_default();
        let revealed = !winners.is_empty() || matches!(r.status.as_str(), "ended" | "cancelled");
        Ok(Giveaway {
            id,
            settings: GiveawaySettings {
                prize: r.prize,
                keyword: r.keyword,
                level: level_of(&r.level),
                cost: r.cost as u32,
                sub_luck: r.sub_luck as u32,
            },
            status: r.status,
            seed_hash: r.seed_hash,
            seed: revealed.then_some(r.seed),
            opened_at: r.opened_at as i64,
            closed_at: r.closed_at.map(|v| v as i64),
            ended_at: r.ended_at.map(|v| v as i64),
            winners,
            entries,
            tickets,
        })
    }

    fn giveaway_rows(&self, filter: &str, limit: i64) -> Result<Vec<GiveawayRow>> {
        self.sql
            .exec(
                &format!(
                    "SELECT id, prize, keyword, level, cost, sub_luck, seed, seed_hash, status,
                            opened_at, closed_at, ended_at, winners
                     FROM giveaways WHERE {filter} ORDER BY id DESC LIMIT ?"
                ),
                vec![limit.into()],
            )?
            .to_array::<GiveawayRow>()
    }

    fn current_row(&self) -> Result<Option<GiveawayRow>> {
        Ok(self
            .giveaway_rows("status IN ('open', 'closed')", 1)?
            .into_iter()
            .next())
    }

    /// Whether a giveaway is taking entries or waiting to be drawn.
    pub(crate) fn giveaway_running(&self) -> Result<bool> {
        Ok(self.current_row()?.is_some())
    }

    pub(crate) fn giveaways_view(&self) -> Result<GiveawaysView> {
        let current = self.current_row()?;
        let chats = self.giveaway_chats(current.as_ref().map(|g| g.seed_hash.as_str()))?;
        let audience_revision = seed_hash(&serde_json::to_string(&chats)?);
        let announcements = chats.into_iter().map(|c| c.platform).collect();
        let entries = match &current {
            Some(c) => self
                .sql
                .exec(
                    "SELECT user_id, name, tickets, at FROM giveaway_entries WHERE giveaway_id = ?
                     ORDER BY seq DESC LIMIT ?",
                    vec![(c.id as i64).into(), SHOW_ENTRIES.into()],
                )?
                .to_array::<EntryRow>()?
                .into_iter()
                .map(|e| Entry {
                    user_id: e.user_id,
                    name: e.name,
                    tickets: e.tickets as i64,
                    at: e.at as i64,
                })
                .collect(),
            None => Vec::new(),
        };
        let past = self
            .giveaway_rows("status IN ('ended', 'cancelled')", 20)?
            .into_iter()
            .map(|r| self.giveaway_from(r))
            .collect::<Result<Vec<_>>>()?;
        let points = self.loyalty_settings()?;
        Ok(GiveawaysView {
            current: current.map(|r| self.giveaway_from(r)).transpose()?,
            entries,
            past,
            points_on: points.enabled,
            points_name: points.name,
            bot_on: self.bot_settings()?.enabled,
            announcements,
            audience_revision,
        })
    }

    pub(crate) fn game_chat(&self, platform: Platform, now: i64) -> Result<Option<GameChat>> {
        if !Platform::SWITCHABLE.contains(&platform) {
            return Ok(None);
        }
        let Some(link) = self.linked(platform)? else {
            return Ok(None);
        };
        if self
            .scheduled_chat_blocked(platform, link.live, link.needs_relink, now)?
            .is_some()
        {
            return Ok(None);
        }
        let room = match platform {
            Platform::Youtube => Some(self.youtube_state()?.live_chat_id),
            _ => None,
        };
        Ok(Some(GameChat {
            platform,
            account: link.id,
            room,
        }))
    }

    fn audience(&self) -> Result<Option<Audience>> {
        Ok(self
            .config("giveaway_audience")?
            .map(|s| serde_json::from_str(&s))
            .transpose()?)
    }

    fn giveaway_chats(&self, seed_hash: Option<&str>) -> Result<Vec<GameChat>> {
        let mut chats = Vec::new();
        if !self.bot_settings()?.enabled {
            return Ok(chats);
        }
        let audience = match seed_hash {
            None => None,
            Some(hash) => match self.audience()?.filter(|a| a.seed_hash == hash) {
                Some(a) => Some(a),
                // No recorded recipients for an old giveaway. Never guess.
                None => return Ok(chats),
            },
        };
        let now = Date::now().as_millis() as i64;
        for platform in [Platform::Kick, Platform::Twitch, Platform::Youtube] {
            if let Some(target) = self.game_chat(platform, now)? {
                if audience.as_ref().is_none_or(|a| a.chats.contains(&target)) {
                    chats.push(target);
                }
            }
        }
        Ok(chats)
    }

    pub(crate) async fn post_game_line(&self, target: &GameChat, text: &str) -> Result<()> {
        let now = Date::now().as_millis() as i64;
        if text.trim().is_empty()
            || !self.bot_settings()?.enabled
            || self.game_chat(target.platform, now)?.as_ref() != Some(target)
        {
            return Ok(());
        }
        let broadcaster = self.broadcaster_id().unwrap_or_default();
        let mut from = crate::bot::sender(&self.env, &broadcaster);
        from.platform = target.platform;
        self.say(&broadcaster, &from, text, now).await
    }

    async fn announce(&self, hash: &str, text: &str, winner: Option<Platform>) {
        let Ok(Some(audience)) = self.audience() else {
            return;
        };
        if audience.seed_hash != hash {
            return;
        }
        for chat in audience.chats {
            // An @mention on a different platform could ping a stranger.
            let line = match winner.filter(|p| *p != chat.platform) {
                Some(p) => format!("{} viewer {}", p.label(), text.trim_start_matches('@')),
                None => text.to_owned(),
            };
            if let Err(e) = self.post_game_line(&chat, &line).await {
                console_error!(
                    "The giveaway could not post to {}: {e}",
                    chat.platform.label()
                );
            }
        }
    }

    pub(crate) async fn start_giveaway(
        &self,
        body: StartGiveaway,
    ) -> Result<std::result::Result<(), (u16, String)>> {
        if self.current_row()?.is_some() {
            return Ok(Err((
                409,
                "A giveaway is already running. End it first.".into(),
            )));
        }
        let s = match body.settings.validated() {
            Ok(s) => s,
            Err(Invalid(m)) => return Ok(Err((400, m))),
        };
        let bot = self.bot_settings()?;
        if bot.find(&s.keyword).is_some() || bot.counter(&s.keyword).is_some() {
            return Ok(Err((
                400,
                format!(
                    "!{} is already a command or a counter. Pick another word.",
                    s.keyword
                ),
            )));
        }
        let points = self.loyalty_settings()?;
        let taken = moomu_core::community::QUOTE_TRIGGERS
            .iter()
            .chain(moomu_core::loyalty::TRIGGERS.iter())
            .chain(moomu_core::store::TRIGGERS.iter())
            .chain(moomu_core::games::TRIGGERS.iter())
            .any(|t| *t == s.keyword)
            || s.keyword == points.name.replace(' ', "");
        if taken {
            return Ok(Err((
                400,
                format!(
                    "!{} is one of Moomu's own chat words. Pick another word.",
                    s.keyword
                ),
            )));
        }
        if s.cost > 0 && !points.enabled {
            return Ok(Err((
                400,
                "Turn loyalty points on to charge for entries".into(),
            )));
        }
        let chats = self.giveaway_chats(None)?;
        let confirmed = match (body.announcements, body.audience_revision) {
            (Some(requested), Some(revision)) => {
                !requested.is_empty()
                    && requested.into_iter().eq(chats.iter().map(|c| c.platform))
                    && revision == seed_hash(&serde_json::to_string(&chats)?)
            }
            // Old clients only ever announced in Twitch chat. Never expand
            // that audience when they have no confirmation UI.
            (None, None) => chats.iter().all(|c| c.platform == Platform::Twitch),
            _ => false,
        };
        if !confirmed {
            return Ok(Err((
                409,
                "The available chats changed. Refresh and check the destinations before starting."
                    .into(),
            )));
        }
        let seed = random_hex(32)?;
        let hash = seed_hash(&seed);
        let now = Date::now().as_millis() as i64;
        self.sql.exec(
            "INSERT INTO giveaways (prize, keyword, level, cost, sub_luck, seed, seed_hash, status, opened_at, winners)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, '[]')",
            vec![
                s.prize.as_str().into(),
                s.keyword.as_str().into(),
                level_name(s.level).into(),
                i64::from(s.cost).into(),
                i64::from(s.sub_luck).into(),
                seed.as_str().into(),
                hash.as_str().into(),
                now.into(),
            ],
        )?;
        self.set_config(
            "giveaway_audience",
            &serde_json::to_string(&Audience {
                seed_hash: hash.clone(),
                chats,
            })?,
        )?;
        // Keep the newest giveaways and their entries.
        self.sql.exec(
            "DELETE FROM giveaway_entries WHERE giveaway_id IN (
               SELECT id FROM giveaways ORDER BY id DESC LIMIT -1 OFFSET ?)",
            vec![(KEEP + 1).into()],
        )?;
        self.sql.exec(
            "DELETE FROM giveaways WHERE id IN (
               SELECT id FROM giveaways ORDER BY id DESC LIMIT -1 OFFSET ?)",
            vec![(KEEP + 1).into()],
        )?;
        let who = match s.level {
            UserLevel::Everyone => String::new(),
            UserLevel::Subscriber => " Subscribers only.".into(),
            UserLevel::Vip => " VIPs and moderators only.".into(),
            _ => " Moderators only.".into(),
        };
        let cost = if s.cost > 0 {
            format!(" It costs {} {}.", grouped(i64::from(s.cost)), points.name)
        } else {
            String::new()
        };
        self.announce(
            &hash,
            &format!(
                "Giveaway: {}! Type !{} to enter.{cost}{who}",
                s.prize, s.keyword
            ),
            None,
        )
        .await;
        Ok(Ok(()))
    }

    /// Enter from chat. Silent unless the viewer cannot pay.
    pub(crate) fn giveaway_entry(
        &self,
        trigger: &str,
        level: UserLevel,
        who: &Actor,
        now: i64,
    ) -> Result<Option<String>> {
        let Some(row) = self.current_row()? else {
            return Ok(None);
        };
        if row.status != "open" || row.keyword != trigger {
            return Ok(None);
        }
        let id = row.id as i64;
        let g = self.giveaway_from(row)?;
        if level < g.settings.level || level == UserLevel::Broadcaster || !self.earns(&who.id) {
            return Ok(None);
        }
        if let Some(audience) = self.audience()?.filter(|a| a.seed_hash == g.seed_hash) {
            let Some(chat) = self.game_chat(Platform::of_user_id(&who.id), now)? else {
                return Ok(None);
            };
            if !audience.chats.contains(&chat) {
                return Ok(None);
            }
        }
        let ids = self.point_ids(&who.id)?;
        let entered = self.count(
            "SELECT COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?
             AND user_id IN (SELECT value FROM json_each(?))",
            vec![id.into(), serde_json::to_string(&ids)?.into()],
        )? > 0;
        if entered || g.entries >= MAX_ENTRIES {
            return Ok(None);
        }
        let cost = i64::from(g.settings.cost);
        if cost > 0 {
            let points = self.loyalty_settings()?;
            if !points.enabled {
                return Ok(None);
            }
            let have = self.viewer(&who.id)?.map_or(0, |v| v.balance);
            if have < cost {
                // Say it once per viewer per giveaway, not on every try.
                let key = format!("g:{id}:{}", self.wallet_key(&who.id)?);
                if self.last_used(&key)?.is_some() {
                    return Ok(None);
                }
                self.mark_used(&key, now)?;
                return Ok(Some(format!(
                    "{}, entering costs {} {} and you have {}.",
                    who.display_name,
                    grouped(cost),
                    points.name,
                    grouped(have)
                )));
            }
            self.credit(
                who,
                -cost,
                &format!("Entered the giveaway for {}", g.settings.prize),
                now,
            )?;
        }
        self.sql.exec(
            "INSERT INTO giveaway_entries (giveaway_id, user_id, login, name, tickets, at)
             VALUES (?, ?, ?, ?, ?, ?)",
            vec![
                id.into(),
                who.id.as_str().into(),
                who.login.as_str().into(),
                who.display_name.as_str().into(),
                i64::from(g.settings.tickets(level)).into(),
                now.into(),
            ],
        )?;
        Ok(None)
    }

    /// Close, draw, end or cancel the current giveaway.
    pub(crate) async fn giveaway_action(
        &self,
        id: i64,
        action: &str,
    ) -> Result<std::result::Result<(), (u16, String)>> {
        let Some(row) = self.current_row()?.filter(|r| r.id as i64 == id) else {
            return Ok(Err((409, "That giveaway is over".into())));
        };
        let now = Date::now().as_millis() as i64;
        let seed = row.seed.clone();
        let g = self.giveaway_from(row)?;
        let close = |status: &str| -> Result<()> {
            self.sql.exec(
                "UPDATE giveaways SET status = ?, closed_at = COALESCE(closed_at, ?) WHERE id = ?",
                vec![status.into(), now.into(), id.into()],
            )?;
            Ok(())
        };
        match action {
            "close" => {
                if g.status != "open" {
                    return Ok(Err((409, "Entries are already closed".into())));
                }
                close("closed")?;
                self.announce(
                    &g.seed_hash,
                    &format!("Entries are closed for {}. Good luck!", g.settings.prize),
                    None,
                )
                .await;
            }
            "draw" => {
                close("closed")?;
                // Keep tickets issued before a link in their original order,
                // but a winner cannot win again through another profile.
                let won: Vec<_> = g.winners.iter().map(|w| &w.user_id).collect();
                let entries: Vec<EntryRow> = self
                    .sql
                    .exec(
                        "WITH won(wallet) AS (
                            SELECT COALESCE(l.wallet, w.value) FROM json_each(?) w
                            LEFT JOIN points_links l ON l.user_id = w.value
                         )
                         SELECT e.user_id, e.name, e.tickets, e.at FROM giveaway_entries e
                         LEFT JOIN points_links l ON l.user_id = e.user_id
                         WHERE e.giveaway_id = ?
                           AND COALESCE(l.wallet, e.user_id) NOT IN (SELECT wallet FROM won)
                         ORDER BY e.seq",
                        vec![serde_json::to_string(&won)?.into(), id.into()],
                    )?
                    .to_array()?;
                let tickets: Vec<u32> = entries.iter().map(|e| e.tickets as u32).collect();
                let round = g.winners.len() as u32 + 1;
                let Some(i) = pick(&seed, round, &tickets) else {
                    return Ok(Err((
                        409,
                        if g.entries == 0 {
                            "Nobody has entered yet".into()
                        } else {
                            "Everyone who entered has already won".into()
                        },
                    )));
                };
                let mut winners = g.winners.clone();
                winners.push(Winner {
                    user_id: entries[i].user_id.clone(),
                    name: entries[i].name.clone(),
                    round,
                    at: now,
                });
                self.sql.exec(
                    "UPDATE giveaways SET winners = ? WHERE id = ?",
                    vec![serde_json::to_string(&winners)?.into(), id.into()],
                )?;
                self.announce(
                    &g.seed_hash,
                    &format!(
                        "@{} won {}! Congratulations!",
                        entries[i].name, g.settings.prize
                    ),
                    Some(Platform::of_user_id(&entries[i].user_id)),
                )
                .await;
            }
            "end" => {
                self.sql.exec(
                    "UPDATE giveaways SET status = 'ended', closed_at = COALESCE(closed_at, ?), ended_at = ?
                     WHERE id = ?",
                    vec![now.into(), now.into(), id.into()],
                )?;
            }
            "cancel" => {
                if !g.winners.is_empty() {
                    return Ok(Err((409, "A winner was drawn, so end it instead".into())));
                }
                self.sql.exec(
                    "UPDATE giveaways SET status = 'cancelled', closed_at = COALESCE(closed_at, ?), ended_at = ?
                     WHERE id = ?",
                    vec![now.into(), now.into(), id.into()],
                )?;
                // Entries that cost points get them back.
                if g.settings.cost > 0 {
                    #[derive(Deserialize)]
                    struct Payer {
                        user_id: String,
                        login: String,
                        name: String,
                    }
                    let entries: Vec<Payer> = self
                        .sql
                        .exec(
                            "SELECT user_id, login, name FROM giveaway_entries WHERE giveaway_id = ?",
                            vec![id.into()],
                        )?
                        .to_array()?;
                    for e in entries {
                        self.change_points(
                            &Actor {
                                id: e.user_id,
                                login: e.login,
                                display_name: e.name,
                            },
                            i64::from(g.settings.cost),
                            i64::from(g.settings.cost),
                            &format!("Refund: giveaway for {} cancelled", g.settings.prize),
                            now,
                        )?;
                    }
                }
                self.announce(
                    &g.seed_hash,
                    &format!("The giveaway for {} was cancelled.", g.settings.prize),
                    None,
                )
                .await;
            }
            _ => return Ok(Err((404, "Not found".into()))),
        }
        Ok(Ok(()))
    }
}
