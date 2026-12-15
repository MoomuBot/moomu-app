//! Shoutouts in the channel's Durable Object (the settings, the line and
//! Twitch's limits are in `moomu_core::shoutout`).
//!
//! `!so @name` and the automatic shoutouts post a line in chat as the bot,
//! with the streamer's last category from Twitch. While the stream is live,
//! Twitch's own shoutout card goes out too, sent by whoever moderates for
//! Moomu (MoomuBot), which needs `moderator:manage:shoutouts`. Without it
//! the chat line still posts, and the dashboard says what is missing.

use moomu_core::shoutout::{self as core, line, native_due, ShoutoutSettings};
use moomu_core::{Event, Platform};
use serde::Serialize;
use worker::*;

use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::grants::Token;
use crate::twitch_api::App;

const SETTINGS: &str = "shoutout_settings";
/// How the last try at Twitch's own shoutout went: `ok`, `missing` (the
/// permission) or `notMod`.
const NATIVE: &str = "shoutout_native";

/// The shoutout part of `GET /bot`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShoutoutView {
    pub settings: ShoutoutSettings,
    /// How the last try at Twitch's own shoutout went. Unset before the
    /// first try.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native: Option<String>,
}

/// The streamer being shouted out.
struct Target {
    id: String,
    login: String,
    name: String,
}

