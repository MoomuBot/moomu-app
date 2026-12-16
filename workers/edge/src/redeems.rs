//! The Point redeems page: channel point rewards Moomu makes on Twitch and
//! Kick, and the built-in text to speech redeem that reads a viewer's
//! message aloud on the redeems overlay.
//!
//! Rewards are made with the streamer's own permission: the `redeems` grant
//! on Twitch (`channel:manage:redemptions`), and `channel:rewards:write` on
//! Kick. Twitch only lets the app that made a reward settle its
//! redemptions, which is why Moomu makes them itself.
//!
//! A text to speech redemption is cleaned first ([`TtsRules::speech`]). When
//! nothing safe is left, or the voice fails, the viewer gets their points
//! back; otherwise the message is read on the redeems overlay, in its queue
//! like any other redemption, and the redemption is marked done.

use moomu_core::redeems::{
    kick_refusal, twitch_refusal, PlatformReward, Redeem, RedeemKind, RedeemSettings,
};
use moomu_core::{Actor, Event, EventKind, Platform, StoredEvent};
use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

use crate::channel::ChannelDo;
use crate::grants::{Permission, Token};
use crate::twitch_api::App;
use crate::util::random_hex;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS redeem_speech (
    event_id   TEXT PRIMARY KEY,
    tts        TEXT NOT NULL,
    text       TEXT NOT NULL,
    ms         INTEGER NOT NULL,
    created_at INTEGER NOT NULL
)";

/// The `raw_type` of a text to speech test from the dashboard.
const TEST_TYPE: &str = "moomu.redeem.test";
/// The grant that makes and settles Twitch rewards.
const PURPOSE: &str = "redeems";
/// Spoken redemptions are kept as long as tip speech.
const KEEP_MS: i64 = 2 * 86_400_000;

fn now() -> i64 {
    Date::now().as_millis() as i64
}

#[derive(Deserialize)]
struct SpeechRow {
    tts: String,
    text: String,
    ms: f64,
}

/// What a spoken redemption plays: the speech's id, how long it is, and
/// the cleaned words, which the overlay shows in place of what was typed.
pub(crate) struct Spoken {
    pub id: String,
    pub ms: u32,
    pub text: String,
}

impl ChannelDo {
    pub(crate) fn redeem_settings(&self) -> Result<RedeemSettings> {
        let mut settings: RedeemSettings = self
            .config("redeems")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        settings.tts.guard = self.speech_guard()?;
        Ok(settings)
    }

    pub(crate) fn save_redeem_settings(&self, s: &RedeemSettings) -> Result<()> {
        self.set_config("redeems", &serde_json::to_string(s)?)
    }

    /// Everything the Point redeems page shows.
    pub(crate) async fn redeems_view(&self) -> Result<Value> {
        let twitch = match self.broadcaster_id() {
            None => json!({ "linked": false, "permission": "missing" }),
            Some(_) => {
                let p = match self.user_token(PURPOSE).await? {
                    Token::Ok(_) => Permission::Ok,
                    Token::No(p) => p,
                };
                json!({ "linked": true, "permission": p })
            }
        };
        let kick_linked = self.linked(Platform::Kick)?.is_some();
        let icons: Vec<Value> = moomu_core::redeems::ICONS
            .iter()
            .map(|(id, name, svg)| json!({ "id": id, "name": name, "svg": svg }))
            .collect();
        Ok(json!({
            "settings": self.redeem_settings()?,
            "icons": icons,
            "twitch": twitch,
            "kick": {
                "linked": kick_linked,
                "allowed": kick_linked && self.kick_can_reward()?,
            },
            "youtubeLinked": self.linked(Platform::Youtube)?.is_some(),
        }))
    }

