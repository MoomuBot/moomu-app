//! The streamer's Discord, in the channel's Durable Object.
//!
//! When the streamer goes live on Twitch, Kick or YouTube, Moomu posts to
//! one Discord channel. Going live on another platform during the same
//! stream updates that post rather than posting again. When the last
//! platform ends (and stays ended for `GRACE_MS`, so a dropped connection is
//! not an end), the post turns grey with how long the stream ran, and a
//! recap follows. The pure parts are in `moomu_core::discord`.
//!
//! Go-live, recap and video posts have independent destinations. With
//! DISCORD_BOT_TOKEN the owner installs the bot and picks a server channel.
//! Otherwise Discord creates a webhook for that specific post type. Existing
//! webhook tokens stay sealed with MOOMU_TOKEN_KEY inside this Durable Object.
//!
//! `DISCORD_CLIENT_ID` names Moomu's Discord application and the Worker
//! secret `DISCORD_CLIENT_SECRET` is its secret. The application's redirect
//! is `{site}/auth/discord/callback`. Without them the button stays hidden
//! and pasting a link still works.

use moomu_core::discord::{
    self as dc, DiscordSettings, Live, Session, Spot, Video, VideoWatch, Webhook,
};
use moomu_core::platforms::profile_url;
use moomu_core::{Event, Platform};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::channel::ChannelDo;
use crate::util::random_hex;

const AUTHORIZE: &str = "https://discord.com/oauth2/authorize";
const API: &str = "https://discord.com/api/v10";
const TIMEOUT_MS: u32 = 8_000;
/// A sign in started this long ago is no longer accepted.
const STATE_TTL_MS: i64 = 15 * 60_000;

const K_HOOK: &str = "discord_webhook";
/// The second channel, for new YouTube videos.
const K_VIDEO_HOOK: &str = "discord_video_webhook";
const K_VIDEOS: &str = "discord_videos";
const K_VIDEO_CHECK_ERROR: &str = "discord_video_check_error";
const K_VIDEO_ERROR: &str = "discord_video_error";
const FEED: &str = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const K_SETTINGS: &str = "discord_settings";
const K_SESSION: &str = "discord_session";
const K_PENDING: &str = "discord_pending";
const K_ERROR: &str = "discord_error";
const K_RECAP_ERROR: &str = "discord_recap_error";
const K_LAST: &str = "discord_last";

#[derive(Serialize, Deserialize)]
struct Pending {
    state: String,
    redirect: String,
    at: i64,
    /// The sign in is for the videos channel.
    #[serde(default)]
    videos: bool,
    #[serde(default)]
    recap: bool,
    #[serde(default)]
    bot: bool,
}

/// Independent destinations, including their delivery failures.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Slot {
    Live,
    Videos,
    Recap,
}

impl Slot {
    fn key(self) -> &'static str {
        match self {
            Slot::Live => K_HOOK,
            Slot::Videos => K_VIDEO_HOOK,
            Slot::Recap => "discord_recap_hook",
        }
    }

    fn error_key(self) -> &'static str {
        match self {
            Slot::Live => K_ERROR,
            Slot::Videos => K_VIDEO_ERROR,
            Slot::Recap => K_RECAP_ERROR,
        }
    }
}

/// A connected channel, as the dashboard sees it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HookView {
    bot: bool,
    name: Option<String>,
    channel_url: Option<String>,
}

impl HookView {
    fn of(h: &Webhook) -> Self {
        HookView {
            bot: h.id.starts_with("bot:"),
            name: Some(h.name.clone()).filter(|n| !n.is_empty()),
            channel_url: (!h.guild_id.is_empty() && !h.channel_id.is_empty()).then(|| {
                format!(
                    "https://discord.com/channels/{}/{}",
                    h.guild_id, h.channel_id
                )
            }),
        }
    }
}

/// What the dashboard sees. Never the webhook's token.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscordView {
    /// Moomu's Discord application is set up, so the button works.
    ready: bool,
    connected: bool,
    bot: bool,
    bot_ready: bool,
    bot_server: bool,
    recap_hook: Option<HookView>,
    recap_error: Option<String>,
    /// The webhook's name, as Discord shows it on posts.
    name: Option<String>,
    /// Opens the channel in Discord.
    channel_url: Option<String>,
    settings: DiscordSettings,
    /// Why the last post did not go, when it did not.
    error: Option<String>,
    /// What Moomu last posted: `live`, `recap` or `test`, and when.
    last: Option<Value>,
    /// Live right now, as Moomu follows it.
    live: Vec<Platform>,
    available: Vec<Platform>,
    sources: Vec<Value>,
    message_max: usize,
    /// The server's roles, to pick one to ping. Empty when Moomu's bot is not
    /// in the server, or the bot is not set up.
    roles: Vec<Role>,
    /// Adds Moomu's bot to the server, so its roles can be listed. Set when
    /// the bot is set up but not in the server yet.
    add_bot_url: Option<String>,
    /// The channel for new videos, when it is its own.
    video_hook: Option<HookView>,
    /// The roles of the server new videos go to.
    video_roles: Vec<Role>,
    /// The linked YouTube channel's name; new videos need one.
    youtube: Option<String>,
    /// Why the last video post did not go, when it did not.
    video_error: Option<String>,
    video_check_error: Option<String>,
    latest_video: Option<Video>,
    video_checked_at: Option<i64>,
}

#[derive(Serialize, Clone)]
struct Role {
    id: String,
    name: String,
    /// Discord's role color, 0 for none.
    color: u32,
}

fn now() -> i64 {
    Date::now().as_millis() as i64
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut u = Url::parse("https://x/").expect("a valid address");
    u.query_pairs_mut().extend_pairs(pairs);
    u.query().unwrap_or("").to_string()
}

async fn send(mut req: Request) -> Option<(u16, Value)> {
    req.headers_mut()
        .ok()?
        .set(
            "User-Agent",
            concat!(
                "DiscordBot (https://moomu.live, ",
                env!("CARGO_PKG_VERSION"),
                ")"
            ),
        )
        .ok()?;
    let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(TIMEOUT_MS));
    let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
    let status = res.status_code();
    let v = res.json().await.unwrap_or(Value::Null);
    Some((status, v))
}

// A timeout may mean Discord accepted the message. Only an explicit rejection
// with a short retry_after (seconds) is safe to retry in the current alarm.
fn video_retry_delay(reply: Option<&(u16, Value)>) -> Option<std::time::Duration> {
    let (429, body) = reply? else { return None };
    let seconds = body["retry_after"].as_f64()?;
    if !(seconds > 0.0 && seconds <= 2.0) {
        return None;
    }
    Some(std::time::Duration::from_millis(
        (seconds * 1000.0).ceil() as u64
    ))
}

fn json_request(method: Method, url: &str, body: Option<&Value>) -> Result<Request> {
    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    let mut init = RequestInit::new();
    init.with_method(method).with_headers(headers);
    if let Some(b) = body {
        init.with_body(Some(serde_json::to_string(b)?.into()));
    }
    Request::new_with_init(url, &init)
}

impl ChannelDo {
    fn discord_api(&self) -> String {
        self.var("DISCORD_API_URL").unwrap_or_else(|| API.into())
    }

    fn discord_client_id(&self) -> Option<String> {
        self.var("DISCORD_CLIENT_ID")
    }

