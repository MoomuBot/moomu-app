//! Kick, YouTube and TikTok accounts linked to a Moomu channel, in the
//! channel's Durable Object.
//!
//! The streamer links each account from the dashboard's Platforms page
//! (OAuth, with PKCE where the platform has it). Tokens are sealed with
//! `MOOMU_TOKEN_KEY` and never leave this object. What each link brings:
//!
//! * Kick: chat, follows, subs, gifted subs, Kicks, reward redemptions and
//!   live status arrive as webhooks at `/kick/webhook` (see `lib.rs`). The
//!   bot answers in Kick chat and moderation deletes, times out and bans.
//! * YouTube: the bot and the owner's desktop apps share one chat reader.
//!   It streams while Chat is watching and polls when running unattended.
//!   Super Chats, Super Stickers, memberships and gifts come with chat.
//! * TikTok: a verified link with profile and follower count. TikTok's API
//!   has nothing for LIVE.
//!
//! A platform is off until its keys are set: `KICK_CLIENT_ID` and
//! `KICK_CLIENT_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`,
//! `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`. Redirect URIs are
//! `{site}/auth/{kick|youtube|tiktok}/callback`.

use moomu_core::platforms::{capabilities, form, profile_url, LinkedAccount};
use moomu_core::protocol::{Role, ServerFrame};
use moomu_core::songs::pkce_challenge;
use moomu_core::{kick, tiktok, youtube, Event, Platform};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::channel::ChannelDo;
use crate::util::random_hex;

mod recovery;
mod viewer;
pub(crate) use viewer::{viewer_exchange, viewer_url};

const TIMEOUT_MS: u32 = 8_000;
/// A link started this long ago is no longer accepted.
const LINK_TTL_MS: i64 = 15 * 60_000;
const YOUTUBE_DAILY: &str =
    "Moomu has reached its daily YouTube API limit. Try again after midnight Pacific.";
const YOUTUBE_RATE: &str = "YouTube is temporarily limiting requests. Wait a moment and try again.";
/// Kick allows 500 characters in a chat message.
const KICK_MAX_CHARS: usize = 500;
/// The longest title Kick and YouTube take.
const KICK_MAX_TITLE: usize = 140;
const YOUTUBE_MAX_TITLE: usize = 100;

/// The cookie that ties a link to the browser that started it.
pub const LINK_COOKIE: &str = "moomu_link";

#[derive(Serialize, Deserialize)]
struct Pending {
    platform: Platform,
    verifier: String,
    state: String,
    redirect: String,
    /// Also kept in the [`LINK_COOKIE`] of the browser that started the link.
    nonce: String,
    at: i64,
    /// The Kick scopes asked for, kept when Kick's answer names none.
    #[serde(default)]
    scope: String,
    /// The dashboard page to go back to, when not the Platforms page.
    #[serde(default)]
    back: String,
}

#[derive(Serialize, Deserialize, Default, PartialEq)]
struct Tokens {
    access: String,
    #[serde(default)]
    refresh: String,
    /// Unix ms.
    exp: i64,
    #[serde(default)]
    scope: String,
    /// When these tokens came (Unix ms); 0 for tokens saved before this was kept.
    #[serde(default)]
    at: i64,
}

/// What a platform's token endpoint said.
enum Answer {
    Tokens(Tokens),
    /// It said no: the refresh token or code is no good, or the client is
    /// not accepted. Holds the platform's OAuth `error` code, if it gave one.
    Refused(String),
    /// A provider limit leaves existing authorization intact.
    Limited(youtube::ApiLimit, i64),
    /// No answer, or a busy or broken one: try again later.
    Unreachable(i64),
}

/// Where YouTube polling stands.
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct YoutubeState {
    #[serde(default)]
    pub(crate) live_chat_id: String,
    #[serde(default)]
    pub(crate) broadcast_id: String,
    #[serde(default)]
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) check_broadcast_at: i64,
    #[serde(default)]
    pub(crate) retry_chat_at: i64,
    /// Empty until the first read of a chat, whose backlog is skipped.
    #[serde(default)]
    pub(crate) page_token: String,
    /// Unix ms of the next read or live check.
    #[serde(default)]
    pub(crate) next_at: i64,
    /// Earliest permitted read for this chat, independent of broadcast checks.
    #[serde(default)]
    pub(crate) poll_after: i64,
    /// Refreshing a link or toggling it back on cannot bypass an API limit.
    #[serde(default)]
    pub(crate) limited_until: i64,
    #[serde(default)]
    pub(crate) daily: bool,
    #[serde(default)]
    throttles: u8,
}

impl YoutubeState {
    /// Raw chat is for the owner app. Only public chat can drive shared
    /// features, and a poll may contain vote counts visible only to its owner.
    pub(crate) fn public_event(&self, item: &Value, key: &str) -> Option<Event> {
        let snippet = &item["snippet"];
        if self.broadcast_id.is_empty()
            || self.live_chat_id.is_empty()
            || snippet["type"] == "pollEvent"
            || snippet.get("pollDetails").is_some()
            || snippet["liveChatId"]
                .as_str()
                .is_some_and(|id| id != self.live_chat_id)
        {
            return None;
        }
        youtube::parse(item, key)
    }

    pub(crate) fn due(&self) -> i64 {
        self.next_at.max(self.limited_until)
    }

    /// All Data API calls for this channel use the same Google project.
    /// A locally blocked call never increments backoff or extends the pause.
    fn paused_reply(&self, at: i64) -> Option<ApiReply> {
        (self.limited_until > at).then(|| {
            let reason = if self.daily {
                "quotaExceeded"
            } else {
                "rateLimitExceeded"
            };
            ApiReply {
                status: if self.daily { 403 } else { 429 },
                body: json!({"error":{"errors":[{"reason":reason}]}}),
                retry_after_ms: self.limited_until - at,
            }
        })
    }

    /// Keep the chat cursor, broadcast and account intact during backoff.
    fn defer_limited(
        &mut self,
        received: i64,
        status: u16,
        body: &Value,
        retry_after_ms: i64,
    ) -> bool {
        let limit = youtube::api_limit(status, body);
        let delay = match limit {
            Some(youtube::ApiLimit::Daily) => {
                // Revalidate the broadcast before using a chat after a long pause.
                self.check_broadcast_at = 0;
                youtube::next_quota_reset_ms(received).saturating_sub(received)
            }
            Some(youtube::ApiLimit::Rate) => {
                let delay = (30_000_i64 << self.throttles.min(4)).min(youtube::OFFLINE_CHECK_MS);
                self.throttles = self.throttles.saturating_add(1);
                delay
            }
            None if status == 503 => 30_000,
            None => return false,
        };
        // Only our own exponential backoff is capped. Always honor Google.
        let delay = delay.max(retry_after_ms).max(youtube::retry_delay_ms(body));
        self.daily = limit == Some(youtube::ApiLimit::Daily)
            || (self.daily && self.limited_until > received);
        self.limited_until = self.limited_until.max(received.saturating_add(delay));
        true
    }

    /// A new grant for the same broadcaster does not start a new live chat.
    /// A different account inherits only the project's remaining cooldown.
    fn relink(&mut self, same_owner: bool, at: i64) {
        if !same_owner {
            *self = Self {
                limited_until: self.limited_until,
                daily: self.daily,
                throttles: self.throttles,
                ..Default::default()
            };
        }
        self.next_at = at;
        self.check_broadcast_at = 0;
    }

    fn close_chat(&mut self, received: i64, delay: i64) {
        self.live_chat_id.clear();
        self.page_token.clear();
        self.poll_after = 0;
        self.retry_chat_at = received.saturating_add(delay);
        self.check_broadcast_at = 0;
        self.next_at = received;
    }

    pub(crate) fn reset_invalid_cursor(&mut self, received: i64, status: u16, v: &Value) -> bool {
        if status != 400
            || self.page_token.is_empty()
            || !youtube::error_reasons(v).iter().any(|r| {
                matches!(
                    r.as_str(),
                    "invalidPageToken" | "pageTokenInvalid" | "INVALID_PAGE_TOKEN"
                )
            })
        {
            return false;
        }
        // The next page is a baseline. Never replay its backlog into the bot.
        self.page_token.clear();
        self.poll_after = self
            .poll_after
            .max(received.saturating_add(youtube::MIN_POLL_MS));
        self.next_at = self.poll_after.min(self.check_broadcast_at);
        true
    }

    fn select_chat(&mut self, chat: &str, received: i64) {
        self.daily = false;
        if chat.is_empty() || self.live_chat_id != chat {
            self.page_token.clear();
            self.poll_after = 0;
            self.throttles = 0;
        }
        self.live_chat_id = chat.into();
        self.next_at = if chat.is_empty() {
            self.check_broadcast_at
        } else {
            self.poll_after.max(received).min(self.check_broadcast_at)
        };
    }

    pub(crate) fn read_chat(&mut self, received: i64, v: &Value) {
        self.throttles = 0;
        let wait =
            youtube::poll_delay_ms(v["pollingIntervalMillis"].as_i64(), youtube::MIN_POLL_MS);
        self.poll_after = received.saturating_add(wait);
        self.next_at = self.poll_after.min(self.check_broadcast_at);
        if let Some(token) = v["nextPageToken"].as_str().filter(|s| !s.is_empty()) {
            self.page_token = token.into();
        }
        if v["offlineAt"].as_str().is_some_and(|o| !o.is_empty())
            || v["items"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|i| i["snippet"]["type"] == "chatEndedEvent")
        {
            self.close_chat(received, youtube::OFFLINE_CHECK_MS);
        }
    }
}

fn youtube_limit_message(status: u16, body: &Value) -> Option<String> {
    youtube::api_limit(status, body).map(|limit| match limit {
        youtube::ApiLimit::Daily => YOUTUBE_DAILY.into(),
        youtube::ApiLimit::Rate => YOUTUBE_RATE.into(),
    })
}

/// The platform's OAuth client, when this Moomu server has one.
struct Client {
    id: String,
    secret: String,
}

/// `GET /platforms`: every platform Moomu can link, what it can do and the
/// linked account.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformView {
    pub platform: Platform,
    pub label: &'static str,
    /// Whether this Moomu server has the platform's keys, so it can be linked.
    pub ready: bool,
    pub capabilities: moomu_core::platforms::Capabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<LinkedAccount>,
    /// Kick only: the link also lets the streamer's apps change the title.
    pub can_edit_title: bool,
    /// Switched on: Moomu reads its events and speaks there. Off keeps the
    /// link but Moomu ignores the platform until it is switched on again.
    pub enabled: bool,
    /// The platform this channel was made with. Its link stays while the
    /// channel does, so it cannot be unlinked.
    pub home: bool,
}

/// The platforms shown on the Platforms page, in a neutral order.
const SHOWN: [Platform; 3] = [Platform::Kick, Platform::Twitch, Platform::Youtube];

/// The platform a channel key was made with: `kick:123` is Kick.
pub(crate) fn home_platform(key: &str) -> Option<Platform> {
    key.split_once(':').and_then(|(p, _)| Platform::parse(p))
}

/// A sign in with Kick or YouTube: the tokens it brought, kept for the
/// channel, and the account they belong to.
#[derive(Serialize, Deserialize)]
pub(crate) struct Adopt {
    tokens: Tokens,
    pub(crate) account: LinkedAccount,
}

/// The page that asks the streamer to sign in with `p`, or `None` when this
/// Moomu server has no keys for it. Asks for the same permissions as a link,
/// so the account it signs in with also feeds the channel.
pub(crate) fn signin_url(
    env: &Env,
    p: Platform,
    redirect: &str,
    state: &str,
    verifier: &str,
) -> Option<String> {
    let client = client(env, p)?;
    let challenge = pkce_challenge(verifier);
    match p {
        Platform::Kick => Some(kick::authorize_url(
            &kick_auth(env),
            &client.id,
            redirect,
            state,
            &challenge,
            &[],
        )),
        Platform::Youtube => Some(youtube::authorize_url(
            &client.id, redirect, state, &challenge,
        )),
        _ => None,
    }
}

