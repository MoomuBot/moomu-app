//! Frames on the realtime websocket that overlays, the dashboard and Moomu Control use.
//!
//! Every frame is one JSON object with a `type` field.
//!
//! Client to server:
//! * `hello { role, lastSeq }` first, after the socket opens. When `lastSeq` is
//!   given the server replays every event after it (`event` frames, oldest
//!   first, at most [`REPLAY_LIMIT`]), then sends `ready`. Without `lastSeq`
//!   the client starts live from the head of the log. Overlays
//!   then also get the alert that is playing, if any, so an OBS reload never
//!   loses it.
//! * `ack { alertId }` when an overlay finished showing an alert.
//! * `speechCue` when the visual's effect ends, then `speechStarted` and
//!   `speechDone` from the single source selected to play that alert's voice.
//! * `ping` keeps a connection alive without waking a hibernating object (the
//!   server answers `pong` automatically).
//!
//! Server to client:
//! * `event { seq, ... }` for each new or replayed event, in `seq` order.
//! * `ready { headSeq, state }` once replay is finished.
//! * `play { alertId, muted, event, view }` tells overlays to show one alert.
//! * `widgets { recent, latest, chat, goal }` gives a widget what it shows
//!   when it connects, and again whenever the widget settings change.
//! * `stop { alertId }` tells overlays to hide an alert that was skipped.
//! * `state { ... }` whenever pause, mute or the current alert changes.
//! * `songs { ... }` (feeds) whenever the song requests or what Spotify plays
//!   change (see [`crate::songs::SongsView`]).

use serde::{Deserialize, Serialize};

use crate::event::StoredEvent;

/// The most events replayed over the socket after a reconnect.
pub const REPLAY_LIMIT: u64 = 1000;

/// Sent as a plain text frame. The runtime answers it with [`PONG`] without
/// waking the channel's Durable Object, so keepalives cost nothing.
pub const PING: &str = r#"{"type":"ping"}"#;
pub const PONG: &str = r#"{"type":"pong"}"#;

/// What kind of client is connected. Overlays receive `play` frames and their
/// acks drive the alert queue; feeds (dashboard, Moomu Control) only watch; widgets
/// (event list, labels, goal, chat box) watch and get `widgets` frames. The
/// redeems overlay gets `redeem` frames for channel point redemptions and
/// text to speech, from a queue of their own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Overlay,
    Feed,
    Widget,
    Redeems,
    /// The viewer media overlay: videos and clips viewers asked for.
    Media,
    /// Audio only. Does not receive events, widget data or alert details.
    Speech,
}

