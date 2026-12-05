//! YouTube live chat, through the YouTube Data API v3.
//!
//! * Linking uses Google's OAuth with PKCE and offline access, scope
//!   [`SCOPE`] (`youtube.force-ssl`), which covers reading and writing chat.
//! * YouTube has no webhooks for chat. The channel's Durable Object finds
//!   the live broadcast (`liveBroadcasts.list`, 1 quota unit) and then
//!   polls `liveChatMessages.list` (5 units each), waiting at least as long
//!   as YouTube's `pollingIntervalMillis` says. A Google project gets 10,000
//!   units a day by default, so [`poll_delay_ms`] keeps polling modest.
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
            // Always ask, so Google sends a refresh token every time.
            ("prompt", "consent"),
            ("include_granted_scopes", "true"),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ])
    )
}

/// How long to wait before reading chat again: YouTube's own interval, but
/// never under `min_ms`.
pub fn poll_delay_ms(polling_interval_millis: Option<i64>, min_ms: i64) -> i64 {
    polling_interval_millis.unwrap_or(0).max(min_ms)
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
