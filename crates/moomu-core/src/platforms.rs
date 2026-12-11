//! The streaming platforms a streamer links to their Moomu channel: Kick,
//! Twitch, YouTube and TikTok. None is the main one.
//!
//! A Moomu channel is named for the account it was made with (`twitch:<id>`,
//! `kick:<id>` or `youtube:<id>`). Each linked account feeds the same channel: its chat, alerts, commands,
//! points and overlays. This module says what each platform's official API
//! lets Moomu do ([`capabilities`]) and how a linked account is shown
//! ([`LinkedAccount`]). The per-platform details live in `kick`, `youtube`
//! and `tiktok`.

use serde::{Deserialize, Serialize};

use crate::event::Platform;

/// What Moomu can do on a platform through its official API.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub platform: Platform,
    /// Chat lines reach the feed, overlays, moderation and commands.
    pub chat_read: bool,
    /// Moomu can answer in chat (commands, timers, `!ask`).
    pub chat_send: bool,
    pub follows: bool,
    /// Subs or memberships, including gifted ones.
    pub subs: bool,
    /// Money or platform currency sent to the streamer (Kicks, Super Chats).
    pub tips: bool,
    pub raids: bool,
    pub redemptions: bool,
    /// Deleting lines and timing chatters out.
    pub moderation: bool,
    /// Moomu can tell when the streamer goes live there.
    pub live_status: bool,
}

/// What each platform's API allows, from its developer documentation
/// (read December 2026). Twitch is listed for completeness.
pub fn capabilities(p: Platform) -> Capabilities {
    let none = Capabilities {
        platform: p,
        chat_read: false,
        chat_send: false,
        follows: false,
        subs: false,
        tips: false,
        raids: false,
        redemptions: false,
        moderation: false,
        live_status: false,
    };
    match p {
        Platform::Twitch => Capabilities {
            chat_read: true,
            chat_send: true,
            follows: true,
            subs: true,
            tips: true,
            raids: true,
            redemptions: true,
            moderation: true,
            live_status: true,
            ..none
        },
        // Kick's public API has webhooks for chat, follows, subs, gifted
        // subs, Kicks and reward redemptions, but no event for raids (hosts).
        Platform::Kick => Capabilities {
            chat_read: true,
            chat_send: true,
            follows: true,
            subs: true,
            tips: true,
            redemptions: true,
            moderation: true,
            live_status: true,
            ..none
        },
        // YouTube's live chat carries Super Chats, Super Stickers, gifts and
        // memberships. It has no follow (subscribe) or raid events, and no
        // channel point rewards. Bans cost a lot of quota, so Moomu times
        // out and deletes there too but sparingly.
        Platform::Youtube => Capabilities {
            chat_read: true,
            chat_send: true,
            subs: true,
            tips: true,
            moderation: true,
            live_status: true,
            ..none
        },
        // TikTok's official API (Login Kit, Display API) has no LIVE access
        // at all: no chat, gifts or live status. A linked TikTok account
        // shows on the streamer's pages with its profile and follower count.
        _ => none,
    }
}

/// A linked account as the dashboard, the public pages and apps see it:
/// never its tokens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedAccount {
    pub platform: Platform,
    /// The platform's own id: Kick user id, YouTube channel id, TikTok open id.
    pub id: String,
    /// The handle in links: Kick slug, YouTube handle, TikTok username.
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: String,
    /// The public page of the account.
    #[serde(default)]
    pub url: String,
    /// Unix ms.
    #[serde(default)]
    pub linked_at: i64,
    /// Whether Moomu last saw the streamer live there.
    #[serde(default)]
    pub live: bool,
    /// Followers or subscribers, when the platform shares it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub followers: Option<u64>,
    /// Set when the platform stopped accepting Moomu's tokens: the streamer
    /// should link the account again.
    #[serde(default)]
    pub needs_relink: bool,
}

