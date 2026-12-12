//! The streamer's Discord, in the channel's Durable Object.
//!
//! When the streamer goes live on Twitch, Kick or YouTube, Moomu posts to
//! one Discord channel. Going live on another platform during the same
//! stream updates that post rather than posting again. When the last
//! platform ends (and stays ended for `GRACE_MS`, so a dropped connection is
//! not an end), the post turns grey with how long the stream ran, and a
//! recap follows. The pure parts are in `moomu_core::discord`.
//!
//! Moomu posts through a webhook. The streamer connects it with one button
//! (Discord's `webhook.incoming` sign in, where Discord asks which server
//! and channel) or by pasting a webhook link. The webhook's token is sealed
//! with `MOOMU_TOKEN_KEY` and never leaves this Durable Object.
//!
//! `DISCORD_CLIENT_ID` names Moomu's Discord application and the Worker
//! secret `DISCORD_CLIENT_SECRET` is its secret. The application's redirect
//! is `{site}/auth/discord/callback`. Without them the button stays hidden
//! and pasting a link still works.

use moomu_core::discord::{
    self as dc, DiscordSettings, Live, Online, Session, Spot, Video, VideoWatch, Webhook,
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
const K_VIDEO_ERROR: &str = "discord_video_error";
const FEED: &str = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const K_SETTINGS: &str = "discord_settings";
const K_SESSION: &str = "discord_session";
const K_PENDING: &str = "discord_pending";
const K_ERROR: &str = "discord_error";
const K_LAST: &str = "discord_last";

#[derive(Serialize, Deserialize)]
struct Pending {
    state: String,
    redirect: String,
    at: i64,
    /// The sign in is for the videos channel.
    #[serde(default)]
    videos: bool,
}

/// Which webhook: the go-live one, or the one for new videos.
#[derive(Clone, Copy, PartialEq)]
enum Slot {
    Live,
    Videos,
}

impl Slot {
    fn key(self) -> &'static str {
        match self {
            Slot::Live => K_HOOK,
            Slot::Videos => K_VIDEO_HOOK,
        }
    }
}

/// A connected channel, as the dashboard sees it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HookView {
    name: Option<String>,
    channel_url: Option<String>,
}