    /// Save the page's settings and make the rewards match them.
    pub(crate) async fn save_redeems(
        &self,
        mut sent: RedeemSettings,
    ) -> Result<std::result::Result<Value, String>> {
        let before = self.redeem_settings()?;
        // Reward editors can have this page open while another editor adjusts TTS.
        sent.tts = before.tts.clone();
        // New redeems come without an id: Moomu gives them one.
        for r in &mut sent.redeems {
            if r.id.is_empty() && r.kind != RedeemKind::Tts {
                r.id = format!("r{}", random_hex(6)?);
            }
        }
        let next = match sent.validate(&before) {
            Ok(s) => s,
            Err(e) => return Ok(Err(e.0)),
        };
        self.save_redeem_settings(&next)?;
        let gone: Vec<Redeem> = next.removed(&before).into_iter().cloned().collect();
        for r in gone {
            self.remove_reward(&r).await;
        }
        // Only what changed goes to the platforms, plus anything not made yet.
        let changed: Vec<String> = next
            .redeems
            .iter()
            .filter(|r| {
                let old = before.redeems.iter().find(|o| o.id == r.id);
                let unsettled =
                    |p: &PlatformReward, on: bool| on && (p.id.is_empty() || !p.error.is_empty());
                old.is_none_or(|o| !same_on_platforms(o, r))
                    || unsettled(&r.on_twitch, r.twitch && r.enabled)
                    || unsettled(&r.on_kick, r.kick && r.enabled)
            })
            .map(|r| r.id.clone())
            .collect();
        if !changed.is_empty() {
            self.sync_some(Some(&changed)).await;
        }
        Ok(Ok(self.redeems_view().await?))
    }

    /// Make, change or remove each reward on Twitch and Kick so they match
    /// the page. Errors are kept on each redeem for the page to show.
    pub(crate) async fn sync_redeems(&self) {
        self.sync_some(None).await;
    }

    /// Make the rewards that are wanted but not on a platform yet, or that
    /// failed last time, such as after Twitch permission was just given.
    pub(crate) async fn sync_unsettled(&self) {
        let Ok(s) = self.redeem_settings() else {
            return;
        };
        let waiting: Vec<String> = s
            .redeems
            .iter()
            .filter(|r| {
                let unsettled =
                    |p: &PlatformReward, on: bool| on && (p.id.is_empty() || !p.error.is_empty());
                unsettled(&r.on_twitch, r.twitch && r.enabled)
                    || unsettled(&r.on_kick, r.kick && r.enabled)
            })
            .map(|r| r.id.clone())
            .collect();
        if !waiting.is_empty() {
            self.sync_some(Some(&waiting)).await;
        }
    }

    async fn sync_some(&self, only: Option<&[String]>) {
        if let Err(e) = self.try_sync_redeems(only).await {
            console_error!("Redeems could not be synced: {e}");
        }
    }

    async fn try_sync_redeems(&self, only: Option<&[String]>) -> Result<()> {
        let s = self.redeem_settings()?;
        let twitch = match self.broadcaster_id() {
            None => None,
            Some(bid) => Some((bid, self.user_token(PURPOSE).await?)),
        };
        let kick = if self.linked(Platform::Kick)?.is_some() {
            Some(self.kick_can_reward()?)
        } else {
            None
        };
        let mut done: Vec<(String, PlatformReward, PlatformReward)> = Vec::new();
        for r in &s.redeems {
            if only.is_some_and(|ids| !ids.contains(&r.id)) {
                continue;
            }
            let on_twitch = match &twitch {
                None => PlatformReward {
                    id: r.on_twitch.id.clone(),
                    error: String::new(),
                },
                Some((bid, token)) => self.sync_twitch(r, bid, token).await?,
            };
            let on_kick = match kick {
                None => PlatformReward {
                    id: r.on_kick.id.clone(),
                    error: String::new(),
                },
                Some(allowed) => self.sync_kick(r, allowed).await?,
            };
            done.push((r.id.clone(), on_twitch, on_kick));
        }
        // The page may have been saved while the platforms answered: only
        // the platform side is written back, onto what is stored now.
        let mut now = self.redeem_settings()?;
        for r in &mut now.redeems {
            if let Some((_, t, k)) = done.iter().find(|(id, _, _)| *id == r.id) {
                r.on_twitch = t.clone();
                r.on_kick = k.clone();
            }
        }
        self.save_redeem_settings(&now)
    }

