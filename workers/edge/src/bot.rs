//! The chat bot inside each channel's Durable Object.
//!
//! When a chat line arrives and the bot is on, the channel reads it as a
//! command (see `moomu_core::bot`), checks who may use it and its cooldowns,
//! counts it, writes the reply and sends it with Twitch's Send Chat Message
//! API and Moomu's app token. The streamer granted `user:bot` and
//! `channel:bot` at sign in, which is what Twitch asks for to show the Chat
//! Bot badge.
//!
//! Who the reply comes from: the shared Moomu bot account, otherwise the
//! streamer's own account. The bot is the account an operator last connected
//! at `/auth/twitch/bot` (kept on the bot's account object, see
//! [`load_bot`]), or else the Worker vars `MOOMU_BOT_USER_ID` and
//! `MOOMU_BOT_LOGIN`.

use moomu_core::bot::{self, BotSettings, ReplyContext, Skip, UserLevel};
use moomu_core::{Platform, StoredEvent};
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

use crate::builtins::{Chatter, Outcome};
use crate::channel::ChannelDo;
use crate::diagnostics::{Action, Status};
use crate::timers::{TimerPlatform, TimerStatus};
use crate::twitch_api::App;

/// How long a sent reply is remembered, so its echo in chat is not read as a
/// new command.
const ECHO_MS: i64 = 60_000;

/// Who the bot speaks as, for the dashboard.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sender {
    /// `moomu` for the shared bot, `streamer` for the streamer's own account.
    pub kind: &'static str,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login: Option<String>,
    /// Where replies go: Twitch, or Kick or YouTube when answering a line
    /// from there.
    #[serde(skip)]
    pub platform: moomu_core::Platform,
}

/// `GET /bot`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotView {
    pub settings: BotSettings,
    pub sender: Sender,
    /// When each timer posts next, in the same order as `settings.timers`.
    pub timers: Vec<TimerStatus>,
    pub timer_platforms: Vec<TimerPlatform>,
    pub live: bool,
    /// Every built-in command, for the dashboard's list.
    pub builtins: &'static [moomu_core::builtins::Builtin],
    pub active_chats: Vec<Platform>,
    pub command_platforms: std::collections::BTreeMap<&'static str, &'static [Platform]>,
    /// Whether Moomu has the permissions some built-in commands need:
    /// `commands` and `moderation`, each `ok`, `missing` or `expired`.
    pub permissions: serde_json::Value,
    /// `!ask`'s AI choice and the last four characters of its key.
    pub ask: moomu_core::ask::AskView,
    /// The AI chatbot's other names for `!ask` and its replies switch.
    pub chatbot: moomu_core::ask::ChatbotSettings,
    /// `!so`'s line and automatic shoutouts.
    pub shoutout: crate::shoutout::ShoutoutView,
    /// `!translate`'s aliases and where translations come from.
    pub translate: crate::translate::TranslateView,
}

/// `POST /bot/try`: run a chat line through the bot without sending anything.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TryRequest {
    #[serde(default)]
    pub platform: Option<Platform>,
    pub message: String,
    pub level: UserLevel,
    /// Unsaved settings from the editor. The stored ones when left out.
    #[serde(default)]
    pub settings: Option<BotSettings>,
    /// The name to use for `${user}`.
    #[serde(default)]
    pub user: Option<String>,
    /// The streamer's name, used for `${channel}` until Twitch has sent one.
    #[serde(default)]
    pub channel: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TryResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip: Option<Skip>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

/// A name from the dashboard, trimmed and kept short.
fn short(name: Option<&str>, fallback: &str) -> String {
    let n: String = name.unwrap_or("").trim().chars().take(25).collect();
    if n.is_empty() {
        fallback.to_string()
    } else {
        n
    }
}

#[derive(Deserialize)]
struct AtRow {
    at: f64,
}

/// How long a Worker trusts the bot account it last read before asking the
/// bot's account object again. Switching the bot reaches every channel within
/// this time.
const BOT_CHECK_MS: f64 = 60_000.0;