/// Trade a sign in's code for tokens and read whose account it is. `Err`
/// holds a short reason for the sign in page.
pub(crate) async fn signin_exchange(
    env: &Env,
    p: Platform,
    code: &str,
    redirect: &str,
    verifier: &str,
) -> Result<std::result::Result<Adopt, &'static str>> {
    let Some(client) = client(env, p) else {
        return Ok(Err("off"));
    };
    let body = form(&[
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", &client.id),
        ("client_secret", &client.secret),
        ("redirect_uri", redirect),
        ("code_verifier", verifier),
    ]);
    let mut tokens = match token_answer_env(env, p, body, None).await? {
        Answer::Tokens(t) => t,
        Answer::Refused(e) => {
            console_error!("{} sign in: token refused: {e}", p.label());
            return Ok(Err("failed"));
        }
        Answer::Limited(limit, _) => return Ok(Err(limit.code())),
        Answer::Unreachable(_) => return Ok(Err("failed")),
    };
    if tokens.scope.is_empty() && p == Platform::Kick {
        tokens.scope = kick::scope_string();
    }
    if p == Platform::Youtube && !youtube::scope_granted(&tokens.scope) {
        return Ok(Err("scopes"));
    }
    let account = match read_profile_env(env, p, &tokens.access, None).await? {
        Ok(a) => a,
        Err((why, detail)) => {
            console_error!("{} sign in: profile not read: {why} {detail}", p.label());
            return Ok(Err(match why {
                "yt_no_channel" => "nochannel",
                "yt_quota" | "yt_rate" => why,
                _ => "failed",
            }));
        }
    };
    Ok(Ok(Adopt { tokens, account }))
}

/// What moderation does to a line on Kick or YouTube.
pub enum ModAction {
    Delete,
    Timeout(u32),
    Ban,
}

fn now() -> i64 {
    Date::now().as_millis() as i64
}

fn iso_now() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

struct ApiReply {
    status: u16,
    body: Value,
    retry_after_ms: i64,
}

impl ApiReply {
    fn pair(self) -> (u16, Value) {
        (self.status, self.body)
    }
}

async fn send(req: Request) -> Option<ApiReply> {
    let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(TIMEOUT_MS));
    let mut res = Fetch::Request(req).send_with_signal(&signal).await.ok()?;
    let status = res.status_code();
    let retry_after_ms = retry_after_ms(&res);
    let text = res.text().await.unwrap_or_default();
    Some(ApiReply {
        status,
        body: serde_json::from_str(&text).unwrap_or(Value::Null),
        retry_after_ms,
    })
}

pub(crate) fn retry_after_ms(res: &Response) -> i64 {
    res.headers()
        .get("Retry-After")
        .ok()
        .flatten()
        .map(|value| {
            // Retry-After is either seconds or an HTTP date.
            value
                .trim()
                .parse::<u32>()
                .map(|seconds| i64::from(seconds) * 1000)
                .unwrap_or_else(|_| {
                    (js_sys::Date::parse(&value) as i64)
                        .saturating_sub(now())
                        .max(0)
                })
        })
        .unwrap_or(0)
}

async fn post_form(url: &str, body: String) -> Option<ApiReply> {
    let headers = Headers::new();
    headers
        .set("Content-Type", "application/x-www-form-urlencoded")
        .ok()?;
    headers.set("Accept", "application/json").ok()?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(body.into()));
    send(Request::new_with_init(url, &init).ok()?).await
}

async fn call(
    method: Method,
    url: &str,
    token: &str,
    body: Option<&Value>,
) -> Option<(u16, Value)> {
    call_with_headers(method, url, token, body)
        .await
        .map(ApiReply::pair)
}

async fn call_with_headers(
    method: Method,
    url: &str,
    token: &str,
    body: Option<&Value>,
) -> Option<ApiReply> {
    let headers = Headers::new();
    headers
        .set("Authorization", &format!("Bearer {token}"))
        .ok()?;
    headers.set("Accept", "application/json").ok()?;
    let mut init = RequestInit::new();
    init.with_method(method).with_headers(headers.clone());
    if let Some(b) = body {
        headers.set("Content-Type", "application/json").ok()?;
        init.with_headers(headers)
            .with_body(Some(b.to_string().into()));
    }
    send(Request::new_with_init(url, &init).ok()?).await
}

fn link_key(p: Platform) -> String {
    format!("link_{}", p.as_str())
}

fn tokens_key(p: Platform) -> String {
    format!("link_{}_tokens", p.as_str())
}

/// The text to transmit and remember for echo detection.
pub(crate) fn outgoing_chat(p: Platform, text: &str) -> String {
    match p {
        Platform::Youtube => clip(text, youtube::MAX_MESSAGE_CHARS),
        Platform::Kick => clip(text, KICK_MAX_CHARS),
        _ => text.to_string(),
    }
}

/// Cut text to `max` characters, ending in `…` when cut.
fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn env_var(env: &Env, name: &str) -> Option<String> {
    env.var(name)
        .ok()
        .map(|v| v.to_string().trim().trim_end_matches('/').to_string())
        .filter(|v| !v.is_empty())
}

/// The platform's OAuth client, when this Moomu server has one.
fn client(env: &Env, p: Platform) -> Option<Client> {
    let (id, secret) = match p {
        Platform::Kick => ("KICK_CLIENT_ID", "KICK_CLIENT_SECRET"),
        Platform::Youtube => ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"),
        Platform::Tiktok => ("TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"),
        _ => return None,
    };
    let id = env_var(env, id)?;
    let secret = env
        .secret(secret)
        .ok()
        .map(|s| s.to_string().trim().to_string())
        .filter(|s| !s.is_empty())?;
    Some(Client { id, secret })
}

fn kick_auth(env: &Env) -> String {
    env_var(env, "KICK_AUTH_URL").unwrap_or_else(|| "https://id.kick.com".into())
}

fn kick_api(env: &Env) -> String {
    env_var(env, "KICK_API_URL").unwrap_or_else(|| "https://api.kick.com/public/v1".into())
}

fn kick_event_name(row: &Value) -> Option<&str> {
    row["event"]
        .as_str()
        .or_else(|| row["name"].as_str())
        .filter(|s| !s.is_empty())
}

fn kick_owner_matches(row: &Value, owner: &str) -> bool {
    match row.get("broadcaster_user_id") {
        None => true, // User-token responses can omit the broadcaster.
        Some(Value::String(id)) => id == owner,
        Some(Value::Number(id)) => id.to_string() == owner,
        _ => false,
    }
}

pub(crate) fn youtube_api(env: &Env) -> String {
    env_var(env, "YOUTUBE_API_URL").unwrap_or_else(|| youtube::API.into())
}

fn google_token_url(env: &Env) -> String {
    env_var(env, "GOOGLE_TOKEN_URL").unwrap_or_else(|| youtube::TOKEN_URL.into())
}

async fn token_answer_env(
    env: &Env,
    p: Platform,
    body: String,
    old_refresh: Option<&str>,
) -> Result<Answer> {
    let url = match p {
        Platform::Kick => format!("{}/oauth/token", kick_auth(env)),
        Platform::Youtube => google_token_url(env),
        _ => tiktok::TOKEN_URL.into(),
    };
    let Some(ApiReply {
        status,
        body: v,
        retry_after_ms,
    }) = post_form(&url, body).await
    else {
        console_error!("{} token request did not get an answer", p.label());
        return Ok(Answer::Unreachable(0));
    };
    // TikTok answers 200 with an `error` field when it says no.
    let access = v["access_token"].as_str().filter(|t| !t.is_empty());
    let (200, Some(access)) = (status, access) else {
        if p == Platform::Youtube {
            if let Some(limit) = youtube::api_limit(status, &v) {
                return Ok(Answer::Limited(limit, retry_after_ms));
            }
        }
        let error = v["error"].as_str().unwrap_or("").to_string();
        console_error!("{} token request failed ({status})", p.label());
        // A broken response, client configuration error or rate limit does
        // not imply the owner revoked the grant. Keep the sealed refresh
        // token and give the endpoint time to recover.
        let revoked = matches!(error.as_str(), "invalid_grant" | "invalid_refresh_token")
            || (p == Platform::Kick
                && v["message"]
                    .as_str()
                    .is_some_and(|m| m.eq_ignore_ascii_case("invalid refresh token")));
        return Ok(
            if (matches!(status, 400 | 401 | 403) || status == 200)
                && (old_refresh.is_none() || revoked)
            {
                Answer::Refused(error)
            } else {
                Answer::Unreachable(retry_after_ms)
            },
        );
    };
    Ok(Answer::Tokens(Tokens {
        access: access.into(),
        refresh: v["refresh_token"]
            .as_str()
            .filter(|r| !r.is_empty())
            .or(old_refresh)
            .unwrap_or_default()
            .into(),
        exp: now() + v["expires_in"].as_i64().unwrap_or(3600) * 1000,
        scope: v["scope"].as_str().unwrap_or_default().into(),
        at: now(),
    }))
}

pub(crate) async fn read_profile_env(
    env: &Env,
    p: Platform,
    token: &str,
    channel: Option<&ChannelDo>,
) -> Result<std::result::Result<LinkedAccount, (&'static str, String)>> {
    let unread = || Ok(Err(("profile", String::new())));
    let empty = |id: String| LinkedAccount {
        platform: p,
        id,
        login: String::new(),
        name: String::new(),
        avatar: String::new(),
        url: String::new(),
        linked_at: 0,
        live: false,
        followers: None,
        needs_relink: false,
    };
    let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let account = match p {
        Platform::Kick => {
            let api = kick_api(env);
            let get = |url: String| async move {
                if let Some(channel) = channel {
                    Ok::<_, Error>(
                        channel
                            .kick_request(Method::Get, &url, token, None)
                            .await?
                            .map(ApiReply::pair),
                    )
                } else {
                    Ok(call(Method::Get, &url, token, None).await)
                }
            };
            let users = match get(format!("{api}/users")).await? {
                Some((200, v)) => v,
                Some((401, _)) => return Ok(Err(("token", String::new()))),
                Some((403, _)) => return Ok(Err(("scopes", String::new()))),
                _ => return unread(),
            };
            let u = &users["data"][0];
            let Some(id) = u["user_id"]
                .as_u64()
                .map(|n| n.to_string())
                .or_else(|| u["user_id"].as_str().map(String::from))
            else {
                return unread();
            };
            let mut a = empty(id);
            a.name = s(&u["name"]);
            a.avatar = s(&u["profile_picture"]);
            match get(format!("{api}/channels")).await? {
                Some((200, ch)) if ch["data"][0].is_object() => {
                    let c = &ch["data"][0];
                    if !kick_owner_matches(c, &a.id) {
                        return unread();
                    }
                    a.login = s(&c["slug"]);
                    a.live = c["stream"]["is_live"].as_bool().unwrap_or(false);
                }
                Some((401, _)) => return Ok(Err(("token", String::new()))),
                Some((403, _)) => return Ok(Err(("scopes", String::new()))),
                // A partial refresh must not mark a live stream offline.
                _ if channel.is_some() => return unread(),
                _ => {}
            }
            if a.login.is_empty() {
                a.login = a.name.to_lowercase();
            }
            a
        }
        Platform::Youtube => {
            let url = format!(
                "{}/channels?part=snippet,statistics&mine=true",
                youtube_api(env)
            );
            // The first OAuth sign-in has no channel until this lookup succeeds.
            // Manual refreshes and relinks share the channel's Data API pause.
            let reply = if let Some(channel) = channel {
                channel
                    .youtube_request(Method::Get, &url, token, None, None)
                    .await?
            } else {
                call_with_headers(Method::Get, &url, token, None).await
            };
            let Some((status, v)) = reply.map(ApiReply::pair) else {
                console_error!("YouTube channels.list did not answer");
                return unread();
            };
            let c = &v["items"][0];
            if status == 401 {
                return Ok(Err(("token", String::new())));
            }
            let id = c["id"].as_str().filter(|i| !i.is_empty());
            let (200, Some(id)) = (status, id) else {
                let why = youtube::profile_problem(status, &v);
                let reasons = youtube::error_reasons(&v);
                console_error!(
                    "YouTube channels.list failed ({status}, {why}): {} {}",
                    reasons.join(","),
                    v["error"]["message"].as_str().unwrap_or("")
                );
                return Ok(Err((why, reasons.into_iter().next().unwrap_or_default())));
            };
            let mut a = empty(id.into());
            a.name = s(&c["snippet"]["title"]);
            a.login = s(&c["snippet"]["customUrl"])
                .trim_start_matches('@')
                .to_string();
            a.avatar = s(&c["snippet"]["thumbnails"]["default"]["url"]);
            if c["statistics"]["hiddenSubscriberCount"].as_bool() != Some(true) {
                a.followers = c["statistics"]["subscriberCount"]
                    .as_str()
                    .and_then(|n| n.parse().ok());
            }
            a
        }
        _ => {
            let url = format!("{}?fields={}", tiktok::USER_URL, tiktok::USER_FIELDS);
            let Some((200, v)) = call(Method::Get, &url, token, None).await else {
                return unread();
            };
            let Some(t) = tiktok::profile(&v) else {
                return unread();
            };
            let mut a = empty(t.open_id);
            a.login = t.username;
            a.name = t.name;
            a.avatar = t.avatar;
            a.followers = t.followers;
            a
        }
    };
    let mut account = account;
    account.url = profile_url(p, &account.id, &account.login);
    Ok(Ok(account))
}

