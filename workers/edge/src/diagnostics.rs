//! Private, bounded action history for one channel. A failure to write history
//! must never turn a successful send into a retry. Keep chat content, provider
//! payloads and identities out of this table.

use crate::channel::ChannelDo;
use moomu_core::{bot::Skip, Event, EventKind, Platform};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use worker::*;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS diagnostics (
    id       INTEGER PRIMARY KEY,
    at       INTEGER NOT NULL,
    platform TEXT NOT NULL,
    kind     TEXT NOT NULL,
    status   TEXT NOT NULL,
    label    TEXT NOT NULL,
    detail   TEXT NOT NULL
);";
const LIMIT: i64 = 100;
const KEEP_MS: i64 = 7 * 86_400_000;

#[derive(Deserialize, Serialize)]
pub(crate) struct Diagnostic {
    id: f64,
    at: f64,
    platform: String,
    kind: String,
    status: String,
    label: String,
    detail: String,
}

#[derive(Clone, Copy)]
pub(crate) enum Action<'a> {
    Command(&'a str),
    Timer(&'a str),
    Alert(&'a str),
    Announcement(&'static str),
    Connection(&'static str),
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Status {
    Sent,
    Skipped,
    Failed,
    Queued,
    Played,
    Recovered,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Self::Sent => "sent",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
            Self::Queued => "queued",
            Self::Played => "played",
            Self::Recovered => "recovered",
        }
    }
}

/// Avoid persisting a row for every chat line or alarm while a reminder is
/// waiting on the same interval. Command spam is throttled separately.
#[derive(Default)]
pub(crate) struct Recent {
    holds: HashMap<(&'static str, String), (i64, &'static str)>,
    commands: HashMap<(&'static str, String), (i64, &'static str)>,
}

impl Recent {
    fn new_hold(&mut self, p: Platform, id: &str, since: i64, why: &'static str) -> bool {
        if self.holds.len() >= 128 {
            self.holds.clear();
        }
        self.holds.insert((p.as_str(), id.into()), (since, why)) != Some((since, why))
    }

    fn new_skip(&mut self, p: Platform, name: &str, now: i64, why: &'static str) -> bool {
        let key = (p.as_str(), name.to_string());
        if self
            .commands
            .get(&key)
            .is_some_and(|&(last, reason)| reason == why && now - last < 10_000)
        {
            return false;
        }
        if self.commands.len() >= 128 {
            self.commands.clear();
        }
        self.commands.insert(key, (now, why));
        true
    }
}

impl ChannelDo {
    pub(crate) fn diagnostic_history(&self) -> Result<Vec<Diagnostic>> {
        let cutoff = Date::now().as_millis() as i64 - KEEP_MS;
        self.sql
            .exec(
                "SELECT id, at, platform, kind, status, label, detail
             FROM diagnostics WHERE at >= ? ORDER BY id DESC LIMIT ?",
                vec![cutoff.into(), LIMIT.into()],
            )?
            .to_array()
    }

    pub(crate) fn diagnose(
        &self,
        platform: Platform,
        action: Action<'_>,
        status: Status,
        detail: &'static str,
    ) {
        let now = Date::now().as_millis() as i64;
        let (kind, label) = match action {
            Action::Command(label) => {
                if status == Status::Skipped
                    && !self
                        .recent_diagnostics
                        .borrow_mut()
                        .new_skip(platform, label, now, detail)
                {
                    return;
                }
                ("command", label)
            }
            Action::Timer(label) => ("timer", label),
            Action::Alert(label) => ("alert", label),
            Action::Announcement(label) => ("announcement", label),
            Action::Connection(label) => ("connection", label),
        };
        let write = self.sql.exec(
            "INSERT INTO diagnostics (at, platform, kind, status, label, detail) VALUES (?, ?, ?, ?, ?, ?)",
            vec![now.into(), platform.as_str().into(), kind.into(), status.name().into(), label.into(), detail.into()],
        );
        if write.is_err() || self.sql.exec(
            "DELETE FROM diagnostics WHERE id <= (SELECT MAX(id) - ? FROM diagnostics) OR at < ?",
            vec![LIMIT.into(), (now - KEEP_MS).into()],
        ).is_err() {
            console_warn!("Could not update channel diagnostics");
        }
    }

    pub(crate) fn connection_diagnostic(
        &self,
        platform: Platform,
        recovered: bool,
        label: &'static str,
        detail: &'static str,
    ) {
        self.diagnose(
            platform,
            Action::Connection(label),
            if recovered {
                Status::Recovered
            } else {
                Status::Failed
            },
            detail,
        );
    }

    pub(crate) fn diagnose_timer_hold(
        &self,
        platform: Platform,
        timer: &moomu_core::bot::Timer,
        since: i64,
        why: &'static str,
    ) {
        if !self
            .recent_diagnostics
            .borrow_mut()
            .new_hold(platform, &timer.id, since, why)
        {
            return;
        }
        let detail = match why {
            "quiet" => "The chat went quiet. Waiting for a new viewer message before posting.",
            "chat" => "The interval elapsed. Waiting for more viewer messages in this chat.",
            "relink" => "Reconnect this account before the timer can post.",
            _ => "The platform isn’t accepting scheduled messages right now. Check Connections.",
        };
        // Hibernation clears Recent. Consult the bounded history only on a
        // cache miss so unrelated alarms cannot keep writing the same hold.
        #[derive(Deserialize)]
        struct LastHold {
            detail: String,
        }
        let previous = self
            .sql
            .exec(
                "SELECT detail FROM diagnostics
             WHERE kind = 'timer' AND status = 'skipped' AND platform = ? AND label = ? AND at >= ?
             ORDER BY id DESC LIMIT 1",
                vec![
                    platform.as_str().into(),
                    timer.name.as_str().into(),
                    since.into(),
                ],
            )
            .and_then(|cursor| cursor.to_array::<LastHold>());
        if previous.is_ok_and(|rows| rows.first().is_some_and(|last| last.detail == detail)) {
            return;
        }
        self.diagnose(
            platform,
            Action::Timer(&timer.name),
            Status::Skipped,
            detail,
        );
    }

    pub(crate) fn diagnose_skip(&self, platform: Platform, command: &str, reason: Skip) {
        let detail = match reason {
            Skip::Off => "This command is switched off.",
            Skip::Level => "The sender’s role didn’t meet the command’s permission level.",
            Skip::Cooldown => "The command or viewer was still on cooldown.",
            Skip::Unknown | Skip::NotACommand => return,
        };
        self.diagnose(platform, Action::Command(command), Status::Skipped, detail);
    }

    pub(crate) fn diagnose_send(
        &self,
        platform: Platform,
        action: Action<'_>,
        result: &Result<bool>,
    ) {
        let (status, detail) = match result {
            Ok(true) => (Status::Sent, "The platform accepted the message."),
            Ok(false) => (Status::Failed, "The platform didn’t confirm delivery. Check the chat connection and bot permissions."),
            Err(_) => (Status::Failed, "Couldn’t send the message. Check the chat connection and try again."),
        };
        self.diagnose(platform, action, status, detail);
    }

    pub(crate) fn diagnose_alert(&self, ev: &Event, status: Status, detail: &'static str) {
        let label = match (ev.platform, ev.kind) {
            (_, EventKind::Follow) => "Follow",
            (Platform::Youtube, EventKind::Subscriber) => "Membership",
            (_, EventKind::Subscriber) => "Subscription",
            (Platform::Youtube, EventKind::CommunityGift) => "Gift memberships",
            (_, EventKind::CommunityGift) => "Gift subscriptions",
            (Platform::Kick, EventKind::Cheer) => "Kicks",
            (Platform::Youtube, EventKind::Cheer) => "Jewels",
            (_, EventKind::Cheer) => "Cheer",
            (Platform::Youtube, EventKind::Tip) if ev.raw_type == "youtube.superStickerEvent" => {
                "Super Sticker"
            }
            (Platform::Youtube, EventKind::Tip) => "Super Chat",
            (_, EventKind::Tip) => "Tip",
            (_, EventKind::Raid) => "Raid",
            (_, EventKind::Charity) => "Charity donation",
            (_, EventKind::HypeTrain) => "Hype train",
            (_, EventKind::Redemption) => "Reward redemption",
            _ => return,
        };
        let label = if ev.id.contains(":test:") {
            format!("Test · {label}")
        } else {
            label.to_string()
        };
        self.diagnose(ev.platform, Action::Alert(&label), status, detail);
    }

    // A redeems overlay can reconnect hours later. Record one summary per
    // source, even when many old redemptions expired at once.
    pub(crate) fn diagnose_expired_redeems(&self, now: i64) {
        #[derive(Deserialize)]
        struct Source {
            platform: Platform,
        }
        let sources = self
            .sql
            .exec(
                "SELECT DISTINCT json_extract(e.body, '$.platform') AS platform
             FROM alerts a JOIN events e ON e.seq = a.event_seq
             WHERE a.lane = 'redeem' AND a.status = 'skipped' AND a.ended_at = ?",
                vec![now.into()],
            )
            .and_then(|cursor| cursor.to_array::<Source>());
        if let Ok(sources) = sources {
            for source in sources {
                self.diagnose(
                    source.platform,
                    Action::Alert("Reward redemption"),
                    Status::Skipped,
                    "Older rewards expired while the overlay was disconnected.",
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeats_are_scoped_to_platform_reason_and_interval() {
        let mut recent = Recent::default();
        assert!(recent.new_hold(Platform::Kick, "t1", 10, "chat"));
        assert!(!recent.new_hold(Platform::Kick, "t1", 10, "chat"));
        assert!(recent.new_hold(Platform::Youtube, "t1", 10, "chat"));
        assert!(recent.new_hold(Platform::Kick, "t1", 10, "quiet"));
        assert!(recent.new_hold(Platform::Kick, "t1", 20, "quiet"));
        assert!(recent.new_skip(Platform::Twitch, "!hello", 1, "off"));
        assert!(!recent.new_skip(Platform::Twitch, "!hello", 2, "off"));
        assert!(recent.new_skip(Platform::Twitch, "!hello", 3, "level"));
        assert!(recent.new_skip(Platform::Twitch, "!hello", 10_003, "level"));
    }
}