impl Role {
    pub fn tag(self) -> &'static str {
        match self {
            Role::Overlay => "overlay",
            Role::Feed => "feed",
            Role::Widget => "widget",
            Role::Redeems => "redeems",
            Role::Media => "media",
            Role::Speech => "speech",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClientFrame {
    #[serde(rename_all = "camelCase")]
    Hello {
        role: Role,
        #[serde(default)]
        last_seq: Option<u64>,
        /// Older OBS sources play a clip directly from the alert view.
        #[serde(default)]
        speech_cues: bool,
    },
    #[serde(rename_all = "camelCase")]
    Ack {
        alert_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    SpeechCue {
        alert_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    SpeechStarted {
        alert_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    SpeechDone {
        alert_id: u64,
        #[serde(default)]
        failed: bool,
    },
    /// The media overlay finished an item. `failed` when it could not play
    /// (a video that can't be embedded, a file that won't load).
    #[serde(rename_all = "camelCase")]
    MediaDone {
        id: String,
        #[serde(default)]
        failed: bool,
    },
    Ping,
}

/// Readable alert queue state. This is what Moomu Control could never get from SE.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertState {
    pub paused: bool,
    pub muted: bool,
    /// The alert on screen now, if any.
    pub playing: Option<u64>,
    /// How many alerts wait behind it.
    pub queued: u64,
    pub overlays_connected: u64,
    /// The redemption on the redeems overlay now, if any.
    #[serde(default)]
    pub redeem_playing: Option<u64>,
    /// How many redemptions wait behind it.
    #[serde(default)]
    pub redeems_queued: u64,
    /// How many redeems overlays are open (OBS sources and previews).
    #[serde(default)]
    pub redeem_overlays_connected: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerFrame {
    Event(StoredEvent),
    /// An event already sent changed: the same title or category change came
    /// from another platform and joined it (see `crate::stream_info`). Feeds
    /// put it in place of the one with the same `seq`.
    Updated(StoredEvent),
    #[serde(rename_all = "camelCase")]
    Ready {
        head_seq: u64,
        /// True when more than [`REPLAY_LIMIT`] events were missed. The client
        /// should page through `GET /v1/channels/{key}/events?after=` instead.
        replay_truncated: bool,
        state: AlertState,
    },
    #[serde(rename_all = "camelCase")]
    Play {
        alert_id: u64,
        muted: bool,
        #[serde(default)]
        speech_linked: bool,
        event: StoredEvent,
        /// What to show, from the channel's alert settings.
        view: crate::alerts::AlertView,
    },
    /// A channel point redemption for the redeems overlay. It answers with
    /// `ack` like an alert overlay.
    #[serde(rename_all = "camelCase")]
    Redeem {
        alert_id: u64,
        muted: bool,
        #[serde(default)]
        speech_linked: bool,
        event: StoredEvent,
        view: crate::redeems::RedeemView,
    },
    #[serde(rename_all = "camelCase")]
    Stop {
        alert_id: u64,
    },
    /// Only the chosen player gets a clip. Other overlays receive timing only.
    #[serde(rename_all = "camelCase")]
    SpeechPlay {
        alert_id: u64,
        tts: String,
        volume: u8,
        timeout_ms: u32,
    },
    #[serde(rename_all = "camelCase")]
    SpeechStarted {
        alert_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    SpeechDone {
        alert_id: u64,
    },
    SpeechState {
        muted: bool,
        paused: bool,
    },
    State(AlertState),
    Widgets(crate::widgets::WidgetData),
    /// The top labels changed (sent to widgets after a cheer or a gift).
    Top {
        top: Vec<crate::scene::TopEntry>,
    },
    /// Tips waiting for approval changed (sent to the dashboard and Moomu Control,
    /// which then read `GET tips/held`).
    Tips {
        held: u32,
    },
    Songs(Box<crate::songs::SongsView>),
    /// For the media overlay: play this now.
    MediaPlay(crate::viewer_media::Cue),
    /// For the media overlay: stop this item (skipped or removed).
    MediaStop {
        id: String,
    },
    /// For the media overlay: hold or go on, and how loud.
    MediaControl {
        paused: bool,
        volume: u32,
    },
    /// A platform was linked or unlinked (sent to Moomu Chat and Moomu Control,
    /// which then borrow its token again or stop using it).
    Platforms {
        platform: String,
        linked: bool,
    },
    #[serde(rename_all = "camelCase")]
    Error {
        message: String,
    },
}

/// Commands from the dashboard or Moomu Control (`POST /v1/channels/{key}/alerts/{action}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AlertAction {
    Pause,
    Resume,
    Mute,
    Unmute,
    Skip,
    /// Skip the redemption on the redeems overlay.
    SkipRedeem,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_parses_with_and_without_last_seq() {
        let f: ClientFrame =
            serde_json::from_str(r#"{"type":"hello","role":"overlay","lastSeq":42}"#).unwrap();
        assert_eq!(
            f,
            ClientFrame::Hello {
                role: Role::Overlay,
                speech_cues: false,
                last_seq: Some(42)
            }
        );
        let f: ClientFrame = serde_json::from_str(r#"{"type":"hello","role":"feed"}"#).unwrap();
        assert_eq!(
            f,
            ClientFrame::Hello {
                role: Role::Feed,
                speech_cues: false,
                last_seq: None
            }
        );
    }

    #[test]
    fn ping_constant_parses() {
        assert_eq!(
            serde_json::from_str::<ClientFrame>(PING).unwrap(),
            ClientFrame::Ping
        );
    }

    #[test]
    fn ack_parses() {
        let f: ClientFrame = serde_json::from_str(r#"{"type":"ack","alertId":7}"#).unwrap();
        assert_eq!(f, ClientFrame::Ack { alert_id: 7 });
    }

    #[test]
    fn state_frame_is_flat() {
        let s = serde_json::to_value(ServerFrame::State(AlertState {
            paused: true,
            ..Default::default()
        }))
        .unwrap();
        assert_eq!(s["type"], "state");
        assert_eq!(s["paused"], true);
    }

    #[test]
    fn platforms_frame_is_what_the_apps_read() {
        let s = serde_json::to_value(ServerFrame::Platforms {
            platform: "kick".into(),
            linked: false,
        })
        .unwrap();
        assert_eq!(
            s,
            serde_json::json!({"type": "platforms", "platform": "kick", "linked": false})
        );
    }

    #[test]
    fn actions_are_kebab_case() {
        let a: AlertAction = serde_json::from_str(r#""unmute""#).unwrap();
        assert_eq!(a, AlertAction::Unmute);
    }
}