impl ChannelDo {
    fn platform_client(&self, p: Platform) -> Option<Client> {
        client(&self.env, p)
    }

    fn kick_auth(&self) -> String {
        kick_auth(&self.env)
    }

    pub(crate) fn kick_api(&self) -> String {
        kick_api(&self.env)
    }

    pub(crate) fn youtube_api(&self) -> String {
        youtube_api(&self.env)
    }

    /// The linked account on a platform, if any.
    pub(crate) fn linked(&self, p: Platform) -> Result<Option<LinkedAccount>> {
        let saved = self
            .config(&link_key(p))?
            .filter(|v| !v.is_empty())
            .and_then(|v| serde_json::from_str(&v).ok());
        if saved.is_some() || p != Platform::Twitch {
            return Ok(saved);
        }
        // A channel made with Twitch before Twitch was saved as a link like
        // the others: its key names the account. The next sign in saves it.
        let Some(id) = self
            .key()
            .and_then(|k| k.strip_prefix("twitch:").map(str::to_owned))
        else {
            return Ok(None);
        };
        let login = self.channel_login()?.unwrap_or_default();
        Ok(Some(LinkedAccount {
            platform: Platform::Twitch,
            url: profile_url(Platform::Twitch, &id, &login),
            id,
            name: login.clone(),
            login,
            avatar: String::new(),
            linked_at: 0,
            live: false,
            followers: None,
            needs_relink: false,
        }))
    }

    fn save_link(&self, a: &LinkedAccount) -> Result<()> {
        if self.linked(a.platform)?.is_none_or(|old| {
            old.id != a.id
                || old.needs_relink != a.needs_relink
                || (a.platform == Platform::Kick && a.live != old.live)
        }) {
            self.restart_timers(a.platform, now())?;
        }
        self.set_config(&link_key(a.platform), &serde_json::to_string(a)?)
    }

    fn tokens(&self, p: Platform) -> Result<Option<Tokens>> {
        let Some(v) = self.config(&tokens_key(p))?.filter(|v| !v.is_empty()) else {
            return Ok(None);
        };
        Ok(crate::util::SealKeys::from_env(&self.env)?
            .open(&v)
            .and_then(|s| serde_json::from_str(&s).ok()))
    }

    fn save_tokens(&self, p: Platform, t: &Tokens) -> Result<()> {
        let sealed =
            crate::util::SealKeys::from_env(&self.env)?.seal(&serde_json::to_string(t)?)?;
        self.set_config(&tokens_key(p), &sealed)
    }