    async fn sync_twitch(&self, r: &Redeem, bid: &str, token: &Token) -> Result<PlatformReward> {
        let mut out = r.on_twitch.clone();
        out.error.clear();
        let wanted = r.twitch && r.enabled;
        let token = match token {
            Token::Ok(t) => t,
            Token::No(_) => {
                if wanted && out.id.is_empty() {
                    out.error = "Allow Moomu on Twitch to make this reward.".into();
                }
                return Ok(out);
            }
        };
        let app = App::user(&self.env, token)?;
        let base = format!("/channel_points/custom_rewards?broadcaster_id={bid}");
        if !out.id.is_empty() {
            let path = format!("{base}&id={}", enc(&out.id));
            if !r.twitch {
                let (status, v) = app.helix(Method::Delete, &path, None).await?;
                if status < 300 || status == 404 {
                    out.id.clear();
                } else {
                    out.error = twitch_refusal(status, msg(&v));
                }
                return Ok(out);
            }
            let (status, v) = app
                .helix(Method::Patch, &path, Some(twitch_body(r)))
                .await?;
            if status < 300 {
                return Ok(out);
            }
            if status != 404 {
                out.error = twitch_refusal(status, msg(&v));
                return Ok(out);
            }
            // Removed on Twitch itself: make it again below.
            out.id.clear();
        }
        if !wanted {
            return Ok(out);
        }
        let (status, v) = app.helix(Method::Post, &base, Some(twitch_body(r))).await?;
        match v["data"][0]["id"].as_str() {
            Some(id) if status < 300 => out.id = id.into(),
            _ => out.error = twitch_refusal(status, msg(&v)),
        }
        Ok(out)
    }

    async fn sync_kick(&self, r: &Redeem, allowed: bool) -> Result<PlatformReward> {
        let mut out = r.on_kick.clone();
        out.error.clear();
        let wanted = r.kick && r.enabled;
        if !allowed {
            if wanted && out.id.is_empty() {
                out.error = "Allow Moomu on Kick to make this reward.".into();
            }
            return Ok(out);
        }
        let base = format!("{}/channels/rewards", self.kick_api());
        if !out.id.is_empty() {
            let url = format!("{base}/{}", enc(&out.id));
            if !r.kick {
                match self
                    .platform_api(Platform::Kick, Method::Delete, &url, None)
                    .await?
                {
                    Some((s, _)) if s < 300 || s == 404 => out.id.clear(),
                    Some((s, v)) => out.error = kick_refusal(s, msg(&v)),
                    None => out.error = "Kick did not answer. Save again to retry.".into(),
                }
                return Ok(out);
            }
            match self
                .platform_api(Platform::Kick, Method::Patch, &url, Some(&kick_body(r)))
                .await?
            {
                Some((s, _)) if s < 300 => return Ok(out),
                Some((404, _)) => out.id.clear(),
                Some((s, v)) => {
                    out.error = kick_refusal(s, msg(&v));
                    return Ok(out);
                }
                None => {
                    out.error = "Kick did not answer. Save again to retry.".into();
                    return Ok(out);
                }
            }
        }
        if !wanted {
            return Ok(out);
        }
        match self
            .platform_api(Platform::Kick, Method::Post, &base, Some(&kick_body(r)))
            .await?
        {
            Some((s, v)) if s < 300 => match id_text(&v["data"]["id"]) {
                Some(id) => out.id = id,
                None => out.error = kick_refusal(s, "no reward id came back"),
            },
            Some((s, v)) => out.error = kick_refusal(s, msg(&v)),
            None => out.error = "Kick did not answer. Save again to retry.".into(),
        }
        Ok(out)
    }

    /// Take a removed redeem's rewards off Twitch and Kick.
    async fn remove_reward(&self, r: &Redeem) {
        if !r.on_twitch.id.is_empty() {
            if let (Some(bid), Ok(Token::Ok(token))) =
                (self.broadcaster_id(), self.user_token(PURPOSE).await)
            {
                let path = format!(
                    "/channel_points/custom_rewards?broadcaster_id={bid}&id={}",
                    enc(&r.on_twitch.id)
                );
                if let Ok(app) = App::user(&self.env, &token) {
                    let _ = app.helix(Method::Delete, &path, None).await;
                }
            }
        }
        if !r.on_kick.id.is_empty() {
            let url = format!(
                "{}/channels/rewards/{}",
                self.kick_api(),
                enc(&r.on_kick.id)
            );
            let _ = self
                .platform_api(Platform::Kick, Method::Delete, &url, None)
                .await;
        }
    }

