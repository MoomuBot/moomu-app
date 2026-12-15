//! YouTube live chat, through the YouTube Data API v3.
//!
//! * Linking uses Google's OAuth with PKCE and offline access, scope
//!   [`SCOPE`] (`youtube.force-ssl`), which covers reading and writing chat.
//! * YouTube has no webhooks for chat. The channel's Durable Object finds
//!   the live broadcast (`liveBroadcasts.list`, 1 quota unit) and then
//!   shares a single `liveChatMessages.streamList` or `list` reader (5 units
//!   per request) between the bot and owner apps. Honor the server's
//!   `pollingIntervalMillis` across reader changes and reconnects.
//! * [`parse`] turns one `LiveChatMessage` into Moomu's [`Event`].
//!
//! YouTube has no follow (subscribe) or raid events in live chat, and no
//! channel point rewards.

use serde_json::Value;

use crate::event::{Actor, ChatMeta, Event, EventKind, Platform};
use crate::platforms::{form, loginish};

pub const SCOPE: &str = "https://www.googleapis.com/auth/youtube.force-ssl";
pub const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const API: &str = "https://youtube.googleapis.com/youtube/v3";

/// The shortest wait between two chat reads, whatever YouTube says. At
/// 15 s one live hour costs 1,200 units.
pub const MIN_POLL_MS: i64 = 15_000;
/// How often to look for a new broadcast while the streamer is not live.
pub const OFFLINE_CHECK_MS: i64 = 5 * 60_000;

/// Google replenishes the project's allowance at midnight in California.
/// Look at the UTC date's midnight in Pacific time and, if it already
/// passed, tomorrow's. US daylight saving transitions happen at 02:00, so
/// midnight on each transition Sunday still uses the previous offset.
pub fn next_quota_reset_ms(now_ms: i64) -> i64 {
    use chrono::{DateTime, Datelike, NaiveDate, Weekday};

    fn midnight(date: NaiveDate) -> Option<i64> {
        let start = NaiveDate::from_weekday_of_month_opt(date.year(), 3, Weekday::Sun, 2)?;
        let end = NaiveDate::from_weekday_of_month_opt(date.year(), 11, Weekday::Sun, 1)?;
        let hour = if date > start && date <= end { 7 } else { 8 };
        Some(date.and_hms_opt(hour, 0, 0)?.and_utc().timestamp_millis())
    }

    DateTime::from_timestamp_millis(now_ms)
        .and_then(|now| {
            let today = now.date_naive();
            midnight(today)
                .filter(|at| *at > now_ms)
                .or_else(|| midnight(today.succ_opt()?))
        })
        .unwrap_or_else(|| now_ms.saturating_add(86_400_000))
}

/// The Google page that asks the streamer to let Moomu use their YouTube.
pub fn authorize_url(client_id: &str, redirect_uri: &str, state: &str, challenge: &str) -> String {
    format!(
        "{AUTH_URL}?{}",
        form(&[
            ("client_id", client_id),
            ("redirect_uri", redirect_uri),
            ("response_type", "code"),
            ("scope", SCOPE),
            ("access_type", "offline"),
            // Always ask, so Google sends a refresh token every time, and
            // always show the account picker, so a streamer whose channel
            // sits on a Brand Account can pick it.
            ("prompt", "consent select_account"),
            ("include_granted_scopes", "true"),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ])
    )
}

/// Whether Google granted Moomu's [`SCOPE`] (or the full `youtube` scope,
/// which covers it). `granted` is the token answer's space separated
/// `scope`; an empty one says nothing, so it passes.
pub fn scope_granted(granted: &str) -> bool {
    granted.trim().is_empty()
        || granted
            .split_whitespace()
            .any(|s| s == SCOPE || s == "https://www.googleapis.com/auth/youtube")
}