    pub(crate) fn youtube_state(&self) -> Result<YoutubeState> {
        Ok(self
            .config("link_youtube_state")?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(crate) fn save_youtube_state(&self, s: &YoutubeState) -> Result<()> {
        self.set_config("link_youtube_state", &serde_json::to_string(s)?)
    }

    /// Every platform Moomu links to, for the dashboard and apps.
    pub(crate) fn platforms_view(&self) -> Result<Vec<PlatformView>> {
        let home = self.key().as_deref().and_then(home_platform);
        SHOWN
            .iter()
            .map(|&p| {
                let enabled = self.platform_on(p)?;
                let mut account = self.linked(p)?;
                if let Some(a) = &mut account {
                    a.live = enabled && self.link_live(a)?;
                }
                Ok(PlatformView {
                    platform: p,
                    label: p.label(),
                    ready: p == Platform::Twitch || self.platform_client(p).is_some(),
                    capabilities: capabilities(p),
                    account,
                    can_edit_title: p == Platform::Kick && self.kick_can_edit()?,
                    enabled,
                    home: home == Some(p),
                })
            })
            .collect()
    }

    /// Whether the streamer has `p` switched on (the default) on the
    /// Platforms page.
    pub(crate) fn platform_on(&self, p: Platform) -> Result<bool> {
        Ok(self
            .config(&format!("platform_off:{}", p.as_str()))?
            .as_deref()
            != Some("1"))
    }

    /// Switch `p` on or off, and tell open apps so they follow at once.
    async fn set_platform_on(&self, p: Platform, on: bool) -> Result<()> {
        if on != self.platform_on(p)? {
            self.restart_timers(p, now())?;
        }
        self.set_config(
            &format!("platform_off:{}", p.as_str()),
            if on { "0" } else { "1" },
        )?;
        if p == Platform::Youtube && on {
            // Look for a live stream again straight away.
            let mut s = self.youtube_state()?;
            s.next_at = 0;
            s.check_broadcast_at = 0;
            self.save_youtube_state(&s)?;
        }
        self.schedule().await?;
        let linked = if p == Platform::Twitch {
            self.broadcaster_id().is_some()
        } else {
            self.linked(p)?.is_some()
        };
        self.platforms_changed(p, linked && on);
        if !on {
            self.discord_reconcile().await?;
        }
        Ok(())
    }

    /// Keep the Twitch account behind this channel: the one it was made
    /// with, or one linked to a channel made with another platform. Its
    /// tokens stay with the account (see `account::Grant`).
    pub(crate) async fn twitch_link(&self, mut a: LinkedAccount) -> Result<()> {
        let Some(key) = self.key() else {
            return Err(Error::RustError("this channel has no key yet".into()));
        };
        let old = self.linked(Platform::Twitch)?;
        let changed = old.as_ref().is_none_or(|o| o.id != a.id);
        a.linked_at = old
            .as_ref()
            .filter(|o| !changed && o.linked_at > 0)
            .map_or_else(now, |o| o.linked_at);
        a.url = profile_url(Platform::Twitch, &a.id, &a.login);
        if home_platform(&key) != Some(Platform::Twitch) {
            if let Some(old) = old.filter(|o| o.id != a.id) {
                self.twitch_unlink_from(&key, &old.id).await?;
            }
            crate::directory_platform(&self.env, "put", Platform::Twitch, &a.id, &key).await?;
            crate::set_forward(&self.env, &a.id, &key).await?;
        }
        if changed {
            self.clear_twitch_grants()?;
        }
        self.save_link(&a)?;
        // An OAuth renewal can enable features even when the user ID stays the same.
        self.platforms_changed(Platform::Twitch, self.platform_on(Platform::Twitch)?);
        Ok(())
    }

    async fn twitch_unlink_from(&self, key: &str, id: &str) -> Result<()> {
        crate::directory_platform(&self.env, "remove", Platform::Twitch, id, key).await?;
        crate::set_forward(&self.env, id, "").await
    }

    /// A sign in with Kick or YouTube made this channel: keep its tokens
    /// and account as the channel's link and turn on its events.
    pub(crate) async fn adopt_link(&self, a: Adopt) -> Result<()> {
        let p = a.account.platform;
        let Some(key) = self.key() else {
            return Err(Error::RustError("this channel has no key yet".into()));
        };
        let mut account = a.account;
        crate::directory_platform(&self.env, "put", p, &account.id, &key).await?;
        account.linked_at = now();
        if p == Platform::Youtube {
            let same = self.linked(p)?.is_some_and(|old| old.id == account.id);
            let mut state = self.youtube_state()?;
            state.relink(same, account.linked_at);
            self.save_youtube_state(&state)?;
        }
        self.accept_link(&account, &a.tokens)?;
        self.platforms_changed(p, true);
        match p {
            Platform::Kick => {
                if let Err(m) = self.kick_subscribe(&a.tokens.access).await {
                    console_error!("Kick subscriptions for {key} failed: {m}");
                }
            }
            Platform::Youtube => self.schedule().await?,
            _ => {}
        }
        Ok(())
    }

    // Kick reports live status during linking as well as in webhooks.
    // YouTube maintains its own broadcast state. Only Twitch needs the log.
    fn link_live(&self, link: &LinkedAccount) -> Result<bool> {
        Ok(match link.platform {
            Platform::Twitch => self
                .live_session()?
                .is_some_and(|s| s.has(Platform::Twitch)),
            _ => link.live,
        })
    }

    /// The linked accounts that anyone may see, for the channel page.
    pub(crate) fn platforms_public(&self) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        for p in SHOWN {
            if !self.platform_on(p)? {
                continue;
            }
            if let Some(a) = self.linked(p)? {
                out.push(json!({
                    "platform": p,
                    "label": p.label(),
                    "login": a.login,
                    "name": a.name,
                    "url": a.url,
                    "live": self.link_live(&a)?,
                }));
            }
        }
        Ok(out)
    }

    /// Whether the saved Kick link lets the apps change the title.
    fn kick_can_edit(&self) -> Result<bool> {
        Ok(self
            .tokens(Platform::Kick)?
            .is_some_and(|t| kick::can_edit(&t.scope)))
    }

    /// Whether the saved Kick link lets Moomu make channel rewards.
    pub(crate) fn kick_can_reward(&self) -> Result<bool> {
        Ok(self
            .tokens(Platform::Kick)?
            .is_some_and(|t| kick::can_reward(&t.scope)))
    }

    /// Start a link: the platform's page to send the streamer to, and the
    /// nonce for the browser's [`LINK_COOKIE`]. `edits` also asks Kick to let
    /// the apps change the title, and `rewards` to let Moomu make channel
    /// rewards (and come back to the Point redeems page); linking again keeps
    /// both once they are allowed.
    pub(crate) fn link_start(
        &self,
        p: Platform,
        origin: &str,
        edits: bool,
        rewards: bool,
    ) -> Result<std::result::Result<(String, String), String>> {
        let Some(client) = self.platform_client(p) else {
            return Ok(Err(format!(
                "{} is not switched on for Moomu yet.",
                p.label()
            )));
        };
        let Some(key) = self.key() else {
            return Ok(Err("Open the dashboard once more, then try again.".into()));
        };
        let kick = p == Platform::Kick;
        let mut extra: Vec<&str> = Vec::new();
        if kick && (edits || self.kick_can_edit()?) {
            extra.push(kick::EDIT_SCOPE);
        }
        if kick && (rewards || self.kick_can_reward()?) {
            extra.push(kick::REWARDS_SCOPE);
        }
        let mut pending = Pending {
            platform: p,
            verifier: random_hex(32)?,
            state: moomu_core::platforms::link_state(&key, p, &random_hex(16)?),
            redirect: format!("{origin}/auth/{}/callback", p.as_str()),
            nonce: random_hex(16)?,
            at: now(),
            scope: String::new(),
            back: if kick && rewards {
                "redeems".into()
            } else {
                String::new()
            },
        };
        if kick {
            pending.scope = kick::scope_string();
            for s in &extra {
                pending.scope = format!("{} {s}", pending.scope);
            }
        }
        let challenge = pkce_challenge(&pending.verifier);
        let url = match p {
            Platform::Kick => kick::authorize_url(
                &self.kick_auth(),
                &client.id,
                &pending.redirect,
                &pending.state,
                &challenge,
                &extra,
            ),
            Platform::Youtube => {
                youtube::authorize_url(&client.id, &pending.redirect, &pending.state, &challenge)
            }
            // TikTok's web Login Kit has no PKCE.
            _ => tiktok::authorize_url(&client.id, &pending.redirect, &pending.state),
        };
        self.set_config("link_pending", &serde_json::to_string(&pending)?)?;
        Ok(Ok((url, pending.nonce)))
    }

    /// The platform sent the streamer back. Returns where to send them next.
    pub(crate) async fn link_callback(
        &self,
        code: &str,
        state: &str,
        nonce: &str,
    ) -> Result<String> {
        let pending: Option<Pending> = self
            .config("link_pending")?
            .and_then(|v| serde_json::from_str(&v).ok());
        let Some(pending) = pending.filter(|p| {
            crate::constant_time_eq(p.state.as_bytes(), state.as_bytes())
                && crate::constant_time_eq(p.nonce.as_bytes(), nonce.as_bytes())
                && now() - p.at < LINK_TTL_MS
        }) else {
            return Ok("/app/platforms?link=expired".into());
        };
        self.set_config("link_pending", "")?;
        let p = pending.platform;
        let fail = |why: &str| {
            format!(
                "/app/platforms?link=failed&platform={}&why={why}",
                p.as_str()
            )
        };
        // Google's reason code for a failure the dashboard has no words for,
        // kept to letters, digits and `_` so the link can carry nothing else.
        let fail_with = |why: &str, detail: &str| {
            let detail: String = detail
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                .take(40)
                .collect();
            if detail.is_empty() {
                fail(why)
            } else {
                format!("{}&detail={detail}", fail(why))
            }
        };
        let Some(client) = self.platform_client(p) else {
            return Ok(fail("off"));
        };
        let body = match p {
            Platform::Kick | Platform::Youtube => form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("client_id", &client.id),
                ("client_secret", &client.secret),
                ("redirect_uri", &pending.redirect),
                ("code_verifier", &pending.verifier),
            ]),
            _ => form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("client_key", &client.id),
                ("client_secret", &client.secret),
                ("redirect_uri", &pending.redirect),
            ]),
        };
        let mut tokens = match self.token_request(p, body, None).await? {
            Ok(t) => t,
            Err((why, detail)) => return Ok(fail_with(why, &detail)),
        };
        if tokens.scope.is_empty() {
            tokens.scope = pending.scope.clone();
        }
        if p == Platform::Youtube && !youtube::scope_granted(&tokens.scope) {
            console_error!(
                "YouTube link: Google granted only \"{}\", not the YouTube scope",
                tokens.scope
            );
            return Ok(fail("yt_scope"));
        }
        let mut account = match self.read_profile(p, &tokens.access).await? {
            Ok(a) => a,
            Err((why, detail)) => return Ok(fail_with(why, &detail)),
        };
        let Some(key) = self.key() else {
            return Ok(fail("channel"));
        };
        if home_platform(&key) == Some(p)
            && key.split_once(':').map(|(_, id)| id) != Some(account.id.as_str())
        {
            return Ok(fail("different"));
        }
        // Resolve ownership before changing the existing connection or credentials.
        if !crate::try_directory_platform(&self.env, "put", p, &account.id, &key).await? {
            return Ok(fail("taken"));
        }
        let previous = self.linked(p)?;
        if let Some(old) = &previous {
            if old.id != account.id {
                crate::directory_platform(&self.env, "remove", p, &old.id, &key).await?;
            }
        }
        account.linked_at = now();
        if p == Platform::Youtube {
            let same = previous.filter(|old| old.id == account.id);
            account.live = same.as_ref().is_some_and(|old| old.live);
            let mut state = self.youtube_state()?;
            state.relink(same.is_some(), account.linked_at);
            self.save_youtube_state(&state)?;
        }
        self.accept_link(&account, &tokens)?;
        self.platforms_changed(p, true);
        match p {
            Platform::Kick => {
                if let Err(m) = self.kick_subscribe(&tokens.access).await {
                    console_error!("Kick subscriptions for {key} failed: {m}");
                    return Ok(fail("events"));
                }
            }
            Platform::Youtube => self.schedule().await?,
            _ => {}
        }
        if p == Platform::Kick && kick::can_reward(&tokens.scope) {
            // Rewards waiting for this OK are made now.
            self.sync_redeems().await;
        }
        if pending.back == "redeems" {
            return Ok(format!("/app/redeems?link=done&platform={}", p.as_str()));
        }
        Ok(format!("/app/platforms?link=done&platform={}", p.as_str()))
    }

    /// Ask a platform's token endpoint. Saves nothing; keeps the old
    /// refresh token when the answer has none. `Ok(None)` when it could not
    /// be asked or said no; [`Self::token_answer`] tells the two apart.
    /// `Err` holds why, as a code the dashboard explains (see
    /// [`moomu_core::platforms::token_problem`]) and the platform's own error.
    async fn token_request(
        &self,
        p: Platform,
        body: String,
        old_refresh: Option<&str>,
    ) -> Result<std::result::Result<Tokens, (&'static str, String)>> {
        Ok(match self.token_answer(p, body, old_refresh).await? {
            Answer::Tokens(t) => Ok(t),
            Answer::Refused(e) => Err((moomu_core::platforms::token_problem(&e), e)),
            Answer::Limited(limit, _) => Err((limit.code(), String::new())),
            Answer::Unreachable(_) => Err(("token", String::new())),
        })
    }

    async fn token_answer(
        &self,
        p: Platform,
        body: String,
        old_refresh: Option<&str>,
    ) -> Result<Answer> {
        token_answer_env(&self.env, p, body, old_refresh).await
    }

    /// A working access token for a linked platform. `fresh` renews it even
    /// when it has not run out, because the platform just refused it.
    ///
    /// One renewal of a platform's token runs at a time, and a request that
    /// arrives meanwhile uses the token it brings: Kick's refresh tokens
    /// work once, so two renewals at the same moment would end the link. A
    /// renewal that gets no answer leaves the link as it is; only the
    /// platform saying no marks it as needing a new sign in.
    pub(crate) async fn platform_access(&self, p: Platform, fresh: bool) -> Result<Option<String>> {
        Ok(self.platform_tokens(p, fresh).await?.map(|t| t.access))
    }

    async fn platform_tokens(&self, p: Platform, fresh: bool) -> Result<Option<Tokens>> {
        let Some(owner) = self.linked(p)?.filter(|a| !a.needs_relink) else {
            return Ok(None);
        };
        let turn = format!("platform:{}", p.as_str());
        crate::util::wait_turn(&self.refreshing, &turn).await;
        if self.refreshing.borrow().contains(&turn)
            || !self.same_link(&owner)?
            || self.linked(p)?.is_some_and(|a| a.needs_relink)
        {
            return Ok(None);
        }
        let Some(t) = self.tokens(p)? else {
            self.set_needs_relink(p, true)?;
            return Ok(None);
        };
        // Renewed in the last half minute (by another request, or just now):
        // that token is as fresh as a renewal would give.
        let just_renewed = t.at > 0 && now() - t.at < 30_000;
        if !t.access.is_empty() && t.exp.saturating_sub(now()) > 120_000 && (!fresh || just_renewed)
        {
            return Ok(Some(t));
        }
        let Some(client) = self.platform_client(p) else {
            return Ok(None);
        };
        let usable = !fresh && !t.access.is_empty() && t.exp > now();
        if t.refresh.is_empty() {
            if usable {
                return Ok(Some(t));
            }
            self.set_needs_relink(p, true)?;
            return Ok(None);
        }
        let pause = recovery::renewal_key(p);
        if self.retry_at(&pause)? > now() {
            return Ok(usable.then_some(t));
        }
        let _turn = crate::util::Turn::take(&self.refreshing, &turn);
        let body = match p {
            Platform::Tiktok => form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &t.refresh),
                ("client_key", &client.id),
                ("client_secret", &client.secret),
            ]),
            _ => form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &t.refresh),
                ("client_id", &client.id),
                ("client_secret", &client.secret),
            ]),
        };
        let answer = self.token_answer(p, body, Some(&t.refresh)).await?;
        // A link can be replaced or revoked while OAuth is in flight. Never
        // install the old account's credentials over the new grant.
        if !self.same_link(&owner)? || self.tokens(p)?.as_ref() != Some(&t) {
            return Ok(None);
        }
        match answer {
            Answer::Tokens(mut new) => {
                if new.scope.is_empty() {
                    new.scope = t.scope;
                }
                self.save_tokens(p, &new)?;
                self.set_needs_relink(p, false)?;
                self.connection_recovered(p, &pause)?;
                Ok(Some(new))
            }
            Answer::Limited(limit, retry) => {
                let delay = if limit == youtube::ApiLimit::Daily {
                    retry.max(youtube::next_quota_reset_ms(now()).saturating_sub(now()))
                } else {
                    retry
                };
                self.defer_connection(p, &pause, delay)?;
                Ok((usable && t.exp > now()).then_some(t))
            }
            Answer::Unreachable(retry) => {
                self.defer_connection(p, &pause, retry)?;
                Ok((usable && t.exp > now()).then_some(t))
            }
            Answer::Refused(_) => {
                self.set_config(&pause, "")?;
                self.set_needs_relink(p, true)?;
                Ok(None)
            }
        }
    }

    /// `GET /v1/channels/{key}/platforms/{p}/token`, for Moomu Chat and
    /// Moomu Control only (the owner's API token): a working access token for
    /// Twitch or a linked Kick or YouTube account, which Moomu renews. The apps never
    /// hold a refresh token, so they never lose the sign in when one runs
    /// out or two copies renew at once.
    pub(crate) async fn app_platform_token(&self, platform: &str, fresh: bool) -> Result<Response> {
        let site = self
            .site()
            .ok()
            .flatten()
            .unwrap_or_else(|| "https://moomu.live".into());
        let needs = |code: &str, url: String, words: &str| -> Result<Response> {
            Ok(Response::from_json(&serde_json::json!({
                "error": code,
                "url": url,
                "message": words,
            }))?
            .with_status(409))
        };
        if let Some(p) = Platform::parse(platform).filter(|p| Platform::SWITCHABLE.contains(p)) {
            if !self.platform_on(p)? {
                return needs(
                    "platform_off",
                    format!("{site}/app/platforms"),
                    &format!(
                        "{} is switched off on Moomu. Switch it on on the Platforms page to use it here.",
                        p.label()
                    ),
                );
            }
        }
        match platform {
            "twitch" => {
                if self.broadcaster_id().is_none() {
                    return needs(
                        "not_linked",
                        format!("{site}/app/platforms?connect=twitch"),
                        "Link Twitch on Moomu once, and Moomu keeps the apps signed in to it.",
                    );
                }
                let client_id = self.var("TWITCH_CLIENT_ID").unwrap_or_default();
                let Ok(result) = self.app_token(fresh).await else {
                    return Response::error(
                        "Twitch sign-in is temporarily unavailable. Try again later.",
                        503,
                    );
                };
                match result {
                    Ok((token, until)) => Response::from_json(&serde_json::json!({
                        "platform": "twitch",
                        "accessToken": token,
                        "clientId": client_id,
                        "userId": self.broadcaster_id().unwrap_or_default(),
                        // The apps need the login too when the channel was made
                        // with another platform, so its key does not name Twitch.
                        "login": self
                            .linked(Platform::Twitch)?
                            .map(|a| a.login)
                            .filter(|l| !l.is_empty()),
                        "expiresAt": until / 1000,
                    })),
                    Err(crate::grants::Permission::Expired) => needs(
                        "needs_permission",
                        crate::grants::reconnect_url(&site, "apps"),
                        "Twitch stopped accepting Moomu's permission for the apps. Allow it again on Twitch.",
                    ),
                    Err(_) => needs(
                        "needs_permission",
                        crate::grants::reconnect_url(&site, "apps"),
                        "Allow Moomu Chat and Moomu Control on Twitch once, and Moomu keeps them signed in.",
                    ),
                }
            }
            "kick" | "youtube" => {
                let p = if platform == "kick" {
                    Platform::Kick
                } else {
                    Platform::Youtube
                };
                let label = p.label();
                let platforms = format!("{site}/app/platforms?connect={platform}");
                let Some(account) = self.linked(p)? else {
                    return needs(
                        "not_linked",
                        platforms,
                        &format!(
                            "Link {label} on Moomu once, and Moomu keeps the apps signed in to it."
                        ),
                    );
                };
                let client = self.platform_client(p).map(|c| c.id).unwrap_or_default();
                match self.platform_tokens(p, fresh).await? {
                    Some(t) => Response::from_json(&serde_json::json!({
                        "platform": platform,
                        "accessToken": t.access,
                        "clientId": client,
                        "userId": account.id,
                        "login": account.login,
                        "name": account.name,
                        "avatar": account.avatar,
                        "scopes": t.scope.split_whitespace().collect::<Vec<_>>(),
                        "expiresAt": t.exp / 1000,
                    })),
                    // Kick refused the renewal: the link is marked for linking again.
                    None if self.linked(p)?.is_some_and(|a| a.needs_relink) => needs(
                        "needs_relink",
                        platforms,
                        &format!("{label} stopped accepting Moomu's sign-in. Link {label} again on Moomu."),
                    ),
                    // It could not be reached. Nothing is lost: ask again later.
                    None => Response::error(format!("{label} could not be reached. Try again soon."), 503),
                }
            }
            _ => Response::error("Not found", 404),
        }
    }

    fn set_needs_relink(&self, p: Platform, needs: bool) -> Result<()> {
        if let Some(mut a) = self.linked(p)? {
            if a.needs_relink != needs {
                a.needs_relink = needs;
                self.save_link(&a)?;
                self.platforms_changed(p, !needs && self.platform_on(p)?);
                if needs {
                    self.connection_diagnostic(
                        p,
                        false,
                        "Sign-in expired",
                        "Reconnect this account in Connections to restore access.",
                    );
                }
            }
        }
        Ok(())
    }

    /// Call a platform's API as the streamer, with a new access token once
    /// if the saved one is turned down.
    pub(crate) async fn platform_api(
        &self,
        p: Platform,
        method: Method,
        url: &str,
        body: Option<&Value>,
    ) -> Result<Option<(u16, Value)>> {
        Ok(self
            .platform_reply(p, method, url, body)
            .await?
            .map(ApiReply::pair))
    }

    /// Public uploads use the linked YouTube account independently of live chat.
    pub(crate) async fn youtube_uploads(&self, ids: &[String]) -> Result<Option<(u16, Value)>> {
        let url = format!(
            "{}/videos?part=snippet,status,liveStreamingDetails&id={}",
            self.youtube_api(),
            ids.join(",")
        );
        Ok(self
            .platform_request(Platform::Youtube, Method::Get, &url, None, true)
            .await?
            .map(ApiReply::pair))
    }

    async fn platform_reply(
        &self,
        p: Platform,
        method: Method,
        url: &str,
        body: Option<&Value>,
    ) -> Result<Option<ApiReply>> {
        self.platform_request(p, method, url, body, false).await
    }

    async fn platform_request(
        &self,
        p: Platform,
        method: Method,
        url: &str,
        body: Option<&Value>,
        uploads: bool,
    ) -> Result<Option<ApiReply>> {
        let Some(owner) = self.linked(p)? else {
            return Ok(None);
        };
        let chat_id = if p == Platform::Youtube {
            let state = self.youtube_state()?;
            if let Some(reply) = state.paused_reply(now()) {
                return Ok(Some(reply));
            }
            url.contains("/liveChat/").then_some(state.live_chat_id)
        } else {
            None
        };
        let mut refused = None;
        for fresh in [false, true] {
            let Some(token) = self.platform_access(p, fresh).await? else {
                return Ok(None);
            };
            let enabled = if uploads {
                self.discord_settings()?.videos
            } else {
                self.platform_on(p)?
            };
            if !self.same_link(&owner)? || !enabled {
                return Ok(None);
            }
            if let Some((previous, reply)) = refused.take() {
                if token == previous {
                    return Ok(reply);
                }
            }
            let got = if p == Platform::Youtube {
                self.youtube_request(method.clone(), url, &token, body, chat_id.as_deref())
                    .await?
            } else if p == Platform::Kick {
                self.kick_request(method.clone(), url, &token, body).await?
            } else {
                call_with_headers(method.clone(), url, &token, body).await
            };
            if fresh || !matches!(got, Some(ApiReply { status: 401, .. })) {
                return Ok(got);
            }
            refused = Some((token, got));
        }
        Ok(None)
    }

    /// Recheck the shared pause and target after token renewal, which can
    /// yield long enough for another request to close or replace this chat.
    async fn youtube_request(
        &self,
        method: Method,
        url: &str,
        token: &str,
        body: Option<&Value>,
        chat_id: Option<&str>,
    ) -> Result<Option<ApiReply>> {
        let state = self.youtube_state()?;
        if let Some(reply) = state.paused_reply(now()) {
            return Ok(Some(reply));
        }
        if let Some(id) = chat_id {
            if id.is_empty()
                || state.live_chat_id != id
                || (method != Method::Get && state.broadcast_id.is_empty())
                || state.daily
                || !self.platform_on(Platform::Youtube)?
            {
                return Ok(None);
            }
        }
        let reply = call_with_headers(method, url, token, body).await;
        if let Some(r) = &reply {
            self.record_youtube_reply(r.status, &r.body, r.retry_after_ms, chat_id)?;
        }
        Ok(reply)
    }

    /// Always merge into current durable state. A send, viewer count or
    /// verification can encounter the limit before the chat reader does.
    pub(crate) fn record_youtube_reply(
        &self,
        status: u16,
        body: &Value,
        retry_after_ms: i64,
        chat_id: Option<&str>,
    ) -> Result<()> {
        if status < 400 {
            return Ok(());
        }
        let received = now();
        let mut s = self.youtube_state()?;
        let paused = s.limited_until > received;
        if s.defer_limited(received, status, body, retry_after_ms) {
            self.save_youtube_state(&s)?;
            if !paused {
                self.connection_diagnostic(
                    Platform::Youtube,
                    false,
                    "YouTube requests paused",
                    if s.daily {
                        "The daily quota is used up. Moomu will retry after the reset."
                    } else {
                        "Moomu will retry after the pause and keep the current chat position."
                    },
                );
            }
        } else if chat_id.is_some_and(|id| !id.is_empty() && id == s.live_chat_id)
            && youtube::error_reasons(body).iter().any(|reason| {
                matches!(
                    reason.as_str(),
                    "liveChatEnded" | "liveChatDisabled" | "liveChatNotFound"
                )
            })
        {
            s.close_chat(received, youtube::OFFLINE_CHECK_MS * 3);
            self.save_youtube_state(&s)?;
        }
        Ok(())
    }

    /// The account behind a new token.
    /// The signed in account, or why it could not be read: a code the
    /// dashboard explains and, for `profile`, the platform's own reason.
    async fn read_profile(
        &self,
        p: Platform,
        token: &str,
    ) -> Result<std::result::Result<LinkedAccount, (&'static str, String)>> {
        read_profile_env(&self.env, p, token, Some(self)).await
    }

    /// Read the profile again (name, picture, followers, live) and, on Kick,
    /// make sure Moomu still gets the channel's events.
    pub(crate) async fn link_refresh(
        &self,
        p: Platform,
    ) -> Result<std::result::Result<(), String>> {
        let Some(old) = self.linked(p)? else {
            return Ok(Err(format!("{} is not linked.", p.label())));
        };
        if !self.platform_on(p)? {
            return Ok(Err(format!(
                "Turn on {} in Connections before checking it.",
                p.label()
            )));
        }
        if p == Platform::Kick
            && self
                .retry_at(recovery::KICK_EVENTS)?
                .max(self.retry_at(recovery::KICK_API)?)
                > now()
        {
            return Ok(Err(
                "Kick requests are paused. Wait for the pause to end before checking again.".into(),
            ));
        }
        if p == Platform::Youtube {
            let state = self.youtube_state()?;
            if state.limited_until > now() {
                return Ok(Err(if state.daily {
                    YOUTUBE_DAILY
                } else {
                    YOUTUBE_RATE
                }
                .into()));
            }
        }
        let mut rejected = None;
        let (mut a, token) = loop {
            let Some(token) = self.platform_access(p, rejected.is_some()).await? else {
                if self.linked(p)?.is_some_and(|account| account.needs_relink) {
                    return Ok(Err(format!("Reconnect {} to restore access.", p.label())));
                }
                return Ok(Err(format!(
                    "{} couldn’t refresh the connection. Try again after the pause.",
                    p.label()
                )));
            };
            if rejected.as_ref() == Some(&token) {
                return Ok(Err(format!(
                    "{} did not accept the sign-in. Check again in a minute.",
                    p.label()
                )));
            }
            let profile = self.read_profile(p, &token).await?;
            if !self.same_link(&old)? || !self.platform_on(p)? {
                return Ok(Err(
                    "The connection changed while checking. Reload Connections.".into(),
                ));
            }
            match profile {
                Ok(account) if account.id == old.id => break (account, token),
                Ok(_) => return Ok(Err(format!("{} returned a different account. Reconnect the original account in Connections.", p.label()))),
                Err(("token", _)) if rejected.is_none() => rejected = Some(token),
                Err(("yt_quota", _)) => return Ok(Err(YOUTUBE_DAILY.into())),
                Err(("yt_rate", _)) => return Ok(Err(YOUTUBE_RATE.into())),
                Err(("scopes" | "yt_scope", _)) => return Ok(Err(format!("Reconnect {} and allow the requested permissions.", p.label()))),
                Err(_) => return Ok(Err(format!("{} couldn’t confirm your profile. Your saved connection is unchanged. Try again later.", p.label()))),
            }
        };
        a.linked_at = old.linked_at;
        if let Some(current) = self.linked(p)? {
            if current.needs_relink {
                return Ok(Err(format!("Reconnect {} to restore access.", p.label())));
            }
            if p == Platform::Youtube || current.live != old.live {
                a.live = current.live;
            }
        }
        self.save_link(&a)?;
        if p == Platform::Kick {
            if let Err(m) = self.kick_subscribe(&token).await {
                return Ok(Err(m));
            }
        }
        if p == Platform::Youtube {
            let mut s = self.youtube_state()?;
            s.next_at = now();
            s.check_broadcast_at = 0;
            self.save_youtube_state(&s)?;
            self.schedule().await?;
        }
        Ok(Ok(()))
    }

    /// Unlink: revoke Moomu's tokens where the platform allows it and forget
    /// them.
    pub(crate) async fn unlink(&self, p: Platform) -> Result<()> {
        let account = self.linked(p)?;
        if let (Some(t), Some(client)) = (self.tokens(p)?, self.platform_client(p)) {
            match p {
                Platform::Kick => {
                    // Stop the webhooks first; revoking may not.
                    let api = self.kick_api();
                    if let Some((200, v)) = call(
                        Method::Get,
                        &format!("{api}/events/subscriptions"),
                        &t.access,
                        None,
                    )
                    .await
                    {
                        let ids: Vec<String> = v["data"]
                            .as_array()
                            .map(|a| {
                                a.iter()
                                    .filter(|s| {
                                        account
                                            .as_ref()
                                            .is_some_and(|a| kick_owner_matches(s, &a.id))
                                    })
                                    .filter(|s| {
                                        kick::EVENTS
                                            .iter()
                                            .any(|(name, _)| kick_event_name(s) == Some(*name))
                                    })
                                    .filter_map(|s| s["id"].as_str().map(String::from))
                                    .collect()
                            })
                            .unwrap_or_default();
                        if !ids.is_empty()
                            && account.as_ref().map(|a| self.same_link(a)).transpose()?
                                == Some(true)
                        {
                            let q = ids
                                .iter()
                                .map(|i| format!("id={}", moomu_core::auth::encode(i)))
                                .collect::<Vec<_>>()
                                .join("&");
                            let _ = call(
                                Method::Delete,
                                &format!("{api}/events/subscriptions?{q}"),
                                &t.access,
                                None,
                            )
                            .await;
                        }
                    }
                    let _ = post_form(
                        &format!(
                            "{}/oauth/revoke?{}",
                            self.kick_auth(),
                            form(&[("token", &t.access), ("token_hint_type", "access_token")])
                        ),
                        String::new(),
                    )
                    .await;
                }
                Platform::Youtube => {
                    let token = if t.refresh.is_empty() {
                        &t.access
                    } else {
                        &t.refresh
                    };
                    let _ = post_form(
                        "https://oauth2.googleapis.com/revoke",
                        form(&[("token", token)]),
                    )
                    .await;
                }
                _ => {
                    let _ = post_form(
                        tiktok::REVOKE_URL,
                        form(&[
                            ("client_key", &client.id),
                            ("client_secret", &client.secret),
                            ("token", &t.access),
                        ]),
                    )
                    .await;
                }
            }
        }
        if let (Some(a), Some(key)) = (account, self.key()) {
            if !self.same_link(&a)? {
                return Ok(());
            }
            crate::directory_platform(&self.env, "remove", p, &a.id, &key).await?;
            if !self.same_link(&a)? {
                return Ok(());
            }
        }
        self.set_config(&link_key(p), "")?;
        self.set_config(&tokens_key(p), "")?;
        self.restart_timers(p, now())?;
        self.platforms_changed(p, false);
        self.discord_reconcile().await?;
        if p == Platform::Youtube {
            let mut state = self.youtube_state()?;
            state.relink(false, now());
            self.save_youtube_state(&state)?;
            self.schedule().await?;
        }
        Ok(())
    }

    /// Tell open feeds (Moomu Chat, Moomu Control) that `p` was linked or
    /// unlinked, so they follow at once instead of at their next launch.
    fn platforms_changed(&self, p: Platform, linked: bool) {
        let frame = ServerFrame::Platforms {
            platform: p.as_str().to_string(),
            linked,
        };
        let Ok(text) = serde_json::to_string(&frame) else {
            return;
        };
        for ws in self.sockets(Role::Feed) {
            let _ = ws.send_with_str(&text);
        }
    }

    /// Ask Kick to send this channel's events to Moomu's webhook.
    async fn kick_subscribe(&self, token: &str) -> std::result::Result<(), String> {
        if self.reconcile_kick_events(token).await.unwrap_or(false) {
            Ok(())
        } else {
            Err("Kick couldn’t confirm event delivery. Choose Check again in Connections after the pause.".into())
        }
    }

    /// Serialize read-before-write repairs. An absent or unreadable list is
    /// never evidence that Kick has no subscriptions. After an ambiguous
    /// write, a new check must start with a fresh list, never replay the POST.
    async fn reconcile_kick_events(&self, token: &str) -> Result<bool> {
        use recovery::{KICK_API, KICK_EVENTS};
        let p = Platform::Kick;
        crate::util::wait_turn(&self.refreshing, KICK_EVENTS).await;
        if self.refreshing.borrow().contains(KICK_EVENTS)
            || self.retry_at(KICK_EVENTS)?.max(self.retry_at(KICK_API)?) > now()
        {
            return Ok(false);
        }
        let Some(owner) = self.linked(p)? else {
            return Ok(false);
        };
        if self.tokens(p)?.is_none_or(|t| t.access != token) {
            return Ok(false);
        }
        let _turn = crate::util::Turn::take(&self.refreshing, KICK_EVENTS);
        let url = format!("{}/events/subscriptions", self.kick_api());
        let listed = call_with_headers(Method::Get, &url, token, None).await;
        if !self.same_link(&owner)? {
            return Ok(false);
        }
        let Some(have) = listed
            .as_ref()
            .filter(|r| r.status == 200)
            .and_then(|r| r.body["data"].as_array())
            .filter(|rows| rows.iter().all(|row| kick_event_name(row).is_some()))
        else {
            self.defer_connection(p, KICK_EVENTS, listed.map_or(0, |r| r.retry_after_ms))?;
            return Ok(false);
        };
        let events: Vec<Value> = kick::EVENTS
            .iter()
            .filter(|(name, _)| {
                !have.iter().any(|row| {
                    kick_owner_matches(row, &owner.id) && kick_event_name(row) == Some(*name)
                })
            })
            .map(|(name, version)| json!({ "name": name, "version": version }))
            .collect();
        if !events.is_empty() {
            if self.retry_at(KICK_API)? > now() || self.tokens(p)?.is_none_or(|t| t.access != token)
            {
                self.defer_connection(p, KICK_EVENTS, 0)?;
                return Ok(false);
            }
            let body = json!({ "events": events, "method": "webhook" });
            let created = call_with_headers(Method::Post, &url, token, Some(&body)).await;
            if !self.same_link(&owner)? {
                return Ok(false);
            }
            let confirmed = created
                .as_ref()
                .filter(|r| (200..300).contains(&r.status))
                .and_then(|r| r.body["data"].as_array())
                .is_some_and(|rows| {
                    events.iter().all(|event| {
                        rows.iter().any(|row| {
                            kick_owner_matches(row, &owner.id)
                                && kick_event_name(row) == event["name"].as_str()
                                && (row["error"].is_null() || row["error"] == "")
                        })
                    })
                });
            if !confirmed {
                self.defer_connection(p, KICK_EVENTS, created.map_or(0, |r| r.retry_after_ms))?;
                return Ok(false);
            }
        }
        self.connection_recovered(p, KICK_EVENTS)?;
        Ok(true)
    }

    /// Note live status from a platform's own event.
    pub(crate) fn note_platform_live(&self, e: &Event) -> Result<()> {
        let live = match e.raw_type.as_str() {
            "kick.stream.online" | "youtube.stream.online" => true,
            "kick.stream.offline" | "youtube.stream.offline" => false,
            _ => return Ok(()),
        };
        if let Some(mut a) = self.linked(e.platform)? {
            if a.live != live {
                a.live = live;
                self.save_link(&a)?;
            }
        }
        Ok(())
    }

    /// Send a chat line on Kick or YouTube. `parent` is the message it
    /// answers, which Kick shows as a reply.
    pub(crate) async fn platform_say(
        &self,
        p: Platform,
        shared_bot: bool,
        text: &str,
        parent: Option<&str>,
    ) -> Result<bool> {
        if !self.platform_on(p)? {
            return Ok(false);
        }
        let Some(account) = self.linked(p)? else {
            return Ok(false);
        };
        let got = match p {
            Platform::Kick => {
                let mut body = json!({
                    "content": text,
                    // `bot` posts as the Kick account that owns Moomu's Kick
                    // app, like MoomuBot on Twitch.
                    "type": if shared_bot { "bot" } else { "user" },
                });
                if let Ok(id) = account.id.parse::<u64>() {
                    body["broadcaster_user_id"] = json!(id);
                }
                if let Some(m) = parent.filter(|m| !m.is_empty()) {
                    body["reply_to_message_id"] = json!(m);
                }
                let url = format!("{}/chat", self.kick_api());
                self.platform_api(p, Method::Post, &url, Some(&body))
                    .await?
            }
            Platform::Youtube => {
                let s = self.youtube_state()?;
                if s.live_chat_id.is_empty()
                    || s.broadcast_id.is_empty()
                    || s.limited_until > now()
                    || s.daily
                    || s.check_broadcast_at == 0
                {
                    return Ok(false);
                }
                let body = youtube::insert_body(&s.live_chat_id, text);
                let url = format!("{}/liveChat/messages?part=snippet", self.youtube_api());
                self.platform_api(p, Method::Post, &url, Some(&body))
                    .await?
            }
            _ => return Ok(false),
        };
        match got {
            Some((200..=299, v)) if p == Platform::Kick && v["data"]["is_sent"] == false => {
                console_error!("Kick declined the chat message");
            }
            Some((200..=299, _)) => return Ok(true),
            Some((status, v)) => {
                console_error!("{} did not send the bot's reply ({status}): {v}", p.label())
            }
            None => console_error!("{} did not send the bot's reply: no access", p.label()),
        }
        Ok(false)
    }

    /// Delete a line, time out or ban its sender on Kick or YouTube. `Err`
    /// is worded for the moderation log.
    pub(crate) async fn platform_moderate(
        &self,
        e: &Event,
        action: ModAction,
        reason: &str,
    ) -> Result<std::result::Result<Option<String>, String>> {
        let p = e.platform;
        let Some(account) = self.linked(p)? else {
            return Ok(Err(format!("{} is not linked.", p.label())));
        };
        let message_id = e
            .chat
            .as_ref()
            .map(|c| c.message_id.clone())
            .unwrap_or_default();
        let user = e
            .actor
            .as_ref()
            .map(|a| Platform::native_user_id(&a.id).to_string())
            .unwrap_or_default();
        if user.is_empty()
            || user == account.id
            || (matches!(action, ModAction::Delete) && message_id.is_empty())
        {
            return Ok(Err("The message could not be identified.".into()));
        }
        let got = match p {
            Platform::Kick => {
                let api = self.kick_api();
                match action {
                    ModAction::Delete => {
                        let url = format!("{api}/chat/{}", moomu_core::auth::encode(&message_id));
                        self.platform_api(p, Method::Delete, &url, None).await?
                    }
                    ModAction::Timeout(_) | ModAction::Ban => {
                        let (Ok(broadcaster), Ok(viewer)) =
                            (account.id.parse::<u64>(), user.parse::<u64>())
                        else {
                            return Ok(Err("The Kick account could not be identified.".into()));
                        };
                        let mut body = json!({
                            "broadcaster_user_id": broadcaster,
                            "user_id": viewer,
                            "reason": clip(reason, 100),
                        });
                        if let ModAction::Timeout(seconds) = action {
                            // Kick counts timeouts in minutes, 1 to 10,080.
                            body["duration"] = json!(seconds.div_ceil(60).clamp(1, 10_080));
                        }
                        let url = format!("{api}/moderation/bans");
                        self.platform_api(p, Method::Post, &url, Some(&body))
                            .await?
                    }
                }
            }
            Platform::Youtube => {
                let api = self.youtube_api();
                let s = self.youtube_state()?;
                if let Some(reply) = s.paused_reply(now()) {
                    return Ok(Err(youtube_limit_message(reply.status, &reply.body)
                        .unwrap_or_else(|| YOUTUBE_RATE.into())));
                }
                if s.live_chat_id.is_empty()
                    || s.broadcast_id.is_empty()
                    || s.daily
                    || s.check_broadcast_at == 0
                    || e.raw["snippet"]["liveChatId"]
                        .as_str()
                        .is_some_and(|id| id != s.live_chat_id)
                {
                    return Ok(Err("This YouTube chat is no longer active.".into()));
                }
                match action {
                    ModAction::Delete => {
                        let url = format!(
                            "{api}/liveChat/messages?id={}",
                            moomu_core::auth::encode(&message_id)
                        );
                        self.platform_api(p, Method::Delete, &url, None).await?
                    }
                    ModAction::Timeout(seconds) => {
                        let body = youtube::ban_body(&s.live_chat_id, &user, Some(seconds));
                        let url = format!("{api}/liveChat/bans?part=snippet");
                        self.platform_api(p, Method::Post, &url, Some(&body))
                            .await?
                    }
                    ModAction::Ban => {
                        let body = youtube::ban_body(&s.live_chat_id, &user, None);
                        let url = format!("{api}/liveChat/bans?part=snippet");
                        self.platform_api(p, Method::Post, &url, Some(&body))
                            .await?
                    }
                }
            }
            _ => return Ok(Err("Moomu cannot moderate there.".into())),
        };
        if p == Platform::Youtube {
            if let Some(msg) = got
                .as_ref()
                .and_then(|(status, v)| youtube_limit_message(*status, v))
            {
                return Ok(Err(msg));
            }
        }
        Ok(match got {
            Some((200..=299, v)) => Ok(
                if p == Platform::Youtube && matches!(action, ModAction::Ban) {
                    v["id"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                } else {
                    None
                },
            ),
            Some((401 | 403, _)) => Err(format!(
                "{} did not allow it. Link {} again on the Platforms page.",
                p.label(),
                p.label()
            )),
            Some((status, _)) => Err(format!("{} answered {status}.", p.label())),
            None => Err(format!("{} did not answer.", p.label())),
        })
    }

    /// Both the desktop reader and the alarm must respect an OAuth pause,
    /// independently of the Data API's chat cursor and quota deadline.
    pub(crate) fn youtube_auth_ready_at(&self) -> Result<Option<i64>> {
        let p = Platform::Youtube;
        if !self.platform_on(p)? || self.platform_client(p).is_none() {
            return Ok(None);
        }
        Ok(Some(self.retry_at(&recovery::renewal_key(p))?))
    }

    /// When the YouTube poller wants to run next.
    pub(crate) fn next_youtube_at(&self) -> Result<Option<i64>> {
        let Some(auth_ready) = self.youtube_auth_ready_at()? else {
            return Ok(None);
        };
        if self
            .linked(Platform::Youtube)?
            .is_none_or(|a| a.needs_relink)
        {
            return Ok(None);
        }
        Ok(Some(self.youtube_state()?.due().max(auth_ready)))
    }

    /// Read YouTube live chat, or check whether the streamer went live.
    pub(crate) async fn run_youtube(&self, alarm_time: i64) -> Result<()> {
        self.read_youtube_due(alarm_time, false).await
    }

    pub(crate) async fn read_youtube_due(&self, alarm_time: i64, interactive: bool) -> Result<()> {
        let Some(at) = self.next_youtube_at()? else {
            return Ok(());
        };
        if at > alarm_time
            || (!interactive && self.youtube_feed.borrow().alarm_at(at, alarm_time) > alarm_time)
        {
            return Ok(());
        }
        let mut s = self.youtube_state()?;
        let api = self.youtube_api();
        let Some(owner) = self.linked(Platform::Youtube)? else {
            return Ok(());
        };
        let still_linked = || -> Result<bool> {
            Ok(self.platform_on(Platform::Youtube)?
                && self
                    .linked(Platform::Youtube)?
                    .is_some_and(|a| a.id == owner.id && a.linked_at == owner.linked_at))
        };
        // Move the alarm before yielding to a token request or the network.
        // A failed operation cannot spin the alarm, and a late reply cannot
        // overwrite a newer read, manual refresh, relink or chat shutdown.
        // The streaming path can also spend time renewing credentials.
        let lease = now().saturating_add(if interactive {
            45_000
        } else {
            youtube::MIN_POLL_MS * 2
        });
        s.next_at = lease;
        self.save_youtube_state(&s)?;
        if s.daily || s.live_chat_id.is_empty() || s.check_broadcast_at <= alarm_time {
            // Chat may be disabled, or return an error while the broadcast
            // is still live. Only the broadcast endpoint decides visibility.
            let url = format!(
                "{api}/liveBroadcasts?part=id,snippet,status&broadcastStatus=active&broadcastType=all&maxResults=50"
            );
            let got = self
                .platform_reply(Platform::Youtube, Method::Get, &url, None)
                .await?;
            if !still_linked()? {
                return Ok(());
            }
            let now = now();
            s = self.youtube_state()?;
            if s.next_at != lease || s.limited_until > now {
                return Ok(());
            }
            s.check_broadcast_at = now + youtube::OFFLINE_CHECK_MS;
            s.next_at = if s.daily || s.live_chat_id.is_empty() {
                s.check_broadcast_at
            } else {
                now.max(s.poll_after).min(s.check_broadcast_at)
            };
            match got.map(ApiReply::pair) {
                Some((200, v)) if v["items"].is_array() => {
                    if let Some(b) = youtube::public_broadcast(&v, &owner.id, &s.broadcast_id) {
                        let id = b["id"].as_str().unwrap_or_default();
                        let changed = s.broadcast_id != id;
                        let title = b["snippet"]["title"].as_str().unwrap_or_default();
                        let renamed = s.title != title;
                        if changed {
                            s.retry_chat_at = 0;
                        }
                        let chat = if now >= s.retry_chat_at {
                            b["snippet"]["liveChatId"].as_str().unwrap_or_default()
                        } else {
                            ""
                        };
                        s.broadcast_id = id.into();
                        s.title = title.into();
                        s.select_chat(chat, now);
                        self.save_youtube_state(&s)?;
                        self.youtube_lifecycle(true, changed).await?;
                        if renamed && !changed {
                            self.discord_refresh(
                                Platform::Youtube,
                                &json!({"title":title,"broadcastId":id}),
                            )
                            .await?;
                        }
                    } else {
                        // Keep the owner's chat usable on a private or unlisted
                        // broadcast without exposing its watch URL or firing
                        // a public go-live event.
                        let chat = v["items"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .find(|b| {
                                b["snippet"]["channelId"] == owner.id
                                    && b["status"]["lifeCycleStatus"] == "live"
                                    && matches!(
                                        b["status"]["privacyStatus"].as_str(),
                                        Some("private" | "unlisted")
                                    )
                                    && now >= s.retry_chat_at
                            })
                            .and_then(|b| b["snippet"]["liveChatId"].as_str())
                            .unwrap_or_default();
                        s.broadcast_id.clear();
                        s.title.clear();
                        s.select_chat(chat, now);
                        self.save_youtube_state(&s)?;
                        self.youtube_lifecycle(false, false).await?;
                    }
                }
                Some((status, v)) => {
                    console_error!("YouTube live check failed ({status}): {v}");
                    self.save_youtube_state(&s)?;
                }
                None => self.save_youtube_state(&s)?,
            }
            return Ok(());
        }
        if s.poll_after > alarm_time {
            s.next_at = s.poll_after.min(s.check_broadcast_at);
            return self.save_youtube_state(&s);
        }
        if interactive && self.youtube_feed.borrow().stream_allowed(alarm_time) {
            return self.stream_youtube(&owner, s, alarm_time).await;
        }
        // Five units a read.
        let mut url = format!(
            "{api}/liveChat/messages?part=id,snippet,authorDetails&maxResults=200&liveChatId={}",
            moomu_core::auth::encode(&s.live_chat_id)
        );
        let first = s.page_token.is_empty();
        if !first {
            url.push_str(&format!(
                "&pageToken={}",
                moomu_core::auth::encode(&s.page_token)
            ));
        }
        let got = self
            .platform_reply(Platform::Youtube, Method::Get, &url, None)
            .await?;
        if !still_linked()? {
            return Ok(());
        }
        let now = now();
        let latest = self.youtube_state()?;
        if latest.next_at != lease
            || latest.limited_until > now
            || latest.live_chat_id != s.live_chat_id
            || latest.page_token != s.page_token
        {
            return Ok(());
        }
        s = latest;
        match got.map(ApiReply::pair) {
            Some((200, v))
                if v["items"].is_array()
                    || v["nextPageToken"].is_string()
                    || v["offlineAt"].is_string() =>
            {
                self.publish_youtube(&owner, &s.live_chat_id, &v, first, true);
                s.read_chat(now, &v);
                self.save_youtube_state(&s)?;
                // The first read only finds where chat is now: what was said
                // before Moomu looked has had its answers already.
                if !first {
                    if let Some(key) = self.key() {
                        for item in v["items"].as_array().into_iter().flatten() {
                            if let Some(ev) = s.public_event(item, &key) {
                                if !self.same_read(&owner, &s)? {
                                    return Ok(());
                                }
                                if let Err(e) = self.ingest(ev).await {
                                    console_error!("A YouTube message could not be kept: {e}");
                                }
                            }
                        }
                    }
                }
            }
            // Recheck the broadcast immediately. Don't turn a chat-only
            // permission error into an offline event or a tight retry loop.
            Some((403 | 404, _)) => {
                s.close_chat(now, youtube::OFFLINE_CHECK_MS * 3);
                self.save_youtube_state(&s)?;
            }
            Some((status, v)) if s.reset_invalid_cursor(now, status, &v) => {
                self.save_youtube_state(&s)?
            }
            Some((status, v)) => {
                console_error!("YouTube chat read failed ({status}): {v}");
                s.next_at = now + youtube::MIN_POLL_MS * 2;
                self.save_youtube_state(&s)?;
            }
            None => {
                s.next_at = now + youtube::MIN_POLL_MS * 2;
                self.save_youtube_state(&s)?;
            }
        }
        Ok(())
    }

    /// Note that the streamer went live or offline on YouTube, with an event
    /// for the feed when it changed.
    async fn youtube_lifecycle(&self, live: bool, changed: bool) -> Result<()> {
        let Some(a) = self.linked(Platform::Youtube)? else {
            return Ok(());
        };
        if a.live == live && !changed {
            return Ok(());
        }
        let Some(key) = self.key() else {
            return Ok(());
        };
        let s = self.youtube_state()?;
        let state = if live { "online" } else { "offline" };
        let ev = Event {
            id: format!("youtube:stream:{state}:{}", now()),
            channel: key,
            platform: Platform::Youtube,
            kind: moomu_core::EventKind::Other,
            raw_type: format!("youtube.stream.{state}"),
            created_at: iso_now(),
            actor: None,
            amount: None,
            currency: None,
            message: None,
            tier: None,
            gifted: false,
            sender: None,
            redemption: None,
            chat: None,
            raw: json!({ "broadcastId": s.broadcast_id, "title": s.title }),
        };
        self.ingest(ev).await?;
        Ok(())
    }

    /// Change the title, the category (by name), or both, on a linked Kick
    /// or YouTube account, for `!settitle` and `!setgame` in chat. `Ok` holds
    /// the category name the platform now shows; `Err` says why it did not
    /// change, in words for chat. `None` when `p` is not linked here.
    pub(crate) async fn platform_set_info(
        &self,
        p: Platform,
        title: Option<&str>,
        category: Option<&str>,
    ) -> Result<Option<std::result::Result<Option<String>, String>>> {
        if self.linked(p)?.is_none() {
            return Ok(None);
        }
        let label = p.label();
        let r = match p {
            Platform::Kick => {
                if !self.kick_can_edit()? {
                    return Ok(Some(Err(format!(
                        "{label} needs Allow title edits on Moomu's Platforms page first"
                    ))));
                }
                let mut body = serde_json::Map::new();
                if let Some(t) = title {
                    body.insert("stream_title".into(), json!(clip(t, KICK_MAX_TITLE)));
                }
                let mut shown = None;
                if let Some(name) = category {
                    let base = self.kick_api().replace("/public/v1", "/public/v2");
                    let url = format!(
                        "{base}/categories?name={}&limit=10",
                        moomu_core::auth::encode(name)
                    );
                    let found = match self.platform_api(p, Method::Get, &url, None).await? {
                        Some((200, v)) => v["data"].as_array().cloned().unwrap_or_default(),
                        _ => Vec::new(),
                    };
                    let pick = found
                        .iter()
                        .find(|c| {
                            c["name"]
                                .as_str()
                                .is_some_and(|n| moomu_core::stream_info::same_name(n, name))
                        })
                        .or_else(|| found.first());
                    match pick.and_then(|c| Some((c["id"].as_u64()?, c["name"].as_str()?))) {
                        Some((id, n)) => {
                            body.insert("category_id".into(), json!(id));
                            shown = Some(n.to_string());
                        }
                        None => {
                            return Ok(Some(Err(format!("{label} has no category called {name}"))))
                        }
                    }
                }
                if body.is_empty() {
                    return Ok(Some(Ok(None)));
                }
                let url = format!("{}/channels", self.kick_api());
                match self
                    .platform_api(p, Method::Patch, &url, Some(&Value::Object(body)))
                    .await?
                {
                    Some((200..=299, _)) => Ok(shown),
                    Some((401 | 403, _)) if !self.linked(p)?.is_some_and(|a| a.live) => Err(
                        format!("{label} only takes changes while you're live there"),
                    ),
                    Some((status, v)) => {
                        console_error!("Kick did not change the stream info ({status}): {v}");
                        Err(format!("{label} said no"))
                    }
                    None => Err(format!("{label} could not be reached")),
                }
            }
            Platform::Youtube => {
                let api = self.youtube_api();
                // The stream on now, or else the next one planned.
                let mut target = self.youtube_state()?.broadcast_id;
                if target.is_empty() {
                    let url = format!(
                        "{api}/liveBroadcasts?part=id,snippet&broadcastStatus=upcoming&broadcastType=all&maxResults=10"
                    );
                    let broadcast = self.platform_api(p, Method::Get, &url, None).await?;
                    if let Some(msg) = broadcast
                        .as_ref()
                        .and_then(|(status, v)| youtube_limit_message(*status, v))
                    {
                        return Ok(Some(Err(msg)));
                    }
                    if let Some((200, v)) = broadcast {
                        target = v["items"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .min_by_key(|i| {
                                i["snippet"]["scheduledStartTime"]
                                    .as_str()
                                    .unwrap_or("~")
                                    .to_string()
                            })
                            .and_then(|i| i["id"].as_str())
                            .unwrap_or_default()
                            .to_string();
                    }
                }
                if target.is_empty() {
                    return Ok(Some(Err(format!(
                        "{label} has no stream on or planned to change"
                    ))));
                }
                let url = format!(
                    "{api}/videos?part=snippet&id={}",
                    moomu_core::auth::encode(&target)
                );
                let old = match self.platform_api(p, Method::Get, &url, None).await? {
                    Some((200, v)) => v["items"][0]["snippet"].clone(),
                    Some((status, v)) => {
                        if let Some(msg) = youtube_limit_message(status, &v) {
                            return Ok(Some(Err(msg)));
                        }
                        Value::Null
                    }
                    _ => Value::Null,
                };
                if !old.is_object() {
                    return Ok(Some(Err(format!("{label} could not be reached"))));
                }
                let mut snippet = serde_json::Map::new();
                for k in [
                    "title",
                    "categoryId",
                    "description",
                    "tags",
                    "defaultLanguage",
                    "defaultAudioLanguage",
                ] {
                    if let Some(x) = old.get(k).filter(|x| !x.is_null()) {
                        snippet.insert(k.into(), x.clone());
                    }
                }
                if let Some(t) = title {
                    snippet.insert("title".into(), json!(clip(t, YOUTUBE_MAX_TITLE)));
                }
                let mut shown = None;
                if let Some(name) = category {
                    let (id, kind) = moomu_core::stream_info::youtube_category(name);
                    snippet.insert("categoryId".into(), json!(id));
                    shown = Some(kind.to_string());
                }
                let body = json!({ "id": target, "snippet": snippet });
                let url = format!("{api}/videos?part=snippet");
                match self.platform_api(p, Method::Put, &url, Some(&body)).await? {
                    Some((200..=299, _)) => Ok(shown),
                    Some((status, v)) => {
                        if let Some(msg) = youtube_limit_message(status, &v) {
                            return Ok(Some(Err(msg)));
                        }
                        console_error!("YouTube did not change the stream info ({status}): {v}");
                        Err(format!("{label} said no"))
                    }
                    None => Err(format!("{label} could not be reached")),
                }
            }
            _ => return Ok(None),
        };
        Ok(Some(r))
    }

    /// `platforms/...` from the dashboard. Linking itself starts at the
    /// Worker, which ties it to the browser.
    pub(crate) async fn platforms_route(&self, post: bool, rest: &[&str]) -> Result<Response> {
        let p = rest.first().and_then(|p| Platform::parse(p));
        match (post, rest, p) {
            (false, [], _) => Response::from_json(&self.platforms_view()?),
            (true, [_, "unlink"], Some(p))
                if self.key().as_deref().and_then(home_platform) == Some(p) =>
            {
                Response::error(
                    format!(
                        "This channel was made with {}, so that link stays. Delete the Moomu account to remove it.",
                        p.label()
                    ),
                    409,
                )
            }
            (true, [_, "unlink"], Some(Platform::Twitch)) => {
                if let (Some(a), Some(key)) = (self.linked(Platform::Twitch)?, self.key()) {
                    self.twitch_unlink_from(&key, &a.id).await?;
                }
                self.set_config(&link_key(Platform::Twitch), "")?;
                self.clear_twitch_grants()?;
                self.platforms_changed(Platform::Twitch, false);
                Response::from_json(&self.platforms_view()?)
            }
            (true, [_, "unlink"], Some(p)) if Platform::LINKABLE.contains(&p) => {
                self.unlink(p).await?;
                Response::from_json(&self.platforms_view()?)
            }
            (true, [_, s @ ("on" | "off")], Some(p)) if Platform::SWITCHABLE.contains(&p) => {
                self.set_platform_on(p, *s == "on").await?;
                Response::from_json(&self.platforms_view()?)
            }
            (true, [_, "refresh"], Some(p)) if Platform::LINKABLE.contains(&p) => {
                match self.link_refresh(p).await? {
                    Ok(()) => Response::from_json(&self.platforms_view()?),
                    Err(m) => Response::error(m, 409),
                }
            }
            _ => Response::error("Not found", 404),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat() -> YoutubeState {
        YoutubeState {
            live_chat_id: "room".into(),
            broadcast_id: "stream".into(),
            page_token: "cursor".into(),
            check_broadcast_at: 300_000,
            ..Default::default()
        }
    }

    fn defer(state: &mut YoutubeState, received: i64, reply: &ApiReply) -> bool {
        state.defer_limited(received, reply.status, &reply.body, reply.retry_after_ms)
    }

    #[test]
    fn project_pause_is_shared_and_cannot_be_shortened_or_extended_by_local_calls() {
        let mut state = chat();
        let now = 1_800_000_000_000;
        let exhausted = json!({"error":{"errors":[{"reason":"quotaExceeded"}]}});
        assert!(state.defer_limited(now, 403, &exhausted, 0));
        let reset = youtube::next_quota_reset_ms(now);
        assert_eq!(state.due(), reset);
        assert!(state.daily);
        assert_eq!(state.check_broadcast_at, 0);
        assert_eq!(state.page_token, "cursor");
        assert!(state.defer_limited(now + 1, 429, &Value::Null, 0));
        for at in [now + 1, now + 100_000, reset - 1] {
            let reply = state.paused_reply(at).unwrap();
            assert_eq!(
                youtube::api_limit(reply.status, &reply.body),
                Some(youtube::ApiLimit::Daily)
            );
            assert_eq!(reply.retry_after_ms, reset - at);
            assert_eq!(state.due(), reset);
        }
        assert!(state.paused_reply(reset).is_none());
        assert!(state.defer_limited(reset - 1, 403, &exhausted, 90_000));
        assert_eq!(state.due(), reset + 89_999);
    }

    #[test]
    fn relink_keeps_the_same_chat_and_cooldown_but_never_transfers_a_cursor() {
        let mut state = chat();
        state.poll_after = 45_000;
        assert!(state.defer_limited(1_000, 429, &Value::Null, 65_000));
        state.relink(true, 4_000);
        assert_eq!(state.page_token, "cursor");
        assert_eq!(state.poll_after, 45_000);
        assert_eq!(state.due(), 66_000);
        assert_eq!(state.throttles, 1);
        state.relink(false, 5_000);
        assert!(state.page_token.is_empty());
        assert!(state.live_chat_id.is_empty());
        assert!(state.broadcast_id.is_empty());
        assert_eq!(state.due(), 66_000);
    }

    #[test]
    fn rejected_cursor_restarts_once_without_replaying_bot_commands() {
        let mut state = chat();
        let invalid = json!({"error":{"details":[{"reason":"invalidPageToken"}]}});
        assert!(!state.reset_invalid_cursor(0, 400, &json!({"error":"invalidValue"})));
        assert_eq!(state.page_token, "cursor");
        assert!(state.reset_invalid_cursor(1_000, 400, &invalid));
        assert_eq!(state.due(), 1_000 + youtube::MIN_POLL_MS);
        assert!(state.page_token.is_empty());
        assert!(!state.reset_invalid_cursor(2_000, 400, &invalid));
        assert_eq!(state.live_chat_id, "room");
        state.read_chat(
            17_000,
            &json!({"items":[{"snippet":{"type":"chatEndedEvent"}}]}),
        );
        assert!(state.live_chat_id.is_empty());
        assert_eq!(state.due(), 17_000);
        assert!(state.retry_chat_at > state.due());
    }

    #[test]
    fn throttle_retries_keep_the_link_and_cursor() {
        let mut state = chat();
        let reply = ApiReply {
            status: 403,
            body: json!({"error":{"details":[{"reason":"RATE_LIMIT_EXCEEDED"}]}}),
            retry_after_ms: 0,
        };
        assert!(defer(&mut state, 1_000, &reply));
        assert_eq!(state.due(), 31_000);
        let mut state: YoutubeState =
            serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert!(defer(&mut state, 32_000, &reply));
        assert_eq!(state.due(), 92_000);
        assert_eq!(state.live_chat_id, "room");
        assert_eq!(state.broadcast_id, "stream");
        assert_eq!(state.page_token, "cursor");
        state.read_chat(93_000, &json!({"nextPageToken":"next"}));
        assert_eq!(state.due(), 108_000);
        assert_eq!(state.throttles, 0);
        assert_eq!(state.page_token, "next");
    }

    #[test]
    fn declared_limits_override_our_backoff() {
        let mut state = chat();
        let mut reply = ApiReply {
            status: 429,
            body: Value::Null,
            retry_after_ms: 480_000,
        };
        assert!(defer(&mut state, 8_000, &reply));
        state.next_at = 0;
        assert_eq!(state.due(), 488_000);
        reply.status = 503;
        reply.body = json!({"error":{"details":[{"retryDelay":"601s"}]}});
        assert!(defer(&mut state, 500_000, &reply));
        assert_eq!(state.due(), 1_101_000);
        reply.status = 403;
        reply.body = json!({"error":{"errors":[{"reason":"quotaExceeded"}]}});
        assert!(defer(&mut state, 1_102_000, &reply));
        assert_eq!(state.due(), youtube::next_quota_reset_ms(1_102_000));
        reply.body = json!({"error":{"errors":[{"reason":"liveChatEnded"}]}});
        assert!(!defer(&mut state, 0, &reply));
    }

    #[test]
    fn long_poll_interval_survives_broadcast_checks_and_manual_refresh() {
        let mut state = chat();
        state.read_chat(
            7_000,
            &json!({"nextPageToken":"next", "pollingIntervalMillis":720_000}),
        );
        assert_eq!(state.poll_after, 727_000);
        assert_eq!(state.due(), 300_000);
        state.check_broadcast_at = 600_000;
        state.select_chat("room", 300_000);
        assert_eq!(state.due(), 600_000);
        state.check_broadcast_at = 900_000;
        state.select_chat("room", 600_000);
        assert_eq!(state.due(), 727_000);
        assert_eq!(state.page_token, "next");
        state.select_chat("new-room", 601_000);
        assert_eq!(state.due(), 601_000);
        assert!(state.page_token.is_empty());
    }
}