    /// The Moomu redeem a redemption is for, if Moomu made its reward. A
    /// test from the dashboard names its redeem, or is text to speech.
    pub(crate) fn redeem_of<'a>(&self, event: &Event, s: &'a RedeemSettings) -> Option<&'a Redeem> {
        if event.kind != EventKind::Redemption {
            return None;
        }
        match event.platform {
            Platform::Moomu if event.raw_type == TEST_TYPE => {
                match event.raw["moomuRedeem"].as_str() {
                    Some(id) => s.redeems.iter().find(|r| r.id == id),
                    None => s.tts_redeem(),
                }
            }
            Platform::Twitch | Platform::Kick => {
                let reward = id_text(&event.raw["reward"]["id"])?;
                s.by_reward(event.platform == Platform::Twitch, &reward)
            }
            _ => None,
        }
    }

    /// Whether an event is a redemption of the text to speech redeem.
    pub(crate) fn is_tts_redemption(&self, event: &Event) -> bool {
        let Ok(s) = self.redeem_settings() else {
            return false;
        };
        self.redeem_of(event, &s)
            .is_some_and(|r| r.kind == RedeemKind::Tts)
    }

    /// Read a text to speech redemption aloud, or give the points back.
    pub(crate) async fn run_tts_redeem(&self, stored: &StoredEvent) {
        use crate::diagnostics::Status;
        let event = &stored.event;
        let test = event.platform == Platform::Moomu;
        let ok = match self.speak_redemption(stored, test).await {
            Ok(Ok(())) => true,
            Ok(Err(why)) => {
                self.diagnose_alert(event, Status::Skipped, why);
                console_log!("Text to speech redemption {} given back: {why}", event.id);
                false
            }
            Err(e) => {
                self.diagnose_alert(
                    event,
                    Status::Failed,
                    "Text to speech could not prepare this redemption.",
                );
                console_error!("Text to speech redemption {} failed: {e}", event.id);
                false
            }
        };
        if !test {
            if let Err(e) = self.settle_redemption(event, ok).await {
                console_error!("Redemption {} could not be settled: {e}", event.id);
            }
        }
    }

    fn redemption_script(
        &self,
        event: &Event,
        test: bool,
    ) -> Result<std::result::Result<String, &'static str>> {
        let s = self.redeem_settings()?;
        let Some(r) = s.tts_redeem() else {
            return Ok(Err("no text to speech redeem"));
        };
        if !test && !r.enabled {
            return Ok(Err("text to speech is switched off"));
        }
        if !self.reward_speech_online(&s)? {
            return Ok(Err("TTS output is offline, muted or paused"));
        }
        // Kick has no cooldown of its own, so Moomu keeps it for both.
        let last: i64 = self
            .config("redeem_tts_last")?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if !test && r.cooldown > 0 && now() - last < i64::from(r.cooldown) * 1000 {
            return Ok(Err("still cooling down"));
        }
        let banned = self.mod_settings()?.words;
        let name = event
            .actor
            .as_ref()
            .map(|a| a.display_name.as_str())
            .unwrap_or("Someone");
        let Some(text) = s
            .tts
            .speech(&banned, name, event.message.as_deref().unwrap_or(""))
        else {
            return Ok(Err("nothing safe to read"));
        };
        Ok(Ok(text))
    }

    async fn speak_redemption(
        &self,
        stored: &StoredEvent,
        test: bool,
    ) -> Result<std::result::Result<(), &'static str>> {
        let event = &stored.event;
        let text = match self.redemption_script(event, test)? {
            Ok(text) => text,
            Err(reason) => return Ok(Err(reason)),
        };
        let audio = match crate::polly::render(&self.env, &text).await {
            Ok(audio) => audio,
            Err(e) => {
                console_error!("Could not generate redemption speech: {e}");
                return Ok(Err("the voice did not answer"));
            }
        };
        // Connections, the filter and the shared cooldown may all change
        // while the provider is synthesizing this message.
        if self.redemption_script(event, test)?.as_ref() != Ok(&text) {
            return Ok(Err("TTS availability changed during synthesis"));
        }
        self.attach_speech(&event.id, &text, &audio)?;
        let at = now();
        if !test {
            self.set_config("redeem_tts_last", &at.to_string())?;
        }
        self.sql.exec(
            "INSERT INTO alerts (event_seq, lane) VALUES (?, ?)",
            vec![
                (stored.seq as i64).into(),
                crate::channel::LANE_REDEEM.into(),
            ],
        )?;
        self.diagnose_queued(event, crate::channel::LANE_REDEEM);
        if self.dispatch().await?.is_none() {
            self.broadcast_state()?;
        }
        Ok(Ok(()))
    }

    /// Mark a redemption done, or give the points back.
    async fn settle_redemption(&self, event: &Event, ok: bool) -> Result<()> {
        let (Some(id), Some(reward)) = (
            id_text(&event.raw["id"]),
            id_text(&event.raw["reward"]["id"]),
        ) else {
            return Ok(());
        };
        match event.platform {
            Platform::Twitch => {
                let (Some(bid), Token::Ok(token)) =
                    (self.broadcaster_id(), self.user_token(PURPOSE).await?)
                else {
                    return Ok(());
                };
                let path = format!(
                    "/channel_points/custom_rewards/redemptions?broadcaster_id={bid}&reward_id={}&id={}",
                    enc(&reward),
                    enc(&id)
                );
                let status = if ok { "FULFILLED" } else { "CANCELED" };
                let (code, v) = App::user(&self.env, &token)?
                    .helix(Method::Patch, &path, Some(json!({ "status": status })))
                    .await?;
                if code >= 300 {
                    console_warn!("Twitch did not settle redemption {id}: {code} {v}");
                }
            }
            Platform::Kick => {
                let url = format!(
                    "{}/channels/rewards/redemptions/{}",
                    self.kick_api(),
                    if ok { "accept" } else { "reject" }
                );
                match self
                    .platform_api(
                        Platform::Kick,
                        Method::Post,
                        &url,
                        Some(&json!({ "ids": [id] })),
                    )
                    .await?
                {
                    Some((s, _)) if s < 300 => {}
                    other => console_warn!("Kick did not settle redemption {id}: {other:?}"),
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// The speech made for a redemption's alert, if any.
    pub(crate) fn attach_speech(&self, event_id: &str, text: &str, audio: &[u8]) -> Result<()> {
        let id = format!("rdm_{}", random_hex(12)?);
        self.keep_speech(&id, text, audio)?;
        let ms = self
            .sql
            .exec("SELECT ms FROM tts WHERE id = ?", vec![id.as_str().into()])?
            .to_array::<Value>()?
            .first()
            .and_then(|v| v["ms"].as_f64())
            .unwrap_or(3000.0);
        let at = now();
        self.sql.exec(
            "DELETE FROM redeem_speech WHERE created_at < ?",
            vec![((at - KEEP_MS) as f64).into()],
        )?;
        self.sql.exec(
            "INSERT OR REPLACE INTO redeem_speech (event_id, tts, text, ms, created_at)
             VALUES (?, ?, ?, ?, ?)",
            vec![
                event_id.into(),
                id.into(),
                text.into(),
                ms.into(),
                (at as f64).into(),
            ],
        )?;
        Ok(())
    }

    pub(crate) fn redeem_speech(&self, event: &Event) -> Option<Spoken> {
        if !matches!(
            event.kind,
            EventKind::Redemption
                | EventKind::Cheer
                | EventKind::CommunityGift
                | EventKind::Subscriber
                | EventKind::Tip
                | EventKind::Charity
        ) {
            return None;
        }
        let row = self
            .sql
            .exec(
                "SELECT r.tts AS tts, r.text AS text, r.ms AS ms FROM redeem_speech r
                 JOIN tts t ON t.id = r.tts WHERE r.event_id = ? AND t.safety >= ? AND t.created_at >= ?",
                vec![event.id.as_str().into(), self.required_speech_safety().ok()?.into(), ((now() - KEEP_MS) as f64).into()],
            )
            .ok()?
            .to_array::<SpeechRow>()
            .ok()?
            .into_iter()
            .next()?;
        Some(Spoken {
            id: row.tts,
            ms: row.ms as u32,
            text: row.text,
        })
    }

    /// Explicitly send to stream. Private TTS previews never use this path.
    pub(crate) async fn test_redeem(
        &self,
        message: &str,
        redeem: Option<&str>,
    ) -> Result<std::result::Result<Value, String>> {
        let s = self.redeem_settings()?;
        if message.chars().count() > 1000 {
            return Ok(Err("Use up to 1,000 characters.".into()));
        }
        let message = message.to_owned();
        let picked = match redeem {
            Some(id) => match s.redeems.iter().find(|r| r.id == id) {
                Some(r) => Some(r),
                None => return Ok(Err("Save this redeem first, then try it.".into())),
            },
            None => None,
        };
        let plain = picked.filter(|r| r.kind != RedeemKind::Tts);
        if !s.overlay.enabled && (plain.is_some() || !s.tts.separate) {
            return Ok(Err(
                "Redemptions are switched off for the stream. Switch on Show on stream first."
                    .into(),
            ));
        }
        let text = if plain.is_some() {
            String::new()
        } else {
            let banned = self.mod_settings()?.words;
            let Some(text) = s.tts.speech(&banned, "Moomu", &message) else {
                return Ok(Err(
                    "Nothing in that message would be read, so the viewer would get their points back."
                        .into(),
                ));
            };
            if !self.reward_speech_online(&s)? {
                return Ok(Err(
                    "Connect your TTS output and make sure playback is unmuted and running.".into(),
                ));
            }
            text
        };
        let at = now();
        let title = plain
            .or(s.tts_redeem())
            .map(|r| r.title.clone())
            .unwrap_or_else(|| "Text to speech".into());
        let cost = plain.or(s.tts_redeem()).map(|r| f64::from(r.cost));
        // A plain redeem's test shows a message only when viewers type one.
        let message = match plain {
            Some(r) if !r.input || message.trim().is_empty() => None,
            _ => Some(message),
        };
        let event = Event {
            id: format!("moomu:test:redeem:{at}:{}", random_hex(6)?),
            channel: self.key().unwrap_or_default(),
            platform: Platform::Moomu,
            kind: EventKind::Redemption,
            raw_type: TEST_TYPE.into(),
            created_at: js_sys::Date::new_0().to_iso_string().into(),
            actor: Some(Actor {
                id: "0".into(),
                login: "moomu".into(),
                display_name: "Moomu".into(),
            }),
            amount: cost,
            currency: None,
            message,
            tier: None,
            gifted: false,
            sender: None,
            redemption: Some(title),
            chat: None,
            raw: plain.map_or(Value::Null, |r| json!({ "moomuRedeem": r.id })),
        };
        let probe = event.clone();
        self.ingest(event).await?;
        if plain.is_some() {
            return Ok(Ok(json!({ "text": text })));
        }
        let Some(spoken) = self.redeem_speech(&probe) else {
            return Ok(Err(
                "The voice did not answer, so nothing played. Try again in a minute.".into(),
            ));
        };
        Ok(Ok(json!({
            "text": text,
            "tts": spoken.id,
            "ms": spoken.ms,
            "overlays": self.reward_speech_outputs(&self.redeem_settings()?),
            "muted": self.setting("muted")?,
        })))
    }
}

/// Whether two versions of a redeem look the same on Twitch and Kick.
fn same_on_platforms(a: &Redeem, b: &Redeem) -> bool {
    a.title == b.title
        && a.prompt == b.prompt
        && a.cost == b.cost
        && a.enabled == b.enabled
        && a.input == b.input
        && a.cooldown == b.cooldown
        && a.twitch == b.twitch
        && a.kick == b.kick
}

fn twitch_body(r: &Redeem) -> Value {
    let mut b = json!({
        "title": r.title,
        "cost": r.cost,
        "prompt": r.prompt,
        "is_enabled": r.enabled,
        "is_user_input_required": r.input,
        "is_global_cooldown_enabled": r.cooldown > 0,
        // Text to speech stays in the queue so Moomu can give points back.
        "should_redemptions_skip_request_queue": r.kind != RedeemKind::Tts,
    });
    if r.cooldown > 0 {
        b["global_cooldown_seconds"] = json!(r.cooldown);
    }
    b
}

fn kick_body(r: &Redeem) -> Value {
    json!({
        "title": r.title,
        "cost": r.cost,
        "description": r.prompt,
        "is_enabled": r.enabled,
        "is_paused": false,
        "is_user_input_required": r.input,
        "should_redemptions_skip_request_queue": r.kind != RedeemKind::Tts,
    })
}

/// A platform's error message, from either Twitch's or Kick's shape.
fn msg(v: &Value) -> &str {
    v["message"]
        .as_str()
        .or_else(|| v["error"].as_str())
        .unwrap_or("")
}

/// An id that may come as text or as a number.
fn id_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn enc(s: &str) -> String {
    moomu_core::auth::encode(s)
}
