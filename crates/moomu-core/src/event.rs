//! The normalized event model.
//!
//! Every platform adapter turns its own payloads into [`Event`]. The shape follows
//! Moomu Control's `Activity` (same kind names, same optional fields) so Moomu Control can read
//! Moomu events with almost no mapping, and adds what Moomu needs on top: the
//! platform, a dedupe id, an actor and the original payload.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Where an event came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Platform {
    #[default]
    Twitch,
    /// Events made by Moomu itself, such as the "Try it" test button.
    Moomu,
    /// Tips paid on Moomu's tip page, through the streamer's own Stripe.
    Stripe,
    /// Kick, through its public API and webhooks (see `crate::kick`).
    Kick,
    /// YouTube live chat, read through the YouTube Data API (see `crate::youtube`).
    Youtube,
    /// TikTok. Its official API has no live chat or events, so a linked
    /// TikTok account only shows on the streamer's pages (see `crate::tiktok`).
    Tiktok,
}

impl Platform {
    pub fn as_str(self) -> &'static str {
        match self {
            Platform::Twitch => "twitch",
            Platform::Moomu => "sylva",
            Platform::Stripe => "stripe",
            Platform::Kick => "kick",
            Platform::Youtube => "youtube",
            Platform::Tiktok => "tiktok",
        }
    }

    /// The streaming platforms a streamer can link to their Moomu channel,
    /// besides Twitch, which they sign in with. TikTok stays a `Platform` for
    /// old events but can no longer be linked: its API gives apps nothing live.
    pub const LINKABLE: [Platform; 2] = [Platform::Kick, Platform::Youtube];

    /// The platforms a streamer can switch off on the Platforms page without
    /// unlinking them: Moomu then ignores their events and stays quiet there.
    pub const SWITCHABLE: [Platform; 3] = [Platform::Twitch, Platform::Kick, Platform::Youtube];

    pub fn parse(s: &str) -> Option<Platform> {
        Some(match s {
            "twitch" => Platform::Twitch,
            "sylva" => Platform::Moomu,
            "stripe" => Platform::Stripe,
            "kick" => Platform::Kick,
            "youtube" => Platform::Youtube,
            "tiktok" => Platform::Tiktok,
            _ => return None,
        })
    }

    /// The name people know the platform by.
    pub fn label(self) -> &'static str {
        match self {
            Platform::Twitch => "Twitch",
            Platform::Moomu => "Moomu",
            Platform::Stripe => "Stripe",
            Platform::Kick => "Kick",
            Platform::Youtube => "YouTube",
            Platform::Tiktok => "TikTok",
        }
    }

    /// The platform a chatter id belongs to. Twitch ids are bare, as they
    /// always were; other platforms' ids carry their name, such as
    /// `kick:4417` or `youtube:UCx...`, so a Kick user and a Twitch user with
    /// the same number never share points, cooldowns or strikes.
    pub fn of_user_id(id: &str) -> Platform {
        match id.split_once(':') {
            Some(("kick", _)) => Platform::Kick,
            Some(("youtube", _)) => Platform::Youtube,
            Some(("tiktok", _)) => Platform::Tiktok,
            _ => Platform::Twitch,
        }
    }

    /// A chatter id as Moomu stores it: see [`Platform::of_user_id`].
    pub fn user_id(self, raw_id: &str) -> String {
        match self {
            Platform::Twitch | Platform::Moomu | Platform::Stripe => raw_id.to_string(),
            p => format!("{}:{raw_id}", p.as_str()),
        }
    }

    /// The platform's own id from a stored chatter id.
    pub fn native_user_id(id: &str) -> &str {
        match Platform::of_user_id(id) {
            Platform::Twitch => id,
            _ => id.split_once(':').map_or(id, |(_, rest)| rest),
        }
    }
}

/// Chat details that every platform has in some form, in one shape, so
/// overlays, Moomu Chat and Moomu Control can draw a line from any platform
/// without reading each platform's payload. Set on chat events from Kick and
/// YouTube; Twitch lines keep their EventSub payload in `raw` as before.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMeta {
    /// The platform's id for the message, for replies and deletes.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub message_id: String,
    /// The chatter's name color, `#rrggbb`, when the platform has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Roles as Twitch names them (`broadcaster`, `moderator`, `vip`,
    /// `subscriber`, `verified`), so chat levels work the same everywhere.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<String>,
    /// The platform's own badges, in its order, for platforms whose badges
    /// Moomu serves itself (Kick: `/badges/kick/<file>.svg`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub badges: Vec<ChatBadge>,
    /// The chatter's picture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    /// Emotes in the message, by the text they replace.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub emotes: Vec<ChatEmote>,
    /// The message this one answers, when it is a reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<ChatReply>,
}

