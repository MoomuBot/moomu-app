//! Kick, through its public API (docs.kick.com).
//!
//! * Linking uses OAuth 2.1 with PKCE at `id.kick.com`, with the scopes in
//!   [`SCOPES`].
//! * Events arrive as webhooks at `/kick/webhook`. Each is signed with
//!   Kick's RSA key: the signature covers `<message id>.<timestamp>.<body>`
//!   ([`signed_message`]) and is checked with RSASSA-PKCS1-v1_5 and SHA-256
//!   against the key Kick publishes at `/public/v1/public-key`. The Worker
//!   does the RSA check with WebCrypto; this module builds what it checks.
//! * [`parse`] turns a payload into Moomu's [`Event`]. Kick has no raid
//!   (host) event, so raids never come from Kick.

use serde_json::Value;

use crate::event::{Actor, ChatBadge, ChatEmote, ChatMeta, ChatReply, Event, EventKind, Platform};
use crate::platforms::{form, loginish};

/// The scopes asked for when linking, each with why, as the dashboard shows it.
pub const SCOPES: &[(&str, &str)] = &[
    ("user:read", "Know which Kick account is yours"),
    ("channel:read", "Read your channel and whether you are live"),
    ("chat:write", "Answer commands in your Kick chat"),
    (
        "events:subscribe",
        "Get your chat, follows, subs, gifts and Kicks",
    ),
    ("kicks:read", "See Kicks sent to you"),
    ("channel:rewards:read", "See channel reward redemptions"),
    (
        "moderation:chat_message:manage",
        "Delete messages that break your chat rules",
    ),
    ("moderation:ban", "Time out chatters who keep breaking them"),
];

/// The events Moomu subscribes to for a linked channel, with their versions.
pub const EVENTS: &[(&str, u32)] = &[
    ("chat.message.sent", 1),
    ("channel.followed", 1),
    ("channel.subscription.new", 1),
    ("channel.subscription.renewal", 1),
    ("channel.subscription.gifts", 1),
    ("kicks.gifted", 1),
    ("channel.reward.redemption.updated", 1),
    ("livestream.status.updated", 1),
];

/// A webhook older than this is refused, so a captured one cannot be replayed later.
pub const MAX_AGE_MS: i64 = 10 * 60_000;

pub fn scope_string() -> String {
    SCOPES.iter().map(|(s, _)| *s).collect::<Vec<_>>().join(" ")
}

/// The scope that lets the streamer's apps change the Kick title and
/// category. Asked only when the streamer allows title edits, so a plain
/// link never asks for more than Moomu itself uses.
pub const EDIT_SCOPE: &str = "channel:write";

/// Whether a granted scope string lets the title be changed.
pub fn can_edit(granted: &str) -> bool {
    granted.split_whitespace().any(|s| s == EDIT_SCOPE)
}

/// The scope that lets Moomu make the streamer's channel rewards, such as
/// text to speech, and accept or give back their redemptions. Asked only
/// when the streamer puts redeems on Kick.
pub const REWARDS_SCOPE: &str = "channel:rewards:write";

/// Whether a granted scope string lets Moomu make channel rewards.
pub fn can_reward(granted: &str) -> bool {
    granted.split_whitespace().any(|s| s == REWARDS_SCOPE)
}

/// The Kick page that asks the streamer to let Moomu use their channel.
/// `auth_base` is `https://id.kick.com` in production.
pub fn authorize_url(
    auth_base: &str,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
    extra: &[&str],
) -> String {
    let mut scope = scope_string();
    for s in extra {
        if !scope.split(' ').any(|x| x == *s) {
            scope.push(' ');
            scope.push_str(s);
        }
    }
    format!(
        "{auth_base}/oauth/authorize?{}",
        form(&[
            ("client_id", client_id),
            ("response_type", "code"),
            ("redirect_uri", redirect_uri),
            ("scope", &scope),
            ("state", state),
            ("code_challenge", code_challenge),
            ("code_challenge_method", "S256"),
        ])
    )
}

