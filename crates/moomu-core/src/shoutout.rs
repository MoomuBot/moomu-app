//! Shoutouts: `!so @name` and the ones Moomu gives by itself.
//!
//! A shoutout is a line in chat about another streamer, with what they last
//! played, and Twitch's own shoutout card when the stream is live. Moomu can
//! also give one when someone raids, and when a streamer on the channel's
//! list first chats in a stream.
//!
//! This module holds the settings and everything that needs no network: the
//! line, and when an automatic or Twitch shoutout is due. The channel's
//! Durable Object runs them (see the Worker's `shoutout`).

use serde::{Deserialize, Serialize};

use crate::bot::MAX_REPLY;

/// The most streamers a channel can list for automatic shoutouts.
pub const MAX_STREAMERS: usize = 100;
/// Twitch lets a channel send its own shoutout once every 2 minutes...
pub const NATIVE_GAP_MS: i64 = 2 * 60_000;
/// ...and to the same streamer once every 60 minutes.
pub const NATIVE_TARGET_GAP_MS: i64 = 60 * 60_000;
/// The most raiders the "at least" setting can ask for.
pub const MAX_MIN_RAIDERS: u32 = 10_000;

/// The line Moomu posts unless the streamer writes their own.
pub const DEFAULT_MESSAGE: &str =
    "Go show ${name} some love at ${link}. They were last playing ${game}.";

/// The variables a shoutout line may use.
pub const VARIABLES: &[&str] = &["name", "link", "game"];

/// A channel's shoutout choices.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShoutoutSettings {
    /// The line in chat, with `${name}`, `${link}` and `${game}`.
    pub message: String,
    /// Also send Twitch's own shoutout card while the stream is live.
    pub native: bool,
    /// Shout out whoever raids the channel.
    pub on_raid: bool,
    /// Only raids with at least this many viewers.
    pub min_raiders: u32,
    /// Twitch logins shouted out the first time they chat in a stream.
    pub streamers: Vec<String>,
}

impl Default for ShoutoutSettings {
    fn default() -> Self {
        ShoutoutSettings {
            message: DEFAULT_MESSAGE.into(),
            native: true,
            on_raid: false,
            min_raiders: 1,
            streamers: Vec::new(),
        }
    }
}

impl ShoutoutSettings {
    /// Check settings from the dashboard and tidy them: an empty line goes
    /// back to the default, names lose their `@` and repeats.
    pub fn validated(mut self) -> Result<ShoutoutSettings, String> {
        let message = self.message.trim();
        self.message = if message.is_empty() {
            DEFAULT_MESSAGE.into()
        } else {
            message.to_string()
        };
        if self.message.chars().count() > MAX_REPLY {
            return Err(format!("The shoutout can be up to {MAX_REPLY} characters."));
        }
        for v in variables(&self.message)? {
            if !VARIABLES.contains(&v) {
                return Err(format!(
                    "The shoutout uses ${{{v}}}. It can use ${{name}}, ${{link}} and ${{game}}."
                ));
            }
        }
        self.min_raiders = self.min_raiders.clamp(1, MAX_MIN_RAIDERS);
        let mut streamers: Vec<String> = Vec::new();
        for raw in &self.streamers {
            if raw.trim().is_empty() {
                continue;
            }
            let Some(login) = login(raw) else {
                return Err(format!("\"{}\" is not a Twitch name.", raw.trim()));
            };
            if !streamers.contains(&login) {
                streamers.push(login);
            }
        }
        if streamers.len() > MAX_STREAMERS {
            return Err(format!(
                "Up to {MAX_STREAMERS} streamers can get automatic shoutouts."
            ));
        }
        self.streamers = streamers;
        Ok(self)
    }

    /// Whether a raid of `viewers` gets a shoutout by itself.
    pub fn raid_due(&self, viewers: u64) -> bool {
        self.on_raid && viewers >= self.min_raiders as u64
    }

    /// Whether `login` chatting now gets a shoutout by itself: they are on
    /// the list, the stream is live (it started at `stream_start`), and they
    /// had no shoutout since it started.
    pub fn chat_due(&self, login: &str, stream_start: Option<i64>, last: Option<i64>) -> bool {
        let Some(start) = stream_start else {
            return false;
        };
        let login = login.to_lowercase();
        self.streamers.contains(&login) && last.is_none_or(|t| t < start)
    }
}

/// A Twitch login from what someone typed: `@Maple` gives `maple`.
pub fn login(raw: &str) -> Option<String> {
    let w = raw.trim().trim_start_matches('@').to_lowercase();
    let ok =
        !w.is_empty() && w.len() <= 25 && w.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    ok.then_some(w)
}

/// The `${...}` names in a line, in order.
fn variables(text: &str) -> Result<Vec<&str>, String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("${") {
        let after = &rest[i + 2..];
        let Some(end) = after.find('}') else {
            return Err("A ${ in the shoutout is not closed with }".into());
        };
        out.push(after[..end].trim());
        rest = &after[end + 1..];
    }
    Ok(out)
}

/// The shoutout line for one streamer. When Twitch knows no category for
/// them, sentences that name `${game}` are left out, so the line never says
/// "last playing" and then nothing.
pub fn line(message: &str, name: &str, login: &str, game: Option<&str>) -> String {
    line_with_link(message, name, &format!("twitch.tv/{login}"), game)
}

