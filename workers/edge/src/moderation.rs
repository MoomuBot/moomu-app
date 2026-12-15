//! Chat moderation in the channel's Durable Object: checking each chat line
//! against the channel's rules (see `moomu_core::moderation`), deleting the
//! message or timing out the chatter through Twitch, the action log, and
//! lifting a timeout from the log.
//!
//! Twitch only lets a moderator, with a user token, delete messages and time
//! people out. Moomu acts as the streamer with the tokens from the
//! `moderation` grant, which the streamer gives on the Moderation page
//! (`/auth/twitch/start?scopes=moderation`). The token lives only in memory
//! here, is refreshed when it runs out, and the refreshed one is saved back
//! to the account, sealed.

use moomu_core::bot::UserLevel;
use moomu_core::moderation::{
    self, check, preset, Action, ModSettings, Outcome, Preset, Rule, Rules, Trust, STRIKE_RESET_MS,
};
use moomu_core::{Platform, StoredEvent};
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

use crate::bot::sender;
use crate::channel::ChannelDo;
use crate::grants::{Permission, Token};
use crate::twitch_api::App;

const PURPOSE: &str = "moderation";

/// Log entries kept per channel.
const LOG_KEEP: i64 = 500;
/// At most one notice in chat this often, so a raid of spam bots does not
/// turn into a wall of notices.
const NOTICE_GAP_MS: i64 = 10_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetInfo {
    pub rules: Rules,
    pub exempt: Trust,
    pub steps: [u32; 3],
    /// Always empty: picking a preset clears per-filter tuning.
    pub tuning: serde_json::Map<String, serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModView {
    pub settings: ModSettings,
    pub permission: Permission,
    /// True on a channel of whoever runs Moomu (Worker var
    /// MOOMU_OPERATOR_IDS), who can fix a missing MoomuBot sign in.
    pub operator: bool,
    /// The shared bot's Twitch login, for the "/mod <login>" hint.
    pub bot_login: String,
    pub presets: [(Preset, PresetInfo); 3],
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub platform: Platform,
    pub can_undo: bool,
    #[serde(skip)]
    target: Option<ModTarget>,
    pub id: i64,
    pub at: i64,
    pub user_id: String,
    pub user: String,
    pub rule: Rule,
    pub message: String,
    /// `delete` or `timeout`.
    pub action: String,
    pub seconds: u32,
    /// `done`, or `failed` with `detail` saying why.
    pub result: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undone_at: Option<i64>,
}

/// Provider ids needed to lift this action. Never sent to the dashboard.
#[derive(Serialize, Deserialize)]
struct ModTarget {
    owner: String,
    room: Option<String>,
    ban: Option<String>,
}

#[derive(Deserialize)]
struct LogRow {
    id: f64,
    at: f64,
    user_id: String,
    user: String,
    rule: String,
    message: String,
    action: String,
    seconds: f64,
    result: String,
    detail: Option<String>,
    undone_at: Option<f64>,
    target: Option<String>,
    latest: f64,
}

impl LogRow {
    fn entry(self) -> Option<LogEntry> {
        let platform = Platform::of_user_id(&self.user_id);
        let target = self
            .target
            .as_ref()
            .and_then(|s| serde_json::from_str::<ModTarget>(s).ok());
        let can_undo = self.latest != 0.0
            && self.result == "done"
            && self.undone_at.is_none()
            && matches!(self.action.as_str(), "ban" | "timeout")
            && match platform {
                Platform::Twitch => self.target.is_none() || target.is_some(),
                Platform::Kick => target.is_some(),
                Platform::Youtube => {
                    self.action == "ban"
                        && target
                            .as_ref()
                            .is_some_and(|t| t.ban.is_some() && t.room.is_some())
                }
                _ => false,
            };
        Some(LogEntry {
            can_undo,
            target,
            platform,
            id: self.id as i64,
            at: self.at as i64,
            user_id: self.user_id,
            user: self.user,
            rule: serde_json::from_value(json!(self.rule)).ok()?,
            message: self.message,
            action: self.action,
            seconds: self.seconds as u32,
            result: self.result,
            detail: self.detail,
            undone_at: self.undone_at.map(|v| v as i64),
        })
    }
}

#[derive(Deserialize)]
struct StrikeRow {
    count: f64,
    last_at: f64,
}

/// `POST .../moderation/try`: what would happen to a message.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TryRequest {
    pub message: String,
    #[serde(default = "everyone")]
    pub level: UserLevel,
    /// Try it as a regular (only counts for chatters without a badge).
    #[serde(default)]
    pub regular: bool,
    /// Unsaved settings to try instead of the saved ones.
    #[serde(default)]
    pub settings: Option<ModSettings>,
}