/// Why `channels.list?mine=true` gave Moomu no channel, as the code the
/// dashboard explains:
///
/// * `yt_api_off`: the YouTube Data API v3 is not turned on in the Google
///   Cloud project that owns Moomu's OAuth client.
/// * `yt_scope`: the streamer did not let Moomu manage their YouTube.
/// * `yt_quota`: the project's daily YouTube quota is spent.
/// * `yt_rate`: YouTube is temporarily throttling requests.
/// * `yt_no_channel`: the Google account has no YouTube channel (or the
///   channel is on a Brand Account that was not picked).
/// * `profile`: anything else.
pub fn profile_problem(status: u16, body: &Value) -> &'static str {
    if status == 200 {
        let has = body["items"].as_array().is_some_and(|i| {
            i.iter()
                .any(|c| c["id"].as_str().is_some_and(|i| !i.is_empty()))
        });
        return if has { "profile" } else { "yt_no_channel" };
    }
    let reasons = error_reasons(body);
    let any = |names: &[&str]| reasons.iter().any(|r| names.contains(&r.as_str()));
    if any(&["accessNotConfigured", "SERVICE_DISABLED"]) {
        "yt_api_off"
    } else if any(&["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"]) {
        "yt_scope"
    } else if let Some(limit) = api_limit(status, body) {
        limit.code()
    } else if any(&["youtubeSignupRequired", "channelNotFound"]) {
        "yt_no_channel"
    } else {
        "profile"
    }
}

/// YouTube uses HTTP 403 for both daily quota and bursts of requests. A
/// generic 429 or RESOURCE_EXHAUSTED alone says nothing about the reset time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApiLimit {
    Daily,
    Rate,
}

impl ApiLimit {
    pub fn code(self) -> &'static str {
        match self {
            Self::Daily => "yt_quota",
            Self::Rate => "yt_rate",
        }
    }
}

/// A REST stream can wrap a terminal error in an array after successful pages.
fn google_error(body: &Value) -> &Value {
    body.as_array()
        .and_then(|items| items.iter().rev().find_map(|page| page.get("error")))
        .or_else(|| body.get("error"))
        .unwrap_or(body)
}

pub fn api_limit(status: u16, body: &Value) -> Option<ApiLimit> {
    if !matches!(status, 403 | 429) {
        return None;
    }
    let reasons = error_reasons(body);
    let has = |names: &[&str]| reasons.iter().any(|r| names.contains(&r.as_str()));
    let mut short_bucket = false;
    for detail in google_error(body)["details"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let metadata = &detail["metadata"];
        let name = metadata["quota_limit"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let unit = metadata["quota_unit"].as_str().unwrap_or_default();
        if name.contains("perday") || unit.split('/').any(|u| matches!(u, "d" | "day")) {
            return Some(ApiLimit::Daily);
        }
        short_bucket |= ["persecond", "perminute", "perhour"]
            .iter()
            .any(|s| name.contains(s))
            || unit.split('/').any(|u| matches!(u, "s" | "min" | "h"));
    }
    if has(&[
        "dailyLimitExceeded",
        "dailyLimitExceededUnreg",
        "DAILY_LIMIT_EXCEEDED",
    ]) || (!short_bucket && has(&["quotaExceeded", "QUOTA_EXCEEDED"]))
    {
        Some(ApiLimit::Daily)
    } else if short_bucket
        || status == 429
        || has(&[
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "userRequestsExceedRateLimit",
            "RATE_LIMIT_EXCEEDED",
            "USER_RATE_LIMIT_EXCEEDED",
            "RESOURCE_EXHAUSTED",
        ])
    {
        Some(ApiLimit::Rate)
    } else {
        None
    }
}

/// A google.rpc.RetryInfo duration uses fractional seconds, e.g. "2.250s".
/// Round up to honor even a fractional millisecond of server-directed delay.
pub fn retry_delay_ms(body: &Value) -> i64 {
    google_error(body)["details"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|detail| {
            detail["retryDelay"]
                .as_str()?
                .strip_suffix('s')?
                .parse::<f64>()
                .ok()
        })
        .filter(|s| s.is_finite() && *s > 0.0)
        .map(|s| (s * 1000.0).ceil() as i64)
        .max()
        .unwrap_or(0)
}

/// Every reason code in a Google API error answer, old style
/// (`error.errors[].reason`) and new (`error.details[].reason`), then
/// `error.status`.
pub fn error_reasons(body: &Value) -> Vec<String> {
    let e = google_error(body);
    let mut out: Vec<String> = Vec::new();
    if let Some(reason) = e.as_str() {
        out.push(reason.into());
    }
    for list in [&e["errors"], &e["details"]] {
        for item in list.as_array().into_iter().flatten() {
            if let Some(r) = item["reason"].as_str().filter(|r| !r.is_empty()) {
                out.push(r.to_string());
            }
        }
    }
    if let Some(s) = e["status"].as_str().filter(|s| !s.is_empty()) {
        out.push(s.to_string());
    }
    out
}

/// How long to wait before reading chat again: YouTube's own interval, but
/// never under `min_ms`.
pub fn poll_delay_ms(polling_interval_millis: Option<i64>, min_ms: i64) -> i64 {
    polling_interval_millis.unwrap_or(0).max(min_ms)
}

/// How many are watching, from a `videos.list?part=liveStreamingDetails`
/// answer. YouTube sends the count as a string, and leaves it out when the
/// streamer hides it.
pub fn concurrent_viewers(list: &Value) -> Option<f64> {
    let v = &list["items"][0]["liveStreamingDetails"]["concurrentViewers"];
    v.as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| v.as_f64())
}