/// Render only the profile URL verified by the current chat's provider.
pub fn line_with_link(message: &str, name: &str, link: &str, game: Option<&str>) -> String {
    let game = game.map(str::trim).filter(|g| !g.is_empty());
    let kept: String = match game {
        Some(_) => message.to_string(),
        None => sentences(message)
            .into_iter()
            .filter(|s| !s.contains("${game}"))
            .collect::<Vec<_>>()
            .join(" "),
    };
    let text = kept
        .replace("${link}", link)
        .replace("${game}", game.unwrap_or(""))
        .replace("${name}", name);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().take(MAX_REPLY).collect()
}

/// A line split after each `.`, `!` or `?` that ends a sentence (one
/// followed by a space, or the end).
fn sentences(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let bytes = text.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        let ends = matches!(b, b'.' | b'!' | b'?')
            && bytes.get(i + 1).is_none_or(|n| n.is_ascii_whitespace());
        if ends {
            let s = text[start..=i].trim();
            if !s.is_empty() {
                out.push(s);
            }
            start = i + 1;
        }
    }
    let tail = text[start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

/// Whether Twitch's own shoutout may be sent now, given when the channel
/// last sent one and when it last sent one to this streamer. Moomu keeps to
/// Twitch's limits itself, so a busy raid never earns an error.
pub fn native_due(now: i64, last_any: Option<i64>, last_target: Option<i64>) -> bool {
    last_any.is_none_or(|t| now - t >= NATIVE_GAP_MS)
        && last_target.is_none_or(|t| now - t >= NATIVE_TARGET_GAP_MS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verified_links_and_display_names_are_literal() {
        let s = line_with_link(
            DEFAULT_MESSAGE,
            "Maple ${link}",
            "youtube.com/channel/UC123",
            None,
        );
        assert_eq!(
            s,
            "Go show Maple ${link} some love at youtube.com/channel/UC123."
        );
    }

    #[test]
    fn the_line_names_the_streamer_and_their_game() {
        assert_eq!(
            line(DEFAULT_MESSAGE, "Rowan", "rowan", Some("Minecraft")),
            "Go show Rowan some love at twitch.tv/rowan. They were last playing Minecraft."
        );
        assert_eq!(
            line(DEFAULT_MESSAGE, "Rowan", "rowan", None),
            "Go show Rowan some love at twitch.tv/rowan.",
            "no game, no sentence about it"
        );
        assert_eq!(
            line(
                "Follow ${name}! Playing ${game}? ${link}",
                "Ash",
                "ash",
                Some(" ")
            ),
            "Follow Ash! twitch.tv/ash"
        );
        assert_eq!(line(&"x".repeat(600), "A", "a", None).len(), MAX_REPLY);
    }

    #[test]
    fn settings_are_tidied_and_checked() {
        let s = ShoutoutSettings {
            message: "  ".into(),
            min_raiders: 0,
            streamers: vec!["@Rowan".into(), "rowan".into(), " ".into(), "Ash_1".into()],
            ..Default::default()
        }
        .validated()
        .unwrap();
        assert_eq!(s.message, DEFAULT_MESSAGE);
        assert_eq!(s.min_raiders, 1);
        assert_eq!(s.streamers, ["rowan", "ash_1"]);

        let bad = |s: ShoutoutSettings| s.validated().unwrap_err();
        assert!(bad(ShoutoutSettings {
            message: "Hi ${user}".into(),
            ..Default::default()
        })
        .contains("${user}"));
        assert!(bad(ShoutoutSettings {
            message: "Hi ${name".into(),
            ..Default::default()
        })
        .contains("not closed"));
        assert!(bad(ShoutoutSettings {
            streamers: vec!["not a name".into()],
            ..Default::default()
        })
        .contains("not a Twitch name"));
        assert!(bad(ShoutoutSettings {
            streamers: (0..=MAX_STREAMERS).map(|i| format!("s{i}")).collect(),
            ..Default::default()
        })
        .contains("Up to"));
    }

    #[test]
    fn old_settings_read_with_defaults() {
        let s: ShoutoutSettings = serde_json::from_str(r#"{"onRaid": true}"#).unwrap();
        assert!(s.on_raid && s.native);
        assert_eq!(s.message, DEFAULT_MESSAGE);
    }

    #[test]
    fn automatic_shoutouts() {
        let s = ShoutoutSettings {
            on_raid: true,
            min_raiders: 5,
            streamers: vec!["rowan".into()],
            ..Default::default()
        };
        assert!(!s.raid_due(4));
        assert!(s.raid_due(5));
        assert!(!ShoutoutSettings::default().raid_due(100), "off at first");

        assert!(s.chat_due("Rowan", Some(1_000), None));
        assert!(s.chat_due("rowan", Some(1_000), Some(999)), "last stream's");
        assert!(
            !s.chat_due("rowan", Some(1_000), Some(1_000)),
            "once a stream"
        );
        assert!(!s.chat_due("rowan", None, None), "only while live");
        assert!(!s.chat_due("ash", Some(1_000), None), "only the list");
    }

    #[test]
    fn twitch_shoutouts_keep_to_twitchs_limits() {
        let now = 10 * NATIVE_TARGET_GAP_MS;
        assert!(native_due(now, None, None));
        assert!(!native_due(now, Some(now - NATIVE_GAP_MS + 1), None));
        assert!(native_due(now, Some(now - NATIVE_GAP_MS), None));
        assert!(!native_due(now, Some(0), Some(now - 60_000)));
        assert!(native_due(now, Some(0), Some(now - NATIVE_TARGET_GAP_MS)));
    }
}