/// The `Kick-Event-*` headers of a webhook.
#[derive(Debug, Clone, Default)]
pub struct WebhookHeaders {
    pub message_id: String,
    pub subscription_id: String,
    pub signature: String,
    pub timestamp: String,
    pub event_type: String,
    pub version: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum WebhookError {
    MissingHeaders,
    BadSignature,
    Stale,
}

impl std::fmt::Display for WebhookError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            WebhookError::MissingHeaders => "Kick webhook headers are missing",
            WebhookError::BadSignature => "the Kick signature is not base64",
            WebhookError::Stale => "the Kick webhook is too old",
        })
    }
}

/// What the signature covers, and the signature's bytes. Also refuses a
/// webhook whose timestamp is more than [`MAX_AGE_MS`] from `now_ms`.
pub fn signed_message(
    h: &WebhookHeaders,
    body: &[u8],
    now_ms: i64,
) -> Result<(Vec<u8>, Vec<u8>), WebhookError> {
    if h.message_id.is_empty() || h.timestamp.is_empty() || h.signature.is_empty() {
        return Err(WebhookError::MissingHeaders);
    }
    let at = chrono::DateTime::parse_from_rfc3339(&h.timestamp)
        .map_err(|_| WebhookError::Stale)?
        .timestamp_millis();
    if (now_ms - at).abs() > MAX_AGE_MS {
        return Err(WebhookError::Stale);
    }
    let sig = crate::media::b64_decode(h.signature.trim()).ok_or(WebhookError::BadSignature)?;
    let mut msg = Vec::with_capacity(h.message_id.len() + h.timestamp.len() + body.len() + 2);
    msg.extend_from_slice(h.message_id.as_bytes());
    msg.push(b'.');
    msg.extend_from_slice(h.timestamp.as_bytes());
    msg.push(b'.');
    msg.extend_from_slice(body);
    Ok((msg, sig))
}

/// The DER bytes of a PEM public key, as WebCrypto's `spki` import wants them.
/// Takes the bare PEM or Kick's `{"data":{"public_key":"..."}}` answer.
pub fn public_key_der(text: &str) -> Option<Vec<u8>> {
    let pem = serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| v["data"]["public_key"].as_str().map(String::from))
        .unwrap_or_else(|| text.to_string());
    let pem = pem.replace("\\n", "\n");
    let begin = pem.find("-----BEGIN PUBLIC KEY-----")?;
    let body = &pem[begin + "-----BEGIN PUBLIC KEY-----".len()..];
    let end = body.find("-----END PUBLIC KEY-----")?;
    let b64: String = body[..end].chars().filter(|c| !c.is_whitespace()).collect();
    crate::media::b64_decode(&b64).filter(|d| !d.is_empty())
}

/// The broadcaster's Kick user id in a payload, which names the channel.
pub fn broadcaster_id(body: &Value) -> Option<String> {
    id_of(&body["broadcaster"]["user_id"])
}