/// Resolve a public stream for this linked channel independently of chat.
/// Keep the current broadcast when YouTube returns several in a new order.
pub fn public_broadcast<'a>(list: &'a Value, channel: &str, current: &str) -> Option<&'a Value> {
    list["items"]
        .as_array()?
        .iter()
        .filter(|b| {
            b["status"]["lifeCycleStatus"] == "live"
                && b["status"]["privacyStatus"] == "public"
                && b["snippet"]["channelId"] == channel
                && b["id"].as_str().is_some_and(|id| !id.is_empty())
        })
        .max_by_key(|b| {
            (
                b["id"] == current,
                b["snippet"]["actualStartTime"].as_str(),
                b["id"].as_str(),
            )
        })
}

/// The live broadcast in a `liveBroadcasts.list?mine=true` answer:
/// `(broadcast id, live chat id)`.
pub fn live_chat(list: &Value) -> Option<(String, String)> {
    list["items"].as_array()?.iter().find_map(|b| {
        let live = b["status"]["lifeCycleStatus"].as_str() == Some("live");
        let chat = b["snippet"]["liveChatId"]
            .as_str()
            .filter(|c| !c.is_empty());
        match (live, chat, b["id"].as_str()) {
            (true, Some(chat), Some(id)) => Some((id.to_string(), chat.to_string())),
            _ => None,
        }
    })
}

/// A chat message for `liveChatMessages.insert`.
pub fn insert_body(live_chat_id: &str, text: &str) -> Value {
    serde_json::json!({
        "snippet": {
            "liveChatId": live_chat_id,
            "type": "textMessageEvent",
            "textMessageDetails": { "messageText": text },
        }
    })
}

/// YouTube allows 200 characters in a chat message.
pub const MAX_MESSAGE_CHARS: usize = 200;