thread_local! {
    /// The connected bot account and when it was last read (0 = never).
    static CONNECTED_BOT: std::cell::RefCell<(f64, Option<crate::account::BotIdentity>)> =
        const { std::cell::RefCell::new((0.0, None)) };
}

/// Read which account an operator connected as the bot, at most once a
/// minute. A failed read keeps what was known, so chat never stops over it.
pub(crate) async fn load_bot(env: &Env) {
    let now = Date::now().as_millis() as f64;
    let checked = CONNECTED_BOT.with(|b| b.borrow().0);
    if checked > 0.0 && now - checked < BOT_CHECK_MS {
        return;
    }
    match read_bot(env).await {
        Ok(found) => remember_bot(found),
        Err(e) => {
            console_error!("Could not read the bot account: {e}");
            CONNECTED_BOT.with(|b| b.borrow_mut().0 = now);
        }
    }
}

/// The bot connected at /auth/twitch/bot, read now from its account object.
pub(crate) async fn read_bot(env: &Env) -> Result<Option<crate::account::BotIdentity>> {
    let stub = crate::auth::account(env, crate::grants::BOT_ACCOUNT)?;
    let mut res = stub
        .fetch_with_request(Request::new("https://account/bot", Method::Get)?)
        .await?;
    match res.status_code() {
        200 => Ok(Some(res.json().await?)),
        404 => Ok(None),
        n => Err(Error::RustError(format!("bot account answered {n}"))),
    }
}

/// Use `bot` from now on in this Worker, as after an operator connects it.
pub(crate) fn remember_bot(bot: Option<crate::account::BotIdentity>) {
    let now = Date::now().as_millis() as f64;
    CONNECTED_BOT.with(|b| *b.borrow_mut() = (now, bot));
}

/// The shared bot account: the connected one, else the Worker vars. `None`
/// when Moomu has none, so each streamer's own account replies.
pub(crate) fn bot_account(env: &Env) -> Option<(String, Option<String>)> {
    if let Some(b) = CONNECTED_BOT.with(|b| b.borrow().1.clone()) {
        return Some((b.id, Some(b.login).filter(|l| !l.is_empty())));
    }
    let var = |n: &str| {
        env.var(n)
            .map(|v| v.to_string().trim().to_string())
            .ok()
            .filter(|v| !v.is_empty())
    };
    var("MOOMU_BOT_USER_ID").map(|id| (id, var("MOOMU_BOT_LOGIN")))
}

pub fn sender(env: &Env, broadcaster_id: &str) -> Sender {
    match bot_account(env) {
        Some((id, login)) if id != broadcaster_id => Sender {
            kind: "moomu",
            id,
            login,
            platform: moomu_core::Platform::Twitch,
        },
        _ => Sender {
            kind: "streamer",
            id: broadcaster_id.to_string(),
            login: None,
            platform: moomu_core::Platform::Twitch,
        },
    }
}

/// The chatter's roles as Twitch badge set ids, from any platform's chat line.
pub(crate) fn event_badges(e: &moomu_core::Event) -> Vec<String> {
    match (&e.chat, e.platform) {
        (Some(c), p) if p != moomu_core::Platform::Twitch => c.roles.clone(),
        _ => badges(&e.raw),
    }
}

/// Whether a chat line comes from the streamer: their Twitch account, or
/// their linked Kick or YouTube account.
pub(crate) fn from_broadcaster(e: &moomu_core::Event, broadcaster: &str) -> bool {
    match e.platform {
        moomu_core::Platform::Twitch => e.actor.as_ref().is_some_and(|a| a.id == broadcaster),
        _ => e
            .chat
            .as_ref()
            .is_some_and(|c| c.roles.iter().any(|r| r == "broadcaster")),
    }
}