fn id_of(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// A Kick user object as an actor. `None` for anonymous ones.
pub fn actor(user: &Value) -> Option<Actor> {
    if user.is_null() || user["is_anonymous"].as_bool() == Some(true) {
        return None;
    }
    let id = id_of(&user["user_id"])?;
    let name = text(user, "username").unwrap_or_else(|| id.clone());
    let login = text(user, "channel_slug").unwrap_or_else(|| loginish(&name));
    Some(Actor {
        id: Platform::Kick.user_id(&id),
        login,
        display_name: name,
    })
}

/// Kick badge types as the roles Moomu's chat levels read.
pub fn roles(sender: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for b in sender["identity"]["badges"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let role = match b["type"].as_str().unwrap_or_default() {
            "broadcaster" => "broadcaster",
            "moderator" => "moderator",
            "vip" | "og" => "vip",
            "subscriber" | "founder" => "subscriber",
            "verified" => "verified",
            "staff" => "staff",
            _ => continue,
        };
        if !out.iter().any(|r| r == role) {
            out.push(role.to_string());
        }
    }
    if sender["is_verified"].as_bool() == Some(true) && !out.iter().any(|r| r == "verified") {
        out.push("verified".into());
    }
    out
}

/// Kick's badge icons that Moomu serves at `/badges/kick/<file>.svg`.
pub const BADGE_FILES: &[&str] = &[
    "broadcaster",
    "moderator",
    "vip",
    "og",
    "founder",
    "subscriber",
    "verified",
    "staff",
    "bot",
    "sidekick",
    "sub_gifter-1",
    "sub_gifter-5",
    "sub_gifter-10",
    "sub_gifter-25",
    "sub_gifter-50",
    "sub_gifter-100",
    "sub_gifter-150",
    "sub_gifter-200",
    "sub_gifter-250",
    "sub_gifter-300",
    "sub_gifter-350",
    "sub_gifter-400",
    "sub_gifter-450",
    "sub_gifter-500",
    "sub_gifter-550",
    "sub_gifter-600",
    "sub_gifter-650",
    "sub_gifter-700",
    "sub_gifter-750",
    "sub_gifter-800",
    "sub_gifter-850",
    "sub_gifter-900",
    "sub_gifter-950",
    "sub_gifter-1000",
    "sub_gifter-2000",
    "sub_gifter-3000",
    "sub_gifter-4000",
    "sub_gifter-5000",
];

/// Gift counts where Kick's sub gifter badge changes, as kick.com has them.
const GIFT_TIERS: &[u64] = &[
    1, 5, 10, 25, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800,
    850, 900, 950, 1000, 2000, 3000, 4000, 5000,
];

/// The icon file for one of Kick's badge types, `count` being the gifts for
/// a sub gifter. Kick has no badge images in its API, so Moomu keeps Kick's
/// own icons; a channel's custom subscriber badges get Kick's default one.
pub fn badge_file(kind: &str, count: Option<u64>) -> Option<String> {
    match kind {
        "sub_gifter" => {
            let n = count.unwrap_or(1).max(1);
            let tier = GIFT_TIERS
                .iter()
                .rev()
                .find(|t| n >= **t)
                .copied()
                .unwrap_or(1);
            Some(format!("sub_gifter-{tier}"))
        }
        k if BADGE_FILES.contains(&k) => Some(k.to_string()),
        _ => None,
    }
}

/// The sender's Kick badges, in Kick's order, with Kick's own icons.
pub fn badges(sender: &Value) -> Vec<ChatBadge> {
    let mut out = Vec::new();
    for b in sender["identity"]["badges"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let kind = b["type"].as_str().unwrap_or_default();
        let count = b["count"].as_u64();
        let Some(file) = badge_file(kind, count) else {
            continue;
        };
        let title = match (kind, count) {
            ("broadcaster", _) => "Broadcaster".to_string(),
            ("moderator", _) => "Moderator".to_string(),
            ("vip", _) => "VIP".to_string(),
            ("og", _) => "OG".to_string(),
            ("founder", _) => "Founder".to_string(),
            ("verified", _) => "Verified".to_string(),
            ("staff", _) => "Staff".to_string(),
            ("subscriber", Some(1)) => "Subscriber, 1 month".to_string(),
            ("subscriber", Some(n)) if n > 1 => format!("Subscriber, {n} months"),
            ("subscriber", _) => "Subscriber".to_string(),
            ("sub_gifter", Some(1)) => "Sub Gifter, 1 gift".to_string(),
            ("sub_gifter", Some(n)) if n > 1 => format!("Sub Gifter, {n} gifts"),
            ("sub_gifter", _) => "Sub Gifter".to_string(),
            _ => text(b, "text").unwrap_or_else(|| kind.to_string()),
        };
        out.push(ChatBadge {
            kind: kind.to_string(),
            title,
            url: format!("/badges/kick/{file}.svg"),
        });
    }
    out
}

/// Kick's emote image address.
pub fn emote_url(id: &str) -> String {
    format!("https://files.kick.com/emotes/{id}/fullsize")
}

/// The message without Kick's `[emote:<id>:<name>]` codes (each becomes its
/// name), and the emotes in it.
pub fn clean_message(content: &str, emotes: &Value) -> (String, Vec<ChatEmote>) {
    let mut found: Vec<ChatEmote> = Vec::new();
    let mut add = |text: &str, id: &str| {
        if !text.is_empty()
            && id.bytes().all(|b| b.is_ascii_digit())
            && !id.is_empty()
            && !found.iter().any(|e| e.text == text)
        {
            found.push(ChatEmote {
                text: text.to_string(),
                url: emote_url(id),
            });
        }
    };
    let mut out = String::with_capacity(content.len());
    let mut rest = content;
    while let Some(start) = rest.find("[emote:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 7..];
        match after.find(']') {
            Some(end) => {
                let inner = &after[..end];
                match inner.split_once(':') {
                    Some((id, name)) if !name.is_empty() => {
                        add(name, id);
                        out.push_str(name);
                    }
                    _ => out.push_str(&rest[start..start + 8 + end]),
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    // The payload's own list says where each emote sits in the text.
    let chars: Vec<char> = content.chars().collect();
    for e in emotes.as_array().into_iter().flatten() {
        let Some(id) = id_of(&e["emote_id"]) else {
            continue;
        };
        for p in e["positions"].as_array().into_iter().flatten() {
            let (Some(s), Some(end)) = (p["s"].as_u64(), p["e"].as_u64()) else {
                continue;
            };
            let (s, end) = (s as usize, end as usize);
            if s <= end && end < chars.len() {
                let word: String = chars[s..=end].iter().collect();
                if !word.starts_with("[emote:") {
                    add(&word, &id);
                }
            }
        }
    }
    (out, found)
}

/// A Kick webhook as a Moomu event. `channel` is the Moomu channel key the
/// broadcaster is linked to, `message_id` the `Kick-Event-Message-Id`.
/// `None` for events Moomu does not keep.
pub fn parse(
    event_type: &str,
    body: &Value,
    channel: &str,
    message_id: &str,
    received_at: &str,
) -> Option<Event> {
    let mut ev = Event {
        id: format!("kick:{message_id}"),
        channel: channel.to_string(),
        platform: Platform::Kick,
        kind: EventKind::Other,
        raw_type: format!("kick.{event_type}"),
        created_at: text(body, "created_at").unwrap_or_else(|| received_at.to_string()),
        actor: None,
        amount: None,
        currency: None,
        message: None,
        tier: None,
        gifted: false,
        sender: None,
        redemption: None,
        chat: None,
        raw: body.clone(),
    };
    match event_type {
        "chat.message.sent" => {
            let sender = &body["sender"];
            ev.kind = EventKind::Chat;
            ev.actor = actor(sender);
            ev.actor.as_ref()?;
            let (message, emotes) = clean_message(
                body["content"].as_str().unwrap_or_default(),
                &body["emotes"],
            );
            ev.message = Some(message);
            let reply = &body["replies_to"];
            ev.chat = Some(ChatMeta {
                message_id: text(body, "message_id").unwrap_or_default(),
                color: text(&sender["identity"], "username_color")
                    .filter(|c| c.len() == 7 && c.starts_with('#')),
                roles: roles(sender),
                badges: badges(sender),
                avatar: text(sender, "profile_picture"),
                emotes,
                reply_to: text(reply, "message_id").map(|id| ChatReply {
                    message_id: id,
                    user_name: text(&reply["sender"], "username").unwrap_or_default(),
                    text: clean_message(
                        reply["content"].as_str().unwrap_or_default(),
                        &Value::Null,
                    )
                    .0,
                }),
            });
            if let Some(id) = text(body, "message_id") {
                ev.id = format!("kick:chat:{id}");
            }
        }
        "channel.followed" => {
            ev.kind = EventKind::Follow;
            ev.actor = actor(&body["follower"]);
        }
        "channel.subscription.new" | "channel.subscription.renewal" => {
            ev.kind = EventKind::Subscriber;
            ev.actor = actor(&body["subscriber"]);
            ev.amount = body["duration"].as_f64().filter(|d| *d > 0.0);
        }
        "channel.subscription.gifts" => {
            ev.kind = EventKind::CommunityGift;
            ev.gifted = true;
            ev.actor = actor(&body["gifter"]);
            ev.sender = ev.actor.as_ref().map(|a| a.display_name.clone());
            let n = body["giftees"].as_array().map_or(1, Vec::len).max(1);
            ev.amount = Some(n as f64);
        }
        "kicks.gifted" => {
            let gift = &body["gift"];
            ev.kind = EventKind::Cheer;
            ev.actor = actor(&body["sender"]);
            ev.amount = gift["amount"].as_f64();
            ev.currency = Some("kicks".into());
            ev.message = text(gift, "message");
        }
        "channel.reward.redemption.updated" => {
            // Kick sends this again when the streamer accepts or rejects a
            // redemption. Keyed by the redemption, only the first one counts.
            let status = body["status"].as_str().unwrap_or_default();
            if status == "rejected" {
                return None;
            }
            ev.id = format!("kick:redemption:{}", text(body, "id")?);
            ev.kind = EventKind::Redemption;
            ev.actor = actor(&body["redeemer"]);
            ev.message = text(body, "user_input");
            ev.redemption = text(&body["reward"], "title");
            ev.amount = body["reward"]["cost"].as_f64();
            if let Some(t) = text(body, "redeemed_at") {
                ev.created_at = t;
            }
        }
        "livestream.status.updated" => {
            let live = body["is_live"].as_bool().unwrap_or(false);
            ev.raw_type = if live {
                "kick.stream.online".into()
            } else {
                "kick.stream.offline".into()
            };
            if let Some(t) = text(body, if live { "started_at" } else { "ended_at" }) {
                ev.created_at = t;
            }
        }
        "livestream.metadata.updated" | "moderation.banned" => {}
        _ => return None,
    }
    Some(ev)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(id: u64, name: &str) -> Value {
        json!({ "is_anonymous": false, "user_id": id, "username": name,
                "is_verified": false, "profile_picture": "https://x/p.png",
                "channel_slug": name.to_lowercase() })
    }

    #[test]
    fn chat_lines_become_events() {
        let body = json!({
            "message_id": "m-1",
            "broadcaster": user(7, "Haruxee"),
            "sender": {
                "is_anonymous": false, "user_id": 55, "username": "Maple",
                "is_verified": false, "channel_slug": "maple",
                "identity": { "username_color": "#FF9DCD",
                    "badges": [ {"text": "Moderator", "type": "moderator"},
                                {"text": "Subscriber", "type": "subscriber", "count": 3} ] }
            },
            "content": "hi [emote:37226:KEKW] there",
            "emotes": [],
            "replies_to": { "message_id": "m-0", "content": "first", "sender": user(9, "Ann") },
            "created_at": "2026-12-05T04:00:00Z"
        });
        assert_eq!(broadcaster_id(&body).as_deref(), Some("7"));
        let e = parse("chat.message.sent", &body, "twitch:1", "01J", "x").unwrap();
        assert_eq!(e.kind, EventKind::Chat);
        assert_eq!(e.id, "kick:chat:m-1");
        assert_eq!(e.platform, Platform::Kick);
        assert_eq!(e.message.as_deref(), Some("hi KEKW there"));
        let a = e.actor.unwrap();
        assert_eq!(a.id, "kick:55");
        assert_eq!(a.login, "maple");
        let c = e.chat.unwrap();
        assert_eq!(c.roles, vec!["moderator", "subscriber"]);
        let urls: Vec<&str> = c.badges.iter().map(|b| b.url.as_str()).collect();
        assert_eq!(
            urls,
            ["/badges/kick/moderator.svg", "/badges/kick/subscriber.svg"]
        );
        assert_eq!(c.badges[1].title, "Subscriber, 3 months");
        let wire = serde_json::to_value(&c.badges[0]).unwrap();
        assert_eq!(wire["type"], "moderator");
        assert_eq!(c.color.as_deref(), Some("#FF9DCD"));
        assert_eq!(c.emotes[0].text, "KEKW");
        assert_eq!(
            c.emotes[0].url,
            "https://files.kick.com/emotes/37226/fullsize"
        );
        assert_eq!(c.reply_to.unwrap().user_name, "Ann");
    }

    #[test]
    fn kick_badges_use_kick_icons() {
        let sender = json!({ "identity": { "badges": [
            {"text": "OG", "type": "og"},
            {"text": "Sub Gifter", "type": "sub_gifter", "count": 60},
            {"text": "Level 3", "type": "level", "count": 3},
            {"text": "Host", "type": "broadcaster"}
        ] } });
        let b = badges(&sender);
        let urls: Vec<&str> = b.iter().map(|b| b.url.as_str()).collect();
        assert_eq!(
            urls,
            [
                "/badges/kick/og.svg",
                "/badges/kick/sub_gifter-50.svg",
                "/badges/kick/broadcaster.svg"
            ]
        );
        assert_eq!(b[1].title, "Sub Gifter, 60 gifts");
        assert_eq!(
            badge_file("sub_gifter", None).as_deref(),
            Some("sub_gifter-1")
        );
        assert_eq!(
            badge_file("sub_gifter", Some(90_000)).as_deref(),
            Some("sub_gifter-5000")
        );
        assert_eq!(badge_file("../moderator", None), None);
        // The worker serves each file from workers/edge/badges/kick.
        let dir =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../workers/edge/badges/kick");
        let served = std::fs::read_to_string(dir.join("../../src/badges.rs")).unwrap();
        for f in BADGE_FILES {
            assert!(!f.contains('/') && !f.contains('.'));
            let svg = std::fs::read_to_string(dir.join(format!("{f}.svg"))).unwrap();
            assert!(svg.starts_with("<svg"), "{f}");
            assert!(served.contains(&format!(" \"{f}\",")), "{f}");
        }
    }

    #[test]
    fn emote_positions_are_read() {
        let (text, emotes) = clean_message(
            "hello KEKW",
            &json!([{ "emote_id": "123", "positions": [{ "s": 6, "e": 9 }] }]),
        );
        assert_eq!(text, "hello KEKW");
        assert_eq!(emotes.len(), 1);
        assert_eq!(emotes[0].text, "KEKW");
        // A broken code stays as it was.
        assert_eq!(clean_message("[emote:x", &Value::Null).0, "[emote:x");
    }

    #[test]
    fn alerts_map_to_moomu_kinds() {
        let b = user(7, "Haruxee");
        let follow = parse(
            "channel.followed",
            &json!({ "broadcaster": b, "follower": user(3, "Fern") }),
            "twitch:1",
            "a",
            "2026-12-05T04:00:00Z",
        )
        .unwrap();
        assert_eq!(follow.kind, EventKind::Follow);
        assert_eq!(follow.created_at, "2026-12-05T04:00:00Z");

        let gifts = parse(
            "channel.subscription.gifts",
            &json!({ "broadcaster": b, "gifter": { "is_anonymous": true },
                     "giftees": [user(1, "a"), user(2, "b"), user(3, "c")] }),
            "twitch:1",
            "b",
            "t",
        )
        .unwrap();
        assert_eq!(gifts.kind, EventKind::CommunityGift);
        assert_eq!(gifts.amount, Some(3.0));
        assert!(gifts.actor.is_none());

        let kicks = parse(
            "kicks.gifted",
            &json!({ "broadcaster": b, "sender": user(4, "Rook"),
                     "gift": { "amount": 100, "name": "Full Send", "message": "gg" } }),
            "twitch:1",
            "c",
            "t",
        )
        .unwrap();
        assert_eq!(kicks.kind, EventKind::Cheer);
        assert_eq!(kicks.amount, Some(100.0));
        assert_eq!(kicks.currency.as_deref(), Some("kicks"));
        assert!(kicks.kind.is_alert());

        let renew = parse(
            "channel.subscription.renewal",
            &json!({ "broadcaster": b, "subscriber": user(5, "Ivy"), "duration": 4 }),
            "twitch:1",
            "d",
            "t",
        )
        .unwrap();
        assert_eq!(renew.kind, EventKind::Subscriber);
        assert_eq!(renew.amount, Some(4.0));

        let live = parse(
            "livestream.status.updated",
            &json!({ "broadcaster": b, "is_live": true, "started_at": "s" }),
            "twitch:1",
            "e",
            "t",
        )
        .unwrap();
        assert_eq!(live.raw_type, "kick.stream.online");
        assert!(!live.kind.is_alert());

        let redeem = |status: &str| {
            parse(
                "channel.reward.redemption.updated",
                &json!({ "id": "r1", "status": status, "user_input": "hi",
                         "reward": { "title": "Hydrate", "cost": 500 },
                         "redeemer": user(6, "Moss"), "broadcaster": b }),
                "twitch:1",
                "f",
                "t",
            )
        };
        let r = redeem("pending").unwrap();
        assert_eq!(r.id, "kick:redemption:r1");
        assert_eq!(r.redemption.as_deref(), Some("Hydrate"));
        assert_eq!(redeem("accepted").unwrap().id, r.id);
        assert!(redeem("rejected").is_none());
        assert!(parse("something.new", &json!({}), "twitch:1", "g", "t").is_none());
    }

    #[test]
    fn webhooks_are_checked_for_age_and_headers() {
        let h = WebhookHeaders {
            message_id: "01J".into(),
            timestamp: "2026-12-05T04:00:00Z".into(),
            signature: "c2ln".into(),
            ..Default::default()
        };
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-05T04:01:00Z")
            .unwrap()
            .timestamp_millis();
        let (msg, sig) = signed_message(&h, b"{}", now).unwrap();
        assert_eq!(msg, b"01J.2026-12-05T04:00:00Z.{}");
        assert_eq!(sig, b"sig");
        assert_eq!(
            signed_message(&h, b"{}", now + MAX_AGE_MS),
            Err(WebhookError::Stale)
        );
        let empty = WebhookHeaders::default();
        assert_eq!(
            signed_message(&empty, b"{}", now),
            Err(WebhookError::MissingHeaders)
        );
    }

    #[test]
    fn public_keys_parse_from_pem_or_json() {
        let pem = "-----BEGIN PUBLIC KEY-----\nAAEC\nAwQ=\n-----END PUBLIC KEY-----\n";
        assert_eq!(public_key_der(pem), Some(vec![0, 1, 2, 3, 4]));
        let wrapped = json!({ "data": { "public_key": pem } }).to_string();
        assert_eq!(public_key_der(&wrapped), Some(vec![0, 1, 2, 3, 4]));
        assert_eq!(public_key_der("nope"), None);
    }

    #[test]
    fn authorize_url_asks_with_pkce() {
        let u = authorize_url(
            "https://id.kick.com",
            "cid",
            "https://s/cb",
            "st",
            "ch",
            &[],
        );
        assert!(u.starts_with("https://id.kick.com/oauth/authorize?client_id=cid"));
        assert!(u.contains("code_challenge_method=S256"));
        assert!(u.contains("scope=user%3Aread%20channel%3Aread"));
        assert!(!u.contains("channel%3Awrite"));
        let e = authorize_url(
            "https://id.kick.com",
            "cid",
            "https://s/cb",
            "st",
            "ch",
            &[EDIT_SCOPE, REWARDS_SCOPE, EDIT_SCOPE],
        );
        assert!(e.contains("moderation%3Aban%20channel%3Awrite%20channel%3Arewards%3Awrite"));
        assert_eq!(e.matches("channel%3Awrite").count(), 1);
    }

    #[test]
    fn title_edits_need_channel_write() {
        assert!(can_edit("user:read channel:write"));
        assert!(!can_edit("user:read channel:read"));
        assert!(!can_edit(""));
        assert!(can_reward("channel:rewards:read channel:rewards:write"));
        assert!(!can_reward("channel:rewards:read"));
    }
}
