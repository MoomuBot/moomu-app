//! Title and category changes in the channel's Durable Object: working out
//! what changed, and folding the same change from several platforms into one
//! feed entry (see `moomu_core::stream_info`).

use moomu_core::protocol::{Role, ServerFrame};
use moomu_core::stream_info::{self, Change, Info};
use moomu_core::{Event, Platform, StoredEvent};
use serde::Deserialize;
use worker::*;

use crate::channel::ChannelDo;

/// How many recent stream info entries are looked at for one to join.
const LOOK_BACK: i64 = 8;

#[derive(Deserialize)]
struct Row {
    seq: f64,
    received_at: f64,
    body: String,
}

/// What ingest should do with a title or category update.
pub(crate) enum Outcome {
    /// Keep it as a new entry: Moomu noted what changed on it.
    Keep,
    /// It joined (or repeated) the entry with this `seq`: store nothing new.
    Joined(u64),
}

fn info_key(p: Platform) -> String {
    format!("stream_info:{}", p.as_str())
}

impl ChannelDo {
    /// What the platform said its stream info was last time.
    fn last_info(&self, p: Platform, raw_type: &str) -> Result<Option<Info>> {
        if let Some(v) = self.config(&info_key(p))? {
            if let Ok(i) = serde_json::from_str::<Info>(&v) {
                return Ok(Some(i));
            }
        }
        // Before Moomu kept it: the newest update of that kind in the log.
        let rows = self
            .sql
            .exec(
                "SELECT seq, received_at, body FROM events
                 WHERE json_extract(body, '$.rawType') = ? AND json_extract(body, '$.platform') = ?
                 ORDER BY seq DESC LIMIT 1",
                vec![raw_type.into(), p.as_str().into()],
            )?
            .to_array::<Row>()?;
        let found = rows
            .into_iter()
            .next()
            .and_then(|r| serde_json::from_str::<Event>(&r.body).ok())
            .and_then(|e| stream_info::info_of(&e));
        if found.is_some() {
            return Ok(found);
        }
        // Twitch's title and game, as chat alerts kept them.
        if p == Platform::Twitch {
            let title = self.config("stream_title")?;
            let game = self.config("stream_game")?;
            if title.is_some() || game.is_some() {
                return Ok(Some(Info {
                    title: title.unwrap_or_default(),
                    category: game.unwrap_or_default(),
                    ..Info::default()
                }));
            }
        }
        Ok(None)
    }

    /// What a platform last said its title and category were.
    pub(crate) fn current_info(&self, p: Platform) -> Result<Option<Info>> {
        let raw_type = match p {
            Platform::Twitch => "channel.update",
            Platform::Kick => "kick.livestream.metadata.updated",
            Platform::Youtube => stream_info::YOUTUBE_TYPE,
            _ => return Ok(None),
        };
        self.last_info(p, raw_type)
    }

    fn save_info(&self, p: Platform, info: &Info) -> Result<()> {
        self.set_config(&info_key(p), &serde_json::to_string(info)?)
    }

    /// Recent stream info entries, newest first.
    fn recent_changes(&self) -> Result<Vec<(StoredEvent, Change)>> {
        let rows = self
            .sql
            .exec(
                "SELECT seq, received_at, body FROM events
                 WHERE json_extract(body, '$.raw.moomuInfo') IS NOT NULL
                 ORDER BY seq DESC LIMIT ?",
                vec![LOOK_BACK.into()],
            )?
            .to_array::<Row>()?;
        let mut out = Vec::new();
        for r in rows {
            let Ok(event) = serde_json::from_str::<Event>(&r.body) else {
                continue;
            };
            let Some(change) = stream_info::change_of(&event) else {
                continue;
            };
            out.push((
                StoredEvent {
                    seq: r.seq as u64,
                    received_at: r.received_at as i64,
                    event,
                },
                change,
            ));
        }
        Ok(out)
    }