/// The chatter's badge set ids from a `channel.chat.message` payload.
pub(crate) fn badges(raw: &serde_json::Value) -> Vec<String> {
    raw["badges"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|b| b["set_id"].as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

impl ChannelDo {
    /// The channel's Twitch user id: the one it was made with, or the
    /// Twitch account linked to a channel made with another platform.
    pub(crate) fn broadcaster_id(&self) -> Option<String> {
        let key = self.key()?;
        if let Some(id) = key.strip_prefix("twitch:") {
            return Some(id.into());
        }
        self.linked(moomu_core::Platform::Twitch)
            .ok()
            .flatten()
            .map(|a| a.id)
    }

    pub(crate) fn bot_settings(&self) -> Result<BotSettings> {
        if let Some(s) = self.bot.borrow().as_ref() {
            return Ok(s.clone());
        }
        let s = self
            .config("bot")?
            .and_then(|v| serde_json::from_str::<BotSettings>(&v).ok())
            .map(BotSettings::upgraded)
            .unwrap_or_default();
        self.bot.replace(Some(s.clone()));
        Ok(s)
    }

    pub(crate) fn save_bot_settings(&self, s: &BotSettings) -> Result<()> {
        // Write down the chatbot's replies switch from `!ask`'s switch as it
        // was, before this save can change `!ask`.
        self.chatbot_settings()?;
        let previous = self.bot_settings()?;
        if previous.enabled != s.enabled || previous.timers != s.timers {
            self.sync_timers(&previous, s, Date::now().as_millis() as i64)?;
        }
        self.set_config("bot", &serde_json::to_string(s)?)?;
        self.bot.replace(Some(s.clone()));
        if !previous.same_command_list(s) {
            self.commands_changed();
        }
        Ok(())
    }

    pub(crate) fn commands_changed(&self) {
        self.notify_feed(serde_json::json!({"type":"settings","section":"commands"}));
    }

    pub(crate) async fn bot_view(&self) -> Result<BotView> {
        let id = self.broadcaster_id().unwrap_or_default();
        let settings = self.bot_settings()?;
        let session = self.live_session()?;
        let live = session.is_some();
        let timer_platforms = self.timer_platforms(
            &settings,
            session.as_ref(),
            Date::now().as_millis() as i64,
            None,
        )?;
        // Older clients display one set of timers. Keep their original
        // destination without combining counts from different chats.
        let timers = timer_platforms
            .first()
            .map(|p| p.timers.clone())
            .unwrap_or_default();
        Ok(BotView {
            settings,
            sender: sender(&self.env, &id),
            timers,
            timer_platforms,
            live,
            builtins: moomu_core::builtins::BUILTINS,
            active_chats: self.active_chats()?,
            command_platforms: moomu_core::builtins::BUILTINS
                .iter()
                .map(|b| (b.name, moomu_core::builtins::platforms(b.name)))
                .collect(),
            permissions: self.builtin_permissions().await?,
            ask: self.ask_view()?,
            chatbot: self.chatbot_settings()?,
            shoutout: self.shoutout_view()?,
            translate: self.translate_view()?,
        })
    }

    /// Milliseconds since the stream went live on any platform, or `None`
    /// when it is offline everywhere.
    pub(crate) fn uptime_ms(&self) -> Result<Option<i64>> {
        Ok(self
            .live_session()?
            .map(|s| Date::now().as_millis() as i64 - s.started_at))
    }

    pub(crate) fn platform_uptime(&self, platform: Platform) -> Result<Option<i64>> {
        Ok(self
            .live_session()?
            .and_then(|s| s.live.into_iter().find(|(p, _)| *p == platform))
            .map(|(_, at)| (Date::now().as_millis() as i64 - at).max(0)))
    }

    pub(crate) fn active_chats(&self) -> Result<Vec<Platform>> {
        let mut active = Vec::new();
        for p in [Platform::Kick, Platform::Twitch, Platform::Youtube] {
            if self.platform_on(p)? && self.linked(p)?.is_some_and(|a| !a.needs_relink) {
                active.push(p);
            }
        }
        Ok(active)
    }

    pub(crate) fn last_used(&self, key: &str) -> Result<Option<i64>> {
        let rows = self
            .sql
            .exec(
                "SELECT at FROM bot_cooldowns WHERE key = ?",
                vec![key.into()],
            )?
            .to_array::<AtRow>()?;
        Ok(rows.first().map(|r| r.at as i64))
    }

    pub(crate) fn mark_used(&self, key: &str, now: i64) -> Result<()> {
        self.sql.exec(
            "INSERT INTO bot_cooldowns (key, at) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET at = excluded.at",
            vec![key.into(), now.into()],
        )?;
        Ok(())
    }

    /// Run the sandbox: the reply a chat line would get, sending nothing and
    /// ignoring cooldowns.
    pub(crate) async fn try_bot(
        &self,
        t: TryRequest,
    ) -> Result<std::result::Result<TryResult, String>> {
        let platform = t.platform.unwrap_or_else(|| self.home_chat());
        if !Platform::SWITCHABLE.contains(&platform) {
            return Ok(Err("Choose a chat platform.".into()));
        }
        let channel = self
            .command_channel(platform)?
            .unwrap_or_else(|| short(t.channel.as_deref(), "This channel"));
        let stored = self.bot_settings()?;
        let settings = match t.settings {
            Some(s) => match s.validated(&stored) {
                Ok(s) => s,
                Err(e) => return Ok(Err(e.0)),
            },
            None => stored,
        };
        let skip = |s: Skip, c: Option<String>| TryResult {
            reply: None,
            skip: Some(s),
            command: c,
        };
        let Some((trigger, args)) = bot::parse(&t.message) else {
            return Ok(Ok(skip(Skip::NotACommand, None)));
        };
        let Some(i) = settings.find(&trigger) else {
            let mut settings = settings;
            let now = Date::now().as_millis() as i64;
            let ask = crate::community::Ask {
                level: t.level,
                channel: &channel,
                now,
                dry: true,
            };
            let user = short(t.user.as_deref(), "Maple");
            let who = Chatter {
                platform,
                actor: None,
                name: &user,
                earlier: None,
                parent: None,
            };
            if settings.counter(&trigger).is_none() {
                match self
                    .builtin_reply(&mut settings, &trigger, &args, &ask, &who)
                    .await?
                {
                    Some(Outcome::Reply(reply)) => {
                        return Ok(Ok(TryResult {
                            reply: Some(reply),
                            skip: None,
                            command: Some(trigger),
                        }))
                    }
                    Some(Outcome::Quiet) => {
                        return Ok(Ok(TryResult {
                            reply: None,
                            skip: None,
                            command: Some(trigger),
                        }))
                    }
                    Some(Outcome::Skip(s)) => return Ok(Ok(skip(s, Some(trigger)))),
                    None => {}
                }
            }
            let reply = match self.community_reply(&mut settings, &trigger, &args, &ask)? {
                Some(r) => Some(r),
                None => match self
                    .loyalty_reply(&trigger, &args, &ask, None, &user)
                    .await?
                {
                    Some(r) => Some(r),
                    None => match self.store_reply(&trigger, &args, &ask, None, &user)? {
                        Some(r) => Some(r),
                        None => self.game_reply(&trigger, &args, &ask, &who).await?,
                    },
                },
            };
            return Ok(Ok(match reply {
                Some(reply) => TryResult {
                    reply: Some(reply),
                    skip: None,
                    command: Some(trigger),
                },
                None => {
                    let level_too_low = trigger == "addpoints" && self.loyalty_settings()?.enabled;
                    skip(
                        if level_too_low {
                            Skip::Level
                        } else {
                            Skip::Unknown
                        },
                        level_too_low.then(|| trigger.clone()),
                    )
                }
            }));
        };
        let c = &settings.commands[i];
        if let Err(s) = bot::allowed(c, t.level, 0, None, None) {
            return Ok(Ok(skip(s, Some(c.name.clone()))));
        }
        let reply = bot::render(
            &c.reply,
            &ReplyContext {
                user: &short(t.user.as_deref(), "Maple"),
                args: &args,
                channel: &channel,
                count: c.count + 1,
                uptime_ms: self.platform_uptime(platform)?,
                commands: &settings.commands,
                random: js_sys::Math::random(),
            },
        );
        Ok(Ok(TryResult {
            reply: Some(reply),
            skip: None,
            command: Some(c.name.clone()),
        }))
    }

    pub(crate) fn home_chat(&self) -> Platform {
        self.key()
            .as_deref()
            .and_then(crate::platforms::home_platform)
            .unwrap_or_default()
    }

    fn command_channel(&self, p: Platform) -> Result<Option<String>> {
        if p == Platform::Twitch && self.home_chat() == p {
            if let Some(name) = self.config("channel_name")? {
                return Ok(Some(name));
            }
        }
        Ok(self
            .linked(p)?
            .map(|a| if a.name.is_empty() { a.login } else { a.name })
            .filter(|name| !name.is_empty()))
    }

    pub(crate) fn channel_name(&self) -> Result<String> {
        Ok(self
            .command_channel(self.home_chat())?
            .unwrap_or_else(|| "This channel".into()))
    }

    /// Secondary links must never overwrite the channel's public identity.
    pub(crate) fn remember_channel_name(&self, e: &moomu_core::Event) -> Result<()> {
        if e.platform != Platform::Twitch || self.home_chat() != e.platform {
            return Ok(());
        }
        for (field, key) in [("name", "channel_name"), ("login", "channel_login")] {
            let value = e.raw[format!("broadcaster_user_{field}")]
                .as_str()
                .or_else(|| e.raw[format!("to_broadcaster_user_{field}")].as_str())
                .filter(|n| !n.is_empty());
            if let Some(v) = value {
                if self.config(key)?.as_deref() != Some(v) {
                    self.set_config(key, v)?;
                }
            }
        }
        Ok(())
    }

    /// Answer a chat line if it is a command. Called after the line is stored
    /// and sent to the dashboard. Problems are logged, never raised: chat
    /// must keep flowing whatever happens to a reply.
    pub(crate) async fn run_bot(&self, line: &StoredEvent) {
        if let Err(e) = self.run_bot_inner(line).await {
            console_error!("The bot could not answer: {e}");
        }
        let now = Date::now().as_millis() as i64;
        if let Err(e) = self.run_timers(now, Some(line.event.platform)).await {
            console_error!("A timer could not post: {e}");
        }
    }

    async fn run_bot_inner(&self, line: &StoredEvent) -> Result<()> {
        let e = &line.event;
        let (Some(text), Some(actor)) = (e.message.as_deref(), e.actor.as_ref()) else {
            return Ok(());
        };
        // Only Twitch needs a Twitch broadcaster id. Other platforms
        // identify the owner by role and send through their own link.
        let broadcaster = match self.broadcaster_id() {
            Some(id) => id,
            None if e.platform == moomu_core::Platform::Twitch => return Ok(()),
            None => String::new(),
        };
        let mut from = sender(&self.env, &broadcaster);
        from.platform = e.platform;
        let now = Date::now().as_millis() as i64;
        // The shared bot never takes commands; the streamer's own account
        // does, so only its echoes of Moomu's replies are skipped. On Kick
        // and YouTube the bot's account is not known here, so any line that
        // repeats a reply just sent is taken as its echo.
        let own = if e.platform == moomu_core::Platform::Twitch {
            actor.id == from.id && (from.kind == "moomu" || self.is_echo(e.platform, text, now)?)
        } else {
            self.is_echo(e.platform, text, now)?
        };
        if own {
            return Ok(());
        }
        let mut settings = self.bot_settings()?;
        if !settings.enabled {
            if let Some(name) = self.chat_command(Some(text)) {
                self.diagnose(
                    e.platform,
                    Action::Command(&format!("!{name}")),
                    Status::Skipped,
                    "The chat bot is switched off.",
                );
            }
            return Ok(());
        }
        // Commands may come from the owner. Only viewer messages count
        // towards an automatic reminder in the originating chat.
        if settings.timers.iter().any(|t| t.enabled && t.lines > 0)
            && !text.trim().is_empty()
            && !e.id.contains(":test:")
            && !from_broadcaster(e, &broadcaster)
            && self.earns(&actor.id)
            && !e
                .chat
                .as_ref()
                .is_some_and(|c| c.badges.iter().any(|b| b.kind == "bot"))
        {
            self.note_timer_line(line)?;
        }
        let level = UserLevel::from_badges(
            event_badges(e).iter().map(String::as_str),
            from_broadcaster(e, &broadcaster),
        );
        // Twitch starts a reply with the @name of whoever is replied to, so
        // "@Ann !translate" is read as !translate on Ann's message.
        let parsed = match bot::parse(text) {
            Some(p) => Some(p),
            None => match moomu_core::translate::command_in_reply(&e.raw, text) {
                Some((t, a)) if self.is_translate(&settings, &t)? => Some((t, a)),
                _ => None,
            },
        };
        let Some((trigger, args)) = parsed else {
            return self
                .answer_addressed(&settings, e, text, level, &broadcaster, &from, now)
                .await;
        };
        let parent = match e.platform {
            Platform::Twitch => moomu_core::translate::parent(&e.raw),
            Platform::Kick => e
                .chat
                .as_ref()
                .and_then(|c| c.reply_to.as_ref())
                .filter(|r| !r.text.trim().is_empty())
                .map(|r| moomu_core::translate::Parent {
                    body: r.text.clone(),
                    name: r.user_name.clone(),
                    login: r.user_name.clone(),
                    id: (!r.message_id.is_empty()).then(|| r.message_id.clone()),
                }),
            _ => None,
        };
        let Some(i) = settings.find(&trigger) else {
            // Refresh the sender before any game, giveaway, reward or transfer.
            if self.loyalty_settings()?.enabled {
                self.sync_wallets(std::slice::from_ref(&actor.id)).await?;
            }
            // Not a command: maybe a counter, a quote or points.
            let channel = self
                .command_channel(e.platform)?
                .unwrap_or_else(|| "This channel".into());
            let ask = crate::community::Ask {
                level,
                channel: &channel,
                now,
                dry: false,
            };
            if self.giveaway_running()? {
                if let Some(r) = self.giveaway_entry(&trigger, level, actor, now)? {
                    self.say(&broadcaster, &from, &r, now).await?;
                }
            }
            let who = Chatter {
                platform: e.platform,
                actor: Some(actor),
                name: &actor.display_name,
                earlier: None,
                parent: parent.as_ref(),
            };
            if settings.counter(&trigger).is_none() {
                // A translation goes under the message it translates.
                let thread = match parent.as_ref().and_then(|p| p.id.as_deref()) {
                    Some(id) if self.is_translate(&settings, &trigger)? => Some(id.to_string()),
                    _ => None,
                };
                if let Some(out) = self
                    .builtin_reply(&mut settings, &trigger, &args, &ask, &who)
                    .await
                    .inspect_err(|_| {
                        self.diagnose(
                            e.platform,
                            Action::Command("Built-in command"),
                            Status::Failed,
                            "The command failed before a reply could be sent.",
                        );
                    })?
                {
                    // Only catalogue names go into history. Never persist
                    // a viewer's words, including an unrecognized trigger.
                    let name = settings
                        .builtin(&trigger)
                        .or_else(|| {
                            self.resolve_builtin(&settings, &trigger)
                                .ok()
                                .and_then(|alias| settings.builtin(alias))
                        })
                        .map(|(b, _)| b.name);
                    let label = name.map_or_else(|| "Built-in command".into(), |n| format!("!{n}"));
                    match out {
                        Outcome::Reply(r) => {
                            return self
                                .command_reply(
                                    &broadcaster,
                                    &from,
                                    &label,
                                    &r,
                                    now,
                                    thread.as_deref(),
                                )
                                .await
                        }
                        Outcome::Skip(Skip::Off)
                            if name.is_some_and(|n| {
                                !moomu_core::builtins::platforms(n).contains(&e.platform)
                            }) =>
                        {
                            self.diagnose(
                                e.platform,
                                Action::Command(&label),
                                Status::Skipped,
                                "This command is unavailable on this platform.",
                            );
                        }
                        Outcome::Skip(reason) => self.diagnose_skip(e.platform, &label, reason),
                        Outcome::Quiet => self.diagnose(
                            e.platform,
                            Action::Command(&label),
                            Status::Skipped,
                            "The command ran without a chat reply.",
                        ),
                    }
                    return Ok(());
                }
            }
            let reply = match self.community_reply(&mut settings, &trigger, &args, &ask)? {
                Some(r) => Some(r),
                None => match self
                    .loyalty_reply(&trigger, &args, &ask, Some(actor), &actor.display_name)
                    .await?
                {
                    Some(r) => Some(r),
                    None => match self.store_reply(
                        &trigger,
                        &args,
                        &ask,
                        Some(actor),
                        &actor.display_name,
                    )? {
                        Some(r) => Some(r),
                        None => self.game_reply(&trigger, &args, &ask, &who).await?,
                    },
                },
            };
            if let Some(reply) = reply {
                let label = self
                    .chat_command(Some(text))
                    .map_or_else(|| "Chat command".into(), |n| format!("!{n}"));
                return self
                    .command_reply(&broadcaster, &from, &label, &reply, now, None)
                    .await;
            }
            return Ok(());
        };
        let name = settings.commands[i].name.clone();
        let label = format!("!{name}");
        let any_key = format!("c:{}:{name}", e.platform.as_str());
        let user_key = format!("u:{name}:{}", actor.id);
        if let Err(reason) = bot::allowed(
            &settings.commands[i],
            level,
            now,
            self.last_used(&any_key)?,
            self.last_used(&user_key)?,
        ) {
            self.diagnose_skip(e.platform, &label, reason);
            return Ok(());
        }
        settings.commands[i].count += 1;
        self.save_bot_settings(&settings)?;
        self.mark_used(&any_key, now)?;
        self.mark_used(&user_key, now)?;
        let c = &settings.commands[i];
        let reply = bot::render(
            &c.reply,
            &ReplyContext {
                user: &actor.display_name,
                args: &args,
                channel: &self
                    .command_channel(e.platform)?
                    .unwrap_or_else(|| "This channel".into()),
                count: c.count,
                uptime_ms: self.platform_uptime(e.platform)?,
                commands: &settings.commands,
                random: js_sys::Math::random(),
            },
        );
        if reply.is_empty() {
            self.diagnose(
                e.platform,
                Action::Command(&label),
                Status::Skipped,
                "The reply was empty after filling in variables.",
            );
            return Ok(());
        }
        self.command_reply(&broadcaster, &from, &label, &reply, now, None)
            .await
    }

    async fn command_reply(
        &self,
        broadcaster: &str,
        from: &Sender,
        label: &str,
        text: &str,
        now: i64,
        parent: Option<&str>,
    ) -> Result<()> {
        let sent = self
            .try_say_in_reply(broadcaster, from, text, now, parent)
            .await;
        self.diagnose_send(from.platform, Action::Command(label), &sent);
        sent.map(|_| ())
    }

    /// A line that @-mentions the shared bot or replies to one of its lines
    /// is a question for the AI chatbot. It has its own switch, apart from
    /// `!ask`'s, and shares `!ask`'s level and cooldown. Only the shared bot
    /// on Twitch answers this way: when the streamer's own account sends the
    /// replies, a mention of the streamer is not a question, and on Kick and
    /// YouTube the bot's own account is not known here.
    #[allow(clippy::too_many_arguments)]
    async fn answer_addressed(
        &self,
        settings: &BotSettings,
        e: &moomu_core::Event,
        text: &str,
        level: UserLevel,
        broadcaster: &str,
        from: &Sender,
        now: i64,
    ) -> Result<()> {
        let Some(actor) = e.actor.as_ref() else {
            return Ok(());
        };
        if from.kind != "moomu" || from.platform != moomu_core::Platform::Twitch {
            return Ok(());
        }
        let ask_on = settings
            .builtins
            .iter()
            .any(|b| b.name == "ask" && b.enabled);
        if !self.chatbot_settings()?.mentions_on(ask_on) {
            return Ok(());
        }
        let Some(a) = moomu_core::ask::addressed(&e.raw, text, &from.id, from.login.as_deref())
        else {
            return Ok(());
        };
        let channel = self
            .command_channel(e.platform)?
            .unwrap_or_else(|| "This channel".into());
        let ask = crate::community::Ask {
            level,
            channel: &channel,
            now,
            dry: false,
        };
        let who = Chatter {
            platform: e.platform,
            actor: Some(actor),
            name: &actor.display_name,
            earlier: a.earlier.as_deref(),
            parent: None,
        };
        let args = vec![a.question];
        if let Some(r) = self.chatbot_reply(settings, &args, &ask, &who).await? {
            // Thread the answer under the question in Twitch's chat.
            let parent = e.raw["message_id"].as_str().filter(|id| !id.is_empty());
            self.say_in_reply(broadcaster, from, &r, now, parent)
                .await?;
        }
        Ok(())
    }

    pub(crate) fn is_echo(
        &self,
        platform: moomu_core::Platform,
        text: &str,
        now: i64,
    ) -> Result<bool> {
        let rows = self
            .sql
            .exec(
                "SELECT at FROM bot_sent WHERE text = ? AND at > ?",
                vec![
                    format!("{}:{}", platform.as_str(), text.trim()).into(),
                    (now - ECHO_MS).into(),
                ],
            )?
            .to_array::<AtRow>()?;
        Ok(!rows.is_empty())
    }

    /// Send a line to chat as the bot.
    pub(crate) async fn say(
        &self,
        broadcaster: &str,
        from: &Sender,
        text: &str,
        now: i64,
    ) -> Result<()> {
        self.say_in_reply(broadcaster, from, text, now, None).await
    }

    /// Send a line to chat as the bot, as Twitch's reply to the message
    /// `parent` when it is given.
    pub(crate) async fn say_in_reply(
        &self,
        broadcaster: &str,
        from: &Sender,
        text: &str,
        now: i64,
        parent: Option<&str>,
    ) -> Result<()> {
        self.try_say_in_reply(broadcaster, from, text, now, parent)
            .await
            .map(|_| ())
    }

    pub(crate) async fn try_say_in_reply(
        &self,
        broadcaster: &str,
        from: &Sender,
        text: &str,
        now: i64,
        parent: Option<&str>,
    ) -> Result<bool> {
        // Switched off on the Platforms page: Moomu stays quiet there.
        if !self.platform_on(from.platform)? {
            return Ok(false);
        }
        // Match the actual transmitted text. YouTube shortens long lines.
        let text = crate::platforms::outgoing_chat(from.platform, text);
        // Remember it first: Twitch may deliver the echo before it answers.
        self.sql.exec(
            "DELETE FROM bot_sent WHERE at < ?",
            vec![(now - ECHO_MS).into()],
        )?;
        self.sql.exec(
            "INSERT INTO bot_sent (at, text) VALUES (?, ?)",
            vec![
                now.into(),
                format!("{}:{}", from.platform.as_str(), text.trim()).into(),
            ],
        )?;
        if from.platform != moomu_core::Platform::Twitch {
            return self
                .platform_say(from.platform, from.kind == "moomu", &text, parent)
                .await;
        }
        let mut body = json!({
            "broadcaster_id": broadcaster,
            "sender_id": from.id,
            "message": text,
        });
        if let Some(p) = parent {
            body["reply_parent_message_id"] = json!(p);
        }
        let app = App::new(&self.env).await?;
        let (status, v) = app
            .helix(Method::Post, "/chat/messages", Some(body))
            .await?;
        let sent = status == 200 && v["data"][0]["is_sent"].as_bool().unwrap_or(false);
        if !sent {
            // Twitch's own words: a drop reason when it refused the line, or
            // the error (such as a missing permission) when the call failed.
            let why = if status == 200 {
                v["data"][0]["drop_reason"].to_string()
            } else {
                v.to_string()
            };
            console_error!("Twitch did not send the bot's reply ({status}): {why}");
        }
        Ok(sent)
    }
}