/// The public page of an account on its platform.
pub fn profile_url(p: Platform, id: &str, login: &str) -> String {
    let login = login.trim_start_matches('@');
    match p {
        Platform::Kick if !login.is_empty() => format!("https://kick.com/{login}"),
        Platform::Youtube if !login.is_empty() && !login.contains(' ') => {
            format!("https://www.youtube.com/@{login}")
        }
        Platform::Youtube => format!("https://www.youtube.com/channel/{id}"),
        Platform::Tiktok if !login.is_empty() => format!("https://www.tiktok.com/@{login}"),
        Platform::Twitch if !login.is_empty() => format!("https://www.twitch.tv/{login}"),
        _ => String::new(),
    }
}

/// An OAuth `state` for linking: `<channel key>.<platform>.<random>`. The
/// callback finds the channel from it; the channel checks the whole value.
pub fn link_state(channel: &str, p: Platform, random: &str) -> String {
    format!("{channel}.{}.{random}", p.as_str())
}

/// The channel key and platform in a link `state`.
pub fn parse_link_state(state: &str) -> Option<(&str, Platform)> {
    let (rest, random) = state.rsplit_once('.')?;
    let (channel, platform) = rest.rsplit_once('.')?;
    if random.is_empty() || channel.is_empty() {
        return None;
    }
    Some((channel, Platform::parse(platform)?))
}

/// Form encoding for OAuth token requests (`application/x-www-form-urlencoded`).
pub fn form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", crate::auth::encode(k), crate::auth::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// A short name from free text, for logins made from display names.
pub(crate) fn loginish(name: &str) -> String {
    name.trim_start_matches('@')
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .take(40)
        .collect()
}

/// Why a platform's token endpoint turned a sign in down, from its OAuth
/// `error` code (RFC 6749), as the code the Platforms page explains:
///
/// * `client`: it does not accept Moomu's client id and secret together,
///   usually because the secret saved on the server belongs to another client.
/// * `redirect`: the return address is not one the client allows.
/// * `grant`: the sign in expired or was already used. Trying again works.
/// * `token`: anything else, or no code at all.
pub fn token_problem(error: &str) -> &'static str {
    match error {
        "invalid_client" | "unauthorized_client" => "client",
        "redirect_uri_mismatch" => "redirect",
        "invalid_grant" => "grant",
        _ => "token",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn token_problems() {
        use super::token_problem;
        assert_eq!(token_problem("invalid_client"), "client");
        assert_eq!(token_problem("unauthorized_client"), "client");
        assert_eq!(token_problem("redirect_uri_mismatch"), "redirect");
        assert_eq!(token_problem("invalid_grant"), "grant");
        assert_eq!(token_problem(""), "token");
        assert_eq!(token_problem("server_error"), "token");
    }

    use super::*;

    #[test]
    fn states_round_trip() {
        let s = link_state("twitch:12826", Platform::Kick, "abc123");
        assert_eq!(parse_link_state(&s), Some(("twitch:12826", Platform::Kick)));
        assert_eq!(parse_link_state("twitch:1.nope.x"), None);
        assert_eq!(parse_link_state("twitch:1.kick."), None);
    }

    #[test]
    fn tiktok_has_no_live_features() {
        let t = capabilities(Platform::Tiktok);
        assert!(!t.chat_read && !t.chat_send && !t.live_status);
        let k = capabilities(Platform::Kick);
        assert!(k.chat_read && k.chat_send && !k.raids);
        let y = capabilities(Platform::Youtube);
        assert!(y.tips && !y.follows);
    }

    #[test]
    fn links_to_profiles() {
        assert_eq!(
            profile_url(Platform::Kick, "1", "haruxee"),
            "https://kick.com/haruxee"
        );
        assert_eq!(
            profile_url(Platform::Youtube, "UCx", "@haruxee"),
            "https://www.youtube.com/@haruxee"
        );
        assert_eq!(
            profile_url(Platform::Youtube, "UCx", ""),
            "https://www.youtube.com/channel/UCx"
        );
        assert_eq!(
            profile_url(Platform::Tiktok, "o", "haruxee"),
            "https://www.tiktok.com/@haruxee"
        );
        assert_eq!(form(&[("a b", "c&d")]), "a%20b=c%26d");
    }
}
