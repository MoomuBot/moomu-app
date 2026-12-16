//! Shared TTS controls. Payment rules, reward costs and bot commands stay
//! with their owners. Changing playback must never resync platform rewards.

use crate::channel::ChannelDo;
use moomu_core::protocol::Role;
use moomu_core::redeems::{RedeemSettings, TtsRules};
use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

#[derive(Deserialize)]
struct Guard {
    guard: bool,
}

#[derive(Deserialize)]
struct Preview {
    message: String,
}

impl ChannelDo {
    /// Preserve the choice made before the guard covered every speech source.
    /// This owner-only setting is independent of editor and payment forms.
    pub(crate) fn speech_guard(&self) -> Result<bool> {
        if let Some(value) = self.config("speech_guard")? {
            return Ok(value != "off");
        }
        Ok(self.stored_tip_settings()?.tts_guard)
    }

    pub(crate) async fn save_speech_guard(&self, mut req: Request) -> Result<Response> {
        let Ok(Guard { guard }) = req.json().await else {
            return Response::error("Choose whether to filter disguised slurs.", 400);
        };
        self.set_config("speech_guard", if guard { "on" } else { "off" })?;
        Response::from_json(&json!({ "guard": guard }))
    }

    pub(crate) async fn speech_view(&self) -> Result<Value> {
        // A cold availability probe may yield. Read connection counts afterwards.
        let ready = crate::polly::ready(&self.env).await;
        let s = self.redeem_settings()?;
        let store = self.store_settings()?;
        let store_enabled = store.enabled
            && self.loyalty_settings()?.enabled
            && self.bot_settings()?.enabled
            && store
                .items
                .iter()
                .any(|i| i.enabled && i.tts && i.stock != Some(0));
        let tips = self.tip_settings()?;
        Ok(json!({
            "settings": s.tts,
            "ready": ready,
            "connected": self.sockets(Role::Speech).len(),
            "alertOverlays": self.sockets(Role::Overlay).len(),
            "redeemOverlays": self.sockets(Role::Redeems).len(),
            "muted": self.setting("muted")?,
            "paused": self.setting("paused")?,
            "rewardsEnabled": s.overlay.enabled,
            "rewardSound": s.overlay.sound.is_some(),
            "rewardEnabled": s.tts_redeem().is_some_and(|r| r.enabled),
            "storeEnabled": store_enabled,
            "tipsEnabled": tips.enabled && tips.tts,
        }))
    }

    pub(crate) async fn save_speech(&self, mut req: Request) -> Result<Response> {
        let Ok(mut rules) = req.json::<TtsRules>().await else {
            return Response::error("Check your TTS settings.", 400);
        };
        let before = self.redeem_settings()?;
        rules.guard = before.tts.guard;
        let mut next = before.clone();
        next.tts = rules;
        let next = match next.validate(&before) {
            Ok(s) => s,
            Err(e) => return Response::error(e.0, 400),
        };
        self.save_redeem_settings(&next)?;
        Response::from_json(&self.speech_view().await?)
    }

    /// Return audio only to the signed-in editor. No event, overlay, history
    /// entry, persistent MP3 or reusable playback URL is created.
    pub(crate) async fn preview_speech(&self, mut req: Request) -> Result<Response> {
        let Ok(Preview { message }) = req.json().await else {
            return Response::error("Enter a message to preview.", 400);
        };
        if message.chars().count() > 1000 {
            return Response::error("Use up to 1,000 characters.", 400);
        }
        let rules = self.redeem_settings()?.tts;
        let Some(text) = rules.speech(&self.mod_settings()?.words, "Moomu", &message) else {
            return Response::error("There’s nothing to read after filtering.", 400);
        };
        let Ok(audio) = crate::polly::render(&self.env, &text).await else {
            return Response::error("TTS is unavailable. Try again in a minute.", 503);
        };
        if self
            .redeem_settings()?
            .tts
            .speech(&self.mod_settings()?.words, "Moomu", &message)
            .as_ref()
            != Some(&text)
        {
            return Response::error("TTS settings changed. Preview the message again.", 409);
        }
        let mut response = Response::from_json(&json!({
            "text": text, "audio": moomu_core::media::b64_encode(&audio),
        }))?;
        response
            .headers_mut()
            .set("Cache-Control", "private, no-store")?;
        Ok(response)
    }

    pub(crate) fn reward_speech_outputs(&self, s: &RedeemSettings) -> usize {
        self.sockets(if s.tts.separate {
            Role::Speech
        } else {
            Role::Redeems
        })
        .len()
    }

    /// Check on both sides of synthesis, before committing points.
    pub(crate) fn reward_speech_online(&self, s: &RedeemSettings) -> Result<bool> {
        Ok(s.tts.volume > 0
            && (s.tts.separate || s.overlay.enabled)
            && !self.setting("muted")?
            && !self.setting("paused")?
            && self.reward_speech_outputs(s) > 0)
    }
}
