//! A timer belongs to a channel. Its clock, viewer count, silence check and
//! spacing from other reminders belong to one destination within that channel.
//! The dashboard, alarm and chat handler all use the same eligibility decision.

use crate::bot::sender;
use crate::channel::ChannelDo;
use crate::diagnostics::{Action, Status};
use moomu_core::bot::{self, BotSettings, ReplyContext, Timer};
use moomu_core::{live::Session, Platform, StoredEvent};
use serde::{Deserialize, Serialize};
use worker::*;

const TIMER_GAP_MS: i64 = 30_000;
const QUIET_MS: i64 = 5 * 60_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimerPlatform {
    platform: Platform,
    can_send: bool,
    #[serde(skip)]
    uptime_ms: Option<i64>,
    pub(crate) timers: Vec<TimerStatus>,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimerStatus {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    next_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    waiting: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines_needed: Option<u32>,
    #[serde(skip)]
    held_since: Option<i64>,
}

#[derive(Deserialize)]
struct TimerRow {
    id: String,
    platform: Platform,
    last: f64,
    lines: f64,
    active: f64,
}

struct Destination {
    platform: Platform,
    live: bool,
    blocked: Option<&'static str>,
    gap_until: i64,
}

impl Destination {
    fn status(
        &self,
        timer: &Timer,
        row: Option<&TimerRow>,
        enabled: bool,
        now: i64,
    ) -> TimerStatus {
        let lines = row.map_or(0, |r| r.lines as u32);
        let wait = |reason| TimerStatus {
            id: timer.id.clone(),
            waiting: Some(reason),
            lines_needed: (reason == "chat").then(|| timer.lines.saturating_sub(lines)),
            next_at: None,
            // Only a hold that actually prevented an otherwise due post
            // belongs in history. An idle, offline or disabled timer doesn't.
            held_since: row
                .filter(|r| {
                    matches!(reason, "chat" | "quiet" | "relink" | "unavailable")
                        && timer
                            .due_at(r.last as i64, timer.lines, self.live)
                            .is_some_and(|due| now >= due.max(self.gap_until))
                })
                .map(|r| r.last as i64),
        };
        if !timer.enabled {
            return wait("off");
        }
        if !enabled {
            return wait("bot");
        }
        if let Some(reason) = self.blocked {
            return wait(reason);
        }
        if timer.live_only && !self.live {
            return wait("live");
        }
        let Some(row) = row else {
            return wait("unavailable");
        };
        let Some(due) = timer.due_at(row.last as i64, lines, self.live) else {
            return wait("chat");
        };
        let at = due.max(self.gap_until);
        // Reaching the threshold early in an interval is not permission
        // to break a long silence. Resume on the next viewer message.
        if timer.lines > 0 && now >= at && now.saturating_sub(row.active as i64) > QUIET_MS {
            return wait("quiet");
        }
        TimerStatus {
            id: timer.id.clone(),
            next_at: Some(at),
            waiting: None,
            lines_needed: None,
            held_since: None,
        }
    }
}

impl ChannelDo {
    pub(crate) fn sync_timers(
        &self,
        before: &BotSettings,
        after: &BotSettings,
        now: i64,
    ) -> Result<()> {
        for old in &before.timers {
            if !after.timers.iter().any(|t| t.id == old.id) {
                self.sql.exec(
                    "DELETE FROM timer_platform_state WHERE id = ?",
                    vec![old.id.as_str().into()],
                )?;
            }
        }
        for t in &after.timers {
            let unchanged = before.enabled == after.enabled
                && before.timers.iter().any(|old| {
                    old.id == t.id
                        && old.enabled == t.enabled
                        && old.interval == t.interval
                        && old.lines == t.lines
                        && old.live_only == t.live_only
                });
            if unchanged {
                continue;
            }
            // A changed schedule or re-enabled timer needs fresh activity.
            self.sql.exec(
                "INSERT OR REPLACE INTO timer_platform_state (id, platform, last)
                 VALUES (?1, 'twitch', ?2), (?1, 'kick', ?2), (?1, 'youtube', ?2)",
                vec![t.id.as_str().into(), now.into()],
            )?;
        }
        Ok(())
    }

    pub(crate) fn restart_timers(&self, platform: Platform, now: i64) -> Result<()> {
        self.sql.exec(
            "UPDATE timer_platform_state SET last = ?, lines = 0, active = 0 WHERE platform = ?",
            vec![now.into(), platform.as_str().into()],
        )?;
        Ok(())
    }

    // Use the message timestamp to prevent delayed YouTube pages or late
    // webhooks from reviving a silent room or counting before the last post.
    pub(crate) fn note_timer_line(&self, line: &StoredEvent) -> Result<()> {
        let e = &line.event;
        let sent = moomu_core::twitch::timestamp_ms(&e.created_at)
            .unwrap_or(line.received_at)
            .min(line.received_at);
        if line.received_at.saturating_sub(sent) > QUIET_MS {
            return Ok(());
        }
        self.sql.exec(
            "UPDATE timer_platform_state SET lines = lines + 1, active = MAX(active, ?1)
             WHERE platform = ?2 AND last <= ?1 + 999",
            vec![sent.into(), e.platform.as_str().into()],
        )?;
        Ok(())
    }

    /// Availability for scheduled messages, including game announcements.
    pub(crate) fn scheduled_chat_blocked(
        &self,
        p: Platform,
        live: bool,
        needs_relink: bool,
        now: i64,
    ) -> Result<Option<&'static str>> {
        Ok(if !self.platform_on(p)? {
            Some("platform")
        } else if needs_relink {
            Some("relink")
        } else if p != Platform::Twitch && !live {
            Some("live")
        } else if p == Platform::Youtube {
            let state = self.youtube_state()?;
            (state.broadcast_id.is_empty()
                || state.live_chat_id.is_empty()
                || state.daily
                || state.limited_until > now
                || state.check_broadcast_at <= now)
                .then_some("unavailable")
        } else {
            None
        })
    }

    pub(crate) fn timer_platforms(
        &self,
        settings: &BotSettings,
        session: Option<&Session>,
        now: i64,
        only: Option<Platform>,
    ) -> Result<Vec<TimerPlatform>> {
        const SELECT: &str = "SELECT id, platform, last, lines, active FROM timer_platform_state";
        let rows = match only {
            Some(p) => self.sql.exec(
                &format!("{SELECT} WHERE platform = ?"),
                vec![p.as_str().into()],
            )?,
            None => self.sql.exec(SELECT, None)?,
        }
        .to_array::<TimerRow>()?;
        let mut platforms = Vec::new();
        for p in Platform::SWITCHABLE {
            if only.is_some_and(|target| p != target) {
                continue;
            }
            let Some(link) = self.linked(p)? else {
                continue;
            };
            let started = session.and_then(|s| {
                s.live
                    .iter()
                    .find(|(platform, _)| *platform == p)
                    .map(|(_, at)| *at)
            });
            // Twitch has persistent offline chat. Kick and YouTube timers
            // have always been live-only, even for a persistent Twitch timer.
            let live = if p == Platform::Twitch {
                started.is_some()
            } else {
                link.live
            };
            let blocked = self.scheduled_chat_blocked(p, live, link.needs_relink, now)?;
            let local = rows.iter().filter(|r| r.platform == p);
            let last = local.clone().map(|r| r.last as i64).max().unwrap_or(0);
            let destination = Destination {
                platform: p,
                live,
                blocked,
                gap_until: last.saturating_add(TIMER_GAP_MS),
            };
            let timers = settings
                .timers
                .iter()
                .map(|t| {
                    let row = local.clone().find(|r| r.id == t.id);
                    destination.status(t, row, settings.enabled, now)
                })
                .collect();
            platforms.push(TimerPlatform {
                platform: destination.platform,
                can_send: blocked.is_none() && settings.enabled,
                uptime_ms: started
                    .filter(|_| live)
                    .map(|at| now.saturating_sub(at).max(0)),
                timers,
            });
        }
        Ok(platforms)
    }

    pub(crate) fn next_timer_at(&self, now: i64) -> Result<Option<i64>> {
        let settings = self.bot_settings()?;
        if !settings.enabled || settings.timers.is_empty() {
            return Ok(None);
        }
        let platforms =
            self.timer_platforms(&settings, self.live_session()?.as_ref(), now, None)?;
        Ok(platforms
            .iter()
            .flat_map(|p| &p.timers)
            .filter_map(|t| t.next_at)
            .min()
            .map(|at| at.max(now + 1_000)))
    }

    /// One due reminder per destination. Reload after each send because the
    /// network await may have let a chat event, settings change or alarm run.
    pub(crate) async fn run_timers(&self, now: i64, only: Option<Platform>) -> Result<()> {
        let mut handled = Vec::new();
        loop {
            let settings = self.bot_settings()?;
            if !settings.enabled || settings.timers.is_empty() {
                return Ok(());
            }
            let targets =
                self.timer_platforms(&settings, self.live_session()?.as_ref(), now, only)?;
            if handled.is_empty() {
                for target in &targets {
                    for (status, timer) in target.timers.iter().zip(&settings.timers) {
                        if let (Some(since), Some(why)) = (status.held_since, status.waiting) {
                            self.diagnose_timer_hold(target.platform, timer, since, why);
                        }
                    }
                }
            }
            let next = targets
                .iter()
                .filter(|p| !handled.contains(&p.platform))
                .flat_map(|p| {
                    p.timers
                        .iter()
                        .zip(&settings.timers)
                        .filter_map(move |(status, t)| {
                            status.next_at.filter(|at| *at <= now).map(|at| (at, p, t))
                        })
                })
                .min_by_key(|(at, _, _)| *at);
            let Some((_, target, timer)) = next else {
                return Ok(());
            };
            handled.push(target.platform);
            if let Err(e) = self.post_timer(timer, &settings, target, now).await {
                console_error!("{} timer could not post: {e}", target.platform.label());
            }
            if handled.len() == targets.len() {
                return Ok(());
            }
        }
    }

    async fn post_timer(
        &self,
        t: &Timer,
        settings: &BotSettings,
        target: &TimerPlatform,
        now: i64,
    ) -> Result<bool> {
        let text = bot::render(
            &t.message,
            &ReplyContext {
                user: "",
                args: &[],
                channel: &self.channel_name()?,
                count: 0,
                uptime_ms: target.uptime_ms,
                commands: &settings.commands,
                random: js_sys::Math::random(),
            },
        );
        // Claim just this timer and chat before yielding to the send. A
        // rejected request must not cause an immediate retry storm.
        self.sql.exec(
            "UPDATE timer_platform_state SET last = ?, lines = 0, active = 0 WHERE id = ? AND platform = ?",
            vec![now.into(), t.id.as_str().into(), target.platform.as_str().into()])?;
        if text.trim().is_empty() {
            self.diagnose(
                target.platform,
                Action::Timer(&t.name),
                Status::Skipped,
                "The timer message was empty after filling in variables.",
            );
            return Ok(false);
        }
        let broadcaster = self.broadcaster_id().unwrap_or_default();
        let mut from = sender(&self.env, &broadcaster);
        from.platform = target.platform;
        let sent = self
            .try_say_in_reply(&broadcaster, &from, &text, now, None)
            .await;
        self.diagnose_send(target.platform, Action::Timer(&t.name), &sent);
        sent
    }

    /// A manual post intentionally bypasses the activity and time gates for
    /// a single selected chat. Older clients only sent to Twitch.
    pub(crate) async fn send_timer_now(
        &self,
        id: &str,
        requested: Option<&str>,
    ) -> Result<std::result::Result<(), (u16, &'static str)>> {
        let settings = self.bot_settings()?;
        let Some(t) = settings.timers.iter().find(|t| t.id == id) else {
            return Ok(Err((404, "That timer no longer exists")));
        };
        let Some(p) = Platform::parse(requested.unwrap_or("twitch"))
            .filter(|p| Platform::SWITCHABLE.contains(p))
        else {
            return Ok(Err((400, "Choose a connected chat")));
        };
        if !settings.enabled || !t.enabled {
            self.diagnose(
                p,
                Action::Timer(&t.name),
                Status::Skipped,
                "Turn the bot and timer on before posting manually.",
            );
            return Ok(Err((409, "Turn the bot and timer on first")));
        }
        let now = Date::now().as_millis() as i64;
        let platforms =
            self.timer_platforms(&settings, self.live_session()?.as_ref(), now, Some(p))?;
        let Some(target) = platforms
            .iter()
            .find(|dest| dest.platform == p && dest.can_send)
        else {
            self.diagnose(
                p,
                Action::Timer(&t.name),
                Status::Skipped,
                "This chat is unavailable. Check its connection and live status.",
            );
            return Ok(Err((
                409,
                "This chat is unavailable. Check its connection and live status.",
            )));
        };
        let sent = self.post_timer(t, &settings, target, now).await;
        self.schedule().await?;
        if sent? {
            Ok(Ok(()))
        } else {
            Ok(Err((502, "The platform did not confirm the post.")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> (Destination, Timer, TimerRow) {
        (
            Destination {
                platform: Platform::Kick,
                live: true,
                blocked: None,
                gap_until: 0,
            },
            Timer {
                id: "t1".into(),
                name: "Discord".into(),
                message: "Join us".into(),
                interval: 10,
                lines: 2,
                live_only: true,
                enabled: true,
            },
            TimerRow {
                id: "t1".into(),
                platform: Platform::Kick,
                last: 0.0,
                lines: 2.0,
                active: 1_000.0,
            },
        )
    }

    #[test]
    fn a_full_counter_expires_into_a_wait_for_a_fresh_line() {
        let (mut chat, timer, mut row) = example();
        let status =
            |chat: &Destination, r: &TimerRow, now| chat.status(&timer, Some(r), true, now);
        assert_eq!(status(&chat, &row, 10_000).next_at, Some(600_000));
        assert_eq!(status(&chat, &row, 600_000).waiting, Some("quiet"));
        row.active = 601_000.0;
        assert_eq!(status(&chat, &row, 601_000).next_at, Some(600_000));
        chat.gap_until = 620_000;
        assert_eq!(status(&chat, &row, 601_000).next_at, Some(620_000));
        row.lines = 1.0;
        let waiting = status(&chat, &row, 620_000);
        assert_eq!(
            (waiting.waiting, waiting.lines_needed, waiting.next_at),
            (Some("chat"), Some(1), None)
        );
    }

    #[test]
    fn only_diagnose_a_hold_once_the_interval_and_spacing_have_elapsed() {
        let (mut chat, timer, mut row) = example();
        row.lines = 0.0;
        let due = |chat: &Destination, now| chat.status(&timer, Some(&row), true, now).held_since;
        assert_eq!(due(&chat, 599_999), None);
        assert_eq!(due(&chat, 600_000), Some(0));
        chat.gap_until = 620_000;
        assert_eq!(due(&chat, 600_000), None);
        assert_eq!(due(&chat, 620_000), Some(0));
        chat.live = false;
        assert_eq!(due(&chat, 620_000), None);
        chat.live = true;
        chat.blocked = Some("platform");
        assert_eq!(due(&chat, 620_000), None);
        chat.blocked = Some("relink");
        assert_eq!(due(&chat, 620_000), Some(0));
    }

    #[test]
    fn time_only_still_obeys_availability() {
        let (mut chat, mut timer, mut row) = example();
        row.active = 0.0;
        row.lines = 0.0;
        timer.lines = 0;
        let status = |c: &Destination| c.status(&timer, Some(&row), true, 900_000);
        assert_eq!(status(&chat).next_at, Some(600_000));
        chat.live = false;
        assert_eq!(status(&chat).waiting, Some("live"));
        chat.live = true;
        for reason in ["relink", "platform", "unavailable"] {
            chat.blocked = Some(reason);
            assert_eq!(status(&chat).waiting, Some(reason));
            assert!(status(&chat).next_at.is_none());
        }
    }

    #[test]
    fn echo_text_matches_the_platforms_unicode_limit() {
        let long = "🎧".repeat(210);
        let sent = crate::platforms::outgoing_chat(Platform::Youtube, &long);
        assert_eq!(sent.chars().count(), moomu_core::youtube::MAX_MESSAGE_CHARS);
        assert!(sent.ends_with('…'));
        assert_eq!(crate::platforms::outgoing_chat(Platform::Kick, &long), long);
    }
}