    /// Work out what a title or category update changed, and whether it is
    /// the same change another platform already sent.
    pub(crate) async fn stream_info_update(&self, event: &mut Event) -> Result<Outcome> {
        let Some(info) = stream_info::info_of(event) else {
            return Ok(Outcome::Keep);
        };
        let p = event.platform;
        let now = Date::now().as_millis() as i64;
        let recent = self.recent_changes()?;

        // Moomu already noted this change for this platform (from Moomu
        // Control or a chat command), and now the platform says it too.
        for (stored, change) in &recent {
            if now - stored.received_at <= stream_info::JOIN_MS
                && stream_info::repeats(change, p, &info)
            {
                self.remember_info(p, &info)?;
                return Ok(Outcome::Joined(stored.seq));
            }
        }

        let before = self.last_info(p, &event.raw_type)?;
        let changed = if p == Platform::Youtube {
            // Moomu's YouTube notes carry only what was changed.
            stream_info::diff(&Info::default(), &info)
        } else {
            match &before {
                Some(b) => {
                    let c = stream_info::diff(b, &info);
                    if c.is_empty() && *b == info {
                        // Nothing anyone can see changed: Kick sometimes
                        // sends the same info again.
                        return Ok(Outcome::Joined(self.head_seq()));
                    }
                    c
                }
                None => Vec::new(),
            }
        };
        self.remember_info(p, &info)?;

        for (mut stored, mut change) in recent {
            if now - stored.received_at > stream_info::JOIN_MS {
                break;
            }
            if !stream_info::joins(&change, p, &changed, &info) {
                continue;
            }
            stream_info::join(&mut change, p, &changed, &info);
            // Twitch's own event stays the record, since the bot's !game,
            // "games played" and the community page read Twitch's updates.
            if p == Platform::Twitch {
                let keep_id = stored.event.id.clone();
                stored.event = event.clone();
                stored.event.id = keep_id;
            }
            stream_info::set_change(&mut stored.event, &change);
            self.sql.exec(
                "UPDATE events SET body = ? WHERE seq = ?",
                vec![
                    serde_json::to_string(&stored.event)?.into(),
                    (stored.seq as i64).into(),
                ],
            )?;
            let text = serde_json::to_string(&ServerFrame::Updated(stored.clone()))?;
            // Feeds only (the site, Moomu Chat and Moomu Control): overlays
            // already played what they were going to.
            for ws in self.sockets(Role::Feed) {
                let _ = ws.send_with_str(&text);
            }
            // Its chat alert (Twitch's "now playing") still goes out.
            self.run_chat_alerts(event).await;
            return Ok(Outcome::Joined(stored.seq));
        }

        stream_info::set_change(
            event,
            &Change {
                changed,
                title: info.title.clone(),
                category: info.category.clone(),
                platforms: vec![p],
                categories: Vec::new(),
            },
        );
        Ok(Outcome::Keep)
    }

    /// Keep what `p` says now. A YouTube note names only what it changed.
    fn remember_info(&self, p: Platform, info: &Info) -> Result<()> {
        if p != Platform::Youtube {
            return self.save_info(p, info);
        }
        let mut all = self
            .config(&info_key(p))?
            .and_then(|v| serde_json::from_str::<Info>(&v).ok())
            .unwrap_or_default();
        if !info.title.is_empty() {
            all.title = info.title.clone();
        }
        if !info.category.is_empty() {
            all.category = info.category.clone();
        }
        self.save_info(p, &all)
    }

    /// Note a title or category change Moomu made, or Moomu Control reported,
    /// on a platform that sends no event of its own (YouTube).
    pub(crate) async fn note_youtube_info(
        &self,
        title: Option<&str>,
        category: Option<&str>,
    ) -> Result<()> {
        let Some(key) = self.key() else {
            return Ok(());
        };
        let raw = stream_info::youtube_raw(title, category);
        if raw.as_object().is_none_or(|o| o.is_empty()) {
            return Ok(());
        }
        let now = Date::now().as_millis() as i64;
        let ev = Event {
            id: format!("youtube:info:{now}"),
            channel: key,
            platform: Platform::Youtube,
            kind: moomu_core::EventKind::Other,
            raw_type: stream_info::YOUTUBE_TYPE.into(),
            created_at: js_sys::Date::new_0().to_iso_string().into(),
            actor: None,
            amount: None,
            currency: None,
            message: None,
            tier: None,
            gifted: false,
            sender: None,
            redemption: None,
            chat: None,
            raw,
        };
        self.ingest(ev).await?;
        Ok(())
    }
}