/// One of a chatter's badges, with the image Moomu serves for it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatBadge {
    /// The platform's badge type, such as `moderator` or `sub_gifter`.
    #[serde(rename = "type")]
    pub kind: String,
    /// What the badge says, for a tooltip or alt text.
    pub title: String,
    /// The image, as a path on Moomu's own site.
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatEmote {
    /// The text in the message the emote stands for.
    pub text: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    #[serde(default)]
    pub message_id: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub text: String,
}

/// The feed categories. Names match Moomu Control's `ActivityKind`, plus `Chat`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EventKind {
    Follow,
    Subscriber,
    GiftedSub,
    CommunityGift,
    Cheer,
    Tip,
    Redemption,
    Raid,
    /// A donation through Twitch's charity tool.
    Charity,
    /// A hype train starting (Twitch). Its progress and end stay `Other`.
    HypeTrain,
    Chat,
    Other,
}

impl EventKind {
    /// Whether this kind of event goes into the alert queue by default.
    /// Chat lines and unknown events only go to the feed.
    ///
    /// `GiftedSub` is feed only too: Twitch sends one `channel.subscription.gift`
    /// (our `CommunityGift`, even for a single gift) plus one `channel.subscribe`
    /// per recipient. Alerting on both would play 11 alerts for 10 gifted subs.
    pub fn is_alert(self) -> bool {
        !matches!(
            self,
            EventKind::Chat | EventKind::Other | EventKind::GiftedSub
        )
    }
}

/// The person who caused an event. `None` on the event when it was anonymous.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    pub id: String,
    pub login: String,
    pub display_name: String,
}

/// One normalized event, before it has a sequence number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// Globally unique and stable across platform retries, for example
    /// `twitch:<eventsub message id>`. Used to drop duplicates.
    pub id: String,
    /// The channel this event belongs to, for example `twitch:12826`.
    /// This is the name of the channel's Durable Object.
    pub channel: String,
    pub platform: Platform,
    pub kind: EventKind,
    /// The platform's own name for the event, such as `channel.follow`.
    pub raw_type: String,
    /// RFC 3339 time the platform says the event happened.
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<Actor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// `1000`, `2000`, `3000` or `prime`, as Twitch sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(default)]
    pub gifted: bool,
    /// Who gave a gifted sub, when that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    /// The reward title for channel point redemptions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redemption: Option<String>,
    /// Chat details in one shape for every platform (see [`ChatMeta`]).
    /// Only on Kick and YouTube chat lines for now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<ChatMeta>,
    /// The original payload, so nothing the platform sent is lost.
    #[serde(default)]
    pub raw: Value,
}

/// An event after the channel log stored it. `seq` starts at 1 and has no gaps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredEvent {
    pub seq: u64,
    pub received_at: i64,
    #[serde(flatten)]
    pub event: Event,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chatter_ids_keep_platforms_apart() {
        assert_eq!(Platform::Kick.user_id("12826"), "kick:12826");
        assert_eq!(Platform::Twitch.user_id("12826"), "12826");
        assert_eq!(Platform::of_user_id("kick:12826"), Platform::Kick);
        assert_eq!(Platform::of_user_id("youtube:UCabc"), Platform::Youtube);
        assert_eq!(Platform::of_user_id("12826"), Platform::Twitch);
        assert_eq!(Platform::native_user_id("kick:12826"), "12826");
        assert_eq!(Platform::native_user_id("12826"), "12826");
        for p in Platform::LINKABLE {
            assert_eq!(Platform::parse(p.as_str()), Some(p));
        }
        assert_eq!(
            serde_json::to_value(Platform::Youtube).unwrap(),
            serde_json::json!("youtube")
        );
    }

    #[test]
    fn gift_alerts_once_per_gift_not_per_recipient() {
        assert!(EventKind::CommunityGift.is_alert());
        assert!(!EventKind::GiftedSub.is_alert());
        assert!(!EventKind::Chat.is_alert());
        assert!(EventKind::Follow.is_alert());
        assert!(EventKind::Cheer.is_alert());
    }
}
