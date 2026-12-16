//! Team access: people the owner lets help run a channel.
//!
//! Each teammate signs in to their own Moomu account and gets one role:
//!
//! * **Editor** edits channel settings and can read the overlay link. Owner
//!   actions such as managing team access and rotating the link stay private.
//! * **Moderator** runs the live parts: the alert queue, moderation's log,
//!   viewers' points, the store queue, giveaways, quotes and counters.
//!   Everything else is read only.
//! * **Viewer** has read-only access to the shared dashboard.
//!
//! [`allows`] is the single rule the Worker checks on every channel request,
//! so the dashboard hiding a button is a courtesy, never the protection.

use serde::{Deserialize, Serialize};

/// The most people a channel can add to its team.
pub const MAX_TEAM: usize = 25;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Moderator,
    Editor,
    Owner,
}

impl Role {
    pub fn parse(s: &str) -> Option<Role> {
        match s {
            "viewer" => Some(Role::Viewer),
            "moderator" => Some(Role::Moderator),
            "editor" => Some(Role::Editor),
            "owner" => Some(Role::Owner),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Moderator => "moderator",
            Role::Editor => "editor",
            Role::Owner => "owner",
        }
    }
}

/// Whether `role` may make a request to the channel API. `rest` is the path
/// after `/v1/channels/{key}/`, split on `/`.
pub fn allows(role: Role, post: bool, rest: &[&str]) -> bool {
    if role == Role::Owner {
        return true;
    }
    match rest {
        // The team and unpublished public-page settings belong to the owner.
        ["team", ..] | ["channel-cover"] | ["schedule"] => false,
        // An import uses the owner's own StreamElements account.
        ["import", ..] => false,
        // The overlay link is a secret that shows the channel's alerts.
        ["overlay"] => role >= Role::Editor && !post,
        ["overlay", "rotate"] => false,
        // Only the owner decides where their money goes and how tips work.
        ["tips", "held"] if !post => role >= Role::Moderator,
        ["tips", _, "approve" | "hide"] if post => role >= Role::Moderator,
        ["tips", ..] | ["speech", "guard"] => false,
        // `!ask` spends the owner's own AI credit.
        ["bot", "ask"] => false,
        // The Spotify sign in is the owner's own account.
        ["songs", "spotify", ..] => false,
        // The Discord channel Moomu posts in is the owner's to choose.
        ["discord", "connect" | "webhook" | "disconnect" | "destination" | "server-disconnect"] => {
            false
        }
        ["discord", "videos" | "recap", "connect" | "webhook" | "disconnect" | "destination"] => {
            false
        }
        // Linked streaming accounts are the owner's own.
        ["platforms", ..] if post => false,
        _ if !post => true,
        _ if role == Role::Editor => true,
        _ if role == Role::Moderator => matches!(
            rest,
            ["alerts", ..]
                | ["moderation", "log", _, "undo"]
                | ["loyalty", "viewers", _, "adjust"]
                | ["loyalty", "redemptions", ..]
                | ["giveaways", ..]
                | ["bot", "quotes", ..]
                // Moderators run the song queue; settings stay with editors.
                | ["songs", "skip" | "add" | "clear" | "unban"]
                | ["songs", _, "remove"]
                // And the viewer media queue the same way.
                | ["viewer-media", "skip" | "skip-clip" | "pause" | "resume" | "clear" | "add"]
                | ["viewer-media", _, "approve" | "remove"]
                | ["bot", "counters", _, "set"]
                // Stream Deck keys a moderator could do in chat (!so, !clip).
                | ["deck", "shoutout" | "clip"]
                // Trying a message changes nothing.
                | ["bot", "try"]
                | ["moderation", "try"]
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn can(role: Role, post: bool, path: &str) -> bool {
        let rest: Vec<&str> = path.split('/').collect();
        allows(role, post, &rest)
    }

    #[test]
    fn tip_permissions() {
        for role in [Role::Viewer, Role::Moderator, Role::Editor, Role::Owner] {
            let owner = role == Role::Owner;
            assert_eq!(can(role, false, "tips"), owner);
            for action in [
                "connect",
                "disconnect",
                "settings",
                "id/refund",
                "id/reject",
                "id/block",
            ] {
                assert_eq!(can(role, true, &format!("tips/{action}")), owner);
            }
            let moderate = role >= Role::Moderator;
            assert_eq!(can(role, false, "tips/held"), moderate);
            assert_eq!(can(role, true, "tips/id/approve"), moderate);
            assert_eq!(can(role, true, "tips/id/hide"), moderate);
        }
    }

    #[test]
    fn roles() {
        for r in ["viewer", "moderator", "editor", "owner"] {
            assert_eq!(Role::parse(r).unwrap().as_str(), r);
        }
        assert_eq!(Role::parse("admin"), None);

        assert!(can(Role::Owner, true, "team"));
        assert!(can(Role::Owner, true, "channel-cover"));
        assert!(!can(Role::Editor, true, "channel-cover"));
        assert!(can(Role::Owner, true, "overlay/rotate"));
        for r in [Role::Viewer, Role::Moderator, Role::Editor] {
            assert!(!can(r, false, "team"), "{r:?}");
            assert!(!can(r, true, "team/preview"), "{r:?}");
            assert!(!can(r, true, "team/youtube:UCexample/role"), "{r:?}");
            assert!(!can(r, true, "team/123/remove"), "{r:?}");
            assert!(!can(r, true, "overlay/rotate"), "{r:?}");
            assert!(can(r, false, "history"), "{r:?}");
            assert!(can(r, false, "ws"), "{r:?}");
        }
        assert!(can(Role::Editor, false, "overlay"));
        assert!(!can(Role::Moderator, false, "overlay"));
        assert!(can(Role::Editor, true, "alert-settings"));
        assert!(can(Role::Editor, true, "scene/publish"));

        assert!(can(Role::Moderator, true, "alerts/pause"));
        assert!(can(Role::Moderator, true, "giveaways/3/draw"));
        assert!(can(Role::Moderator, true, "loyalty/redemptions/9/refund"));
        assert!(can(Role::Moderator, true, "loyalty/viewers/77/adjust"));
        assert!(can(Role::Moderator, true, "moderation/log/4/undo"));
        assert!(can(Role::Moderator, true, "bot/quotes"));
        assert!(can(Role::Moderator, true, "bot/counters/deaths/set"));
        assert!(can(Role::Moderator, true, "bot/try"));
        assert!(can(Role::Moderator, true, "deck/shoutout"));
        assert!(can(Role::Moderator, true, "deck/clip"));
        assert!(can(Role::Moderator, true, "viewer-media/skip"));
        assert!(can(Role::Moderator, true, "viewer-media/a1b2c3/approve"));
        assert!(!can(Role::Moderator, true, "viewer-media"));
        assert!(!can(Role::Moderator, true, "viewer-media/bonk/test"));
        assert!(!can(Role::Moderator, true, "deck/ad"));
        assert!(!can(Role::Moderator, true, "deck/chat"));
        assert!(can(Role::Editor, true, "deck/ad"));
        assert!(!can(Role::Viewer, true, "deck/shoutout"));
        assert!(!can(Role::Editor, true, "bot/ask"));
        assert!(!can(Role::Moderator, true, "bot/timers/t1/send"));
        assert!(!can(Role::Moderator, true, "bot"));
        assert!(!can(Role::Moderator, true, "loyalty"));
        assert!(!can(Role::Moderator, true, "loyalty/store"));
        assert!(!can(Role::Moderator, true, "moderation"));
        assert!(!can(Role::Moderator, true, "test-event"));
        assert!(!can(Role::Moderator, true, "twitch/subscribe"));

        assert!(!can(Role::Viewer, true, "alerts/pause"));
        assert!(!can(Role::Viewer, true, "giveaways"));
    }
}