    fn discord_bot_token(&self) -> Option<String> {
        self.env
            .secret("DISCORD_BOT_TOKEN")
            .ok()
            .map(|s| s.to_string().trim().to_owned())
            .filter(|s| !s.is_empty())
    }

    async fn bot_get(&self, path: &str) -> Result<std::result::Result<Value, String>> {
        let Some(token) = self.discord_bot_token() else {
            return Ok(Err("The Discord bot is unavailable.".into()));
        };
        let mut req = json_request(Method::Get, &format!("{}{path}", self.discord_api()), None)?;
        req.headers_mut()?
            .set("Authorization", &format!("Bot {token}"))?;
        Ok(match send(req).await {
            Some((200, body)) => Ok(body),
            Some((status, body)) => Err(dc::refusal(status, &body, true)),
            None => Err("No response from Discord. Try again later.".into()),
        })
    }

    /// Resolve the bot itself and ask Discord for effective permissions.
    /// Only use the selected, sealed destination. No client-supplied IDs,
    /// message requests or changes to last delivery/error state.
    async fn check_bot_access(&self, slot: Slot) -> Result<Response> {
        let Some(hook) = self.hook_in(slot)?.filter(|h| {
            h.id.starts_with("bot:")
                && !h.channel_id.is_empty()
                && h.channel_id.bytes().all(|b| b.is_ascii_digit())
        }) else {
            return Response::error("Choose a bot channel first.", 400);
        };
        let me = match self.bot_get("/users/@me").await? {
            Ok(me) => me,
            Err(reason) => return Response::error(reason, 502),
        };
        let Some(id) = me["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
        else {
            return Response::error("Discord did not identify the bot.", 502);
        };
        let path = format!("/channels/{}/permissions/member/{id}", hook.channel_id);
        let permissions = self.bot_get(&path).await?;
        if self.hook_in(slot)?.as_ref() != Some(&hook) {
            return Response::error("The destination changed. Check again.", 409);
        }
        match permissions {
            Ok(v) => match dc::missing_permissions(&v) {
                Some(missing) => Response::from_json(&json!({ "missing": missing })),
                None => Response::error("Discord did not return channel permissions.", 502),
            },
            Err(reason) => Response::error(reason, 502),
        }
    }

    /// The server's roles, highest first, or None when the bot cannot see
    /// the server.
    async fn discord_roles(&self, guild: &str) -> Result<Option<Vec<Role>>> {
        if guild.is_empty() || !guild.bytes().all(|b| b.is_ascii_digit()) {
            return Ok(None);
        }
        let Ok(Value::Array(list)) = self.bot_get(&format!("/guilds/{guild}/roles")).await? else {
            return Ok(None);
        };
        let mut roles: Vec<(i64, Role)> = list
            .iter()
            .filter(|r| {
                // @everyone has the server's id; bots' own roles are not for people.
                r["id"].as_str() != Some(guild) && !r["managed"].as_bool().unwrap_or(false)
            })
            .filter_map(|r| {
                Some((
                    r["position"].as_i64().unwrap_or(0),
                    Role {
                        id: r["id"].as_str()?.into(),
                        name: r["name"].as_str()?.chars().take(100).collect(),
                        color: r["color"].as_u64().unwrap_or(0) as u32,
                    },
                ))
            })
            .collect();
        roles.sort_by_key(|r| std::cmp::Reverse(r.0));
        Ok(Some(roles.into_iter().map(|(_, r)| r).collect()))
    }

    fn discord_ready(&self) -> bool {
        self.discord_client_id().is_some()
            && self
                .env
                .secret("DISCORD_CLIENT_SECRET")
                .is_ok_and(|s| !s.to_string().is_empty())
    }

    fn discord_hook(&self) -> Result<Option<Webhook>> {
        self.hook_in(Slot::Live)
    }

    fn hook_in(&self, slot: Slot) -> Result<Option<Webhook>> {
        let Some(v) = self.config(slot.key())?.filter(|v| !v.is_empty()) else {
            return Ok(None);
        };
        Ok(crate::util::SealKeys::from_env(&self.env)?
            .open(&v)
            .and_then(|s| serde_json::from_str(&s).ok()))
    }

    fn save_hook(&self, slot: Slot, h: &Webhook) -> Result<()> {
        if slot == Slot::Videos {
            self.set_config(K_VIDEOS, "")?;
            self.set_config(K_VIDEO_CHECK_ERROR, "")?;
        }
        let sealed =
            crate::util::SealKeys::from_env(&self.env)?.seal(&serde_json::to_string(h)?)?;
        if slot == Slot::Live && self.discord_hook()?.is_some_and(|old| old.id != h.id) {
            self.set_config(K_SESSION, "")?;
        }
        self.set_config(slot.key(), &sealed)?;
        self.set_config(slot.error_key(), "")
    }

    // Trust only the server returned by Discord's code exchange. A dashboard
    // client must never be able to select a channel in another bot installation.
    async fn bot_channels(&self, guild: &str) -> Result<std::result::Result<Vec<Value>, String>> {
        if guild.is_empty() || !guild.bytes().all(|b| b.is_ascii_digit()) {
            return Ok(Err("Reconnect the Discord server.".into()));
        }
        let rows = match self.bot_get(&format!("/guilds/{guild}/channels")).await? {
            Ok(Value::Array(rows)) => rows,
            Ok(_) => return Ok(Err("Discord did not return a channel list.".into())),
            Err(reason) => return Ok(Err(reason)),
        };
        let mut channels = Vec::new();
        for c in &rows {
            if !matches!(c["type"].as_u64(), Some(0 | 5)) || c["guild_id"] != guild {
                continue;
            }
            let Some(id) = c["id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
            else {
                continue;
            };
            let category = rows
                .iter()
                .find(|r| r["id"] == c["parent_id"])
                .and_then(|r| r["name"].as_str())
                .unwrap_or("");
            channels.push(json!({"id":id,"name":c["name"],"category":category}));
        }
        Ok(Ok(channels))
    }

    fn conflicts(&self, slot: Slot, channel: &str) -> Result<bool> {
        let others: &[Slot] = if slot == Slot::Live {
            &[Slot::Videos, Slot::Recap]
        } else {
            &[Slot::Live]
        };
        for other in others {
            if self
                .hook_in(*other)?
                .is_some_and(|h| h.channel_id == channel)
            {
                return Ok(true);
            }
        }
        Ok(channel.is_empty())
    }
    pub(crate) fn discord_settings(&self) -> Result<DiscordSettings> {
        let mut settings: DiscordSettings = self
            .config(K_SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default();
        settings.video_own_channel = true;
        Ok(settings)
    }

    fn discord_session(&self) -> Result<Session> {
        Ok(self
            .config(K_SESSION)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    fn save_session(&self, s: &Session) -> Result<()> {
        self.set_config(K_SESSION, &serde_json::to_string(s)?)
    }

    fn post_error(&self, slot: Slot) -> Result<Option<String>> {
        // Older versions stored the same advice for every bot failure,
        // including unrelated video tests and recaps. The cause is unknown.
        const LEGACY: &str =
            "Check that the bot can view this channel, send messages and embed links.";
        Ok(self
            .config(slot.error_key())?
            .filter(|e| !e.is_empty())
            .map(|e| {
                if e == LEGACY {
                    "An earlier Discord request failed. Its cause wasn't recorded.".into()
                } else {
                    e
                }
            }))
    }

    pub(crate) async fn discord_view(&self) -> Result<DiscordView> {
        let hook = self.discord_hook()?;
        let guild = hook
            .as_ref()
            .map(|h| h.guild_id.clone())
            .unwrap_or_default();
        let roles = if hook.is_some() {
            self.discord_roles(&guild).await?
        } else {
            None
        };
        let add_bot_url = match (&roles, self.discord_client_id()) {
            (None, Some(id)) if hook.is_some() && self.discord_bot_token().is_some() => {
                let mut pairs = vec![
                    ("client_id", id.as_str()),
                    ("scope", "bot"),
                    ("permissions", "0"),
                ];
                if !guild.is_empty() {
                    pairs.push(("guild_id", &guild));
                    pairs.push(("disable_guild_select", "true"));
                }
                Some(format!("{AUTHORIZE}?{}", form(&pairs)))
            }
            _ => None,
        };
        let settings = self.discord_settings()?;
        let video_hook = self.hook_in(Slot::Videos)?;
        let roles = roles.unwrap_or_default();
        let video_roles = match (&video_hook, settings.video_own_channel) {
            (Some(v), true) if v.guild_id != guild => {
                self.discord_roles(&v.guild_id).await?.unwrap_or_default()
            }
            (None, true) => Vec::new(),
            _ => roles.clone(),
        };
        let available = self.discord_available()?;
        let active = self.live_session()?;
        let live: Vec<_> = active
            .into_iter()
            .flat_map(|s| s.live)
            .map(|(p, _)| p)
            .filter(|p| available.contains(p))
            .collect();
        let mut sources = Vec::new();
        let session = self.selected_session(&settings)?;
        for &p in &available {
            let (spot, fallback) = self.discord_live_of(p, &Value::Null)?;
            let info = session
                .sources
                .iter()
                .find(|(q, _)| *q == p && live.contains(q))
                .map_or(&fallback, |(_, v)| v);
            sources.push(json!({"platform":p, "name":info.name, "avatar":info.avatar,
                "title":info.title,"category":info.category,"url":spot.url}));
        }
        let watch = self.video_watch()?;
        let watching = settings.videos
            && self.video_route()?.is_some()
            && self
                .linked(Platform::Youtube)?
                .is_some_and(|a| a.id == watch.channel);
        Ok(DiscordView {
            latest_video: if watching { watch.latest } else { None },
            video_checked_at: (watching && watch.checked_at > 0).then_some(watch.checked_at),
            video_hook: video_hook.as_ref().map(HookView::of),
            video_roles,
            youtube: self
                .linked(Platform::Youtube)?
                .filter(|a| !a.needs_relink)
                .map(|a| if a.name.is_empty() { a.id } else { a.name }),
            video_error: self.post_error(Slot::Videos)?,
            video_check_error: self.config(K_VIDEO_CHECK_ERROR)?.filter(|e| !e.is_empty()),
            roles,
            add_bot_url,
            ready: self.discord_ready(),
            connected: hook.is_some(),
            bot: hook.as_ref().is_some_and(|h| h.id.starts_with("bot:")),
            bot_ready: self.discord_bot_token().is_some(),
            bot_server: self.discord_bot_token().is_some()
                && self
                    .config("discord_bot_guild")?
                    .is_some_and(|g| !g.is_empty()),
            recap_hook: self.hook_in(Slot::Recap)?.as_ref().map(HookView::of),
            recap_error: self.post_error(Slot::Recap)?,
            name: hook
                .as_ref()
                .map(|h| h.name.clone())
                .filter(|n| !n.is_empty()),
            channel_url: hook
                .as_ref()
                .filter(|h| !h.guild_id.is_empty() && !h.channel_id.is_empty())
                .map(|h| {
                    format!(
                        "https://discord.com/channels/{}/{}",
                        h.guild_id, h.channel_id
                    )
                }),
            settings,
            error: self.post_error(Slot::Live)?,
            last: self
                .config(K_LAST)?
                .and_then(|v| serde_json::from_str(&v).ok()),
            live,
            available,
            sources,
            message_max: dc::MESSAGE_MAX,
        })
    }

    /// Post or edit. Attribute failures to the actual destination, including
    /// tests. A success on another channel must not hide a failed delivery.
    async fn send_in(
        &self,
        slot: Slot,
        body: &Value,
        edit: Option<&str>,
        test: bool,
    ) -> Result<std::result::Result<String, String>> {
        let Some(hook) = self.hook_in(slot)? else {
            return Ok(Err(match slot {
                Slot::Live => "Discord is not connected.".into(),
                Slot::Recap => "Choose a recap channel.".into(),
                Slot::Videos => "Pick a Discord channel for new videos.".into(),
            }));
        };
        if slot != Slot::Live && self.conflicts(slot, &hook.channel_id)? {
            return Ok(Err(
                "Choose a channel separate from go-live announcements.".into()
            ));
        }
        let result = match self.delivery_request(&hook, body, edit)? {
            Some(req) => {
                let reply = if slot == Slot::Videos && !test && edit.is_none() {
                    self.send_video_request(req, &hook, body).await?
                } else {
                    send(req).await
                };
                let status = reply.as_ref().map(|(status, _)| *status);
                let code = reply.as_ref().and_then(|(_, v)| v["code"].as_u64());
                let receipt = dc::post_result(reply, hook.id.starts_with("bot:"));
                if receipt.is_err() {
                    let action = if test {
                        "test"
                    } else if edit.is_some() {
                        "edit"
                    } else {
                        "post"
                    };
                    console_warn!("Discord delivery issue slot={slot:?} action={action} status={status:?} code={code:?}");
                }
                receipt
            }
            None => Err("The Discord bot is unavailable.".into()),
        };
        if self.hook_in(slot)?.as_ref() == Some(&hook) {
            match &result {
                Ok(_) => {
                    let kind = match slot {
                        _ if test => "test",
                        Slot::Live => "live",
                        Slot::Recap => "recap",
                        Slot::Videos => "video",
                    };
                    self.set_config(slot.error_key(), "")?;
                    self.set_config(K_LAST, &json!({ "kind": kind, "at": now() }).to_string())?;
                }
                Err(e) => self.set_config(slot.error_key(), e)?,
            }
        }
        Ok(result)
    }

    async fn send_video_request(
        &self,
        req: Request,
        hook: &Webhook,
        body: &Value,
    ) -> Result<Option<(u16, Value)>> {
        let route = self.video_route()?;
        let settings = self.discord_settings()?;
        let next_at = self.video_watch()?.next_at;
        let reply = send(req).await;
        let Some(delay) = video_retry_delay(reply.as_ref()) else {
            return Ok(reply);
        };
        Delay::from(delay).await;
        // The owner may have changed accounts, channels or mentions while we waited.
        if route.is_none()
            || self.video_route()? != route
            || self.hook_in(Slot::Videos)?.as_ref() != Some(hook)
            || self.discord_settings()? != settings
            || self.video_watch()?.next_at != next_at
        {
            return Ok(reply);
        }
        match self.delivery_request(hook, body, None)? {
            Some(req) => Ok(send(req).await),
            None => Ok(reply),
        }
    }

    fn delivery_request(
        &self,
        hook: &Webhook,
        body: &Value,
        edit: Option<&str>,
    ) -> Result<Option<Request>> {
        if hook.id.starts_with("bot:") {
            let Some(token) = self.discord_bot_token() else {
                return Ok(None);
            };
            let base = format!(
                "{}/channels/{}/messages",
                self.discord_api(),
                hook.channel_id
            );
            let mut payload = body.clone();
            if let Some(obj) = payload.as_object_mut() {
                obj.remove("username");
                obj.remove("avatar_url");
            }
            let mut req = match edit {
                Some(id) => json_request(Method::Patch, &format!("{base}/{id}"), Some(&payload))?,
                None => json_request(Method::Post, &base, Some(&payload))?,
            };
            req.headers_mut()?
                .set("Authorization", &format!("Bot {token}"))?;
            return Ok(Some(req));
        }
        let base = hook.url(&self.discord_api());
        let req = match edit {
            Some(id) => json_request(Method::Patch, &format!("{base}/messages/{id}"), Some(body))?,
            None => json_request(Method::Post, &format!("{base}?wait=true"), Some(body))?,
        };
        Ok(Some(req))
    }

    /// Only a linked, enabled account can contribute to an announcement.
    fn discord_available(&self) -> Result<Vec<Platform>> {
        let mut out = Vec::new();
        for p in dc::PLATFORMS {
            if self.platform_on(p)? && self.linked(p)?.is_some_and(|a| !a.needs_relink) {
                out.push(p);
            }
        }
        Ok(out)
    }

    fn discord_live_of(&self, p: Platform, raw: &Value) -> Result<(Spot, Live)> {
        let account = self
            .linked(p)?
            .ok_or_else(|| Error::RustError("Platform not linked".into()))?;
        let mut url = account.url;
        let mut name = account.name;
        let mut title = raw["title"].as_str().unwrap_or_default().trim().to_string();
        if p == Platform::Twitch {
            if url.is_empty() {
                url = profile_url(p, &account.id, &self.channel_login()?.unwrap_or_default());
            }
            if let Some(n) = raw["broadcaster_user_name"]
                .as_str()
                .filter(|n| !n.is_empty())
            {
                name = n.to_string();
            }
        }
        if p == Platform::Youtube {
            let state = self.youtube_state()?;
            let id = raw["broadcastId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .unwrap_or(&state.broadcast_id);
            if !id.is_empty() {
                url = format!("https://www.youtube.com/watch?v={id}");
                if title.is_empty() && id == state.broadcast_id {
                    title = state.title;
                }
            }
        }
        let info = self.current_info(p)?.unwrap_or_default();
        if title.is_empty() {
            title = info.title;
        }
        if name.is_empty() {
            name = account.login;
        }
        if name.is_empty() {
            name = p.label().to_string();
        }
        Ok((
            Spot { platform: p, url },
            Live {
                name,
                avatar: account.avatar,
                title,
                category: info.category,
                ..Default::default()
            },
        ))
    }

    /// Drop excluded platforms before timing the session or rendering a post.
    /// This also migrates sessions saved before we tracked per-source details.
    fn selected_session(&self, settings: &DiscordSettings) -> Result<Session> {
        let mut session = self.discord_session()?;
        if session.live.spots.is_empty() {
            return Ok(Session::default());
        }
        let available = self.discord_available()?;
        let keep = |p: &Platform| settings.platforms.contains(p) && available.contains(p);
        session.on.retain(keep);
        session.live.spots.retain(|s| keep(&s.platform));
        session.sources.retain(|(p, _)| keep(p));
        session.broadcasts.retain(|(p, _)| keep(p));
        if session.live.spots.is_empty() || (session.on.is_empty() && session.ended_at.is_none()) {
            return Ok(Session::default());
        }
        for spot in &session.live.spots {
            if !session.sources.iter().any(|(p, _)| *p == spot.platform) {
                let (_, source) = self.discord_live_of(spot.platform, &Value::Null)?;
                session.sources.push((spot.platform, source));
            }
        }
        Ok(session)
    }

    pub(crate) async fn discord_reconcile(&self) -> Result<()> {
        let settings = self.discord_settings()?;
        let session = self.selected_session(&settings)?;
        if session != self.discord_session()? {
            self.save_session(&session)?;
            if session.message_id.is_some() {
                self.publish_live().await?;
            }
        }
        Ok(())
    }

    /// Metadata updates may have been merged into a single activity item.
    /// Keep the source snapshot even when it isn't currently the lead link.
    pub(crate) async fn discord_refresh(&self, p: Platform, raw: &Value) -> Result<()> {
        let settings = self.discord_settings()?;
        let mut session = self.selected_session(&settings)?;
        if !session.on.contains(&p) {
            return Ok(());
        }
        let before = session.card(&settings.platforms, true);
        let (_, mut info) = self.discord_live_of(p, raw)?;
        if let Some((_, prior)) = session.sources.iter_mut().find(|(q, _)| *q == p) {
            if p == Platform::Youtube && raw["title"].as_str().is_none() {
                info.title.clone_from(&prior.title);
            }
            *prior = info;
        }
        self.save_session(&session)?;
        if session.message_id.is_some() && before != session.card(&settings.platforms, true) {
            self.publish_live().await?;
        }
        Ok(())
    }

    pub(crate) async fn discord_stream(&self, e: &Event, at: i64) -> Result<()> {
        if e.id.starts_with("moomu:test:") {
            return Ok(());
        }
        let Some((p, online)) = moomu_core::live::lifecycle(&e.raw_type) else {
            if moomu_core::stream_info::is_update(&e.raw_type) {
                self.discord_refresh(e.platform, &e.raw).await?;
            }
            return Ok(());
        };
        let settings = self.discord_settings()?;
        if e.platform != p
            || !settings.platforms.contains(&p)
            || !self.discord_available()?.contains(&p)
        {
            return Ok(());
        }
        // Ingest may have awaited another service before getting here.
        if online != self.live_session()?.is_some_and(|s| s.has(p)) {
            return Ok(());
        }
        let mut session = self.selected_session(&settings)?;
        let before = session.card(&settings.platforms, true);
        if online {
            let (spot, info) = self.discord_live_of(p, &e.raw)?;
            session.broadcast(spot, at, info, &e.raw);
        } else if session.on.contains(&p) {
            session.offline(p, at);
        } else {
            return Ok(());
        }
        self.save_session(&session)?;
        if session.on.is_empty() {
            self.schedule().await?;
        } else if (online || session.message_id.is_some())
            && (before != session.card(&settings.platforms, true) || session.message_id.is_none())
        {
            if online && settings.live && self.discord_hook()?.is_some() {
                if let Err(e) = self.refresh_start_info(p, &session).await {
                    console_warn!("Discord could not refresh stream metadata: {e}");
                }
            }
            self.publish_live().await?;
        }
        Ok(())
    }

    /// An online webhook often lacks a title or game. Look up only the
    /// account that produced it and never overwrite a newer metadata event.
    async fn refresh_start_info(&self, p: Platform, expected: &Session) -> Result<()> {
        let Some(account) = self.linked(p)? else {
            return Ok(());
        };
        let (title, category) = match p {
            Platform::Twitch => {
                let app = crate::twitch_api::App::new(&self.env).await?;
                let (status, v) = app
                    .helix(
                        Method::Get,
                        &format!("/channels?broadcaster_id={}", account.id),
                        None,
                    )
                    .await?;
                let c = &v["data"][0];
                if status != 200 || c["broadcaster_id"] != account.id {
                    return Ok(());
                }
                (c["title"].clone(), c["game_name"].clone())
            }
            Platform::Kick => {
                let url = format!(
                    "{}/channels?broadcaster_user_id={}",
                    self.kick_api(),
                    moomu_core::auth::encode(&account.id)
                );
                let Some((200, v)) = self.platform_api(p, Method::Get, &url, None).await? else {
                    return Ok(());
                };
                let c = &v["data"][0];
                let id = &c["broadcaster_user_id"];
                if id.as_str() != Some(&account.id)
                    && id.as_u64().map(|n| n.to_string()).as_ref() != Some(&account.id)
                {
                    return Ok(());
                }
                (c["stream_title"].clone(), c["category"]["name"].clone())
            }
            _ => return Ok(()),
        };
        let mut latest = self.discord_session()?;
        if latest.live.started_at != expected.live.started_at || !latest.on.contains(&p) {
            return Ok(());
        }
        if let Some((_, current)) = latest.sources.iter_mut().find(|(q, _)| *q == p) {
            if !expected
                .sources
                .iter()
                .any(|(q, old)| *q == p && old == current)
            {
                return Ok(());
            }
            if let Some(t) = title.as_str().filter(|t| !t.trim().is_empty()) {
                current.title = t.to_owned();
            }
            if let Some(c) = category.as_str() {
                current.category = c.to_owned();
            }
            self.save_session(&latest)?;
        }
        Ok(())
    }

    /// One webhook request at a time. Other events can update the session
    /// while Discord is answering. Re-read it and patch the same message.
    async fn publish_live(&self) -> Result<()> {
        if self.discord_sending.replace(true) {
            return Ok(());
        }
        let result = self.publish_pending().await;
        self.discord_sending.set(false);
        result
    }

    async fn publish_pending(&self) -> Result<()> {
        loop {
            let settings = self.discord_settings()?;
            let Some(hook) = self.discord_hook()?.filter(|_| settings.live) else {
                return Ok(());
            };
            let session = self.selected_session(&settings)?;
            let Some(shown) = session.card(&settings.platforms, true) else {
                return Ok(());
            };
            let body = if session.message_id.is_some() {
                dc::live_edit(&settings, &shown)
            } else {
                dc::live_post(&settings, &shown)
            };
            let r = self
                .send_in(Slot::Live, &body, session.message_id.as_deref(), false)
                .await?;
            if !self.discord_hook()?.is_some_and(|h| h.id == hook.id) {
                return Ok(());
            }
            let mut latest = self.discord_session()?;
            let Ok(id) = r else { return Ok(()) };
            if latest.live.started_at == session.live.started_at {
                if session.message_id.is_none() {
                    if id.is_empty() {
                        return Ok(());
                    }
                    latest.message_id = Some(id);
                    self.save_session(&latest)?;
                }
                if latest.card(&settings.platforms, true).as_ref() == Some(&shown) {
                    return Ok(());
                }
            }
        }
    }

    /// When the stream's end has to be posted.
    pub(crate) fn next_discord_at(&self) -> Result<Option<i64>> {
        let s = self.discord_session()?;
        let stream = if s.on.is_empty() { s.due_at() } else { None };
        Ok(stream.into_iter().chain(self.next_videos_at()?).min())
    }

    fn video_watch(&self) -> Result<VideoWatch> {
        Ok(self
            .config(K_VIDEOS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    /// When to look for new videos: only while posting them is on, a YouTube
    /// channel is linked and there is somewhere to post.
    fn next_videos_at(&self) -> Result<Option<i64>> {
        if self.video_route()?.is_none() {
            return Ok(None);
        }
        Ok(Some(self.video_watch()?.next_at))
    }

    /// The linked channel's newest videos, from YouTube's public feed.
    async fn youtube_feed(&self, channel: &str) -> Option<Vec<Video>> {
        let base = self.var("YOUTUBE_FEED_URL").unwrap_or_else(|| FEED.into());
        let url = format!("{base}{channel}");
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(TIMEOUT_MS));
        let req = Request::new(&url, Method::Get).ok()?;
        let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
        if res.status_code() != 200 {
            return None;
        }
        let xml = res.text().await.ok()?;
        if !xml.contains("<feed") || !xml.contains("</feed>") {
            return None;
        }
        let videos = dc::parse_feed(&xml);
        if videos.is_empty() && xml.contains("<entry") {
            return None;
        }
        Some(videos)
    }

    /// Return only confirmed public uploads. Keep unresolved IDs eligible for
    /// the next poll if YouTube is still processing or omits an item.
    async fn verified_videos(
        &self,
        channel: &str,
        candidates: &[Video],
    ) -> Result<(Vec<Video>, Vec<String>)> {
        if candidates.is_empty() {
            return Ok((vec![], vec![]));
        }
        let ids: Vec<_> = candidates.iter().map(|v| v.id.clone()).collect();
        let Some((200, v)) = self.youtube_uploads(&ids).await? else {
            return Ok((vec![], ids));
        };
        let Some(items) = v["items"].as_array() else {
            return Ok((vec![], ids));
        };
        let broadcast = self.youtube_state()?.broadcast_id;
        let mut confirmed = Vec::new();
        let mut pending = Vec::new();
        for video in candidates {
            if video.id == broadcast {
                continue;
            }
            match dc::classify_video(video, items, channel) {
                dc::Upload::Verified(upload) => confirmed.push(upload),
                dc::Upload::Pending => pending.push(video.id.clone()),
                dc::Upload::Skip => {}
            }
        }
        Ok((confirmed, pending))
    }

    // Recheck routing after network calls. Never deliver an earlier channel's
    // uploads or test to a newly connected account or webhook.
    fn video_route(&self) -> Result<Option<(String, Slot, String)>> {
        let s = self.discord_settings()?;
        if !s.videos {
            return Ok(None);
        }
        let Some(a) = self.linked(Platform::Youtube)?.filter(|a| !a.needs_relink) else {
            return Ok(None);
        };
        let slot = Slot::Videos;
        if let Some(h) = self.hook_in(slot)? {
            if self.conflicts(slot, &h.channel_id)? {
                return Ok(None);
            }
        }
        Ok(self.hook_in(slot)?.map(|h| (a.id, slot, h.id)))
    }

    async fn run_videos(&self, now: i64) -> Result<()> {
        let mut watch = self.video_watch()?;
        if watch.next_at > now {
            return Ok(());
        }
        let Some(route) = self.video_route()? else {
            return Ok(());
        };
        let (channel, slot, _) = &route;
        if watch.channel != *channel {
            watch = VideoWatch {
                channel: channel.clone(),
                ..Default::default()
            };
        }
        watch.next_at = now + dc::VIDEO_CHECK_MS;
        self.set_config(K_VIDEOS, &serde_json::to_string(&watch)?)?;
        let Some(feed) = self.youtube_feed(channel).await else {
            if self.video_route()?.as_ref() != Some(&route)
                || self.video_watch()?.next_at != watch.next_at
            {
                return Ok(());
            }
            self.set_config(
                K_VIDEO_CHECK_ERROR,
                "Couldn’t read the YouTube feed. Moomu will check again in 15 minutes.",
            )?;
            return Ok(());
        };
        let candidates = watch.take_new(&feed, now);
        // Preview the baseline without posting it. Refresh the cached card
        // only when new candidates arrive or the last upload leaves the feed.
        let refresh = watch.checked_at == 0
            || watch.retry_preview
            || !candidates.is_empty()
            || watch
                .latest
                .as_ref()
                .is_some_and(|old| !feed.iter().any(|v| v.id == old.id && v.title == old.title));
        let (verified, pending) = if refresh {
            self.verified_videos(channel, &feed).await?
        } else {
            (vec![], vec![])
        };
        if self.video_route()?.as_ref() != Some(&route)
            || self.video_watch()?.next_at != watch.next_at
        {
            return Ok(());
        }
        if refresh {
            watch.latest = verified
                .iter()
                .filter(|v| v.published <= now)
                .max_by_key(|v| v.published)
                .cloned();
        }
        watch.checked_at = now;
        watch.retry_preview = !feed.is_empty() && pending.len() == feed.len();
        let new = watch.confirm(&candidates, &verified, &pending);
        self.set_config(
            K_VIDEO_CHECK_ERROR,
            if !watch.retry_preview
                && !pending
                    .iter()
                    .any(|id| candidates.iter().any(|v| v.id == *id))
            {
                ""
            } else {
                "YouTube hasn’t confirmed all new uploads. Unverified videos will be checked again."
            },
        )?;
        // Record before sending so a timeout cannot cause repeated pings.
        self.set_config(K_VIDEOS, &serde_json::to_string(&watch)?)?;
        if new.is_empty() {
            return Ok(());
        }
        let (_, who) = self.discord_live_of(Platform::Youtube, &Value::Null)?;
        let mut failed = None;
        for v in new.iter().rev().take(3).rev() {
            if self.video_route()?.as_ref() != Some(&route)
                || self.video_watch()?.next_at != watch.next_at
            {
                break;
            }
            let body = dc::video_post(&self.discord_settings()?, &who.name, &who.avatar, v);
            if let Err(reason) = self.send_in(*slot, &body, None, false).await? {
                failed = Some(reason);
            }
        }
        // A later success in this batch must not clear an earlier failure.
        if let Some(reason) = failed {
            if self.video_route()?.as_ref() == Some(&route)
                && self.video_watch()?.next_at == watch.next_at
            {
                self.set_config(slot.error_key(), &reason)?;
            }
        }
        Ok(())
    }

    /// A test video post, with the channel's newest video when there is one.
    async fn video_test(&self) -> Result<std::result::Result<(), String>> {
        let Some(route) = self.video_route()? else {
            return Ok(Err(
                "Enable video posts and connect YouTube and the destination channel first.".into(),
            ));
        };
        let Some(feed) = self.youtube_feed(&route.0).await else {
            return Ok(Err(
                "YouTube’s feed is unavailable. No test was sent.".into()
            ));
        };
        let (uploads, _) = self.verified_videos(&route.0, &feed).await?;
        let Some(video) = uploads
            .into_iter()
            .filter(|v| v.published <= now())
            .max_by_key(|v| v.published)
        else {
            return Ok(Err(
                "No public upload could be verified. No test was sent.".into()
            ));
        };
        if self.video_route()?.as_ref() != Some(&route) {
            return Ok(Err("The destination changed. Try the test again.".into()));
        }
        let settings = self.discord_settings()?;
        let (_, who) = self.discord_live_of(Platform::Youtube, &Value::Null)?;
        let mut watch = self.video_watch()?;
        if watch.channel == route.0 {
            watch.latest = Some(video.clone());
            self.set_config(K_VIDEOS, &serde_json::to_string(&watch)?)?;
        }
        // A test pings nobody.
        let quiet = DiscordSettings {
            video_mention: dc::Mention::None,
            ..settings.clone()
        };
        let mut body = dc::video_post(&quiet, &who.name, &who.avatar, &video);
        body["embeds"][0]["footer"] = json!({ "text": "A test post from Moomu" });
        Ok(self
            .send_in(Slot::Videos, &body, None, true)
            .await?
            .map(|_| ()))
    }

    /// Post the end of a stream once its grace has passed. Called from the alarm.
    pub(crate) async fn run_discord(&self, now: i64) -> Result<()> {
        if let Err(e) = self.run_videos(now).await {
            console_error!("YouTube upload check failed: {e}");
            self.set_config(
                K_VIDEO_CHECK_ERROR,
                "Couldn’t verify new uploads on YouTube. Moomu will retry.",
            )?;
        }
        let settings = self.discord_settings()?;
        let session = self.discord_session()?;
        let Some(ended_at) = session.ended_at.filter(|_| session.on.is_empty()) else {
            return Ok(());
        };
        if ended_at + dc::GRACE_MS > now {
            return Ok(());
        }
        // Done with this stream whatever happens to the posts.
        let filtered = self.selected_session(&settings)?;
        self.save_session(&Session::default())?;
        let Some(live) = filtered.card(&settings.platforms, false) else {
            return Ok(());
        };
        if let Some(id) = session.message_id.as_ref().filter(|_| settings.ended) {
            let _ = self
                .send_in(
                    Slot::Live,
                    &dc::ended_post(&settings, &live, ended_at),
                    Some(id),
                    false,
                )
                .await?;
        }
        let long_enough = ended_at - live.started_at >= settings.recap_min_minutes as i64 * 60_000;
        if settings.recap && long_enough && self.hook_in(Slot::Recap)?.is_some() {
            let platforms: Vec<_> = live.spots.iter().map(|spot| spot.platform).collect();
            let numbers = self.discord_numbers(live.started_at, ended_at, &platforms)?;
            let _ = self
                .send_in(
                    Slot::Recap,
                    &dc::recap_post(&settings, &live, ended_at, &numbers),
                    None,
                    false,
                )
                .await?;
        }
        Ok(())
    }

    fn discord_numbers(
        &self,
        from: i64,
        to: i64,
        platforms: &[Platform],
    ) -> Result<dc::RecapNumbers> {
        let r = self.recap_for(from, Some(to), Some(platforms))?;
        let top = |l: Option<crate::streams::Leader>| {
            l.filter(|l| l.amount > 0.0).map(|l| dc::Top {
                name: l.name,
                amount: l.amount,
            })
        };
        Ok(dc::RecapNumbers {
            peak_viewers: r.peak_viewers,
            avg_viewers: r.avg_viewers,
            follows: r.follows,
            subs: r.subs,
            gifted: r.gifted,
            bits: r.bits,
            raids: r.raids,
            raiders: r.raiders,
            tips: (r.tips * 100.0).round() / 100.0,
            tip_currency: self.tip_settings().map(|s| s.currency).unwrap_or_default(),
            redemptions: r.redemptions,
            chat_lines: r.chat_lines,
            chatters: r.chatters,
            top_chatter: top(r.top_chatter),
            top_cheerer: top(r.top_cheerer),
            top_gifter: top(r.top_gifter),
        })
    }

    /// A test post, so the streamer sees what their server will see.
    async fn discord_test(&self) -> Result<std::result::Result<(), String>> {
        let settings = self.discord_settings()?;
        let available = self.discord_available()?;
        let active = self.live_session()?;
        let mut chosen: Vec<_> = active
            .into_iter()
            .flat_map(|s| s.live)
            .map(|(p, _)| p)
            .filter(|p| available.contains(p) && settings.platforms.contains(p))
            .collect();
        if chosen.is_empty() {
            chosen = settings
                .platforms
                .iter()
                .copied()
                .filter(|p| available.contains(p))
                .collect();
        }
        if chosen.is_empty() {
            return Ok(Err("Select a connected platform for the test.".into()));
        }
        let session = self.selected_session(&settings)?;
        let mut live = Live::default();
        for p in chosen {
            let (spot, info) = self.discord_live_of(p, &Value::Null)?;
            if live.spots.is_empty() {
                live = session
                    .sources
                    .iter()
                    .find(|(q, _)| *q == p && session.on.contains(q))
                    .map(|(_, v)| v.clone())
                    .unwrap_or(info);
            }
            live.spots.push(spot);
        }
        live.started_at = now();
        let mut body = dc::live_edit(&settings, &live);
        body["embeds"][0]["footer"] = json!({ "text": "A test post from Moomu" });
        Ok(self
            .send_in(Slot::Live, &body, None, true)
            .await?
            .map(|_| ()))
    }

    /// Start the one-button connect: the Discord page to send the streamer to.
    fn discord_connect(
        &self,
        origin: &str,
        slot: Slot,
    ) -> Result<std::result::Result<String, String>> {
        let Some(client_id) = self.discord_client_id().filter(|_| self.discord_ready()) else {
            return Ok(Err(
                "The Discord button is not ready yet. Paste a webhook link instead.".into(),
            ));
        };
        let Some(key) = self.key() else {
            return Ok(Err("Open the dashboard once more, then try again.".into()));
        };
        let p = Pending {
            state: format!("{key}.{}", random_hex(16)?),
            redirect: format!("{origin}/auth/discord/callback"),
            at: now(),
            videos: slot == Slot::Videos,
            recap: slot == Slot::Recap,
            bot: self.discord_bot_token().is_some(),
        };
        let scope = if p.bot {
            "bot identify"
        } else {
            "webhook.incoming"
        };
        let url = format!(
            "{AUTHORIZE}?{}",
            form(&[
                ("client_id", &client_id),
                ("permissions", if p.bot { "19456" } else { "0" }),
                ("response_type", "code"),
                ("redirect_uri", &p.redirect),
                ("scope", scope),
                ("state", &p.state),
                ("prompt", "consent"),
            ])
        );
        self.set_config(K_PENDING, &serde_json::to_string(&p)?)?;
        Ok(Ok(url))
    }

    /// Discord sent the streamer back. Returns where to send them next.
    pub(crate) async fn discord_callback(&self, code: &str, state: &str) -> Result<String> {
        const BACK: &str = "/app/discord?discord=";
        let pending: Option<Pending> = self
            .config(K_PENDING)?
            .and_then(|v| serde_json::from_str(&v).ok());
        let Some(p) = pending.filter(|p| {
            crate::constant_time_eq(p.state.as_bytes(), state.as_bytes())
                && now() - p.at < STATE_TTL_MS
        }) else {
            return Ok(format!("{BACK}expired"));
        };
        self.set_config(K_PENDING, "")?;
        let secret = self
            .env
            .secret("DISCORD_CLIENT_SECRET")
            .map(|s| s.to_string())
            .unwrap_or_default();
        let body = form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", &p.redirect),
            ("client_id", &self.discord_client_id().unwrap_or_default()),
            ("client_secret", &secret),
        ]);
        let headers = Headers::new();
        headers.set("Content-Type", "application/x-www-form-urlencoded")?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(headers)
            .with_body(Some(body.into()));
        let req = Request::new_with_init(&format!("{}/oauth2/token", self.discord_api()), &init)?;
        let Some((200, v)) = send(req).await else {
            return Ok(format!("{BACK}failed"));
        };
        let tab = if p.videos {
            "&tab=video"
        } else if p.recap {
            "&tab=recap"
        } else {
            ""
        };
        if p.bot {
            let Some(guild) = v["guild"]["id"]
                .as_str()
                .filter(|g| !g.is_empty() && g.bytes().all(|b| b.is_ascii_digit()))
            else {
                return Ok(format!("{BACK}failed"));
            };
            self.set_config("discord_bot_guild", guild)?;
            return Ok(format!("{BACK}connected{tab}"));
        }
        let w = &v["webhook"];
        let (Some(id), Some(token)) = (w["id"].as_str(), w["token"].as_str()) else {
            return Ok(format!("{BACK}failed"));
        };
        // Moomu only needs the webhook; the sign in's own token is not kept.
        let slot = if p.videos {
            Slot::Videos
        } else if p.recap {
            Slot::Recap
        } else {
            Slot::Live
        };
        if self.conflicts(slot, w["channel_id"].as_str().unwrap_or_default())? {
            return Ok(format!("{BACK}conflict{tab}"));
        }
        self.save_hook(
            slot,
            &Webhook {
                id: id.into(),
                token: token.into(),
                guild_id: w["guild_id"].as_str().unwrap_or_default().into(),
                channel_id: w["channel_id"].as_str().unwrap_or_default().into(),
                name: w["name"].as_str().unwrap_or_default().into(),
            },
        )?;
        self.schedule().await?;
        Ok(format!("{BACK}connected{tab}"))
    }

    /// Use a webhook link the streamer pasted, once Discord confirms it.
    async fn discord_paste(
        &self,
        slot: Slot,
        link: &str,
    ) -> Result<std::result::Result<(), String>> {
        let Some((id, token)) = dc::parse_webhook_url(link) else {
            return Ok(Err(
                "That is not a Discord webhook link. It starts with https://discord.com/api/webhooks/."
                    .into(),
            ));
        };
        let url = format!("{}/webhooks/{id}/{token}", self.discord_api());
        match send(json_request(Method::Get, &url, None)?).await {
            Some((200, w)) => {
                if self.conflicts(slot, w["channel_id"].as_str().unwrap_or_default())? {
                    return Ok(Err("Choose a separate channel for go-live alerts.".into()));
                }
                self.save_hook(
                    slot,
                    &Webhook {
                        id,
                        token,
                        guild_id: w["guild_id"].as_str().unwrap_or_default().into(),
                        channel_id: w["channel_id"].as_str().unwrap_or_default().into(),
                        name: w["name"].as_str().unwrap_or_default().into(),
                    },
                )?;
                Ok(Ok(()))
            }
            Some((401 | 404, _)) => Ok(Err(
                "Discord does not know that webhook. Copy the link again from Discord.".into(),
            )),
            Some((status, v)) => Ok(Err(dc::refusal(status, &v, false))),
            None => Ok(Err("Discord did not answer. Try again.".into())),
        }
    }

    fn discord_disconnect(&self, slot: Slot) -> Result<()> {
        let keys: &[&str] = match slot {
            Slot::Live => &[K_HOOK, K_PENDING, K_ERROR, K_LAST, K_SESSION],
            Slot::Videos => &[
                K_VIDEO_HOOK,
                K_VIDEO_ERROR,
                K_VIDEOS,
                K_VIDEO_CHECK_ERROR,
                K_PENDING,
            ],
            Slot::Recap => &["discord_recap_hook", K_PENDING, K_RECAP_ERROR],
        };
        for k in keys {
            self.set_config(k, "")?;
        }
        Ok(())
    }

    /// Turn "@Role name" in a custom ping into the role's mention, which is
    /// what Discord needs to ping it.
    async fn resolve_roles(&self, guild: &str, ping: &mut String) -> Result<()> {
        if !ping.contains('@') {
            return Ok(());
        }
        if let Some(mut roles) = self.discord_roles(guild).await? {
            roles.sort_by_key(|r| std::cmp::Reverse(r.name.len()));
            for role in roles {
                if role.name.is_empty() || role.name == "everyone" || role.name == "here" {
                    continue;
                }
                *ping = ping.replace(&format!("@{}", role.name), &format!("<@&{}>", role.id));
            }
        }
        Ok(())
    }

    /// `/discord/...` from the dashboard.
    pub(crate) async fn discord_route(&self, mut req: Request, rest: &[&str]) -> Result<Response> {
        let slot = match rest.first() {
            Some(&"videos") => Slot::Videos,
            Some(&"recap") => Slot::Recap,
            _ => Slot::Live,
        };
        let post = req.method() == Method::Post;
        match (post, rest) {
            (false, []) => {}
            (true, ["settings"]) => {
                let mut s = req.json::<DiscordSettings>().await?.clean();
                s.video_own_channel = true;
                let guild = self.discord_hook()?.map(|h| h.guild_id).unwrap_or_default();
                if s.mention == dc::Mention::Custom {
                    self.resolve_roles(&guild, &mut s.mention_custom).await?;
                }
                if s.video_mention == dc::Mention::Custom {
                    let vguild = self
                        .hook_in(Slot::Videos)?
                        .map(|h| h.guild_id)
                        .unwrap_or_default();
                    self.resolve_roles(&vguild, &mut s.video_mention_custom)
                        .await?;
                }
                // Turning videos on starts fresh, so nothing old is posted.
                if s.videos && !self.discord_settings()?.videos {
                    self.set_config(K_VIDEOS, "")?;
                    self.set_config(K_VIDEO_CHECK_ERROR, "")?;
                }
                self.set_config(K_SETTINGS, &serde_json::to_string(&s.clean())?)?;
                self.discord_reconcile().await?;
                self.schedule().await?;
            }
            (true, ["connect"] | ["videos" | "recap", "connect"]) => {
                let origin = crate::auth::origin(&req)?;
                return match self.discord_connect(&origin, slot)? {
                    Ok(url) => Response::from_json(&json!({ "url": url })),
                    Err(m) => Response::error(m, 400),
                };
            }
            (true, ["webhook"] | ["videos" | "recap", "webhook"]) => {
                #[derive(Deserialize)]
                struct Body {
                    url: String,
                }
                let b: Body = req.json().await?;
                if let Err(m) = self.discord_paste(slot, &b.url).await? {
                    return Response::error(m, 400);
                }
                self.schedule().await?;
            }
            (true, ["destination"] | ["videos" | "recap", "destination"]) => {
                #[derive(Deserialize)]
                struct Pick {
                    channel: Option<String>,
                    #[serde(default)]
                    check: bool,
                }
                let pick: Pick = req.json().await?;
                if pick.check {
                    return self.check_bot_access(slot).await;
                }
                let Some(guild) = self.config("discord_bot_guild")?.filter(|g| !g.is_empty())
                else {
                    return Response::error("Connect a Discord server first.", 400);
                };
                let channels = match self.bot_channels(&guild).await? {
                    Ok(channels) => channels,
                    Err(reason) => return Response::error(reason, 502),
                };
                if self.config("discord_bot_guild")?.as_ref() != Some(&guild) {
                    return Response::error("The server changed. Refresh and choose again.", 409);
                }
                let Some(id) = pick.channel else {
                    return Response::from_json(&channels);
                };
                let Some(channel) = channels.iter().find(|c| c["id"] == id) else {
                    return Response::error("Choose a text channel on this server.", 400);
                };
                if self.conflicts(slot, &id)? {
                    return Response::error("Choose a separate channel for going live.", 400);
                }
                self.save_hook(
                    slot,
                    &Webhook {
                        id: format!("bot:{id}"),
                        token: String::new(),
                        guild_id: guild,
                        channel_id: id,
                        name: format!("#{}", channel["name"].as_str().unwrap_or("channel")),
                    },
                )?;
                self.schedule().await?;
            }
            (true, ["recap", "disconnect"]) => self.discord_disconnect(Slot::Recap)?,
            (true, ["server-disconnect"]) => {
                for target in [Slot::Live, Slot::Videos, Slot::Recap] {
                    if self
                        .hook_in(target)?
                        .is_some_and(|h| h.id.starts_with("bot:"))
                    {
                        self.discord_disconnect(target)?;
                    }
                }
                self.set_config(K_PENDING, "")?;
                self.set_config("discord_bot_guild", "")?;
            }
            (true, ["videos", "test"]) => {
                if let Err(m) = self.video_test().await? {
                    return Response::error(m, 502);
                }
            }
            (true, ["videos", "disconnect"]) => self.discord_disconnect(Slot::Videos)?,
            (true, ["test"]) => {
                if let Err(m) = self.discord_test().await? {
                    return Response::error(m, 502);
                }
            }
            (true, ["disconnect"]) => self.discord_disconnect(Slot::Live)?,
            _ => return Response::error("Not found", 404),
        }
        Response::from_json(&self.discord_view().await?)
    }
}

#[cfg(test)]
mod tests {
    use super::{video_retry_delay, Slot, K_ERROR, K_RECAP_ERROR, K_VIDEO_ERROR};
    use moomu_core::team::{allows, Role};

    #[test]
    fn only_short_explicit_video_rate_limits_allow_another_attempt() {
        use serde_json::json;
        use std::time::Duration;
        let delay =
            |status, seconds| video_retry_delay(Some(&(status, json!({"retry_after": seconds}))));
        assert_eq!(delay(429, 0.0125), Some(Duration::from_millis(13)));
        assert_eq!(delay(429, 2.0), Some(Duration::from_secs(2)));
        for seconds in [-1.0, 0.0, 2.001, 60.0] {
            assert_eq!(delay(429, seconds), None);
        }
        for status in [200, 401, 403, 404, 500, 502, 504] {
            assert_eq!(delay(status, 0.1), None);
        }
        assert_eq!(video_retry_delay(Some(&(429, json!({})))), None);
        assert_eq!(video_retry_delay(None), None);
    }

    #[test]
    fn delivery_history_uses_each_destinations_own_error_key() {
        assert_eq!(Slot::Live.error_key(), K_ERROR);
        assert_eq!(Slot::Videos.error_key(), K_VIDEO_ERROR);
        assert_eq!(Slot::Recap.error_key(), K_RECAP_ERROR);
        let keys = [Slot::Live, Slot::Videos, Slot::Recap].map(Slot::error_key);
        assert_eq!(std::collections::HashSet::from(keys).len(), 3);
    }

    #[test]
    fn only_the_owner_can_check_or_change_destinations() {
        for route in [
            &["discord", "destination"][..],
            &["discord", "videos", "destination"],
            &["discord", "recap", "destination"],
        ] {
            assert!(allows(Role::Owner, true, route));
            for role in [Role::Editor, Role::Moderator, Role::Viewer] {
                assert!(!allows(role, true, route));
            }
        }
    }
}
