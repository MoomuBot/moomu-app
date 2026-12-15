//! `!translate` in the channel's Durable Object (the language list, the
//! settings and the chat line are in `moomu_core::translate`).
//!
//! Translations come from Google Translate's free endpoint, which needs no
//! key. A streamer can switch to the AI and key they set up for `!ask`;
//! while that is missing, or while they are offline with `!ask` set to
//! answer only while live, the free endpoint answers instead, so viewers
//! always get a translation. `MOOMU_LOOKUP_URL` points the free endpoint at
//! the test server (`{base}/translate`).

use moomu_core::bot::BotSettings;
use moomu_core::translate::{self as core, AiAnswer, Engine, TranslateSettings};
use serde::Serialize;
use worker::*;

use crate::builtins::Chatter;
use crate::channel::ChannelDo;
use crate::community::Ask;

const SETTINGS: &str = "translate_settings";

/// The `!translate` part of `GET /bot`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateView {
    pub settings: TranslateSettings,
}

impl ChannelDo {
    pub(crate) fn translate_settings(&self) -> Result<TranslateSettings> {
        Ok(self
            .config(SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(crate) fn translate_view(&self) -> Result<TranslateView> {
        Ok(TranslateView {
            settings: self.translate_settings()?,
        })
    }

    pub(crate) fn save_translate(
        &self,
        s: TranslateSettings,
    ) -> Result<std::result::Result<(), String>> {
        match s.validated() {
            Ok(s) => {
                let ask = self.chatbot_settings()?;
                if let Some(a) = s.aliases.iter().find(|a| ask.answers_to(a)) {
                    return Ok(Err(format!(
                        "!{a} already runs !ask, so !translate can't use it."
                    )));
                }
                let changed = self.translate_settings()?.aliases != s.aliases;
                self.set_config(SETTINGS, &serde_json::to_string(&s)?)?;
                if changed {
                    self.commands_changed();
                }
                Ok(Ok(()))
            }
            Err(m) => Ok(Err(m)),
        }
    }

    /// The built-in command `trigger` stands for: `translate` or `ask` for
    /// one of their aliases, else `trigger` itself. A command or counter of the
    /// streamer's own with that name comes first, as for every built-in.
    pub(crate) fn resolve_builtin<'t>(
        &self,
        settings: &BotSettings,
        trigger: &'t str,
    ) -> Result<&'t str> {
        let t = trigger.to_lowercase();
        if moomu_core::builtins::builtin(&t).is_some()
            || settings.find(&t).is_some()
            || settings.counter(&t).is_some()
        {
            return Ok(trigger);
        }
        Ok(if self.translate_settings()?.answers_to(&t) {
            "translate"
        } else if self.chatbot_settings()?.answers_to(&t) {
            "ask"
        } else {
            trigger
        })
    }

    /// Whether `trigger` runs `!translate` in this channel.
    pub(crate) fn is_translate(&self, settings: &BotSettings, trigger: &str) -> Result<bool> {
        Ok(self.resolve_builtin(settings, trigger)? == "translate"
            && settings.builtin("translate").is_some())
    }

    /// Answer `!translate`. Always says something: the translation, or why
    /// there is none.
    pub(crate) async fn translate_reply(
        &self,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let job = match core::job("translate", args, who.parent) {
            Ok(j) => j,
            Err(line) => return Ok(line),
        };
        let emotes = self.emote_codes(who.platform, ask.now).await;
        let Some(text) = core::input(&job.text, &emotes) else {
            return Ok("There's nothing to translate there, only emotes and links.".into());
        };
        let speaker = job.speaker.as_deref().unwrap_or(who.name);
        let target = job.target;

        // The streamer's AI, when they chose it and it may answer now.
        let mut ai = None;
        if self.translate_settings()?.engine == Engine::Ai {
            if let Some(key) = self.ask_key()? {
                let s = self.ask_settings()?;
                if ask.dry || s.answer_offline || self.platform_uptime(who.platform)?.is_some() {
                    ai = Some((s, key));
                }
            }
        }
        let line = match ai {
            Some((s, key)) => {
                let answer = match self
                    .call_ai(&s, &key, &core::ai_prompt(target), &text)
                    .await?
                {
                    Ok(a) => a,
                    Err(line) => return Ok(line),
                };
                match core::ai_answer(&answer) {
                    Some(AiAnswer::Same) => return Ok(core::already(target)),
                    Some(AiAnswer::Text(t, from)) => {
                        if from.as_deref() == Some(target.name) {
                            return Ok(core::already(target));
                        }
                        core::line(speaker, from.as_deref(), target, &t)
                    }
                    None => {
                        return Ok("The translation came back empty. Try again in a minute.".into())
                    }
                }
            }
            None => {
                let url = core::free_url(&text, target, self.var("MOOMU_LOOKUP_URL").as_deref());
                let Some((t, code)) = self
                    .lookup_json(&url)
                    .await
                    .and_then(|v| core::free_answer(&v))
                else {
                    return Ok("The translator did not answer. Try again in a minute.".into());
                };
                if core::same_language(&code, target) || t.trim() == text.trim() {
                    return Ok(core::already(target));
                }
                core::line(speaker, core::name_of(&code), target, &t)
            }
        };
        if moomu_core::moderation::blocks_bot_text(&self.mod_settings()?, &line) {
            return Ok("I can't post that translation here.".into());
        }
        Ok(line)
    }
}