/// A timeout for `liveChatBans.insert` (seconds, at most a day).
pub fn ban_body(live_chat_id: &str, channel_id: &str, seconds: Option<u32>) -> Value {
    let mut snippet = serde_json::json!({
        "liveChatId": live_chat_id,
        "type": if seconds.is_some() { "temporary" } else { "permanent" },
        "bannedUserDetails": { "channelId": channel_id },
    });
    if let Some(s) = seconds {
        snippet["banDurationSeconds"] = serde_json::json!(s.clamp(1, 86_400));
    }
    serde_json::json!({ "snippet": snippet })
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// The author of a message as an actor.
pub fn actor(author: &Value) -> Option<Actor> {
    let id = text(author, "channelId")?;
    let name = text(author, "displayName").unwrap_or_else(|| id.clone());
    Some(Actor {
        id: Platform::Youtube.user_id(&id),
        login: loginish(&name),
        display_name: name.trim_start_matches('@').to_string(),
    })
}

/// The author's chat roles, named as Twitch names them.
pub fn roles(author: &Value) -> Vec<String> {
    let mut out = Vec::new();
    for (field, role) in [
        ("isChatOwner", "broadcaster"),
        ("isChatModerator", "moderator"),
        ("isChatSponsor", "subscriber"),
        ("isVerified", "verified"),
    ] {
        if author[field].as_bool() == Some(true) {
            out.push(role.to_string());
        }
    }
    out
}

fn micros(v: &Value) -> Option<f64> {
    let m = match v {
        Value::String(s) => s.parse::<f64>().ok()?,
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    Some((m / 10_000.0).round() / 100.0)
}

/// One `LiveChatMessage` as a Moomu event. `None` for messages Moomu does
/// not keep, such as deleted ones.
pub fn parse(item: &Value, channel: &str) -> Option<Event> {
    let s = &item["snippet"];
    let author = &item["authorDetails"];
    let id = text(item, "id")?;
    let mut ev = Event {
        id: format!("youtube:{id}"),
        channel: channel.to_string(),
        platform: Platform::Youtube,
        kind: EventKind::Other,
        raw_type: format!("youtube.{}", s["type"].as_str().unwrap_or("unknown")),
        created_at: text(s, "publishedAt").unwrap_or_default(),
        actor: actor(author),
        amount: None,
        currency: None,
        message: None,
        tier: None,
        gifted: false,
        sender: None,
        redemption: None,
        chat: None,
        raw: item.clone(),
    };
    match s["type"].as_str()? {
        "textMessageEvent" => {
            ev.kind = EventKind::Chat;
            ev.actor.as_ref()?;
            ev.message =
                text(&s["textMessageDetails"], "messageText").or_else(|| text(s, "displayMessage"));
            ev.chat = Some(ChatMeta {
                message_id: id,
                roles: roles(author),
                avatar: text(author, "profileImageUrl"),
                ..Default::default()
            });
        }
        "superChatEvent" => {
            let d = &s["superChatDetails"];
            ev.kind = EventKind::Tip;
            ev.amount = micros(&d["amountMicros"]);
            ev.currency = text(d, "currency");
            ev.message = text(d, "userComment");
        }
        "superStickerEvent" => {
            let d = &s["superStickerDetails"];
            ev.kind = EventKind::Tip;
            ev.amount = micros(&d["amountMicros"]);
            ev.currency = text(d, "currency");
            ev.message = text(&d["superStickerMetadata"], "altText");
        }
        "newSponsorEvent" => {
            ev.kind = EventKind::Subscriber;
        }
        "memberMilestoneChatEvent" => {
            let d = &s["memberMilestoneChatDetails"];
            ev.kind = EventKind::Subscriber;
            ev.amount = d["memberMonth"].as_f64();
            ev.message = text(d, "userComment");
        }
        "membershipGiftingEvent" => {
            let d = &s["membershipGiftingDetails"];
            ev.kind = EventKind::CommunityGift;
            ev.gifted = true;
            ev.amount = d["giftMembershipsCount"].as_f64().or(Some(1.0));
            ev.sender = ev.actor.as_ref().map(|a| a.display_name.clone());
        }
        "giftMembershipReceivedEvent" => {
            ev.kind = EventKind::GiftedSub;
            ev.gifted = true;
        }
        "giftEvent" => {
            // YouTube's animated gifts, bought with Jewels.
            let d = &s["giftDetails"];
            ev.kind = EventKind::Cheer;
            ev.amount = d["jewelsAmount"].as_f64();
            ev.currency = Some("jewels".into());
            ev.message = text(d, "giftName");
        }
        "tombstone" | "chatEndedEvent" => return None,
        _ => {}
    }
    Some(ev)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn quota_reset_follows_pacific_midnight_even_on_short_and_long_days() {
        let ms = |s| {
            chrono::DateTime::parse_from_rfc3339(s)
                .unwrap()
                .timestamp_millis()
        };
        for (when, reset) in [
            ("2026-03-08T07:59:59.999Z", "2026-03-08T08:00:00Z"),
            ("2026-03-08T08:00:00Z", "2026-03-09T07:00:00Z"),
            ("2026-07-17T07:00:00Z", "2026-07-18T07:00:00Z"),
            ("2026-11-01T06:59:59Z", "2026-11-01T07:00:00Z"),
            ("2026-11-01T07:00:00Z", "2026-11-02T08:00:00Z"),
            ("2026-12-31T23:00:00Z", "2027-01-01T08:00:00Z"),
            ("2028-02-28T12:00:00Z", "2028-02-29T08:00:00Z"),
        ] {
            assert_eq!(next_quota_reset_ms(ms(when)), ms(reset), "{when}");
        }
    }

    #[test]
    fn profile_problems_name_the_cause() {
        let off = json!({ "error": { "code": 403, "message": "YouTube Data API v3 has not been used in project 1 before or it is disabled.",
            "errors": [{ "domain": "usageLimits", "reason": "accessNotConfigured" }], "status": "PERMISSION_DENIED",
            "details": [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "SERVICE_DISABLED" }] } });
        assert_eq!(profile_problem(403, &off), "yt_api_off");
        let scope = json!({ "error": { "code": 403, "errors": [{ "reason": "insufficientPermissions" }],
            "details": [{ "reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }], "status": "PERMISSION_DENIED" } });
        assert_eq!(profile_problem(403, &scope), "yt_scope");
        let quota = json!({ "error": { "code": 403, "errors": [{ "reason": "quotaExceeded" }] } });
        assert_eq!(profile_problem(403, &quota), "yt_quota");
        assert_eq!(profile_problem(429, &Value::Null), "yt_rate");
        let rate = json!({"error":{"errors":[{"reason":"rateLimitExceeded"}]}});
        assert_eq!(profile_problem(403, &rate), "yt_rate");
        let signup =
            json!({ "error": { "code": 401, "errors": [{ "reason": "youtubeSignupRequired" }] } });
        assert_eq!(profile_problem(401, &signup), "yt_no_channel");
        assert_eq!(
            profile_problem(
                200,
                &json!({ "kind": "youtube#channelListResponse", "pageInfo": { "totalResults": 0 } })
            ),
            "yt_no_channel"
        );
        assert_eq!(
            profile_problem(200, &json!({ "items": [] })),
            "yt_no_channel"
        );
        assert_eq!(profile_problem(500, &Value::Null), "profile");
        assert_eq!(
            profile_problem(401, &json!({ "error": { "status": "UNAUTHENTICATED" } })),
            "profile"
        );
        assert_eq!(
            error_reasons(&off),
            [
                "accessNotConfigured",
                "SERVICE_DISABLED",
                "PERMISSION_DENIED"
            ]
        );
    }

    #[test]
    fn stream_error_uses_the_quota_period_and_retry_delay() {
        let pause = json!([{"items":[]}, {"error":{"status":"RESOURCE_EXHAUSTED",
            "errors":[{"reason":"quotaExceeded"}],
            "details":[{"metadata":{"quota_unit":"1/{project}/min"}},{"retryDelay":"35.1s"}]}}]);
        assert_eq!(api_limit(429, &pause), Some(ApiLimit::Rate));
        assert_eq!(retry_delay_ms(&pause), 35_100);
        let daily = json!([{"error":{"details":[{"reason":"RATE_LIMIT_EXCEEDED",
            "metadata":{"quota_limit":"QueriesPerDayPerProject"}}]}}]);
        assert_eq!(api_limit(429, &daily), Some(ApiLimit::Daily));
        assert_eq!(error_reasons(&daily), ["RATE_LIMIT_EXCEEDED"]);
    }

    #[test]
    fn google_limits_distinguish_throttles_from_daily_exhaustion() {
        assert_eq!(
            api_limit(403, &json!({"error":"rateLimitExceeded"})),
            Some(ApiLimit::Rate)
        );
        assert_eq!(api_limit(403, &json!({"error":"invalid_grant"})), None);
        for reason in [
            "userRateLimitExceeded",
            "rateLimitExceeded",
            "RATE_LIMIT_EXCEEDED",
            "userRequestsExceedRateLimit",
        ] {
            let error = json!({"error":{"details":[{"reason":reason}]}});
            assert_eq!(api_limit(403, &error), Some(ApiLimit::Rate));
        }
        let quota = json!({"error":{"status":"RESOURCE_EXHAUSTED","details":[{"reason":"RATE_LIMIT_EXCEEDED","metadata":{"quota_limit":"QueriesPerDayPerProject"}}]}});
        assert_eq!(api_limit(429, &quota), Some(ApiLimit::Daily));
        let quota = json!({"error":{"errors":[{"reason":"dailyLimitExceeded"}]}});
        assert_eq!(api_limit(403, &quota), Some(ApiLimit::Daily));
        let rate =
            json!({"error":{"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"65.5001s"}]}});
        assert_eq!(api_limit(403, &rate), Some(ApiLimit::Rate));
        assert_eq!(retry_delay_ms(&rate), 65_501);
        assert_eq!(
            api_limit(
                403,
                &json!({"error":{"errors":[{"reason":"liveChatEnded"}]}})
            ),
            None
        );
        assert_eq!(api_limit(200, &rate), None);
    }

    #[test]
    fn concurrent_viewers_reads_the_string() {
        let live = json!({"items": [{"liveStreamingDetails": {"concurrentViewers": "42"}}]});
        assert_eq!(concurrent_viewers(&live), Some(42.0));
        let hidden = json!({"items": [{"liveStreamingDetails": {}}]});
        assert_eq!(concurrent_viewers(&hidden), None);
        assert_eq!(concurrent_viewers(&json!({"items": []})), None);
    }

    #[test]
    fn scope_check() {
        assert!(scope_granted(""));
        assert!(scope_granted(
            "openid https://www.googleapis.com/auth/youtube.force-ssl"
        ));
        assert!(scope_granted("https://www.googleapis.com/auth/youtube"));
        assert!(!scope_granted("openid email"));
        assert!(
            authorize_url("id", "r", "s", "c").contains("prompt=consent%20select_account")
                || authorize_url("id", "r", "s", "c").contains("prompt=consent+select_account")
        );
    }

    fn author() -> Value {
        json!({ "channelId": "UCmaple", "displayName": "@Maple Leaf",
                "profileImageUrl": "https://x/p.jpg", "isChatModerator": true,
                "isChatOwner": false, "isChatSponsor": true, "isVerified": false })
    }

    #[test]
    fn chat_messages_become_events() {
        let item = json!({ "id": "abc", "snippet": { "type": "textMessageEvent",
            "publishedAt": "2026-12-05T04:00:00Z", "displayMessage": "hello",
            "textMessageDetails": { "messageText": "hello" } }, "authorDetails": author() });
        let e = parse(&item, "twitch:1").unwrap();
        assert_eq!(e.kind, EventKind::Chat);
        assert_eq!(e.id, "youtube:abc");
        assert_eq!(e.message.as_deref(), Some("hello"));
        let a = e.actor.unwrap();
        assert_eq!(a.id, "youtube:UCmaple");
        assert_eq!(a.login, "mapleleaf");
        assert_eq!(a.display_name, "Maple Leaf");
        let c = e.chat.unwrap();
        assert_eq!(c.roles, vec!["moderator", "subscriber"]);
        assert_eq!(c.message_id, "abc");
    }

    #[test]
    fn paid_messages_become_alerts() {
        let sc = json!({ "id": "s1", "snippet": { "type": "superChatEvent",
            "superChatDetails": { "amountMicros": "1750000", "currency": "USD",
                "userComment": "great stream", "tier": 2 } }, "authorDetails": author() });
        let e = parse(&sc, "twitch:1").unwrap();
        assert_eq!(e.kind, EventKind::Tip);
        assert_eq!(e.amount, Some(1.75));
        assert_eq!(e.currency.as_deref(), Some("USD"));
        assert_eq!(e.message.as_deref(), Some("great stream"));

        let gift = json!({ "id": "g1", "snippet": { "type": "membershipGiftingEvent",
            "membershipGiftingDetails": { "giftMembershipsCount": 5 } }, "authorDetails": author() });
        let g = parse(&gift, "twitch:1").unwrap();
        assert_eq!(g.kind, EventKind::CommunityGift);
        assert_eq!(g.amount, Some(5.0));
        assert_eq!(g.sender.as_deref(), Some("Maple Leaf"));

        let ms = json!({ "id": "m1", "snippet": { "type": "memberMilestoneChatEvent",
            "memberMilestoneChatDetails": { "memberMonth": 12, "userComment": "a year!" } },
            "authorDetails": author() });
        assert_eq!(parse(&ms, "twitch:1").unwrap().amount, Some(12.0));

        let gone = json!({ "id": "t", "snippet": { "type": "tombstone" } });
        assert!(parse(&gone, "twitch:1").is_none());
    }

    #[test]
    fn public_broadcast_is_independent_of_chat_and_bound_to_the_owner() {
        let make = |id: &str, owner: &str, privacy: &str, status: &str| {
            json!({
            "id":id,"snippet":{"channelId":owner,"title":id},
            "status":{"lifeCycleStatus":status,"privacyStatus":privacy}})
        };
        let mut response = json!({"items":[
            make("other","them","public","live"),make("scheduled","me","public","ready"),
            make("secret","me","private","live"),make("hidden","me","unlisted","live")
        ]});
        assert!(public_broadcast(&response, "me", "").is_none());
        response["items"]
            .as_array_mut()
            .unwrap()
            .push(make("visible", "me", "public", "live"));
        assert_eq!(
            public_broadcast(&response, "me", "").unwrap()["id"],
            "visible"
        );
        response["items"]
            .as_array_mut()
            .unwrap()
            .push(make("z", "me", "public", "live"));
        assert_eq!(
            public_broadcast(&response, "me", "visible").unwrap()["id"],
            "visible"
        );
    }

    #[test]
    fn finds_the_live_chat() {
        let list = json!({ "items": [
            { "id": "old", "snippet": { "liveChatId": "c0" }, "status": { "lifeCycleStatus": "complete" } },
            { "id": "now", "snippet": { "liveChatId": "c1" }, "status": { "lifeCycleStatus": "live" } }
        ]});
        assert_eq!(live_chat(&list), Some(("now".into(), "c1".into())));
        assert_eq!(live_chat(&json!({ "items": [] })), None);
        assert_eq!(poll_delay_ms(Some(2_000), MIN_POLL_MS), MIN_POLL_MS);
        assert_eq!(poll_delay_ms(Some(30_000), MIN_POLL_MS), 30_000);
    }

    #[test]
    fn bodies_for_writes() {
        let b = insert_body("c1", "hi");
        assert_eq!(b["snippet"]["textMessageDetails"]["messageText"], "hi");
        let t = ban_body("c1", "UCx", Some(600));
        assert_eq!(t["snippet"]["type"], "temporary");
        assert_eq!(t["snippet"]["banDurationSeconds"], 600);
        assert_eq!(ban_body("c1", "UCx", None)["snippet"]["type"], "permanent");
        let u = authorize_url("cid", "https://s/cb", "st", "ch");
        assert!(u.contains("access_type=offline"));
        assert!(u.contains("youtube.force-ssl"));
    }
}