fn everyone() -> UserLevel {
    UserLevel::Everyone
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TryResult {
    /// The rule it breaks, if any. When `skipped`, the rule it would break
    /// for a chatter that rule looks at.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<Rule>,
    /// True when the chatter is skipped: by every filter, or by the one the
    /// message would break.
    pub skipped: bool,
    /// What happens the first, second and third time, in seconds of timeout
    /// (0 deletes the message only).
    pub steps: [u32; 3],
    /// What the rule does instead of the ladder, if it has its own action.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<Action>,
}

/// The text without emotes and the number of emotes, from the fragments
/// Twitch sends with each chat message.
fn split_emotes(raw: &serde_json::Value, text: &str) -> (String, u32) {
    let Some(fragments) = raw["message"]["fragments"].as_array() else {
        return (text.to_string(), 0);
    };
    if fragments.is_empty() {
        return (text.to_string(), 0);
    }
    let mut words = String::new();
    let mut emotes = 0;
    for f in fragments {
        if f["type"] == "emote" {
            emotes += 1;
            words.push(' ');
        } else {
            words.push_str(f["text"].as_str().unwrap_or_default());
        }
    }
    (words, emotes)
}

impl ChannelDo {
    pub(crate) fn mod_settings(&self) -> Result<ModSettings> {
        Ok(self
            .config("moderation")?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(crate) fn save_mod_settings(&self, s: &ModSettings) -> Result<()> {
        self.set_config("moderation", &serde_json::to_string(s)?)
    }

    pub(crate) async fn mod_view(&self) -> Result<ModView> {
        let info = |p| {
            let (rules, exempt, steps) = preset(p);
            (
                p,
                PresetInfo {
                    rules,
                    exempt,
                    steps,
                    tuning: serde_json::Map::new(),
                },
            )
        };
        Ok(ModView {
            settings: self.mod_settings()?,
            permission: if self.platform_on(Platform::Twitch)? && self.broadcaster_id().is_some() {
                self.mod_permission().await?
            } else {
                Permission::Missing
            },
            operator: self.is_operator(),
            bot_login: self.bot_login(),
            presets: [
                info(Preset::Relaxed),
                info(Preset::Standard),
                info(Preset::Strict),
            ],
        })
    }

    /// Check a chat line and act on it. True when the line broke a rule, so
    /// the bot leaves it alone. Problems are logged, never raised.
    pub(crate) async fn run_moderation(&self, line: &StoredEvent) -> bool {
        match self.run_radiation(line).await {
            Ok(true) => return true,
            Ok(false) => {}
            Err(e) => console_error!("A nuke's radiation failed: {e}"),
        }
        match self.moderate(line).await {
            Ok(acted) => acted,
            Err(e) => {
                console_error!("Moderation failed: {e}");
                false
            }
        }
    }

    async fn moderate(&self, line: &StoredEvent) -> Result<bool> {
        let e = &line.event;
        let (Some(text), Some(actor)) = (e.message.as_deref(), e.actor.as_ref()) else {
            return Ok(false);
        };
        let settings = self.mod_settings()?;
        if settings.preset == Preset::Off {
            return Ok(false);
        }
        if Platform::of_user_id(&actor.id) != e.platform || !self.platform_on(e.platform)? {
            return Ok(false);
        }
        let Some(owner) = self.linked(e.platform)?.filter(|a| !a.needs_relink) else {
            return Ok(false);
        };
        let broadcaster = if e.platform == Platform::Twitch {
            owner.id.clone()
        } else {
            String::new()
        };
        let mut from = sender(&self.env, &broadcaster);
        // The notice goes to the chat the line came from.
        from.platform = e.platform;
        if Platform::native_user_id(&actor.id) == owner.id
            || (e.platform == Platform::Twitch && actor.id == from.id)
        {
            return Ok(false);
        }
        let level = UserLevel::from_badges(
            crate::bot::event_badges(e).iter().map(String::as_str),
            crate::bot::from_broadcaster(e, &broadcaster),
        );
        let regular =
            level == UserLevel::Everyone && self.is_regular(&actor.id, settings.regulars)?;
        let trust = Trust::of(level, regular);
        if !settings.applies_to(trust) {
            return Ok(false);
        }
        // `!permit` lets someone skip the rules for a minute.
        if self.permitted(e.platform, &actor.login, Date::now().as_millis() as i64)? {
            return Ok(false);
        }
        let (words_only, emotes) = if e.platform == Platform::Kick {
            let mut words = text.to_string();
            if let Some(chat) = &e.chat {
                for emote in &chat.emotes {
                    if !emote.text.is_empty() {
                        words = words
                            .split_whitespace()
                            .map(|word| if word == emote.text { " " } else { word })
                            .collect::<Vec<_>>()
                            .join(" ");
                    }
                }
            }
            (words, crate::chat_stats::kick_emote_count(e) as u32)
        } else {
            split_emotes(&e.raw, text)
        };
        let Some(rule) = check(
            &settings,
            &moderation::Message {
                text,
                words_only: &words_only,
                emotes,
            },
            trust,
        ) else {
            return Ok(false);
        };

        let now = Date::now().as_millis() as i64;
        let strikes = self
            .sql
            .exec(
                "SELECT count, last_at FROM mod_strikes WHERE user_id = ?",
                vec![actor.id.clone().into()],
            )?
            .to_array::<StrikeRow>()?
            .into_iter()
            .next()
            .filter(|r| (r.last_at as i64) > now - STRIKE_RESET_MS)
            .map_or(0, |r| r.count as u32);
        let (outcome_kind, strike) = settings.outcome(rule, strikes);
        let outcome_kind = match (e.platform, outcome_kind) {
            (Platform::Kick, Outcome::Timeout(s)) => {
                Outcome::Timeout(s.div_ceil(60).clamp(1, 10_080) * 60)
            }
            (_, outcome) => outcome,
        };
        let mut target = ModTarget {
            owner: owner.id,
            room: if e.platform == Platform::Youtube {
                Some(self.youtube_state()?.live_chat_id)
            } else {
                None
            },
            ban: None,
        };
        let message_id = e.raw["message_id"].as_str().unwrap_or_default();

        let moderator = self.moderator_id();
        let outcome = if e.platform != moomu_core::Platform::Twitch {
            // Kick and YouTube act with the streamer's linked account.
            let action = match outcome_kind {
                Outcome::Delete => crate::platforms::ModAction::Delete,
                Outcome::Timeout(seconds) => crate::platforms::ModAction::Timeout(seconds),
                Outcome::Ban => crate::platforms::ModAction::Ban,
            };
            self.platform_moderate(e, action, &format!("Moomu: {}", rule.notice()))
                .await?
                .map(|ban| target.ban = ban)
        } else {
            match self.mod_token().await? {
                Token::No(p) => Err(self.mod_words(p)),
                Token::Ok(token) => {
                    let user = App::user(&self.env, &token)?;
                    let reason = format!("Moomu: {}", rule.notice());
                    let (status, v) = match outcome_kind {
                    Outcome::Delete => {
                        user.helix(
                            Method::Delete,
                            &format!(
                                "/moderation/chat?broadcaster_id={broadcaster}&moderator_id={moderator}&message_id={}",
                                moomu_core::auth::encode(message_id)
                            ),
                            None,
                        )
                        .await?
                    }
                    Outcome::Timeout(seconds) => {
                        user.helix(
                            Method::Post,
                            &format!("/moderation/bans?broadcaster_id={broadcaster}&moderator_id={moderator}"),
                            Some(json!({ "data": {
                                "user_id": actor.id,
                                "duration": seconds,
                                "reason": reason,
                            }})),
                        )
                        .await?
                    }
                    Outcome::Ban => {
                        user.helix(
                            Method::Post,
                            &format!("/moderation/bans?broadcaster_id={broadcaster}&moderator_id={moderator}"),
                            Some(json!({ "data": { "user_id": actor.id, "reason": reason } })),
                        )
                        .await?
                    }
                };
                    if status == 401 {
                        self.forget_token(PURPOSE);
                    }
                    if (200..300).contains(&status) {
                        Ok(())
                    } else {
                        Err(crate::grants::mod_refusal(status, &v, &self.bot_login()))
                    }
                }
            }
        };

        // Only a strike accepted by the platform counts towards the next step.
        if outcome.is_ok() && strike {
            self.sql.exec(
                "INSERT INTO mod_strikes (user_id, count, last_at) VALUES (?, ?, ?)
                 ON CONFLICT(user_id) DO UPDATE SET count = excluded.count, last_at = excluded.last_at",
                vec![
                    actor.id.clone().into(),
                    i64::from(strikes + 1).into(),
                    now.into(),
                ],
            )?;
        }
        let message: String = text.chars().take(500).collect();
        self.sql.exec(
            "INSERT INTO mod_log (at, user_id, user, rule, message, action, seconds, result, detail, target)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            vec![
                now.into(),
                actor.id.clone().into(),
                actor.display_name.clone().into(),
                serde_json::to_value(rule)?
                    .as_str()
                    .unwrap_or_default()
                    .into(),
                message.into(),
                outcome_kind.name().into(),
                i64::from(outcome_kind.seconds()).into(),
                if outcome.is_ok() { "done" } else { "failed" }.into(),
                outcome.as_ref().err().cloned().into(),
                serde_json::to_string(&target)?.into(),
            ],
        )?;
        self.sql.exec(
            "DELETE FROM mod_log WHERE id <= (SELECT MAX(id) FROM mod_log) - ?",
            vec![LOG_KEEP.into()],
        )?;

        let notice_key = format!("moderation:notice:{}", e.platform.as_str());
        if outcome.is_ok()
            && settings.notice
            && now - self.last_used(&notice_key)?.unwrap_or(0) >= NOTICE_GAP_MS
        {
            self.mark_used(&notice_key, now)?;
            let text = format!(
                "@{}, {} ({}).",
                actor.display_name,
                rule.notice(),
                outcome_kind.words()
            );
            if let Err(e) = self.say(&broadcaster, &from, &text, now).await {
                console_error!("Could not post the moderation notice: {e}");
            }
        }
        Ok(true)
    }

    /// Whether Moomu has seen at least `messages` chat messages from this
    /// chatter (lines the rules removed never count).
    fn is_regular(&self, user_id: &str, messages: u32) -> Result<bool> {
        #[derive(Deserialize)]
        struct Row {
            messages: f64,
        }
        Ok(self
            .sql
            .exec(
                "SELECT messages FROM chat_users WHERE user_id = ?",
                vec![user_id.into()],
            )?
            .to_array::<Row>()?
            .first()
            .is_some_and(|r| r.messages >= f64::from(messages)))
    }

    // A previous ban must not be able to undo a more recent action against
    // the same user. The log is bounded to LOG_KEEP entries.
    const LOG_QUERY: &'static str = "SELECT id, at, user_id, user, rule, message, action, seconds, result, detail, undone_at, target,
        NOT EXISTS (SELECT 1 FROM mod_log AS newer WHERE newer.id > m.id AND newer.user_id=m.user_id
          AND newer.action IN ('timeout','ban') AND newer.result='done') AS latest FROM mod_log AS m";

    fn can_lift(&self, entry: &LogEntry) -> Result<bool> {
        if !entry.can_undo || !self.platform_on(entry.platform)? {
            return Ok(false);
        }
        let Some(account) = self.linked(entry.platform)?.filter(|a| !a.needs_relink) else {
            return Ok(false);
        };
        let Some(target) = &entry.target else {
            // Only the original Twitch sign-in fixes the broadcaster id in legacy logs.
            return Ok(entry.platform == Platform::Twitch && self.home_chat() == Platform::Twitch);
        };
        if account.id != target.owner {
            return Ok(false);
        }
        if entry.platform == Platform::Youtube {
            let state = self.youtube_state()?;
            return Ok(!state.live_chat_id.is_empty()
                && !state.broadcast_id.is_empty()
                && state.check_broadcast_at > 0
                && target.room.as_deref() == Some(&state.live_chat_id));
        }
        Ok(true)
    }

    pub(crate) fn mod_log(&self, before: i64, limit: i64) -> Result<Vec<LogEntry>> {
        self.sql
            .exec(
                &format!("{} WHERE id < ? ORDER BY id DESC LIMIT ?", Self::LOG_QUERY),
                vec![before.into(), limit.into()],
            )?
            .to_array::<LogRow>()?
            .into_iter()
            .filter_map(LogRow::entry)
            .map(|mut entry| {
                entry.can_undo = self.can_lift(&entry)?;
                Ok(entry)
            })
            .collect()
    }

    /// Lift a timeout from the log. Deleted messages cannot come back.
    pub(crate) async fn undo_mod_action(
        &self,
        id: i64,
    ) -> Result<std::result::Result<LogEntry, (u16, String)>> {
        let Some(entry) = self
            .sql
            .exec(
                &format!("{} WHERE id = ?", Self::LOG_QUERY),
                vec![id.into()],
            )?
            .to_array::<LogRow>()?
            .into_iter()
            .next()
            .and_then(LogRow::entry)
        else {
            return Ok(Err((404, "That entry is no longer in the log".into())));
        };
        let now = Date::now().as_millis() as i64;
        if entry.action != "timeout" && entry.action != "ban" {
            return Ok(Err((409, "Deleted messages cannot be restored".into())));
        }
        if entry.result != "done" {
            return Ok(Err((409, "The original action failed".into())));
        }
        if entry.undone_at.is_some() {
            return Ok(Err((409, "This action was already lifted".into())));
        }
        if entry.action == "timeout" && entry.at + i64::from(entry.seconds) * 1000 <= now {
            return Ok(Err((409, "That timeout has already ended".into())));
        }
        if !self.can_lift(&entry)? {
            return Ok(Err((
                409,
                "This action cannot be lifted in the current chat.".into(),
            )));
        }
        if entry.platform != Platform::Twitch {
            let Some(target) = &entry.target else {
                return Ok(Err((409, "No saved moderation target.".into())));
            };
            let (url, body) = match entry.platform {
                Platform::Kick => {
                    let (Ok(owner), Ok(viewer)) = (
                        target.owner.parse::<u64>(),
                        Platform::native_user_id(&entry.user_id).parse::<u64>(),
                    ) else {
                        return Ok(Err((
                            409,
                            "The Kick account could not be identified.".into(),
                        )));
                    };
                    (
                        format!("{}/moderation/bans", self.kick_api()),
                        Some(json!({"broadcaster_user_id": owner, "user_id": viewer})),
                    )
                }
                Platform::Youtube => {
                    // liveChatBans.delete requires the returned ban id. A
                    // timeout cannot be lifted by this endpoint.
                    let Some(id) = target.ban.as_deref().filter(|id| !id.is_empty()) else {
                        return Ok(Err((409, "No YouTube ban id was saved.".into())));
                    };
                    (
                        format!(
                            "{}/liveChat/bans?id={}",
                            self.youtube_api(),
                            moomu_core::auth::encode(id)
                        ),
                        None,
                    )
                }
                _ => return Ok(Err((409, "Unknown chat.".into()))),
            };
            match self
                .platform_api(entry.platform, Method::Delete, &url, body.as_ref())
                .await?
            {
                Some((200..=299, _)) => {}
                Some((401 | 403, _)) => {
                    return Ok(Err((
                        403,
                        format!(
                            "Check your {} connection and moderation permissions.",
                            entry.platform.label()
                        ),
                    )))
                }
                Some((429, _)) => {
                    return Ok(Err((
                        429,
                        format!("{} is busy. Try again later.", entry.platform.label()),
                    )))
                }
                _ => {
                    return Ok(Err((
                        502,
                        format!("{} could not lift this action.", entry.platform.label()),
                    )))
                }
            }
        } else {
            let Some(broadcaster) = self.broadcaster_id() else {
                return Ok(Err((
                    409,
                    "Moomu has not heard from this channel yet".into(),
                )));
            };
            let moderator = self.moderator_id();
            let token = match self.mod_token().await? {
                Token::Ok(t) => t,
                Token::No(p) => return Ok(Err((409, self.mod_words(p)))),
            };
            let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Delete,
                &format!(
                    "/moderation/bans?broadcaster_id={broadcaster}&moderator_id={moderator}&user_id={}",
                    moomu_core::auth::encode(&entry.user_id)
                ),
                None,
            )
            .await?;
            // Twitch answers 400 when the timeout already ran out or a moderator
            // lifted it. Either way the chatter can talk again.
            let gone = status == 400
                && v["message"]
                    .as_str()
                    .is_some_and(|m| m.to_lowercase().contains("not banned"));
            if !(200..300).contains(&status) && !gone {
                return Ok(Err((
                    502,
                    crate::grants::mod_refusal(status, &v, &self.bot_login()),
                )));
            }
        }
        self.sql.exec(
            "UPDATE mod_log SET undone_at = ? WHERE id = ?",
            vec![now.into(), id.into()],
        )?;
        // Lifting a timeout also forgives the strike behind it.
        self.sql.exec(
            "UPDATE mod_strikes SET count = MAX(count - 1, 0) WHERE user_id = ?",
            vec![entry.user_id.clone().into()],
        )?;
        Ok(Ok(LogEntry {
            can_undo: false,
            undone_at: Some(now),
            ..entry
        }))
    }

    pub(crate) fn try_moderation(
        &self,
        t: TryRequest,
    ) -> Result<std::result::Result<TryResult, String>> {
        let settings = match t.settings {
            Some(s) => match s.validated() {
                Ok(s) => s,
                Err(e) => return Ok(Err(e.0)),
            },
            None => self.mod_settings()?,
        };
        let msg: String = t.message.chars().take(500).collect();
        let trust = Trust::of(t.level, t.regular);
        // The test box has no emotes: everything typed counts as words.
        let m = moderation::Message {
            text: &msg,
            words_only: &msg,
            emotes: 0,
        };
        let caught = check(&settings, &m, trust);
        // What it would break for a chatter nobody skips.
        let would = check(&settings, &m, Trust::Everyone);
        let skipped = settings.preset != Preset::Off
            && (!settings.applies_to(trust) || (caught.is_none() && would.is_some()));
        let rule = if skipped { would } else { caught };
        Ok(Ok(TryResult {
            rule,
            skipped,
            steps: settings.steps,
            action: rule
                .filter(|_| !skipped)
                .map(|r| settings.action_for(r))
                .filter(|a| *a != Action::Ladder),
        }))
    }
}
