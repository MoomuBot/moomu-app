//! Whether a channel is live, on any platform. Twitch says so with
//! `stream.online` and `stream.offline`, Kick with `kick.stream.*` from its
//! webhook and YouTube with `youtube.stream.*` from the poller. A stream
//! starts when the first platform goes live and ends when the last one goes
//! offline, so a streamer on Kick alone is live as much as one on Twitch.

use crate::Platform;

/// The events that start and end a stream on each platform.
pub const LIFECYCLE: &str = "('stream.online', 'stream.offline', \
     'kick.stream.online', 'kick.stream.offline', \
     'youtube.stream.online', 'youtube.stream.offline')";

/// The stream going on, or the one going on just before an event.
#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    /// When the first platform went live, Unix ms.
    pub started_at: i64,
    /// Every platform live now, with when it went live.
    pub live: Vec<(Platform, i64)>,
}

impl Session {
    pub fn has(&self, p: Platform) -> bool {
        self.live.iter().any(|(q, _)| *q == p)
    }
}

/// The platform a start or end event belongs to, and whether it starts.
pub fn lifecycle(raw_type: &str) -> Option<(Platform, bool)> {
    Some(match raw_type {
        "stream.online" => (Platform::Twitch, true),
        "stream.offline" => (Platform::Twitch, false),
        "kick.stream.online" => (Platform::Kick, true),
        "kick.stream.offline" => (Platform::Kick, false),
        "youtube.stream.online" => (Platform::Youtube, true),
        "youtube.stream.offline" => (Platform::Youtube, false),
        _ => return None,
    })
}

/// Walk start and end events, oldest first, to the stream going on after
/// the last one.
pub fn walk(rows: impl Iterator<Item = (i64, String)>) -> Option<Session> {
    let mut s: Option<Session> = None;
    for (at, raw) in rows {
        let Some((p, online)) = lifecycle(&raw) else {
            continue;
        };
        if online {
            match s.as_mut() {
                // The same platform going live again missed its offline:
                // a new stream when it is the only one live.
                Some(cur) if cur.live.len() == 1 && cur.has(p) => {
                    *cur = Session {
                        started_at: at,
                        live: vec![(p, at)],
                    };
                }
                Some(cur) => {
                    cur.live.retain(|(q, _)| *q != p);
                    cur.live.push((p, at));
                }
                None => {
                    s = Some(Session {
                        started_at: at,
                        live: vec![(p, at)],
                    })
                }
            }
        } else if let Some(cur) = s.as_mut() {
            cur.live.retain(|(q, _)| *q != p);
            if cur.live.is_empty() {
                s = None;
            }
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(list: &[(i64, &str)]) -> Option<Session> {
        walk(list.iter().map(|(a, r)| (*a, r.to_string())))
    }

    #[test]
    fn one_platform() {
        assert_eq!(rows(&[(1, "stream.online")]).unwrap().started_at, 1);
        assert!(rows(&[(1, "stream.online"), (2, "stream.offline")]).is_none());
        assert!(rows(&[]).is_none());
    }

    #[test]
    fn kick_alone_is_live() {
        let s = rows(&[(5, "kick.stream.online")]).unwrap();
        assert_eq!(s.live, vec![(Platform::Kick, 5)]);
    }

    #[test]
    fn the_stream_lasts_until_the_last_platform_ends() {
        let s = rows(&[
            (1, "stream.online"),
            (2, "kick.stream.online"),
            (3, "stream.offline"),
        ])
        .unwrap();
        assert_eq!(s.started_at, 1, "Kick carried on the stream Twitch began");
        assert_eq!(s.live, vec![(Platform::Kick, 2)]);
        assert!(rows(&[
            (1, "stream.online"),
            (2, "kick.stream.online"),
            (3, "stream.offline"),
            (4, "kick.stream.offline"),
        ])
        .is_none());
    }

    #[test]
    fn a_new_stream_starts_after_all_ended() {
        let s = rows(&[
            (1, "youtube.stream.online"),
            (2, "youtube.stream.offline"),
            (7, "stream.online"),
        ])
        .unwrap();
        assert_eq!(s.started_at, 7);
    }

    #[test]
    fn going_live_again_after_a_missed_offline_is_a_new_stream() {
        let s = rows(&[(1, "stream.online"), (4, "stream.online")]).unwrap();
        assert_eq!(s.started_at, 4);
        let s = rows(&[
            (1, "stream.online"),
            (2, "kick.stream.online"),
            (4, "stream.online"),
        ])
        .unwrap();
        assert_eq!(s.started_at, 1, "Kick was live the whole time");
        assert_eq!(s.live, vec![(Platform::Kick, 2), (Platform::Twitch, 4)]);
    }
}
