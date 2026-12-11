//! Stream Deck keys (`POST /v1/channels/{key}/deck/{action}`).
//!
//! The Moomu Stream Deck plugin signs in like Moomu Control (the device
//! code sign in in `apps`) and holds only a Moomu API token. Each key asks
//! Moomu to act, and Moomu uses the tokens it already keeps, so no Twitch
//! token ever reaches the plugin and nothing here works without signing in.
//!
//! * `shoutout` `{ "login": "name" }`: the `!so` line in chat and Twitch's
//!   own shoutout card when it is due.
//! * `clip` `{ "title": "...", "post": true }`: a Twitch clip, with its link
//!   in chat unless `post` is false.
//! * `ad` `{ "length": 30..180 }`: an ad break on Twitch, through the
//!   streamer's Moomu Control permission (`apps`).
//! * `chat` `{ "text": "..." }`: a line in chat as the bot, on every
//!   platform that is switched on.
//!
//! Skipping songs, alerts and text to speech, and pausing or muting alerts,
//! use the routes the dashboard already has (`songs/skip`, `alerts/*`).
//!
//! Every answer is `200 { "ok": bool, "message": "..." }`, so a key can show
//! a tick or a warning and the plugin can log why.

use moomu_core::bot::UserLevel;
use moomu_core::Platform;
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

use crate::bot::sender;
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::twitch_api::App;

/// The longest chat line the plugin may send. Twitch allows 500 characters,
/// Kick and YouTube a little less, so keep to the smallest.
const MAX_CHAT: usize = 200;
/// Twitch's longest ad break, in seconds.
const MAX_AD: u64 = 180;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct DeckBody {
    login: Option<String>,
    title: Option<String>,
    post: Option<bool>,
    length: Option<u64>,
    text: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct DeckResult {
    pub ok: bool,
    pub message: String,
}

fn done(ok: bool, message: impl Into<String>) -> DeckResult {
    DeckResult {
        ok,
        message: message.into(),
    }
}

/// The ad length Twitch accepts nearest to `asked`: 30 seconds when none
/// was asked, at most 180.
fn ad_length(asked: Option<u64>) -> u64 {
    asked.unwrap_or(30).clamp(1, MAX_AD)
}

/// A chat line from a key: one line, trimmed, at most `MAX_CHAT` characters.
fn chat_line(text: &str) -> String {
    let one: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    one.trim().chars().take(MAX_CHAT).collect()
}

impl ChannelDo {
    pub(crate) async fn deck(&self, mut req: Request, action: &str) -> Result<Response> {
        let body: DeckBody = req.json().await.unwrap_or_default();
        let now = Date::now().as_millis() as i64;
        let result = match action {
            "shoutout" => self.deck_shoutout(body.login.as_deref(), now).await?,
            "clip" => {
                let (ok, words) = self.clip_now(body.title.as_deref().unwrap_or("")).await?;
                if ok && body.post.unwrap_or(true) {
                    self.say_everywhere(&words, now).await?;
                }
                done(ok, words)
            }
            "ad" => self.deck_ad(ad_length(body.length)).await?,
            "chat" => {
                let line = chat_line(body.text.as_deref().unwrap_or(""));
                if line.is_empty() {
                    done(false, "Type the message for this key first.")
                } else if !self.bot_settings()?.enabled {
                    done(
                        false,
                        "Moomu's bot is off. Turn it on on the Commands page.",
                    )
                } else {
                    let n = self.say_everywhere(&line, now).await?;
                    if n == 0 {
                        done(false, "No platform is switched on for chat.")
                    } else {
                        done(true, "Sent.")
                    }
                }
            }
            _ => return Response::error("Unknown key action", 404),
        };
        Response::from_json(&result)
    }

    async fn deck_shoutout(&self, login: Option<&str>, now: i64) -> Result<DeckResult> {
        let channel = self.channel_name()?;
        let ask = Ask {
            level: UserLevel::Broadcaster,
            channel: &channel,
            now,
            dry: false,
        };
        let name = login.map(|l| {
            // Take a pasted twitch.tv link as the name at its end.
            l.trim()
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or("")
                .to_string()
        });
        if name.as_deref().is_none_or(|n| n.trim().is_empty()) {
            return Ok(done(false, "Type who to shout out for this key first."));
        }
        Ok(match self.shoutout_name(name.as_deref(), &ask).await? {
            Ok(line) => {
                if self.bot_settings()?.enabled {
                    self.say_everywhere(&line, now).await?;
                }
                done(true, line)
            }
            Err(why) => done(false, why),
        })
    }

    async fn deck_ad(&self, length: u64) -> Result<DeckResult> {
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok(done(
                false,
                "Ads run on Twitch, and no Twitch account is linked.",
            ));
        };
        let token = match self.app_token(false).await? {
            Ok((t, _)) => t,
            Err(_) => {
                return Ok(done(
                    false,
                    "Moomu needs your Twitch permission to run ads. Sign in to Moomu Control or allow it again on Moomu's dashboard.",
                ))
            }
        };
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Post,
                "/channels/commercial",
                Some(json!({ "broadcaster_id": broadcaster, "length": length })),
            )
            .await?;
        if status == 401 {
            self.forget_token("apps");
        }
        if status == 200 {
            let ran = v["data"][0]["length"].as_u64().unwrap_or(length);
            return Ok(done(true, format!("Running a {ran} second ad.")));
        }
        Ok(done(
            false,
            format!(
                "Twitch did not run the ad: {}",
                v["message"].as_str().unwrap_or("no reason given")
            ),
        ))
    }

    /// Say `text` as the bot on Twitch, Kick and YouTube, wherever the
    /// channel is linked and switched on. Returns how many it went to.
    async fn say_everywhere(&self, text: &str, now: i64) -> Result<usize> {
        let broadcaster = self.broadcaster_id();
        let mut sent = 0;
        for p in [Platform::Twitch, Platform::Kick, Platform::Youtube] {
            let linked = match p {
                Platform::Twitch => broadcaster.is_some(),
                _ => self.linked(p)?.is_some(),
            };
            if !linked || !self.platform_on(p)? {
                continue;
            }
            let id = broadcaster.clone().unwrap_or_default();
            let mut from = sender(&self.env, &id);
            from.platform = p;
            if let Err(e) = self.say(&id, &from, text, now).await {
                console_error!(
                    "A Stream Deck line could not be sent on {}: {e}",
                    p.as_str()
                );
                continue;
            }
            sent += 1;
        }
        Ok(sent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ad_lengths() {
        assert_eq!(ad_length(None), 30);
        assert_eq!(ad_length(Some(0)), 1);
        assert_eq!(ad_length(Some(90)), 90);
        assert_eq!(ad_length(Some(900)), 180);
    }

    #[test]
    fn chat_lines() {
        assert_eq!(chat_line("  hi\nthere  "), "hi there");
        assert_eq!(chat_line(&"x".repeat(300)).len(), MAX_CHAT);
        assert_eq!(chat_line("   "), "");
    }
}