impl HookView {
    fn of(h: &Webhook) -> Self {
        HookView {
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

async fn send(req: Request) -> Option<(u16, Value)> {
    let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(TIMEOUT_MS));
    let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
    let status = res.status_code();
    let v = res.json().await.unwrap_or(Value::Null);
    Some((status, v))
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

/// The words for a Discord refusal.
fn refusal(status: u16, v: &Value) -> String {
    match status {
        401 | 404 => "Discord says the webhook is gone. Connect Discord again.".into(),
        403 => "Discord did not let Moomu post in that channel. Connect Discord again.".into(),
        429 => "Discord asked Moomu to slow down. The next post will try again.".into(),
        _ => {
            let m = v["message"].as_str().unwrap_or("");
            if m.is_empty() {
                format!("Discord answered {status}.")
            } else {
                format!("Discord answered {status}: {m}")
            }
        }
    }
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
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
    }

    /// The server's roles, highest first, or None when the bot cannot see
    /// the server.
    async fn discord_roles(&self, guild: &str) -> Result<Option<Vec<Role>>> {
        let Some(token) = self.discord_bot_token() else {
            return Ok(None);
        };
        if guild.is_empty() || !guild.bytes().all(|b| b.is_ascii_digit()) {
            return Ok(None);
        }
        let url = format!("{}/guilds/{guild}/roles", self.discord_api());
        let headers = Headers::new();
        headers.set("Authorization", &format!("Bot {token}"))?;
        let mut init = RequestInit::new();
        init.with_method(Method::Get).with_headers(headers);
        let req = Request::new_with_init(&url, &init)?;
        let Some((200, Value::Array(list))) = send(req).await else {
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
        let sealed =
            crate::util::SealKeys::from_env(&self.env)?.seal(&serde_json::to_string(h)?)?;
        self.set_config(slot.key(), &sealed)?;
        self.set_config(
            match slot {
                Slot::Live => K_ERROR,
                Slot::Videos => K_VIDEO_ERROR,
            },
            "",
        )
    }

    /// Where new videos are posted: their own channel when the streamer
    /// chose one, otherwise the go-live channel.
    fn video_slot(&self, s: &DiscordSettings) -> Slot {
        if s.video_own_channel {
            Slot::Videos
        } else {
            Slot::Live
        }
    }

    pub(crate) fn discord_settings(&self) -> Result<DiscordSettings> {
        Ok(self
            .config(K_SETTINGS)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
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

    fn note_post(&self, what: &str, result: &std::result::Result<(), String>) -> Result<()> {
        match result {
            Ok(()) => {
                self.set_config(K_ERROR, "")?;
                self.set_config(K_LAST, &json!({ "kind": what, "at": now() }).to_string())
            }
            Err(e) => self.set_config(K_ERROR, e),
        }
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
        Ok(DiscordView {
            video_hook: video_hook.as_ref().map(HookView::of),
            video_roles,
            youtube: self.linked(Platform::Youtube)?.map(|a| {
                if a.name.is_empty() {
                    a.id
                } else {
                    a.name
                }
            }),
            video_error: self.config(K_VIDEO_ERROR)?.filter(|e| !e.is_empty()),
            roles,
            add_bot_url,
            ready: self.discord_ready(),
            connected: hook.is_some(),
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
            error: self.config(K_ERROR)?.filter(|e| !e.is_empty()),
            last: self
                .config(K_LAST)?
                .and_then(|v| serde_json::from_str(&v).ok()),
            live: self.discord_session()?.on,
            message_max: dc::MESSAGE_MAX,
        })
    }

    /// Post, or with `edit` change a post. Returns the post's id.
    async fn discord_send(
        &self,
        body: &Value,
        edit: Option<&str>,
    ) -> Result<std::result::Result<String, String>> {
        self.send_in(Slot::Live, body, edit).await
    }

    async fn send_in(
        &self,
        slot: Slot,
        body: &Value,
        edit: Option<&str>,
    ) -> Result<std::result::Result<String, String>> {
        let Some(hook) = self.hook_in(slot)? else {
            return Ok(Err(match slot {
                Slot::Live => "Discord is not connected.".into(),
                Slot::Videos => "Pick a Discord channel for new videos.".into(),
            }));
        };
        let base = hook.url(&self.discord_api());
        let req = match edit {
            Some(id) => json_request(Method::Patch, &format!("{base}/messages/{id}"), Some(body))?,
            None => json_request(Method::Post, &format!("{base}?wait=true"), Some(body))?,
        };
        Ok(match send(req).await {
            Some((200..=299, v)) => Ok(v["id"].as_str().unwrap_or_default().to_string()),
            Some((status, v)) => {
                console_error!("Discord refused a post ({status}): {v}");
                Err(refusal(status, &v))
            }
            None => Err("Discord did not answer. The next post will try again.".into()),
        })
    }

    /// The stream as the post shows it, from what Moomu knows of the channel.
    fn discord_live_of(&self, p: Platform, raw: &Value) -> Result<(Spot, Live)> {
        let linked = self.linked(p)?;
        let mut url = linked.as_ref().map(|a| a.url.clone()).unwrap_or_default();
        if p == Platform::Twitch && url.is_empty() {
            url = profile_url(p, "", &self.channel_login()?.unwrap_or_default());
        }
        if let Some(b) = raw["broadcastId"].as_str().filter(|b| !b.is_empty()) {
            url = format!("https://www.youtube.com/watch?v={b}");
        }
        let info = self.current_info(p)?.unwrap_or_default();
        let title = raw["title"]
            .as_str()
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
            .unwrap_or(info.title);
        let mut name = linked
            .as_ref()
            .map(|a| a.name.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_default();
        if name.is_empty() || p == Platform::Twitch {
            let n = self.channel_name()?;
            if n != "This channel" || name.is_empty() {
                name = n;
            }
        }
        let mut avatar = linked.map(|a| a.avatar).unwrap_or_default();
        if avatar.is_empty() {
            for q in dc::PLATFORMS {
                if let Some(a) = self.linked(q)?.filter(|a| !a.avatar.is_empty()) {
                    avatar = a.avatar;
                    break;
                }
            }
        }
        Ok((
            Spot { platform: p, url },
            Live {
                name,
                avatar,
                title,
                category: info.category,
                spots: Vec::new(),
                started_at: 0,
            },
        ))
    }

    /// Follow a platform going live or ending. Called from ingest.
    pub(crate) async fn discord_stream(&self, e: &Event, at: i64) -> Result<()> {
        let live = match e.raw_type.as_str() {
            "stream.online" | "kick.stream.online" | "youtube.stream.online" => true,
            "stream.offline" | "kick.stream.offline" | "youtube.stream.offline" => false,
            _ => return Ok(()),
        };
        if e.id.starts_with("moomu:test:") || !dc::PLATFORMS.contains(&e.platform) {
            return Ok(());
        }
        let mut session = self.discord_session()?;
        if !live {
            if session.offline(e.platform, at) {
                self.save_session(&session)?;
                self.schedule().await?;
            } else {
                self.save_session(&session)?;
            }
            return Ok(());
        }
        let (spot, fresh) = self.discord_live_of(e.platform, &e.raw)?;
        let started = session.online(spot, at, fresh.clone()) == Online::Started;
        if !started {
            // Keep the title and category current when another platform joins.
            if session.live.title.is_empty() {
                session.live.title = fresh.title;
            }
            if session.live.category.is_empty() {
                session.live.category = fresh.category;
            }
        }
        self.save_session(&session)?;
        if self.discord_hook()?.is_none() {
            return Ok(());
        }
        let settings = self.discord_settings()?;
        if !settings.live {
            return Ok(());
        }
        // Only the platforms the streamer chose are on the post.
        let mut shown = session.live.clone();
        shown
            .spots
            .retain(|s| settings.platforms.contains(&s.platform));
        if shown.spots.is_empty() {
            return Ok(());
        }
        match session.message_id.clone() {
            Some(id) => {
                let edit = dc::live_edit(&settings, &shown);
                let r = self.discord_send(&edit, Some(&id)).await?.map(|_| ());
                self.note_post("live", &r)?;
            }
            None => {
                let body = dc::live_post(&settings, &shown);
                let r = self.discord_send(&body, None).await?;
                if let Ok(id) = &r {
                    let mut s = self.discord_session()?;
                    s.message_id = Some(id.clone()).filter(|i| !i.is_empty());
                    self.save_session(&s)?;
                }
                self.note_post("live", &r.map(|_| ()))?;
            }
        }
        Ok(())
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
        let s = self.discord_settings()?;
        if !s.videos
            || self.linked(Platform::Youtube)?.is_none()
            || self.hook_in(self.video_slot(&s))?.is_none()
        {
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
        Some(dc::parse_feed(&res.text().await.ok()?))
    }

    /// Of `ids`, the ones that are live streams or premieres rather than
    /// uploads, as YouTube's API says. Empty when it cannot be asked.
    async fn youtube_streams(&self, ids: &[String]) -> Result<Vec<String>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let api = crate::platforms::youtube_api(&self.env);
        let url = format!(
            "{api}/videos?part=liveStreamingDetails&id={}",
            ids.join(",")
        );
        let Some((200, v)) = self
            .platform_api(Platform::Youtube, Method::Get, &url, None)
            .await?
        else {
            return Ok(Vec::new());
        };
        Ok(v["items"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter(|i| i["liveStreamingDetails"].is_object())
                    .filter_map(|i| i["id"].as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default())
    }

    /// Post the videos uploaded since the last look. Called from the alarm.
    async fn run_videos(&self, now: i64) -> Result<()> {
        let mut watch = self.video_watch()?;
        if watch.next_at > now || self.next_videos_at()?.is_none() {
            return Ok(());
        }
        watch.next_at = now + dc::VIDEO_CHECK_MS;
        let Some(account) = self.linked(Platform::Youtube)? else {
            return Ok(());
        };
        if watch.channel != account.id {
            watch = VideoWatch {
                channel: account.id.clone(),
                next_at: watch.next_at,
                ..VideoWatch::default()
            };
        }
        let Some(feed) = self.youtube_feed(&account.id).await else {
            self.set_config(K_VIDEOS, &serde_json::to_string(&watch)?)?;
            return Ok(());
        };
        let mut new = watch.take_new(&feed, now);
        // Remember first, so a failed post is not repeated every check.
        self.set_config(K_VIDEOS, &serde_json::to_string(&watch)?)?;
        if new.is_empty() {
            return Ok(());
        }
        let ids: Vec<String> = new.iter().map(|v| v.id.clone()).collect();
        let mut streams = self.youtube_streams(&ids).await?;
        streams.push(self.youtube_state()?.broadcast_id);
        new.retain(|v| !streams.contains(&v.id));
        let settings = self.discord_settings()?;
        let slot = self.video_slot(&settings);
        let (_, who) = self.discord_live_of(Platform::Youtube, &Value::Null)?;
        // A burst of uploads is posted, but not flooded.
        for v in new.iter().rev().take(3).rev() {
            let body = dc::video_post(&settings, &who.name, &who.avatar, v);
            let r = self.send_in(slot, &body, None).await?.map(|_| ());
            self.note_video(&r)?;
        }
        Ok(())
    }

    fn note_video(&self, result: &std::result::Result<(), String>) -> Result<()> {
        match result {
            Ok(()) => {
                self.set_config(K_VIDEO_ERROR, "")?;
                self.set_config(K_LAST, &json!({ "kind": "video", "at": now() }).to_string())
            }
            Err(e) => self.set_config(K_VIDEO_ERROR, e),
        }
    }

    /// A test video post, with the channel's newest video when there is one.
    async fn video_test(&self) -> Result<std::result::Result<(), String>> {
        let settings = self.discord_settings()?;
        let mut video = Video {
            id: "dQw4w9WgXcQ".into(),
            title: "Your newest video".into(),
            published: now(),
        };
        if let Some(a) = self.linked(Platform::Youtube)? {
            if let Some(v) = self
                .youtube_feed(&a.id)
                .await
                .and_then(|f| f.into_iter().next())
            {
                video = v;
            }
        }
        let (_, who) = self.discord_live_of(Platform::Youtube, &Value::Null)?;
        // A test pings nobody.
        let quiet = DiscordSettings {
            video_mention: dc::Mention::None,
            ..settings.clone()
        };
        let mut body = dc::video_post(&quiet, &who.name, &who.avatar, &video);
        body["embeds"][0]["footer"] = json!({ "text": "A test post from Moomu" });
        let r = self
            .send_in(self.video_slot(&settings), &body, None)
            .await?
            .map(|_| ());
        self.note_video(&r)?;
        Ok(r)
    }

    /// Post the end of a stream once its grace has passed. Called from the alarm.
    pub(crate) async fn run_discord(&self, now: i64) -> Result<()> {
        self.run_videos(now).await?;
        let session = self.discord_session()?;
        let Some(ended_at) = session.ended_at.filter(|_| session.on.is_empty()) else {
            return Ok(());
        };
        if ended_at + dc::GRACE_MS > now {
            return Ok(());
        }
        // Done with this stream whatever happens to the posts.
        self.save_session(&Session {
            live: session.live.clone(),
            ..Session::default()
        })?;
        if self.discord_hook()?.is_none() {
            return Ok(());
        }
        let settings = self.discord_settings()?;
        let mut live = session.live.clone();
        live.spots
            .retain(|s| settings.platforms.contains(&s.platform));
        if live.spots.is_empty() {
            live.spots = session.live.spots.clone();
        }
        if let Some(id) = session.message_id.as_ref().filter(|_| settings.ended) {
            let r = self
                .discord_send(&dc::ended_post(&settings, &live, ended_at), Some(id))
                .await?
                .map(|_| ());
            if r.is_err() {
                self.note_post("live", &r)?;
            }
        }
        let long_enough = ended_at - live.started_at >= settings.recap_min_minutes as i64 * 60_000;
        if settings.recap && long_enough {
            let numbers = self.discord_numbers(live.started_at, ended_at)?;
            let r = self
                .discord_send(&dc::recap_post(&settings, &live, ended_at, &numbers), None)
                .await?
                .map(|_| ());
            self.note_post("recap", &r)?;
        }
        Ok(())
    }

    fn discord_numbers(&self, from: i64, to: i64) -> Result<dc::RecapNumbers> {
        let r = self.recap(from, Some(to))?;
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
        let mut platform = Platform::Twitch;
        for p in settings.platforms.iter().copied() {
            if self.linked(p)?.is_some() {
                platform = p;
                break;
            }
        }
        let (spot, mut live) = self.discord_live_of(platform, &Value::Null)?;
        live.spots = vec![spot];
        live.started_at = now();
        let mut body = dc::live_edit(&settings, &live);
        body["embeds"][0]["footer"] = json!({ "text": "A test post from Moomu" });
        let r = self.discord_send(&body, None).await?.map(|_| ());
        self.note_post("test", &r)?;
        Ok(r)
    }

    /// Start the one-button connect: the Discord page to send the streamer to.
    fn discord_connect(
        &self,
        origin: &str,
        videos: bool,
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
            videos,
        };
        // With the bot set up, it joins the server too (with no permissions)
        // so the dashboard can list roles to ping.
        let scope = if self.discord_bot_token().is_some() {
            "webhook.incoming bot"
        } else {
            "webhook.incoming"
        };
        let url = format!(
            "{AUTHORIZE}?{}",
            form(&[
                ("client_id", &client_id),
                ("permissions", "0"),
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
        let w = &v["webhook"];
        let (Some(id), Some(token)) = (w["id"].as_str(), w["token"].as_str()) else {
            return Ok(format!("{BACK}failed"));
        };
        // Moomu only needs the webhook; the sign in's own token is not kept.
        let slot = if p.videos { Slot::Videos } else { Slot::Live };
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
        Ok(format!("{BACK}connected"))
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
            Some((status, v)) => Ok(Err(refusal(status, &v))),
            None => Ok(Err("Discord did not answer. Try again.".into())),
        }
    }

    fn discord_disconnect(&self, slot: Slot) -> Result<()> {
        let keys: &[&str] = match slot {
            Slot::Live => &[K_HOOK, K_PENDING, K_ERROR, K_LAST],
            Slot::Videos => &[K_VIDEO_HOOK, K_VIDEO_ERROR],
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
        let post = req.method() == Method::Post;
        match (post, rest) {
            (false, []) => {}
            (true, ["settings"]) => {
                let mut s = req.json::<DiscordSettings>().await?.clean();
                let guild = self.discord_hook()?.map(|h| h.guild_id).unwrap_or_default();
                if s.mention == dc::Mention::Custom {
                    self.resolve_roles(&guild, &mut s.mention_custom).await?;
                }
                if s.video_mention == dc::Mention::Custom {
                    let vguild = match self.video_slot(&s) {
                        Slot::Videos => self.hook_in(Slot::Videos)?.map(|h| h.guild_id),
                        Slot::Live => None,
                    }
                    .unwrap_or(guild);
                    self.resolve_roles(&vguild, &mut s.video_mention_custom)
                        .await?;
                }
                // Turning videos on starts fresh, so nothing old is posted.
                if s.videos && !self.discord_settings()?.videos {
                    self.set_config(K_VIDEOS, "")?;
                }
                self.set_config(K_SETTINGS, &serde_json::to_string(&s.clean())?)?;
                self.schedule().await?;
            }
            (true, ["connect"]) => {
                let origin = crate::auth::origin(&req)?;
                return match self.discord_connect(&origin, false)? {
                    Ok(url) => Response::from_json(&json!({ "url": url })),
                    Err(m) => Response::error(m, 400),
                };
            }
            (true, ["webhook"]) => {
                #[derive(Deserialize)]
                struct Body {
                    url: String,
                }
                let b: Body = req.json().await?;
                if let Err(m) = self.discord_paste(Slot::Live, &b.url).await? {
                    return Response::error(m, 400);
                }
            }
            (true, ["videos", "connect"]) => {
                let origin = crate::auth::origin(&req)?;
                return match self.discord_connect(&origin, true)? {
                    Ok(url) => Response::from_json(&json!({ "url": url })),
                    Err(m) => Response::error(m, 400),
                };
            }
            (true, ["videos", "webhook"]) => {
                #[derive(Deserialize)]
                struct Body {
                    url: String,
                }
                let b: Body = req.json().await?;
                if let Err(m) = self.discord_paste(Slot::Videos, &b.url).await? {
                    return Response::error(m, 400);
                }
                self.schedule().await?;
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
