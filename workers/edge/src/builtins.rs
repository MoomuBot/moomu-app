//! Built-in chat commands in the channel's Durable Object (the list and
//! everything that needs no network is in `moomu_core::builtins`).
//!
//! Most read Twitch with Moomu's app token. Clips, the title, the category
//! and followers need the streamer's `commands` grant; removing messages
//! and timeouts need the `moderation` grant. A few read public services:
//! icanhazdadjoke.com, uselessfacts.jsph.pl, dictionaryapi.dev,
//! urbandictionary.com, 7tv.io, betterttv.net, frankerfacez.com and, for
//! `!weather` (see `weather`), open-meteo.com.
//! `MOOMU_LOOKUP_URL` points all of those at one test server instead.

use moomu_core::bot::{BotSettings, Skip, UserLevel};
use moomu_core::builtins::{
    self as core, age_words, command_edit, date_words, emote_line, filesay_lines, filesay_url,
    meaning_line, name_and_reply, nuke, parse_time, target_login, CommandEdit, DAD_JOKES,
    EIGHT_BALL, FACTS, FILESAY_GAP_MS, FILESAY_MAX_BYTES, NUKE_USAGE, PERMIT_S, VOTEKICK_TIMEOUT_S,
    VOTEKICK_VOTES, VOTEKICK_WINDOW_MS,
};
use moomu_core::community::{counter_action, CounterAction};
use moomu_core::event::Actor;
use moomu_core::Platform;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::bot::{badges, sender};
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::grants::{Permission, Token};
use crate::twitch_api::App;

/// Twitch's own limit for a stream title.
const MAX_TITLE: usize = 140;
/// How long `!emotes` keeps a list before reading it again.
const EMOTES_TTL_MS: i64 = 6 * 3_600_000;
/// How long a public service may take before the bot gives up.
const LOOKUP_TIMEOUT_MS: u32 = 5_000;

/// Who typed the command.
pub(crate) struct Chatter<'a> {
    pub platform: Platform,
    /// `None` in the test chat.
    pub actor: Option<&'a Actor>,
    pub name: &'a str,
    /// The bot's own line this chatter replied to, when they asked by
    /// replying to it instead of with `!ask`.
    pub earlier: Option<&'a str>,
    /// The message this chatter replied to with Twitch's reply, for
    /// `!translate`.
    pub parent: Option<&'a moomu_core::translate::Parent>,
}

/// What a built-in command did.
pub(crate) enum Outcome {
    Reply(String),
    /// It ran and has nothing to say, such as `!vanish`.
    Quiet,
    Skip(Skip),
}

#[derive(Serialize, Deserialize)]
struct EmoteCache {
    at: i64,
    line: String,
    /// Every emote code by provider, for `!ask`. Caches saved before this
    /// was added have none and are fetched again.
    #[serde(default)]
    groups: Option<Vec<(String, Vec<String>)>>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Filesay {
    #[serde(default)]
    owner: String,
    #[serde(default)]
    room: String,
    pub lines: Vec<String>,
    pub next: usize,
    pub at: i64,
}

#[derive(Deserialize)]
pub(crate) struct ChatRow {
    pub message_id: Option<String>,
    pub user_id: Option<String>,
    pub login: Option<String>,
    pub text: Option<String>,
    pub badges: Option<String>,
}

#[derive(Deserialize)]
struct TextRow {
    value: Option<String>,
}

#[derive(Deserialize)]
struct NumRow {
    n: f64,
}

#[derive(Deserialize)]
struct StreamRow {
    seq: f64,
    at: f64,
    raw_type: String,
}

fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

impl ChannelDo {
    pub(crate) fn var(&self, name: &str) -> Option<String> {
        self.env
            .var(name)
            .ok()
            .map(|v| v.to_string().trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
    }

    /// The address of a public service, or the test server's stand-in.
    pub(crate) fn lookup_url(&self, test_path: &str, real: String) -> String {
        match self.var("MOOMU_LOOKUP_URL") {
            Some(base) => format!("{base}/{test_path}"),
            None => real,
        }
    }

    /// GET a public service. `None` when it fails or is slow, so the bot can
    /// say so instead of hanging.
    async fn lookup(&self, url: &str, json_answer: bool) -> Option<(u16, String)> {
        let headers = Headers::new();
        let _ = headers.set(
            "Accept",
            if json_answer {
                "application/json"
            } else {
                "text/plain, */*"
            },
        );
        let agent = match self.site().ok().flatten() {
            Some(site) => format!("Moomu chat bot ({site})"),
            None => "Moomu chat bot".into(),
        };
        let _ = headers.set("User-Agent", &agent);
        let mut init = RequestInit::new();
        init.with_method(Method::Get).with_headers(headers);
        let req = Request::new_with_init(url, &init).ok()?;
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(LOOKUP_TIMEOUT_MS));
        let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
        let status = res.status_code();
        let text = res.text().await.ok()?;
        Some((status, text))
    }

    pub(crate) async fn lookup_json(&self, url: &str) -> Option<Value> {
        match self.lookup(url, true).await {
            Some((200, text)) => serde_json::from_str(&text).ok(),
            _ => None,
        }
    }

    pub(crate) fn channel_login(&self) -> Result<Option<String>> {
        let p = self.home_chat();
        // linked(Twitch) falls back to this function on older accounts.
        if p == Platform::Twitch {
            return self.config("channel_login");
        }
        Ok(self.linked(p)?.and_then(|a| crate::public_login(&a.login)))
    }

