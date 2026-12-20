//! Weekly stream times belong to a channel. Store wall-clock times in the
//! creator's time zone, so changing daylight offsets never move a weekly slot.
//! One-off events share the visibility and revision, but store fixed UTC instants.

use crate::channel::ChannelDo;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::js_sys::{self, Function, Reflect};
use worker::wasm_bindgen::JsCast;
use worker::{Date, Request, Response, Result};

const KEY: &str = "stream_schedule";
const EVENTS_KEY: &str = "stream_schedule_events";
const DAY: usize = 24 * 60;
const WEEK: usize = 7 * DAY;
const MAX_EVENTS: usize = 16;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Slot {
    // Monday is zero. An earlier ending time means the next morning.
    day: usize,
    start: usize,
    end: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    around: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StreamEvent {
    title: String,
    starts_at: i64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Schedule {
    revision: u32,
    published: bool,
    time_zone: String,
    slots: Vec<Slot>,
    // Omitted by pre-event clients. Only an explicit empty list clears events.
    events: Option<Vec<StreamEvent>>,
}

// Let the runtime's time zone database validate IANA identifiers. Reflect
// catches the RangeError raised by DateTimeFormat for unknown zones.
fn known_zone(name: &str) -> Option<()> {
    if name.len() > 80 || !(name == "UTC" || name.contains('/')) {
        return None;
    }
    let intl = Reflect::get(&js_sys::global(), &"Intl".into()).ok()?;
    let ctor: Function = Reflect::get(&intl, &"DateTimeFormat".into())
        .ok()?
        .dyn_into()
        .ok()?;
    let options = js_sys::Object::new();
    Reflect::set(&options, &"timeZone".into(), &name.into()).ok()?;
    let args = js_sys::Array::of2(&"en".into(), &options);
    Reflect::construct(&ctor, &args).ok()?;
    Some(())
}

impl Schedule {
    // Older workers reject any extra fields in stream_schedule. Keep the
    // weekly shape intact so a rollback can still read the public profile.
    fn storage_parts(&self) -> serde_json::Result<(String, String)> {
        let weekly = json!({
            "revision": self.revision,
            "published": self.published,
            "timeZone": self.time_zone,
            "slots": self.slots,
        });
        let events = self.events.as_deref().unwrap_or_default();
        Ok((weekly.to_string(), serde_json::to_string(events)?))
    }

    fn from_storage(weekly: &str, events: Option<&str>) -> serde_json::Result<Self> {
        let mut schedule: Self = serde_json::from_str(weekly)?;
        if let Some(data) = events {
            schedule.events = Some(serde_json::from_str(data)?);
        }
        Ok(schedule)
    }

    fn upcoming(mut self, now: i64) -> Self {
        self.events
            .get_or_insert_with(Vec::new)
            .retain(|event| event.starts_at > now);
        self
    }

    fn has_content(&self) -> bool {
        !self.slots.is_empty() || !self.events.as_deref().unwrap_or_default().is_empty()
    }

    fn public(self) -> Option<Value> {
        (self.published && self.has_content()).then(|| {
            json!({
                "timeZone": self.time_zone,
                "slots": self.slots,
                "events": self.events,
            })
        })
    }

    fn validate(
        &mut self,
        saved_events: Option<Vec<StreamEvent>>,
        now: i64,
    ) -> std::result::Result<(), &'static str> {
        if self.events.is_none() {
            self.events = saved_events;
        }
        if self.published && !self.has_content() {
            return Err("Add a weekly time or event before publishing.");
        }
        let events = self.events.as_deref_mut().unwrap_or_default();
        if events.len() > MAX_EVENTS {
            return Err("Choose up to 16 upcoming events.");
        }
        for event in events {
            event.title = event.title.trim().to_owned();
            if event.title.is_empty()
                || event.title.chars().count() > 80
                || event.title.chars().any(char::is_control)
            {
                return Err("Give each event a title of 1 to 80 characters.");
            }
            if event.starts_at <= now
                || event.starts_at >= 253_402_300_800_000 // year 10000
                || event.starts_at % 60_000 != 0
            {
                return Err("Choose a future date and time for each event or remove it.");
            }
        }
        let mut daily = [0; 7];
        let mut occupied = [false; WEEK / 15];
        for slot in &self.slots {
            if slot.day >= 7
                || slot.start >= DAY
                || slot
                    .end
                    .is_some_and(|e| e >= DAY || e % 15 != 0 || e == slot.start)
                || slot.start % 15 != 0
            {
                return Err("Choose different start and end times in 15-minute increments.");
            }
            daily[slot.day] += 1;
            if daily[slot.day] > 4 {
                return Err("Choose up to four streams per day.");
            }
            let start = slot.day * DAY + slot.start;
            let duration = slot.end.map_or(15, |e| (e + DAY - slot.start) % DAY);
            for minute in (start..start + duration).step_by(15) {
                let taken = &mut occupied[(minute % WEEK) / 15];
                if *taken {
                    return Err("Stream times overlap. Check times that run past midnight.");
                }
                *taken = true;
            }
        }
        self.slots.sort_by_key(|slot| (slot.day, slot.start));
        Ok(())
    }

    fn reply(&self) -> Result<Response> {
        let mut response = Response::from_json(self)?;
        response
            .headers_mut()
            .set("Cache-Control", "private, no-store")?;
        Ok(response)
    }
}

impl ChannelDo {
    fn stream_schedule(&self) -> Result<Schedule> {
        let schedule = match self.config(KEY)? {
            Some(data) => Schedule::from_storage(&data, self.config(EVENTS_KEY)?.as_deref())?,
            None => Schedule::default(),
        };
        Ok(schedule.upcoming(Date::now().as_millis() as i64))
    }

    pub(crate) fn published_schedule(&self) -> Result<Option<Value>> {
        Ok(self.stream_schedule()?.public())
    }

    pub(crate) fn schedule_view(&self) -> Result<Response> {
        self.stream_schedule()?.reply()
    }

    pub(crate) async fn save_schedule(&self, mut req: Request) -> Result<Response> {
        let body = req.bytes().await?;
        if body.len() > 8192 {
            return Response::error("Schedule is too large.", 413);
        }
        let Ok(mut schedule) = serde_json::from_slice::<Schedule>(&body) else {
            return Response::error("Check your weekly times and events.", 400);
        };
        if known_zone(&schedule.time_zone).is_none() {
            return Response::error("Choose a valid time zone.", 400);
        }
        // No awaits between checking the revision and saving, including
        // when another tab is unpublishing a schedule.
        let current = self.stream_schedule()?;
        if schedule.revision != current.revision {
            return Response::error(
                "The schedule changed in another tab. Reload the saved schedule before editing.",
                409,
            );
        }
        if let Err(message) = schedule.validate(current.events, Date::now().as_millis() as i64) {
            return Response::error(message, 400);
        }
        schedule.revision += 1;
        // Both parts share one revision and must commit in the same statement.
        let (weekly, events) = schedule.storage_parts()?;
        self.sql.exec(
            "INSERT INTO config (key, value) VALUES (?, ?), (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![KEY.into(), weekly.into(), EVENTS_KEY.into(), events.into()],
        )?;
        schedule.reply()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy() -> Schedule {
        serde_json::from_value(json!({
            "timeZone": "America/Los_Angeles", "revision": 7, "published": true,
            "slots": [{"day": 6, "start": 1380, "end": 60, "around": true}]
        }))
        .unwrap()
    }

    fn special() -> StreamEvent {
        StreamEvent {
            title: "Community night".into(),
            starts_at: 120_000,
        }
    }

    #[test]
    fn legacy_worker_can_read_and_edit_weekly_times_without_losing_events() {
        let mut schedule = legacy();
        schedule.events = Some(vec![special()]);
        let (weekly, events) = schedule.storage_parts().unwrap();
        // The pre-events reader uses deny_unknown_fields, even for empty arrays.
        let mut old: Value = serde_json::from_str(&weekly).unwrap();
        assert_eq!(
            old,
            json!({
                "timeZone": "America/Los_Angeles", "revision": 7, "published": true,
                "slots": [{"day": 6, "start": 1380, "end": 60, "around": true}]
            })
        );
        let initial = Schedule::from_storage(&weekly, None).unwrap().upcoming(0);
        assert_eq!(initial.public().unwrap()["events"], json!([]));

        // A rolled-back worker only updates the original key.
        old["revision"] = json!(8);
        old["slots"][0]["start"] = json!(1365);
        let restored = Schedule::from_storage(&old.to_string(), Some(&events)).unwrap();
        assert_eq!(restored.revision, 8);
        let view = restored.upcoming(0).public().unwrap();
        assert_eq!(view["slots"][0]["start"], 1365);
        assert_eq!(view["events"][0]["title"], "Community night");
    }

    #[test]
    fn clearing_events_keeps_the_legacy_weekly_format() {
        let mut schedule = legacy();
        schedule.events = Some(vec![]);
        let (weekly, events) = schedule.storage_parts().unwrap();
        assert_eq!(events, "[]");
        assert!(!weekly.contains("events"));
        let restored = Schedule::from_storage(&weekly, Some(&events)).unwrap();
        assert_eq!(restored.public().unwrap()["events"], json!([]));
    }

    #[test]
    fn weekly_edits_keep_one_offs_unless_explicitly_cleared() {
        let mut schedule = legacy();
        schedule.validate(Some(vec![special()]), 0).unwrap();
        let view = schedule.public().unwrap();
        assert_eq!(view["events"][0]["title"], "Community night");
        assert!(view.get("revision").is_none());
        assert_eq!(view["slots"][0]["around"], true);

        let mut cleared = legacy().upcoming(0);
        cleared.validate(Some(vec![special()]), 0).unwrap();
        assert_eq!(cleared.public().unwrap()["events"], json!([]));
    }

    #[test]
    fn events_alone_can_be_published_and_expire_without_changing_the_week() {
        let mut schedule = legacy();
        schedule.slots.clear();
        schedule.validate(Some(vec![special()]), 0).unwrap();
        let (weekly, events) = schedule.storage_parts().unwrap();
        assert!(schedule.upcoming(0).public().is_some());
        let reloaded = Schedule::from_storage(&weekly, Some(&events)).unwrap();
        assert!(reloaded.upcoming(120_000).public().is_none());

        let mut weekly = legacy();
        weekly.events = Some(vec![special()]);
        let view = weekly.upcoming(120_000).public().unwrap();
        assert_eq!(view["events"], json!([]));
        assert_eq!(view["slots"][0]["start"], 1380);
        let mut hidden = legacy();
        hidden.published = false;
        hidden.events = Some(vec![special()]);
        assert!(hidden.public().is_none());
    }

    #[test]
    fn invalid_events_and_overnight_overlap_are_rejected() {
        assert!(legacy().validate(Some(vec![special()]), 120_000).is_err());
        let mut event = special();
        event.title = " ".into();
        assert!(legacy().validate(Some(vec![event]), 0).is_err());
        let too_many = (0..=MAX_EVENTS).map(|_| special()).collect();
        assert!(legacy().validate(Some(too_many), 0).is_err());
        let mut overlap = legacy();
        overlap.slots.push(Slot {
            day: 0,
            start: 30,
            end: None,
            around: false,
        });
        assert!(overlap.validate(Some(vec![special()]), 0).is_err());
    }
}
