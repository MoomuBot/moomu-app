//! The channel's stream across platforms (see `moomu_core::live`), read
//! from the event log.

use moomu_core::live::{walk, Session, LIFECYCLE};
use moomu_core::Platform;
use serde::Deserialize;
use worker::*;

use crate::channel::ChannelDo;

/// How many of the newest start and end events are read to work out the
/// stream. Far more than one stream needs, even on all three platforms.
const WINDOW: i64 = 60;
/// Kick and YouTube can miss an offline event. A platform said to be live
/// for longer than this is taken as offline. Twitch ends streams at 48 hours.
const STALE_MS: i64 = 48 * 3600 * 1000;
/// Every event number, for "all events".
const MAX_SAFE: i64 = 9_007_199_254_740_991;

#[derive(Deserialize)]
struct Row {
    at: f64,
    raw_type: String,
}

impl ChannelDo {
    /// The stream as of the event numbered `upto` (all events when `None`).
    /// Kick and YouTube count only while linked, switched on, and seen live
    /// in the last two days.
    pub(crate) fn session_upto(&self, upto: Option<i64>) -> Result<Option<Session>> {
        let rows: Vec<Row> = self
            .sql
            .exec(
                &format!(
                    "SELECT received_at AS at, json_extract(body, '$.rawType') AS raw_type FROM events
                     WHERE kind = 'other' AND event_id NOT LIKE 'sylva:test:%'
                       AND json_extract(body, '$.rawType') IN {LIFECYCLE} AND seq <= ?
                     ORDER BY seq DESC LIMIT {WINDOW}"
                ),
                vec![upto.unwrap_or(MAX_SAFE).into()],
            )?
            .to_array()?;
        let Some(mut s) = walk(rows.into_iter().rev().map(|r| (r.at as i64, r.raw_type))) else {
            return Ok(None);
        };
        let now = Date::now().as_millis() as i64;
        let mut keep = Vec::new();
        for (p, at) in s.live {
            let ok = match p {
                Platform::Twitch => true,
                _ => now - at < STALE_MS && self.platform_on(p)? && self.linked(p)?.is_some(),
            };
            if ok {
                keep.push((p, at));
            }
        }
        if keep.is_empty() {
            return Ok(None);
        }
        s.live = keep;
        Ok(Some(s))
    }

    /// The stream going on now, on any platform.
    pub(crate) fn live_session(&self) -> Result<Option<Session>> {
        self.session_upto(None)
    }
}