    /// Run a built-in command, if `trigger` names one that is not replaced by
    /// the streamer's own command or counter. With `ask.dry` (the test chat)
    /// nothing is changed and nothing is sent.
    pub(crate) async fn builtin_reply(
        &self,
        settings: &mut BotSettings,
        trigger: &str,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<Option<Outcome>> {
        let trigger = self.resolve_builtin(settings, trigger)?;
        let Some((b, s)) = settings.builtin(trigger) else {
            return Ok(None);
        };
        let (b, s) = (*b, s.clone());
        let quotes_off = b.group == core::Group::Quotes && !settings.quotes.enabled;
        if !s.enabled || quotes_off || !core::platforms(b.name).contains(&who.platform) {
            return Ok(Some(Outcome::Skip(Skip::Off)));
        }
        if let Some(skip) = self.builtin_gate(who.platform, b.name, &s, ask)? {
            return Ok(Some(Outcome::Skip(skip)));
        }
        let text = self.run_builtin(b.name, settings, args, ask, who).await?;
        Ok(Some(if text.is_empty() {
            Outcome::Quiet
        } else {
            Outcome::Reply(text)
        }))
    }

    /// Who may use a built-in and how often: `None` when it may run now,
    /// which also starts its cooldown. Moderators and the test chat skip
    /// cooldowns.
    fn builtin_gate(
        &self,
        platform: Platform,
        name: &str,
        s: &core::BuiltinSetting,
        ask: &Ask<'_>,
    ) -> Result<Option<Skip>> {
        if ask.level < s.level {
            return Ok(Some(Skip::Level));
        }
        if !ask.dry && ask.level < UserLevel::Moderator && s.cooldown > 0 {
            let key = format!("b:{}:{name}", platform.as_str());
            if self
                .last_used(&key)?
                .is_some_and(|t| ask.now - t < s.cooldown as i64 * 1000)
            {
                return Ok(Some(Skip::Cooldown));
            }
            self.mark_used(&key, ask.now)?;
        }
        Ok(None)
    }

    /// The AI chatbot's answer to a line that replies to the bot or
    /// @-mentions it, with the words already taken out in `args`. This has
    /// its own switch, checked by the caller, so it answers whether `!ask`
    /// itself is on, off, or replaced by a command of the streamer's own.
    /// It shares `!ask`'s level and cooldown. `None` means say nothing.
    pub(crate) async fn chatbot_reply(
        &self,
        settings: &BotSettings,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<Option<String>> {
        let Some(s) = settings.builtins.iter().find(|s| s.name == "ask") else {
            return Ok(None);
        };
        if self.builtin_gate(who.platform, "ask", s, ask)?.is_some() {
            return Ok(None);
        }
        let text = self.ask_reply(args, ask, who).await?;
        Ok((!text.is_empty()).then_some(text))
    }

    async fn run_builtin(
        &self,
        name: &str,
        settings: &mut BotSettings,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let channel = ask.channel;
        let platform = who.platform;
        Ok(match name {
            "tip" => match (self.site()?, self.channel_login()?) {
                (Some(site), Some(login)) if self.tips_open()? => {
                    format!("Tip {channel} at {site}/tip/{login}")
                }
                _ => String::new(),
            },
            "profile" => match (self.site()?, self.channel_login()?) {
                (Some(site), Some(login)) => format!("{channel} on Moomu: {site}/{login}"),
                _ => String::new(),
            },
            "chatstats" => match (self.site()?, self.channel_login()?) {
                (Some(site), Some(login)) => {
                    format!("Chat stats for {channel}: {site}/c/{login}")
                }
                _ => "Chat stats show up once the streamer opens their Moomu dashboard.".into(),
            },
            "commands" => match (self.site()?, self.channel_login()?) {
                (Some(site), Some(login)) => {
                    format!("The commands for {channel} are at {site}/{login}/commands")
                }
                _ => {
                    let list: Vec<String> = settings
                        .commands
                        .iter()
                        .filter(|c| c.enabled && c.level == UserLevel::Everyone)
                        .map(|c| format!("!{}", c.name))
                        .collect();
                    format!("Commands: {}", list.join(", "))
                }
            },
            "uptime" => match self.platform_uptime(platform)? {
                Some(ms) => format!(
                    "{channel} has been live for {}.",
                    moomu_core::bot::duration_words(ms)
                ),
                None => match self.offline_since(platform)? {
                    Some(at) => format!(
                        "{channel} is offline. The last stream ended {} ago.",
                        moomu_core::bot::duration_words(ask.now - at)
                    ),
                    None => format!("{channel} is offline right now."),
                },
            },
            "game" | "title" => match self.channel_info(platform).await? {
                Some(v) if name == "game" => match v["game_name"].as_str().filter(|g| !g.is_empty()) {
                    Some(g) if platform == Platform::Youtube => format!("The last recorded YouTube category is {g}."),
                    Some(g) => format!("{channel} is playing {g}."),
                    None => format!("No category recorded on {}.",platform.label()),
                },
                Some(v) => match v["title"].as_str().filter(|t| !t.is_empty()) {
                    Some(t) => t.to_string(),
                    None => format!("{channel} has no title yet."),
                },
                None => format!("No stream details are available on {} right now.", platform.label()),
            },
            "gamesplayed" => self.games_played(platform,channel)?,
            "followage" | "followsince" => self.follow(name, args, ask, who).await?,
            "watchtime" => {
                let login = match args.first() {
                    Some(a) => a.trim_start_matches('@').to_lowercase(),
                    None => who.actor.map(|a| a.login.clone()).unwrap_or_else(|| who.name.to_lowercase()),
                };
                let on = platform;
                match self.watch_by_login(&login, on)? {
                    Some((user, m)) if m > 0 => format!(
                        "{user} has spent {} watching {channel}.",
                        moomu_core::builtins::watch_words(m)
                    ),
                    _ => format!(
                        "{} has no watch time in {channel} yet.",
                        args.first().map(|a| a.trim_start_matches('@')).unwrap_or(who.name)
                    ),
                }
            }
            "accountage" | "accountsince" => self.account_age(name, args, ask, who).await?,
            "ping" => format!("Moomu is here and listening in {channel}'s chat."),
            "8ball" => {
                if args.is_empty() {
                    "Ask the 8-ball a question, such as !8ball will it rain?".into()
                } else {
                    let i = (js_sys::Math::random() * EIGHT_BALL.len() as f64) as usize;
                    format!(
                        "The 8-ball says: {}",
                        EIGHT_BALL[i.min(EIGHT_BALL.len() - 1)]
                    )
                }
            }
            "dadjoke" => {
                let url = self.lookup_url("dadjoke", "https://icanhazdadjoke.com/".into());
                match self.lookup_json(&url).await.and_then(|v| v["joke"].as_str().map(String::from)) {
                    Some(j) => meaning_line("", &j),
                    None => pick(DAD_JOKES).into(),
                }
            }
            "fact" => {
                let url = self.lookup_url(
                    "fact",
                    "https://uselessfacts.jsph.pl/api/v2/facts/random?language=en".into(),
                );
                match self.lookup_json(&url).await.and_then(|v| v["text"].as_str().map(String::from)) {
                    Some(f) => meaning_line("", &f),
                    None => pick(FACTS).into(),
                }
            }
            "weather" => self.weather(args, ask.now).await,
            "sr" | "song" | "songlist" | "wrongsong" | "skipsong" | "next" | "pos"
            | "voteskip" | "play" | "pause" | "vol" | "songlike" | "bansong" | "togglesr" => {
                self.song_command(name, args, ask, who).await?
            }
            "vr" | "wrongvideo" | "sound" | "skipvideo" => {
                self.media_command(name, args, ask, who).await?
            }
            "ask" => self.ask_reply(args, ask, who).await?,
            "translate" => self.translate_reply(args, ask, who).await?,
            "dictionary" => {
                let Some(word) = args.first().map(|w| w.to_lowercase()) else {
                    return Ok("Look up a word with !dictionary word.".into());
                };
                let enc = moomu_core::auth::encode(&word);
                let url = self.lookup_url(
                    &format!("dictionary/{enc}"),
                    format!("https://api.dictionaryapi.dev/api/v2/entries/en/{enc}"),
                );
                match self.lookup(&url, true).await {
                    Some((200, text)) => {
                        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                        let m = &v[0]["meanings"][0];
                        match m["definitions"][0]["definition"].as_str() {
                            Some(d) => meaning_line(
                                &format!(
                                    "({}) {}: ",
                                    m["partOfSpeech"].as_str().unwrap_or("word"),
                                    v[0]["word"].as_str().unwrap_or(&word)
                                ),
                                d,
                            ),
                            None => format!("The dictionary has no meaning for {word}."),
                        }
                    }
                    Some((404, _)) => format!("The dictionary has no meaning for {word}."),
                    _ => "The dictionary did not answer. Try again in a minute.".into(),
                }
            }
            "urbandictionary" => {
                let term = args.join(" ");
                if term.trim().is_empty() {
                    return Ok("Look up a word with !urbandictionary word.".into());
                }
                let enc = moomu_core::auth::encode(&term);
                let url = self.lookup_url(
                    &format!("urban?term={enc}"),
                    format!("https://api.urbandictionary.com/v0/define?term={enc}"),
                );
                match self.lookup_json(&url).await {
                    Some(v) => match v["list"][0]["definition"].as_str() {
                        Some(d) => meaning_line(
                            &format!("{}: ", v["list"][0]["word"].as_str().unwrap_or(&term)),
                            d,
                        ),
                        None => format!("Urban Dictionary has nothing for {term}."),
                    },
                    None => "Urban Dictionary did not answer. Try again in a minute.".into(),
                }
            }
            "emotes" => {
                let reload = args.first().is_some_and(|a| a.eq_ignore_ascii_case("reload"))
                    && ask.level >= UserLevel::Moderator;
                self.emotes(platform, reload, ask).await?
            }
            "addcmd" | "editcmd" | "setcmd" | "delcmd" | "command" => {
                let edit = match name {
                    "command" => command_edit(args),
                    "delcmd" => name_and_reply(args).map(|(n, _)| CommandEdit::Delete(n)),
                    _ => name_and_reply(args).map(|(n, r)| match name {
                        "addcmd" => CommandEdit::Add(n, r),
                        "editcmd" => CommandEdit::Edit(n, r),
                        _ => CommandEdit::Set(n, r),
                    }),
                };
                match edit {
                    Some(e) => self.edit_command(settings, e, ask)?,
                    None => format!(
                        "Use {}",
                        core::builtin(name).map_or("", |b| b.usage)
                    ),
                }
            }
            "count" => self.count_command(settings, args, ask)?,
            "quote" | "addquote" | "editquote" | "deletequote" => {
                self.quote_command(name, args, ask)?
            }
            "clip" => self.clip(args, ask).await?,
            "settitle" => {
                let title = args.join(" ").trim().to_string();
                if title.is_empty() {
                    return Ok("Change the title with !settitle and the new title.".into());
                }
                let max = if platform == Platform::Youtube { 100 } else { MAX_TITLE };
                if title.chars().count() > max {
                    return Ok(format!("Titles can be up to {max} characters."));
                }
                if ask.dry {
                    return Ok(format!("Title changed to: {title}"));
                }
                self.set_everywhere(platform, ask.level, Some(&title), None, &format!("Title changed to: {title}"))
                    .await?
            }
            "setgame" => self.set_game(platform, args, ask).await?,
            "so" => self.so_command(platform, args, ask).await?,
            "permit" => {
                let Some(login) = (if platform == Platform::Kick {
                    args.first().and_then(|v|crate::public_login(v))
                } else {target_login(args.first())}) else {
                    return Ok("Permit someone with !permit @name.".into());
                };
                if !ask.dry {
                    // Stored as a time in the future: the rules skip them until then.
                    self.mark_used(&format!("permit:{}:{login}", platform.as_str()), ask.now + PERMIT_S * 1000)?;
                }
                format!("{login} may skip the chat rules for {PERMIT_S} seconds.")
            }
            "nuke" => {
                let Some(order) = nuke(args) else {
                    return Ok(NUKE_USAGE.into());
                };
                self.run_nuke(order, ask, who.actor).await?
            }
            "vanish" => match who.actor {
                None => "Your messages would be removed. The test chat sends nothing to Twitch."
                    .into(),
                Some(_) if ask.level >= UserLevel::Moderator => {
                    "Twitch does not let Moomu time out moderators, so !vanish cannot clear your messages."
                        .into()
                }
                Some(a) => match self.timeout(&a.id, 1, "Moomu: !vanish").await? {
                    Ok(()) => String::new(),
                    Err(m) => m,
                },
            },
            "votekick" => self.votekick(args, ask, who).await?,
            "filesay" => {
                let Some(url) = filesay_url(args.first()) else {
                    return Ok("Use !filesay with the address of a text file.".into());
                };
                self.filesay(platform, &url, ask).await?
            }
            "filesaystop" => {
                let key = filesay_key(platform);
                let running = self.config(key)?.is_some();
                if running && !ask.dry {
                    self.clear_filesay(key)?;
                }
                if running {
                    "Stopped !filesay.".into()
                } else {
                    "No !filesay is running.".into()
                }
            }
            _ => String::new(),
        })
    }

    /// Only the current chat's latest lifecycle event determines its downtime.
    fn offline_since(&self, platform: Platform) -> Result<Option<i64>> {
        let rows = self
            .sql
            .exec(
                &format!(
                    "SELECT seq, received_at AS at, json_extract(body, '$.rawType') AS raw_type FROM events
                     WHERE kind = 'other' AND event_id NOT LIKE '%:test:%'
                       AND json_extract(body, '$.platform') = ?
                       AND json_extract(body, '$.rawType') IN {}
                     ORDER BY seq DESC LIMIT 1",
                    moomu_core::live::LIFECYCLE
                ),
                Some(vec![platform.as_str().into()]),
            )?
            .to_array::<StreamRow>()?;
        Ok(rows
            .first()
            .filter(|r| r.raw_type.ends_with("stream.offline"))
            .map(|r| r.at as i64))
    }

    async fn channel_info(&self, p: Platform) -> Result<Option<Value>> {
        if p == Platform::Youtube {
            // Reading chat already supplies the broadcast title. Don't spend
            // another API request every time a viewer asks for it.
            let state = self.youtube_state()?;
            if state.broadcast_id.is_empty() {
                return Ok(None);
            }
            let category = self
                .current_info(p)?
                .map(|i| i.category)
                .unwrap_or_default();
            return Ok(Some(json!({"title": state.title, "game_name": category})));
        }
        if p == Platform::Kick {
            let Some(link) = self.linked(p)? else {
                return Ok(None);
            };
            let url = format!("{}/channels", self.kick_api());
            let Some((200, v)) = self.platform_api(p, Method::Get, &url, None).await? else {
                return Ok(None);
            };
            let data = &v["data"][0];
            if data["broadcaster_user_id"]
                .as_u64()
                .is_none_or(|id| id.to_string() != link.id)
            {
                return Ok(None);
            }
            return Ok(Some(
                json!({"title":data["stream_title"],"game_name":data["category"]["name"]}),
            ));
        }
        let Some(id) = self.broadcaster_id() else {
            return Ok(None);
        };
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/channels?broadcaster_id={id}"), None)
            .await?;
        Ok((status == 200)
            .then(|| v["data"][0].clone())
            .filter(|d| d.is_object()))
    }

    /// Every category since the latest stream started, in order.
    fn games_played(&self, p: Platform, channel: &str) -> Result<String> {
        let (online_type, update_type, field) = match p {
            Platform::Twitch => ("stream.online", "channel.update", "$.raw.category_name"),
            Platform::Kick => (
                "kick.stream.online",
                "kick.livestream.metadata.updated",
                "$.raw.metadata.category.name",
            ),
            Platform::Youtube => (
                "youtube.stream.online",
                moomu_core::stream_info::YOUTUBE_TYPE,
                "$.raw.category_name",
            ),
            _ => return Ok(String::new()),
        };
        let online = self
            .sql
            .exec(
                "SELECT seq, received_at AS at, json_extract(body, '$.rawType') AS raw_type FROM events
                 WHERE kind = 'other' AND json_extract(body, '$.rawType') = ? AND event_id NOT LIKE '%:test:%'
                 ORDER BY seq DESC LIMIT 1",
                vec![online_type.into()],
            )?
            .to_array::<StreamRow>()?;
        let Some(start) = online.first() else {
            return Ok(format!("Moomu has not seen {channel} go live yet."));
        };
        let start = start.seq as i64;
        // The category at the start is the newest update before it.
        let rows = self
            .sql
            .exec(
                "SELECT value FROM (
                   SELECT seq, json_extract(body, ?1) AS value FROM events
                   WHERE kind = 'other' AND json_extract(body, '$.rawType') = ?2 AND seq < ?3
                     AND event_id NOT LIKE '%:test:%' AND ?4
                   ORDER BY seq DESC LIMIT 1)
                 UNION ALL
                 SELECT value FROM (
                   SELECT seq, json_extract(body, ?1) AS value FROM events
                   WHERE kind = 'other' AND json_extract(body, '$.rawType') = ?2 AND seq > ?3
                     AND event_id NOT LIKE '%:test:%'
                   ORDER BY seq)",
                // YouTube categories belong to videos, not to the whole channel.
                vec![
                    field.into(),
                    update_type.into(),
                    start.into(),
                    i64::from(p != Platform::Youtube).into(),
                ],
            )?
            .to_array::<TextRow>()?;
        let mut games: Vec<String> = Vec::new();
        for g in rows.into_iter().filter_map(|r| r.value) {
            if !g.is_empty() && !games.contains(&g) {
                games.push(g);
            }
        }
        let when = if self.platform_uptime(p)?.is_some() {
            "this stream"
        } else {
            "the last stream"
        };
        Ok(if games.is_empty() {
            format!("Moomu did not see a category in {when}.")
        } else {
            meaning_line(&format!("Played in {when}: "), &games.join(", "))
        })
    }

    /// The Twitch user a command is about: the one named after it, or the
    /// chatter. `(id, display name)`.
    async fn who_is(
        &self,
        args: &[String],
        who: &Chatter<'_>,
    ) -> Result<std::result::Result<(String, String), String>> {
        let named = args.first().filter(|a| !a.trim().is_empty());
        if named.is_none() {
            if let Some(a) = who.actor {
                return Ok(Ok((a.id.clone(), a.display_name.clone())));
            }
        }
        let login = match named {
            Some(_) => match target_login(named) {
                Some(l) => l,
                None => return Ok(Err("That is not a Twitch name.".into())),
            },
            None => who.name.to_lowercase(),
        };
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/users?login={login}"), None)
            .await?;
        if status != 200 {
            return Ok(Err("Twitch did not answer. Try again in a minute.".into()));
        }
        let u = &v["data"][0];
        match u["id"].as_str() {
            Some(id) => Ok(Ok((
                id.to_string(),
                u["display_name"].as_str().unwrap_or(&login).to_string(),
            ))),
            None => Ok(Err(format!("No Twitch account is called {login}."))),
        }
    }

    async fn follow(
        &self,
        name: &str,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        let channel = ask.channel;
        let (id, user) = match self.who_is(args, who).await? {
            Ok(v) => v,
            Err(m) => return Ok(m),
        };
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok("Moomu has not heard from this channel yet.".into());
        };
        if id == broadcaster {
            return Ok(format!("{user} is the streamer!"));
        }
        let token = match self.commands_token().await? {
            Ok(t) => t,
            Err(m) => return Ok(m),
        };
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Get,
                &format!("/channels/followers?broadcaster_id={broadcaster}&user_id={id}"),
                None,
            )
            .await?;
        if status == 401 {
            self.forget_token("commands");
        }
        if status != 200 {
            return Ok("Twitch did not answer. Try again in a minute.".into());
        }
        let Some(at) = v["data"][0]["followed_at"].as_str().and_then(parse_time) else {
            return Ok(format!("{user} does not follow {channel}."));
        };
        Ok(if name == "followage" {
            format!(
                "{user} has been following {channel} for {}.",
                age_words(at, core::utc_from_ms(ask.now))
            )
        } else {
            format!("{user} has followed {channel} since {}.", date_words(at))
        })
    }

