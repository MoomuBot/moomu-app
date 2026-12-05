//! `!ask` in the channel's Durable Object: the streamer's AI key, sealed with
//! `MOOMU_TOKEN_KEY`, and the call to their AI. The request and answer shapes
//! are in `moomu_core::ask`. `MOOMU_LOOKUP_URL` points the AI at the test
//! server (`{base}/ai`) instead.

use moomu_core::ask::{
    self as core, answer_text, chat_line, error_line, key_hint, AskSettings, AskUpdate, AskView,
};
use worker::*;

use crate::builtins::Chatter;
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::util::SealKeys;

const SETTINGS: &str = "ask_settings";
const KEY: &str = "ask_key";
const HINT: &str = "ask_key_hint";

/// The streamer's saved AI key, as `!ask` finds it.
pub(crate) enum SavedKey {
    None,
    /// Saved, but sealed with a key this Worker no longer has, so it has to
    /// be pasted again.
    Unreadable,
    Ok(String),
}

impl ChannelDo {
    pub(crate) fn ask_settings(&self) -> Result<AskSettings> {
        Ok(self
            .config(SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    /// Whether the streamer has saved an AI key that opens, so `!ask` can
    /// answer.
    pub(crate) fn has_ask_key(&self) -> Result<bool> {
        Ok(matches!(self.saved_ask_key()?, SavedKey::Ok(_)))
    }

    pub(crate) fn ask_view(&self) -> Result<AskView> {
        // A key that no longer opens shows as not saved, and as lost, so the
        // Commands page asks for it again and says why.
        let found = self.saved_ask_key()?;
        Ok(AskView {
            settings: self.ask_settings()?,
            key_hint: if matches!(found, SavedKey::Ok(_)) {
                self.config(HINT)?.filter(|h| !h.is_empty())
            } else {
                None
            },
            key_lost: matches!(found, SavedKey::Unreadable),
        })
    }

    /// Save the streamer's `!ask` choices. A new key is sealed before it is
    /// stored and is never sent back.
    pub(crate) fn save_ask(
        &self,
        update: AskUpdate,
    ) -> Result<std::result::Result<AskView, String>> {
        let clear = update.clear_key;
        let (settings, key) = match update.validated() {
            Ok(v) => v,
            Err(m) => return Ok(Err(m)),
        };
        self.set_config(SETTINGS, &serde_json::to_string(&settings)?)?;
        if let Some(k) = key {
            self.set_config(KEY, &SealKeys::from_env(&self.env)?.seal(&k)?)?;
            self.set_config(HINT, &key_hint(&k))?;
        } else if clear {
            self.set_config(KEY, "")?;
            self.set_config(HINT, "")?;
        }
        Ok(Ok(self.ask_view()?))
    }

    pub(crate) fn ask_key(&self) -> Result<Option<String>> {
        Ok(match self.saved_ask_key()? {
            SavedKey::Ok(k) => Some(k),
            SavedKey::None | SavedKey::Unreadable => None,
        })
    }

    /// The saved key, opened. One sealed before `MOOMU_TOKEN_KEY` changed is
    /// opened with the old key while it is still set, and sealed again with
    /// the new one.
    pub(crate) fn saved_ask_key(&self) -> Result<SavedKey> {
        let Some(sealed) = self.config(KEY)?.filter(|k| !k.is_empty()) else {
            return Ok(SavedKey::None);
        };
        let keys = SealKeys::from_env(&self.env)?;
        Ok(match keys.open_marked(&sealed) {
            Some((key, old)) => {
                if old {
                    self.set_config(KEY, &keys.seal(&key)?)?;
                }
                SavedKey::Ok(key)
            }
            None => {
                console_log!("!ask: the saved AI key no longer opens");
                SavedKey::Unreadable
            }
        })
    }

    /// Answer `!ask`. Empty means say nothing.
    pub(crate) async fn ask_reply(
        &self,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let key = match self.saved_ask_key()? {
            SavedKey::Ok(k) => k,
            // Viewers in a channel without a key see nothing; the test chat
            // tells the streamer what is missing.
            _ if !ask.dry => return Ok(String::new()),
            SavedKey::None => {
                return Ok(
                    "Add an AI API key under Ask on the Commands page to turn on !ask.".into(),
                )
            }
            SavedKey::Unreadable => {
                return Ok("Your saved AI key can't be read since the Moomu update. \
                    Paste it again under Ask on the Commands page."
                    .into())
            }
        };
        let settings = self.ask_settings()?;
        // Offline channels stay quiet unless the streamer chose otherwise, so
        // nobody spends their key on an empty stream. The test chat answers.
        if !ask.dry && !settings.answer_offline && self.uptime_ms()?.is_none() {
            return Ok(String::new());
        }
        let Some(question) = core::question(args) else {
            return Ok(format!(
                "@{} Ask a question, such as !ask why is the sky blue?",
                who.name
            ));
        };
        let emotes = self.emote_codes(ask.now).await;
        let system = core::system_prompt(ask.channel, who.name, &settings.instructions, &emotes);
        let question = core::with_earlier(&question, who.earlier);
        let answer = match self.call_ai(&settings, &key, &system, &question).await? {
            Ok(a) => a,
            Err(line) => return Ok(line),
        };
        let line = chat_line(who.name, &answer);
        if moomu_core::moderation::blocks_bot_text(&self.mod_settings()?, &line) {
            return Ok(format!("@{} I can't answer that one here.", who.name));
        }
        Ok(line)
    }

    /// Send `user` to the streamer's AI with the instructions `system`.
    /// `Err` holds the line for chat when the AI refuses or fails.
    pub(crate) async fn call_ai(
        &self,
        settings: &AskSettings,
        key: &str,
        system: &str,
        user: &str,
    ) -> Result<std::result::Result<String, String>> {
        let base = self.var("MOOMU_LOOKUP_URL").map(|b| format!("{b}/ai"));
        let req = core::request(settings, key, system, user, base.as_deref());
        let headers = Headers::new();
        headers.set("Content-Type", "application/json")?;
        for (name, value) in &req.headers {
            headers.set(name, value)?;
        }
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(headers)
            .with_body(Some(req.body.to_string().into()));
        let request = Request::new_with_init(&req.url, &init)?;
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(core::TIMEOUT_MS));
        let mut res = match Fetch::Request(request).send_with_signal(&signal).await {
            Ok(r) => r,
            Err(_) => return Ok(Err(error_line(settings.provider, 0))),
        };
        let status = res.status_code();
        if status != 200 {
            console_log!("AI call: {} answered {status}", settings.provider.label());
            return Ok(Err(error_line(settings.provider, status)));
        }
        Ok(res
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| answer_text(settings.provider, &v))
            .ok_or_else(|| error_line(settings.provider, 0)))
    }
}
