//! Weekly stream times belong to a channel. Store wall-clock times in the
//! creator's time zone, so changing daylight offsets never move a weekly slot.

use crate::channel::ChannelDo;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::js_sys::{self, Function, Reflect};
use worker::wasm_bindgen::JsCast;
use worker::{Request, Response, Result};

const KEY: &str = "stream_schedule";
const DAY: usize = 24 * 60;
const WEEK: usize = 7 * DAY;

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

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Schedule {
    revision: u32,
    published: bool,
    time_zone: String,
    slots: Vec<Slot>,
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
    fn validate(&mut self) -> std::result::Result<(), &'static str> {
        if self.published && self.slots.is_empty() {
            return Err("Add at least one stream before publishing.");
        }
        if known_zone(&self.time_zone).is_none() {
            return Err("Choose a valid time zone.");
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
        match self.config(KEY)? {
            Some(data) => Ok(serde_json::from_str(&data)?),
            None => Ok(Schedule::default()),
        }
    }

    pub(crate) fn published_schedule(&self) -> Result<Option<Value>> {
        let schedule = self.stream_schedule()?;
        Ok(schedule.published.then(|| {
            json!({
                "timeZone":schedule.time_zone,
                "slots":schedule.slots,
            })
        }))
    }

    pub(crate) fn schedule_view(&self) -> Result<Response> {
        self.stream_schedule()?.reply()
    }

    pub(crate) async fn save_schedule(&self, mut req: Request) -> Result<Response> {
        let body = req.bytes().await?;
        if body.len() > 4096 {
            return Response::error("Schedule is too large.", 413);
        }
        let Ok(mut schedule) = serde_json::from_slice::<Schedule>(&body) else {
            return Response::error("Check your weekly stream times.", 400);
        };
        if let Err(message) = schedule.validate() {
            return Response::error(message, 400);
        }
        // No awaits between checking the revision and saving, including
        // when another tab is unpublishing a schedule.
        if schedule.revision != self.stream_schedule()?.revision {
            return Response::error(
                "The schedule changed in another tab. Reload the saved schedule before editing.",
                409,
            );
        }
        schedule.revision += 1;
        self.set_config(KEY, &serde_json::to_string(&schedule)?)?;
        schedule.reply()
    }
}