    async fn account_age(
        &self,
        name: &str,
        args: &[String],
        ask: &Ask<'_>,
        who: &Chatter<'_>,
    ) -> Result<String> {
        if who.platform == Platform::Youtube {
            let filter = if let Some(arg) = args.first() {
                format!(
                    "forHandle={}",
                    moomu_core::auth::encode(arg.trim_start_matches('@'))
                )
            } else if let Some(actor) = who.actor {
                format!(
                    "id={}",
                    moomu_core::auth::encode(Platform::native_user_id(&actor.id))
                )
            } else {
                return Ok(format!("Try !{name} @handle with a YouTube channel."));
            };
            let url = format!("{}/channels?part=snippet&{filter}", self.youtube_api());
            let Some((200, v)) = self
                .platform_api(who.platform, Method::Get, &url, None)
                .await?
            else {
                return Ok("YouTube channel details are unavailable right now.".into());
            };
            let snippet = &v["items"][0]["snippet"];
            let (Some(title), Some(at)) = (
                snippet["title"].as_str(),
                snippet["publishedAt"].as_str().and_then(parse_time),
            ) else {
                return Ok("No YouTube channel found. Try its @handle.".into());
            };
            return Ok(if name == "accountage" {
                format!(
                    "{title} started their YouTube channel {} ago.",
                    age_words(at, core::utc_from_ms(ask.now))
                )
            } else {
                format!(
                    "{title} started their YouTube channel on {}.",
                    date_words(at)
                )
            });
        }
        let (id, user) = match self.who_is(args, who).await? {
            Ok(v) => v,
            Err(m) => return Ok(m),
        };
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Get, &format!("/users?id={id}"), None)
            .await?;
        let made = v["data"][0]["created_at"].as_str().and_then(parse_time);
        let (200, Some(at)) = (status, made) else {
            return Ok("Twitch did not answer. Try again in a minute.".into());
        };
        Ok(if name == "accountage" {
            format!(
                "{user} made their Twitch account {} ago.",
                age_words(at, core::utc_from_ms(ask.now))
            )
        } else {
            format!("{user} made their Twitch account on {}.", date_words(at))
        })
    }

    /// The streamer's token for clips, title, category and followers, or the
    /// words that tell chat it is missing.
    pub(crate) async fn commands_token(&self) -> Result<std::result::Result<String, String>> {
        Ok(match self.user_token("commands").await? {
            Token::Ok(t) => Ok(t),
            Token::No(p) => Err(match (p, self.site()?) {
                (Permission::Expired, Some(site)) => format!(
                    "Twitch needs the streamer to allow Moomu again for this. One tap fixes it: {}",
                    crate::grants::reconnect_url(&site, "commands")
                ),
                (Permission::Expired, None) => "Twitch needs the streamer to allow Moomu again for this. The button is at the top of Moomu's dashboard.".into(),
                (_, Some(site)) => format!(
                    "The streamer has not allowed this yet. One tap turns it on: {}",
                    crate::grants::reconnect_url(&site, "commands")
                ),
                (_, None) => "The streamer has not allowed this yet. They can on Moomu's Commands page.".into(),
            }),
        })
    }

    async fn patch_channel(&self, body: Value) -> Result<std::result::Result<(), String>> {
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok(Err("Moomu has not heard from this channel yet.".into()));
        };
        let token = match self.commands_token().await? {
            Ok(t) => t,
            Err(m) => return Ok(Err(m)),
        };
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Patch,
                &format!("/channels?broadcaster_id={broadcaster}"),
                Some(body),
            )
            .await?;
        if status == 401 {
            self.forget_token("commands");
        }
        Ok(if (200..300).contains(&status) {
            Ok(())
        } else {
            Err(format!(
                "Twitch said no: {}",
                v["message"].as_str().unwrap_or("no reason given")
            ))
        })
    }

    async fn set_game(&self, platform: Platform, args: &[String], ask: &Ask<'_>) -> Result<String> {
        let wanted = args.join(" ").trim().to_string();
        if wanted.is_empty() {
            return Ok("Change the category with !setgame and its name.".into());
        }
        // Twitch's list names the game, when the channel streams there.
        let mut twitch: Option<(String, String)> = None;
        if edits_platform(platform, ask.level, Platform::Twitch)
            && self.platform_on(Platform::Twitch)?
            && self.broadcaster_id().is_some()
        {
            let app = App::new(&self.env).await?;
            let (status, v) = app
                .helix(
                    Method::Get,
                    &format!(
                        "/search/categories?query={}&first=10",
                        moomu_core::auth::encode(&wanted)
                    ),
                    None,
                )
                .await?;
            if status == 200 {
                let found = v["data"].as_array().cloned().unwrap_or_default();
                let pick = found
                    .iter()
                    .find(|c| {
                        c["name"]
                            .as_str()
                            .is_some_and(|n| n.eq_ignore_ascii_case(&wanted))
                    })
                    .or_else(|| found.first());
                if let (Some(id), Some(game)) = (
                    pick.and_then(|c| c["id"].as_str()),
                    pick.and_then(|c| c["name"].as_str()),
                ) {
                    twitch = Some((id.to_string(), game.to_string()));
                }
            }
        }
        let game = twitch.as_ref().map_or(wanted.clone(), |(_, g)| g.clone());
        if ask.dry {
            return Ok(format!("Category changed to {game}."));
        }
        let done = format!("Category changed to {game}.");
        self.set_everywhere(platform, ask.level, None, Some((twitch, &wanted)), &done)
            .await
    }

    /// Broadcasters can change the title or category on every platform the channel
    /// streams on: Twitch, and a linked Kick and YouTube. `category` is
    /// Twitch's pick (if Twitch had one) and the name to look for elsewhere.
    /// The answer for chat: `done` when every platform took it, and which
    /// did not, and why, when one did not.
    async fn set_everywhere(
        &self,
        platform: Platform,
        level: UserLevel,
        title: Option<&str>,
        category: Option<(Option<(String, String)>, &str)>,
        done: &str,
    ) -> Result<String> {
        let mut changed = done.to_string();
        let mut ok: Vec<Platform> = Vec::new();
        let mut failed: Vec<String> = Vec::new();
        if edits_platform(platform, level, Platform::Twitch)
            && self.broadcaster_id().is_some()
            && self.platform_on(Platform::Twitch)?
        {
            let mut body = json!({});
            if let Some(t) = title {
                body["title"] = json!(t);
            }
            let mut missing = None;
            if let Some((twitch, name)) = &category {
                match twitch {
                    Some((id, _)) => body["game_id"] = json!(id),
                    None => missing = Some(format!("Twitch has no category called {name}")),
                }
            }
            if let Some(m) = missing {
                failed.push(m);
            } else {
                match self.patch_channel(body).await? {
                    Ok(()) => ok.push(Platform::Twitch),
                    Err(m) => failed.push(m.trim_end_matches('.').to_string()),
                }
            }
        }
        for p in [Platform::Kick, Platform::Youtube] {
            if !edits_platform(platform, level, p) || !self.platform_on(p)? {
                continue;
            }
            if p == Platform::Youtube {
                if self.linked(p)?.is_none() {
                    continue;
                }
                if level != UserLevel::Broadcaster && self.youtube_state()?.broadcast_id.is_empty()
                {
                    failed.push("YouTube has no active broadcast".into());
                    continue;
                }
                if title.is_some_and(|s| s.chars().count() > 100) {
                    failed.push("YouTube titles can have up to 100 characters".into());
                    continue;
                }
            }
            let name = category.as_ref().map(|(_, n)| *n);
            match self.platform_set_info(p, title, name).await? {
                None => {}
                Some(Ok(shown)) => {
                    ok.push(p);
                    if let Some(game) = &shown {
                        if p == platform || ok.len() == 1 {
                            changed = format!("Category changed to {game}.");
                        }
                    }
                    if p == Platform::Youtube {
                        // Boxed: noting it runs the event path, which can run commands.
                        let note: std::pin::Pin<
                            Box<dyn std::future::Future<Output = Result<()>> + '_>,
                        > = Box::pin(self.note_youtube_info(title, shown.as_deref()));
                        if let Err(e) = note.await {
                            console_error!("The YouTube change could not be noted: {e}");
                        }
                    }
                }
                Some(Err(m)) => failed.push(m),
            }
        }
        Ok(everywhere_words(&changed, &ok, &failed))
    }

    /// `!clip`, or `!clip` and a title: everything after the command, as
    /// typed, becomes the clip's title on Twitch.
    async fn clip(&self, args: &[String], ask: &Ask<'_>) -> Result<String> {
        let title: String = args.join(" ").trim().chars().take(CLIP_TITLE_MAX).collect();
        if ask.dry {
            if self.platform_uptime(Platform::Twitch)?.is_none() {
                return Ok("Clips can only be made while the stream is live.".into());
            }
            return Ok(if title.is_empty() {
                "A clip would be made now. The test chat does not make real clips.".into()
            } else {
                format!("A clip called \"{title}\" would be made now. The test chat does not make real clips.")
            });
        }
        Ok(self.clip_now(&title).await?.1)
    }

    /// Make a clip now, titled when `title` is not empty: whether Twitch
    /// made it, and the words for chat. Used by `!clip` and Stream Deck.
    pub(crate) async fn clip_now(&self, title: &str) -> Result<(bool, String)> {
        if self.platform_uptime(Platform::Twitch)?.is_none() {
            return Ok((
                false,
                "Clips can only be made while the stream is live.".into(),
            ));
        }
        let title: String = title.trim().chars().take(CLIP_TITLE_MAX).collect();
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok((false, "Moomu has not heard from this channel yet.".into()));
        };
        // MoomuBot makes the clip, so Twitch credits it and not the streamer.
        // A channel that limits who can clip (followers or subscribers only)
        // refuses the bot; the streamer's own permission makes it then.
        if let Some(token) = self.bot_clip_token().await? {
            let made = self.request_clip(&token, &broadcaster, &title).await?;
            if made.status == 401 {
                self.forget_token("clips");
            }
            if made.id.is_some() || made.status == 404 {
                return Ok((made.id.is_some(), made.words()));
            }
            console_log!(
                "The bot could not clip ({}), trying the streamer's permission",
                made.status
            );
        }
        let token = match self.commands_token().await? {
            Ok(t) => t,
            Err(m) => return Ok((false, m)),
        };
        let made = self.request_clip(&token, &broadcaster, &title).await?;
        if made.status == 401 {
            self.forget_token("commands");
        }
        Ok((made.id.is_some(), made.words()))
    }

    /// Ask Twitch for a clip, titled when `title` is not empty. A title that
    /// Twitch refuses (its AutoMod checks titles) still gets the clip, with
    /// Twitch's default title.
    async fn request_clip(&self, token: &str, broadcaster: &str, title: &str) -> Result<Clip> {
        let user = App::user(&self.env, token)?;
        let mut path = format!("/clips?broadcaster_id={broadcaster}");
        if !title.is_empty() {
            path.push_str(&format!("&title={}", moomu_core::auth::encode(title)));
        }
        let (status, v) = user.helix(Method::Post, &path, None).await?;
        let made = Clip::from(status, &v);
        if status == 400 && !title.is_empty() {
            let (status, v) = user
                .helix(
                    Method::Post,
                    &format!("/clips?broadcaster_id={broadcaster}"),
                    None,
                )
                .await?;
            let mut again = Clip::from(status, &v);
            again.title_refused = again.id.is_some();
            return Ok(if again.id.is_some() { again } else { made });
        }
        Ok(made)
    }

    async fn linked_emotes(&self, platform: Platform) -> Result<Vec<(&'static str, Vec<String>)>> {
        let Some(owner) = self.linked(platform)? else {
            return Ok(Vec::new());
        };
        let data = crate::chat_assets::build_for(&self.env, platform, &owner.id).await;
        let Some(emotes) = data["emotes"].as_object() else {
            return Ok(Vec::new());
        };
        let mut groups = std::collections::BTreeMap::new();
        for (name, asset) in emotes {
            let provider = match asset["provider"].as_str() {
                Some("youtube") => "YouTube",
                Some("7tv") => "7TV",
                Some("bttv") => "BetterTTV",
                Some("ffz") => "FrankerFaceZ",
                _ => continue,
            };
            groups
                .entry(provider)
                .or_insert_with(Vec::new)
                .push(name.clone());
        }
        Ok(groups.into_iter().collect())
    }

    async fn emotes(&self, platform: Platform, reload: bool, ask: &Ask<'_>) -> Result<String> {
        if platform != Platform::Twitch {
            let groups = self.linked_emotes(platform).await?;
            return Ok(if groups.is_empty() {
                format!(
                    "No emote list available for {} right now.",
                    platform.label()
                )
            } else {
                emote_line(&groups)
            });
        }
        if !reload {
            if let Some(c) = self.fresh_emotes(ask.now)? {
                return Ok(c.line);
            }
        }
        let Some(c) = self.fetch_emotes(ask.now).await? else {
            return Ok("Moomu has not heard from this channel yet.".into());
        };
        if !ask.dry {
            self.set_config("emotes", &serde_json::to_string(&c)?)?;
        }
        Ok(c.line)
    }

    fn fresh_emotes(&self, now: i64) -> Result<Option<EmoteCache>> {
        Ok(self
            .config("emotes")?
            .and_then(|v| serde_json::from_str::<EmoteCache>(&v).ok())
            .filter(|c| now - c.at < EMOTES_TTL_MS))
    }

    /// The current chat’s emote codes for `!ask`’s prompt, from
    /// the same cache as `!emotes`. A failed fetch gives none, so `!ask`
    /// still answers.
    pub(crate) async fn emote_codes(&self, platform: Platform, now: i64) -> Vec<String> {
        if platform != Platform::Twitch {
            return self
                .linked_emotes(platform)
                .await
                .unwrap_or_default()
                .into_iter()
                .flat_map(|(_, emotes)| emotes)
                .collect();
        }
        let cached = match self.fresh_emotes(now) {
            Ok(Some(c)) if c.groups.is_some() => Some(c),
            _ => match self.fetch_emotes(now).await {
                Ok(Some(c)) => {
                    if let Ok(v) = serde_json::to_string(&c) {
                        let _ = self.set_config("emotes", &v);
                    }
                    Some(c)
                }
                Ok(None) => None,
                Err(e) => {
                    console_log!("!ask: emotes not fetched: {e}");
                    None
                }
            },
        };
        cached
            .and_then(|c| c.groups)
            .map(|g| g.into_iter().flat_map(|(_, e)| e).collect())
            .unwrap_or_default()
    }

    /// Fetch the channel's Twitch, 7TV, BetterTTV and FrankerFaceZ emotes.
    /// `None` before Moomu knows the channel's Twitch id.
    async fn fetch_emotes(&self, now: i64) -> Result<Option<EmoteCache>> {
        let Some(id) = self.broadcaster_id() else {
            return Ok(None);
        };
        let names = |v: &Value, list: &str, field: &str| -> Vec<String> {
            v[list]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|e| e[field].as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default()
        };
        let app = App::new(&self.env).await?;
        let (status, tw) = app
            .helix(
                Method::Get,
                &format!("/chat/emotes?broadcaster_id={id}"),
                None,
            )
            .await?;
        let twitch = if status == 200 {
            names(&tw, "data", "name")
        } else {
            Vec::new()
        };
        let seven = self
            .lookup_json(&self.lookup_url(
                &format!("7tv/{id}"),
                format!("https://7tv.io/v3/users/twitch/{id}"),
            ))
            .await
            .map(|v| names(&v["emote_set"], "emotes", "name"))
            .unwrap_or_default();
        let bttv = self
            .lookup_json(&self.lookup_url(
                &format!("bttv/{id}"),
                format!("https://api.betterttv.net/3/cached/users/twitch/{id}"),
            ))
            .await
            .map(|v| {
                let mut all = names(&v, "channelEmotes", "code");
                all.extend(names(&v, "sharedEmotes", "code"));
                all
            })
            .unwrap_or_default();
        let ffz = self
            .lookup_json(&self.lookup_url(
                &format!("ffz/{id}"),
                format!("https://api.frankerfacez.com/v1/room/id/{id}"),
            ))
            .await
            .map(|v| {
                v["sets"]
                    .as_object()
                    .map(|sets| {
                        sets.values()
                            .flat_map(|s| names(s, "emoticons", "name"))
                            .collect()
                    })
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        let groups: Vec<(String, Vec<String>)> = vec![
            ("Twitch".into(), twitch),
            ("7TV".into(), seven),
            ("BetterTTV".into(), bttv),
            ("FrankerFaceZ".into(), ffz),
        ];
        let line = emote_line(
            &groups
                .iter()
                .map(|(p, e)| (p.as_str(), e.clone()))
                .collect::<Vec<_>>(),
        );
        Ok(Some(EmoteCache {
            at: now,
            line,
            groups: Some(groups),
        }))
    }

    fn edit_command(
        &self,
        settings: &mut BotSettings,
        edit: CommandEdit,
        ask: &Ask<'_>,
    ) -> Result<String> {
        let stored = settings.clone();
        let mut next = settings.clone();
        let named = |n: &str| core::builtin(n).is_some();
        let done: String = match &edit {
            CommandEdit::Show(n) => {
                return Ok(match next.find(n) {
                    Some(i) => {
                        let c = &next.commands[i];
                        format!(
                            "!{}{}: {}",
                            c.name,
                            if c.enabled { "" } else { " (off)" },
                            c.reply
                        )
                    }
                    None if named(n) => {
                        format!("!{n} is built in. Change it on Moomu's Commands page.")
                    }
                    None => format!("There is no !{n}."),
                });
            }
            CommandEdit::Add(n, r) | CommandEdit::Set(n, r) | CommandEdit::Edit(n, r) => {
                if r.trim().is_empty() {
                    return Ok(format!("!{n} needs a reply after its name."));
                }
                match (next.find(n), &edit) {
                    (Some(_), CommandEdit::Add(..)) => {
                        return Ok(format!("!{n} already exists. Use !editcmd to change it."))
                    }
                    (None, CommandEdit::Edit(..)) => {
                        return Ok(format!("There is no !{n}. Use !addcmd to add it."))
                    }
                    (Some(i), _) => {
                        next.commands[i].reply = r.clone();
                        format!("!{n} changed.")
                    }
                    (None, _) => {
                        if named(n) {
                            return Ok(format!(
                                "!{n} is built in. Change it on Moomu's Commands page."
                            ));
                        }
                        next.commands.push(moomu_core::bot::Command {
                            name: n.clone(),
                            aliases: Vec::new(),
                            reply: r.clone(),
                            level: UserLevel::Everyone,
                            cooldown: 5,
                            user_cooldown: 0,
                            enabled: true,
                            count: 0,
                        });
                        format!("!{n} added.")
                    }
                }
            }
            CommandEdit::Delete(n) => match next.find(n) {
                Some(i) => {
                    let name = next.commands.remove(i).name;
                    format!("!{name} deleted.")
                }
                None if named(n) => {
                    return Ok(format!(
                        "!{n} is built in. Turn it off on Moomu's Commands page."
                    ))
                }
                None => return Ok(format!("There is no !{n}.")),
            },
            CommandEdit::Enable(n, on) => match next.find(n) {
                Some(i) => {
                    next.commands[i].enabled = *on;
                    format!(
                        "!{} is {}.",
                        next.commands[i].name,
                        if *on { "on" } else { "off" }
                    )
                }
                None if named(n) => {
                    return Ok(format!(
                        "!{n} is built in. Turn it on or off on Moomu's Commands page."
                    ))
                }
                None => return Ok(format!("There is no !{n}.")),
            },
        };
        let checked = match next.validated(&stored) {
            Ok(s) => s,
            Err(e) => return Ok(format!("{}.", e.0.trim_end_matches('.'))),
        };
        if !ask.dry {
            self.save_bot_settings(&checked)?;
        }
        *settings = checked;
        Ok(done)
    }

    fn count_command(
        &self,
        settings: &mut BotSettings,
        args: &[String],
        ask: &Ask<'_>,
    ) -> Result<String> {
        let Some(name) = args
            .first()
            .map(|a| a.trim_start_matches('!').to_lowercase())
        else {
            let list: Vec<String> = settings
                .counters
                .iter()
                .filter(|c| c.enabled)
                .map(|c| format!("!{}", c.name))
                .collect();
            return Ok(if list.is_empty() {
                "No counters yet. Add one on Moomu's Commands page.".into()
            } else {
                format!("Counters: {}", list.join(", "))
            });
        };
        let Some(i) = settings.counter(&name) else {
            return Ok(format!("There is no counter called {name}."));
        };
        let mut action = counter_action(&args[1..]);
        if ask.level < UserLevel::Moderator {
            action = CounterAction::Show;
        }
        settings.counters[i].apply(action);
        if action != CounterAction::Show && !ask.dry {
            self.set_counter(&settings.counters[i].name, settings.counters[i].value)?;
        }
        Ok(settings.counters[i].reply())
    }

    /// Time someone out with the streamer's moderation grant.
    pub(crate) async fn timeout(
        &self,
        user_id: &str,
        seconds: u32,
        reason: &str,
    ) -> Result<std::result::Result<(), String>> {
        let Some(broadcaster) = self.broadcaster_id() else {
            return Ok(Err("Moomu has not heard from this channel yet.".into()));
        };
        let moderator = self.moderator_id();
        let token = match self.mod_token().await? {
            Token::Ok(t) => t,
            Token::No(p) => return Ok(Err(self.mod_words(p))),
        };
        let (status, v) = App::user(&self.env, &token)?
            .helix(
                Method::Post,
                &format!("/moderation/bans?broadcaster_id={broadcaster}&moderator_id={moderator}"),
                Some(json!({ "data": { "user_id": user_id, "duration": seconds, "reason": reason } })),
            )
            .await?;
        if status == 401 {
            self.forget_token("moderation");
        }
        Ok(if (200..300).contains(&status) {
            Ok(())
        } else {
            Err(crate::grants::mod_refusal(status, &v, &self.bot_login()))
        })
    }

    /// Recent chat lines, newest first.
    pub(crate) fn recent_chat(&self, since: i64) -> Result<Vec<ChatRow>> {
        self.sql
            .exec(
                "SELECT json_extract(body, '$.raw.message_id') AS message_id,
                        json_extract(body, '$.actor.id') AS user_id,
                        json_extract(body, '$.actor.login') AS login,
                        json_extract(body, '$.message') AS text,
                        json_extract(body, '$.raw.badges') AS badges
                 FROM events WHERE kind = 'chat' AND received_at > ?
                   AND json_extract(body, '$.platform') = 'twitch'
                 ORDER BY seq DESC LIMIT 1000",
                vec![since.into()],
            )?
            .to_array::<ChatRow>()
    }

    /// Whether a chatter's latest line shows them as a moderator or above.
    pub(crate) fn row_level(&self, row: &ChatRow) -> UserLevel {
        let raw: Value = row
            .badges
            .as_deref()
            .and_then(|b| serde_json::from_str(b).ok())
            .unwrap_or(Value::Null);
        let list = badges(&json!({ "badges": raw }));
        UserLevel::from_badges(
            list.iter().map(String::as_str),
            row.user_id.as_deref() == self.broadcaster_id().as_deref(),
        )
    }

    async fn votekick(&self, args: &[String], ask: &Ask<'_>, who: &Chatter<'_>) -> Result<String> {
        let Some(login) = target_login(args.first()) else {
            return Ok("Vote to time someone out with !votekick @name.".into());
        };
        let rows = self.recent_chat(ask.now - 30 * 60_000)?;
        let Some(target) = rows
            .iter()
            .find(|r| r.login.as_deref() == Some(login.as_str()))
        else {
            return Ok(format!("{login} has not chatted in the last 30 minutes."));
        };
        let target_id = target.user_id.clone().unwrap_or_default();
        let bot_id = sender(&self.env, &self.broadcaster_id().unwrap_or_default()).id;
        if self.row_level(target) >= UserLevel::Vip || target_id == bot_id {
            return Ok(format!("{login} cannot be voted out."));
        }
        let voter = who.actor.map_or("test".to_string(), |a| a.id.clone());
        if voter == target_id {
            return Ok("You cannot vote for yourself.".into());
        }
        let prefix = format!("vk:{target_id}:");
        if ask.dry {
            return Ok(format!("Vote to time out {login}: 1 of {VOTEKICK_VOTES}."));
        }
        self.sql.exec(
            "DELETE FROM bot_cooldowns WHERE key LIKE 'vk:%' AND at < ?",
            vec![(ask.now - VOTEKICK_WINDOW_MS).into()],
        )?;
        self.mark_used(&format!("{prefix}{voter}"), ask.now)?;
        let votes = self
            .sql
            .exec(
                "SELECT COUNT(*) AS n FROM bot_cooldowns WHERE substr(key, 1, ?) = ?",
                vec![(prefix.len() as i64).into(), prefix.as_str().into()],
            )?
            .to_array::<NumRow>()?
            .first()
            .map_or(0, |r| r.n as usize);
        if votes < VOTEKICK_VOTES {
            return Ok(format!(
                "Vote to time out {login}: {votes} of {VOTEKICK_VOTES}."
            ));
        }
        self.sql.exec(
            "DELETE FROM bot_cooldowns WHERE substr(key, 1, ?) = ?",
            vec![(prefix.len() as i64).into(), prefix.as_str().into()],
        )?;
        Ok(
            match self
                .timeout(
                    &target_id,
                    VOTEKICK_TIMEOUT_S,
                    "Moomu: chat voted with !votekick",
                )
                .await?
            {
                Ok(()) => format!("Chat voted {login} out for 5 minutes."),
                Err(m) => m,
            },
        )
    }

    fn clear_filesay(&self, key: &str) -> Result<()> {
        self.sql
            .exec("DELETE FROM config WHERE key = ?", Some(vec![key.into()]))?;
        Ok(())
    }

    async fn filesay(&self, platform: Platform, url: &str, ask: &Ask<'_>) -> Result<String> {
        let key = filesay_key(platform);
        let Some(owner) = self.linked(platform)? else {
            return Ok("Connect this chat first.".into());
        };
        let room = if platform == Platform::Youtube {
            let room = self.youtube_state()?.live_chat_id;
            if room.is_empty() {
                return Ok("YouTube live chat isn't active.".into());
            }
            room
        } else {
            String::new()
        };
        if self.config(key)?.is_some() {
            return Ok("A !filesay is already running. Stop it with !filesaystop.".into());
        }
        let Some((status, text)) = self.lookup(url, false).await else {
            return Ok("That file could not be read.".into());
        };
        if status != 200 {
            return Ok(format!(
                "That file could not be read (the server said {status})."
            ));
        }
        if text.len() > FILESAY_MAX_BYTES {
            return Ok("That file is too big. Keep it under 64 KB.".into());
        }
        let lines = filesay_lines(&text);
        if lines.is_empty() {
            return Ok("That file is empty.".into());
        }
        let n = lines.len();
        if !ask.dry {
            self.set_config(
                key,
                &serde_json::to_string(&Filesay {
                    owner: owner.id,
                    room,
                    lines,
                    next: 0,
                    at: ask.now + FILESAY_GAP_MS,
                })?,
            )?;
            self.schedule().await?;
        }
        Ok(format!(
            "Posting {}, one every 2 seconds.",
            plural(n, "line")
        ))
    }

    /// When the next `!filesay` line is due, for the alarm.
    pub(crate) fn next_filesay_at(&self) -> Result<Option<i64>> {
        let mut due: Option<i64> = None;
        for p in Platform::SWITCHABLE {
            if let Some(f) = self
                .config(filesay_key(p))?
                .and_then(|v| serde_json::from_str::<Filesay>(&v).ok())
            {
                due = Some(due.map_or(f.at, |at| at.min(f.at)));
            }
        }
        Ok(due)
    }

    /// Post only in the account and, for YouTube, the live chat that started the job.
    pub(crate) async fn run_filesay(&self, now: i64) -> Result<()> {
        for p in Platform::SWITCHABLE {
            self.run_filesay_for(p, now).await?;
        }
        Ok(())
    }

    async fn run_filesay_for(&self, p: Platform, now: i64) -> Result<()> {
        let key = filesay_key(p);
        let Some(mut f) = self
            .config(key)?
            .and_then(|v| serde_json::from_str::<Filesay>(&v).ok())
        else {
            return Ok(());
        };
        if f.at > now {
            return Ok(());
        }
        if !self.platform_on(p)?
            || !self.bot_settings()?.enabled
            || !self
                .linked(p)?
                .is_some_and(|a| !a.needs_relink && a.id == f.owner)
            || (p == Platform::Youtube
                && (f.room.is_empty() || self.youtube_state()?.live_chat_id != f.room))
        {
            return self.clear_filesay(key);
        }
        let line = f.lines.get(f.next).cloned();
        f.next += 1;
        f.at = now + FILESAY_GAP_MS;
        if f.next >= f.lines.len() || line.is_none() {
            self.clear_filesay(key)?;
        } else {
            self.set_config(key, &serde_json::to_string(&f)?)?;
        }
        if let Some(line) = line {
            let broadcaster = self.broadcaster_id().unwrap_or_default();
            let mut from = sender(&self.env, &broadcaster);
            from.platform = p;
            self.say(&broadcaster, &from, &line, now).await?;
        }
        Ok(())
    }

    /// Whether `!permit` lets this chatter skip the chat rules right now.
    pub(crate) fn permitted(&self, platform: Platform, login: &str, now: i64) -> Result<bool> {
        Ok(self
            .last_used(&format!(
                "permit:{}:{}",
                platform.as_str(),
                login.to_lowercase()
            ))?
            .is_some_and(|until| until > now))
    }

    /// Whether Moomu has the streamer's permission for commands that need
    /// one, for the dashboard.
    pub(crate) async fn builtin_permissions(&self) -> Result<Value> {
        if !self.platform_on(Platform::Twitch)? || self.broadcaster_id().is_none() {
            return Ok(json!({"commands":Permission::Missing, "moderation": Permission::Missing}));
        }
        let state = |t: Token| match t {
            Token::Ok(_) => Permission::Ok,
            Token::No(p) => p,
        };
        Ok(json!({
            "commands": state(self.user_token("commands").await?),
            "moderation": self.mod_permission().await?,
        }))
    }
}

fn filesay_key(p: Platform) -> &'static str {
    match p {
        Platform::Twitch => "filesay",
        Platform::Kick => "filesay:kick",
        Platform::Youtube => "filesay:youtube",
        _ => unreachable!("only chat platforms can start !filesay"),
    }
}