impl ChannelDo {
    pub(crate) fn shoutout_settings(&self) -> Result<ShoutoutSettings> {
        Ok(self
            .config(SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(crate) fn shoutout_view(&self) -> Result<ShoutoutView> {
        Ok(ShoutoutView {
            settings: self.shoutout_settings()?,
            native: self.config(NATIVE)?,
        })
    }

    pub(crate) fn save_shoutout(
        &self,
        s: ShoutoutSettings,
    ) -> Result<std::result::Result<(), String>> {
        match s.validated() {
            Ok(s) => {
                self.set_config(SETTINGS, &serde_json::to_string(&s)?)?;
                Ok(Ok(()))
            }
            Err(m) => Ok(Err(m)),
        }
    }

    /// `!so @name`. With `ask.dry` (the test chat) it only says the line.
    pub(crate) async fn so_command(
        &self,
        platform: Platform,
        args: &[String],
        ask: &Ask<'_>,
    ) -> Result<String> {
        if platform != Platform::Twitch {
            let Some(handle) = args
                .first()
                .map(|s| s.trim_start_matches('@'))
                .filter(|h| !h.is_empty() && h.len() <= 128)
            else {
                return Ok("Shout someone out with !so @name.".into());
            };
            let Some(owner) = self.linked(platform)? else {
                return Ok(format!("Connect {} to use shoutouts.", platform.label()));
            };
            let query = moomu_core::auth::encode(handle);
            let url = match platform {
                Platform::Kick => format!("{}/channels?slug={query}", self.kick_api()),
                Platform::Youtube => format!(
                    "{}/channels?part=snippet&forHandle={query}",
                    self.youtube_api()
                ),
                _ => return Ok(String::new()),
            };
            let Some((200, v)) = self.platform_api(platform, Method::Get, &url, None).await? else {
                return Ok(format!(
                    "Couldn’t reach {}. Try again later.",
                    platform.label()
                ));
            };
            let missing = || format!("No channel found for @{handle} on {}.", platform.label());
            let (id, name, link, category) = if platform == Platform::Kick {
                let c = &v["data"][0];
                let (Some(id), Some(slug)) = (
                    c["broadcaster_user_id"].as_u64(),
                    c["slug"]
                        .as_str()
                        .filter(|slug| slug.eq_ignore_ascii_case(handle)),
                ) else {
                    return Ok(missing());
                };
                (
                    id.to_string(),
                    slug,
                    format!("kick.com/{}", moomu_core::auth::encode(slug)),
                    c["category"]["name"].as_str(),
                )
            } else {
                let c = &v["items"][0];
                let (Some(id), Some(name)) = (c["id"].as_str(), c["snippet"]["title"].as_str())
                else {
                    return Ok(missing());
                };
                (
                    id.to_owned(),
                    name,
                    format!("youtube.com/channel/{}", moomu_core::auth::encode(id)),
                    None,
                )
            };
            if id == owner.id {
                return Ok("That's this channel. Shout out someone else with !so @name.".into());
            }
            return Ok(core::line_with_link(
                &self.shoutout_settings()?.message,
                name,
                &link,
                category,
            ));
        }
        Ok(
            match self
                .shoutout_name(args.first().map(String::as_str), ask)
                .await?
            {
                Ok(line) | Err(line) => line,
            },
        )
    }

    /// Shout out `name` (a login, with or without `@`): the chat line when
    /// there is someone to shout out, else the words that say why not.
    /// Used by `!so` and Stream Deck.
    pub(crate) async fn shoutout_name(
        &self,
        name: Option<&str>,
        ask: &Ask<'_>,
    ) -> Result<std::result::Result<String, String>> {
        let Some(login) = name.and_then(core::login) else {
            return Ok(Err("Shout someone out with !so @name.".into()));
        };
        let Some(owner) = self.linked(Platform::Twitch)?.filter(|a| !a.needs_relink) else {
            return Ok(Err("Connect Twitch to use a Twitch shoutout.".into()));
        };
        if !self.platform_on(Platform::Twitch)? {
            return Ok(Err("Twitch is switched off.".into()));
        }
        if owner.login.eq_ignore_ascii_case(&login) {
            return Ok(Err(
                "That's this channel. Shout out someone else with !so @name.".into(),
            ));
        }
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/users?login={login}"), None)
            .await?;
        if status != 200 {
            return Ok(Err("Twitch did not answer. Try again in a minute.".into()));
        }
        let u = &v["data"][0];
        let (Some(id), Some(found)) = (u["id"].as_str(), u["login"].as_str()) else {
            return Ok(Err(format!("Twitch has no one called {login}.")));
        };
        if id == owner.id {
            return Ok(Err(
                "That's this channel. Shout out someone else with !so @name.".into(),
            ));
        }
        let target = Target {
            id: id.into(),
            login: found.into(),
            name: u["display_name"].as_str().unwrap_or(found).into(),
        };
        Ok(Ok(self.shout(&target, ask.dry, ask.now).await?))
    }

    /// The shoutout line for `t`, and Twitch's own shoutout when it is due.
    async fn shout(&self, t: &Target, dry: bool, now: i64) -> Result<String> {
        if !dry {
            // Noted before anything is awaited, so a second line from the
            // same streamer cannot slip in and earn a second shoutout.
            self.mark_used(&format!("so:{}", t.login), now)?;
        }
        let settings = self.shoutout_settings()?;
        let game = self.last_game(&t.id).await?;
        let text = line(&settings.message, &t.name, &t.login, game.as_deref());
        if !dry && settings.native {
            if let Err(e) = self.native_shoutout(&t.id, now).await {
                console_warn!("Twitch's shoutout could not be sent: {e}");
            }
        }
        Ok(text)
    }

    /// The category a streamer last streamed in, from Twitch.
    async fn last_game(&self, id: &str) -> Result<Option<String>> {
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/channels?broadcaster_id={id}"), None)
            .await?;
        Ok((status == 200)
            .then(|| v["data"][0]["game_name"].as_str().map(String::from))
            .flatten()
            .filter(|g| !g.trim().is_empty()))
    }

    /// Twitch's own shoutout card. Twitch allows it only while live, once
    /// every 2 minutes and to the same streamer once an hour, so Moomu
    /// keeps to that and stays quiet otherwise.
    async fn native_shoutout(&self, to: &str, now: i64) -> Result<()> {
        let Some(from) = self.broadcaster_id() else {
            return Ok(());
        };
        if to == from || self.platform_uptime(Platform::Twitch)?.is_none() {
            return Ok(());
        }
        let one = format!("so:native:{to}");
        if !native_due(now, self.last_used("so:native")?, self.last_used(&one)?) {
            return Ok(());
        }
        let token = match self.mod_token().await? {
            Token::Ok(t) => t,
            Token::No(_) => return self.note_native("missing"),
        };
        let moderator = self.moderator_id();
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Post,
                &format!(
                    "/chat/shoutouts?from_broadcaster_id={from}&to_broadcaster_id={to}&moderator_id={moderator}"
                ),
                None,
            )
            .await?;
        match status {
            200..=299 | 429 => {
                // A 429 is Twitch's own wait: count it as sent so Moomu waits too.
                self.mark_used("so:native", now)?;
                self.mark_used(&one, now)?;
                if status != 429 {
                    self.note_native("ok")?;
                }
            }
            401 => self.note_native("missing")?,
            403 => self.note_native("notMod")?,
            _ => console_warn!("Twitch refused the shoutout ({status}): {v}"),
        }
        Ok(())
    }

    fn note_native(&self, how: &str) -> Result<()> {
        if self.config(NATIVE)?.as_deref() != Some(how) {
            self.set_config(NATIVE, how)?;
        }
        Ok(())
    }

    /// Automatic shoutouts: for a raid, and for a listed streamer's first
    /// line in a stream. Problems are logged, never raised: the event must
    /// be stored whatever happens to the shoutout.
    pub(crate) async fn run_shoutouts(&self, ev: &Event) {
        if let Err(e) = self.run_shoutouts_inner(ev).await {
            console_error!("A shoutout could not be sent: {e}");
        }
    }

    async fn run_shoutouts_inner(&self, ev: &Event) -> Result<()> {
        if ev.platform != Platform::Twitch
            || !self.platform_on(ev.platform)?
            || ev.id.starts_with("moomu:test:")
            || !self.bot_settings()?.enabled
        {
            return Ok(());
        }
        let settings = self.shoutout_settings()?;
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok(());
        };
        let now = Date::now().as_millis() as i64;
        let from = crate::bot::sender(&self.env, &broadcaster);
        let target = if ev.raw_type == "channel.raid" {
            let raw = &ev.raw;
            let viewers = raw["viewers"].as_u64().unwrap_or(0);
            let (Some(id), Some(login)) = (
                raw["from_broadcaster_user_id"].as_str(),
                raw["from_broadcaster_user_login"].as_str(),
            ) else {
                return Ok(());
            };
            if !settings.raid_due(viewers) {
                return Ok(());
            }
            Target {
                id: id.into(),
                login: login.to_lowercase(),
                name: raw["from_broadcaster_user_name"]
                    .as_str()
                    .unwrap_or(login)
                    .into(),
            }
        } else {
            let Some(a) = ev.actor.as_ref().filter(|_| ev.message.is_some()) else {
                return Ok(());
            };
            if settings.streamers.is_empty() || a.id == broadcaster || a.id == from.id {
                return Ok(());
            }
            let start = self.platform_uptime(ev.platform)?.map(|up| now - up);
            let last = self.last_used(&format!("so:{}", a.login.to_lowercase()))?;
            if !settings.chat_due(&a.login, start, last) {
                return Ok(());
            }
            Target {
                id: a.id.clone(),
                login: a.login.to_lowercase(),
                name: a.display_name.clone(),
            }
        };
        let text = self.shout(&target, false, now).await?;
        self.say(&broadcaster, &from, &text, now).await
    }
}