fn edits_platform(origin: Platform, level: UserLevel, target: Platform) -> bool {
    level == UserLevel::Broadcaster || origin == target
}

fn pick(list: &[&'static str]) -> &'static str {
    let i = (js_sys::Math::random() * list.len() as f64) as usize;
    list[i.min(list.len() - 1)]
}

/// One row of the public commands page.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicCommand {
    pub name: String,
    pub aliases: Vec<String>,
    /// The reply as written, variables and all, or what a built-in does.
    pub text: String,
    pub usage: String,
    pub level: UserLevel,
    pub cooldown: u32,
    pub builtin: bool,
    pub platforms: Vec<Platform>,
}

/// The public commands page's data.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicCommands {
    pub channel: String,
    pub login: String,
    pub commands: Vec<PublicCommand>,
    pub platforms: Vec<Platform>,
    pub counters: Vec<moomu_core::community::Counter>,
}

impl ChannelDo {
    /// Every command chat can use, for the page `!commands` links to.
    /// `None` while the bot is off.
    pub(crate) fn public_commands(&self) -> Result<Option<PublicCommands>> {
        let settings = self.bot_settings()?;
        if !settings.enabled {
            return Ok(None);
        }
        let platforms = self.active_chats()?;
        let mut commands: Vec<PublicCommand> = settings
            .commands
            .iter()
            .filter(|c| c.enabled)
            .map(|c| PublicCommand {
                name: c.name.clone(),
                aliases: c.aliases.clone(),
                text: c.reply.clone(),
                usage: format!("!{}", c.name),
                level: c.level,
                cooldown: c.cooldown,
                builtin: false,
                platforms: platforms.clone(),
            })
            .collect();
        // Without the streamer's AI key `!ask` stays quiet, so viewers are
        // not told about it until it can answer.
        let ask_ready = self.has_ask_key()?;
        let translate_aliases = self.translate_settings()?.aliases;
        let chatbot = self.chatbot_settings()?;
        let mentions = chatbot.mentions_on(true)
            && platforms.contains(&Platform::Twitch)
            && sender(&self.env, &self.broadcaster_id().unwrap_or_default()).kind == "moomu";
        let own = |list: &[String]| -> Vec<String> {
            list.iter()
                .filter(|a| settings.find(a).is_none() && settings.counter(a).is_none())
                .cloned()
                .collect()
        };
        for b in core::BUILTINS {
            let Some((_, s)) = settings.builtin(b.name) else {
                continue;
            };
            let quotes_off = b.group == core::Group::Quotes && !settings.quotes.enabled;
            if !s.enabled || quotes_off || (b.name == "ask" && !ask_ready) {
                continue;
            }
            let supported = platforms
                .iter()
                .copied()
                .filter(|p| core::platforms(b.name).contains(p))
                .collect::<Vec<_>>();
            if supported.is_empty() {
                continue;
            }
            commands.push(PublicCommand {
                platforms: supported,
                name: b.name.into(),
                aliases: match b.name {
                    "translate" => own(&translate_aliases),
                    "ask" => own(&chatbot.aliases),
                    _ => b.aliases.iter().map(|a| a.to_string()).collect(),
                },
                // Viewers are told they can @ the bot only while it answers.
                text: if b.name == "ask" {
                    if mentions {
                        format!(
                            "{}. On Twitch you can also mention the bot or reply to it.",
                            core::ASK_ONLY
                        )
                    } else {
                        core::ASK_ONLY.into()
                    }
                } else {
                    b.about.into()
                },
                usage: b.usage.into(),
                level: s.level,
                cooldown: s.cooldown,
                builtin: true,
            });
        }
        Ok(Some(PublicCommands {
            platforms,
            channel: self.channel_name()?,
            login: self.channel_login()?.unwrap_or_default(),
            commands,
            counters: settings
                .counters
                .into_iter()
                .filter(|c| c.enabled)
                .collect(),
        }))
    }
}

/// Twitch's longest clip title.
const CLIP_TITLE_MAX: usize = 100;

/// What Twitch said to a Create Clip request.
struct Clip {
    status: u16,
    id: Option<String>,
    message: String,
    /// Made, but with Twitch's default title: Twitch refused the one asked.
    title_refused: bool,
}

impl Clip {
    fn from(status: u16, v: &Value) -> Self {
        Clip {
            status,
            id: v["data"][0]["id"]
                .as_str()
                .filter(|_| status == 202 || status == 200)
                .map(String::from),
            message: v["message"]
                .as_str()
                .unwrap_or("no reason given")
                .to_string(),
            title_refused: false,
        }
    }

    fn words(&self) -> String {
        match &self.id {
            Some(id) if self.title_refused => format!(
                "Clip made: https://clips.twitch.tv/{id} (Twitch did not accept that title, so it has the default one)"
            ),
            Some(id) => format!("Clip made: https://clips.twitch.tv/{id}"),
            None if self.status == 404 => "Clips can only be made while the stream is live.".into(),
            None => format!("Twitch did not make the clip: {}", self.message),
        }
    }
}

/// Chat's answer to a change made on several platforms: `done` alone when
/// all of them took it, else where it went and why the rest did not.
fn everywhere_words(done: &str, ok: &[Platform], failed: &[String]) -> String {
    if ok.is_empty() && failed.is_empty() {
        return "Moomu has not heard from this channel yet.".into();
    }
    if failed.is_empty() {
        return done.to_string();
    }
    let why = failed.join(". ");
    if ok.is_empty() {
        return format!("Nothing changed. {why}.");
    }
    let done = done.trim_end_matches('.');
    format!(
        "{done} on {}. {why}.",
        moomu_core::stream_info::platform_list(ok)
    )
}
