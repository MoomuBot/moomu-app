//! Overlays: each one is a single element (a code widget) that fills its own
//! OBS Browser Source. The streamer sizes and places it in OBS. The list is
//! kept in the channel's config as JSON and sent to overlay pages with the
//! widget data, so an edit shows on stream at once.
//!
//! `alerts` and `chat` are the built-in kinds. An overlay of either kind uses
//! Moomu's own widget code (put into the overlay page by the server), with the
//! streamer's field values and sounds on top; an alerts one can run the
//! streamer's own code instead. A new channel starts with one of each, with
//! the ids `alerts` and `chat`, which the plain overlay link and
//! `&widget=chat` show, so links made before overlays existed keep working.
//! Any overlay can be deleted, these two included, and made again from the
//! dashboard's New overlay menu. Moomu's own alert, Spotlight, is the one
//! that always stays (see [`with_spotlight`]).
//!
//! Overlays that play alerts live on the dashboard's Alerts page. One of
//! them is the active alert (`active`), and every alert link shows it: the
//! plain overlay link, and `&overlay=<id>` for any alert overlay, so a
//! streamer adds one Browser Source and switches alerts from the dashboard.

use moomu_core::alerts::{
    default_for, AlertSettings, KindSettings, ALERT_KINDS, DEFAULT_DURATION_MS, MAX_DURATION_MS,
    MIN_DURATION_MS,
};
use moomu_core::event::EventKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use worker::*;

use crate::channel::ChannelDo;

const KEY: &str = "overlays";
const MAX_OVERLAYS: usize = 24;
const MAX_SOUNDS: usize = 12;
/// Code and settings for every overlay together.
const MAX_BYTES: usize = 900_000;
pub(crate) const BUILTINS: [&str; 2] = ["alerts", "chat"];
/// Moomu's own full-canvas alert. Every channel has one at all times: it is
/// put back when missing or deleted, and a new channel starts with it as the
/// active alert. More can be added from the Alerts page, each with its own
/// settings.
pub(crate) const SPOTLIGHT: &str = "spotlight";

/// The list with Moomu's own alert in it, first, when it was missing.
pub(crate) fn with_spotlight(mut list: Vec<Overlay>) -> Vec<Overlay> {
    if list.iter().any(|o| o.builtin.as_deref() == Some(SPOTLIGHT)) {
        return list;
    }
    let id = if list.iter().any(|o| o.id == SPOTLIGHT) {
        "moomu-spotlight"
    } else {
        SPOTLIGHT
    };
    list.insert(0, default_overlay(id, SPOTLIGHT));
    list
}

/// A sound the overlay plays when something happens.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sound {
    /// An event kind such as `follow` or `chat`, or `any`.
    pub on: String,
    /// An uploaded file's id (see media.rs).
    pub media: String,
    #[serde(default = "full")]
    pub volume: f64,
}

fn full() -> f64 {
    1.0
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Overlay {
    pub id: String,
    pub name: String,
    /// `alerts`, `chat` or `spotlight` for the built-in overlays, which take
    /// Moomu's code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builtin: Option<String>,
    /// Field values for a built-in overlay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub values: Option<Value>,
    /// The widget code (html, css, js, fields, values, alerts) for the others,
    /// and for `alerts` when the streamer swapped Moomu's design for their own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<Value>,
    #[serde(default)]
    pub sounds: Vec<Sound>,
    /// The height of the OBS Browser Source, for a canvas other than 1080p:
    /// 720, 1440 or 2160. The overlay is laid out at 1920 by 1080 as in the
    /// dashboard's preview and scaled to the source, so at 1440p or 4K the
    /// browser draws it with more pixels instead of OBS stretching a 1080p
    /// picture. `None` is 1080p: the widget fills the source as it always has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<u32>,
    /// The alert overlay every alert link shows. Exactly one alert overlay
    /// has it while there is any (see [`with_active`]); other overlays never.
    /// Lists saved before it existed have none and get one when read.
    #[serde(default, skip_serializing_if = "is_false")]
    pub active: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl Overlay {
    /// Whether it plays alerts from the queue: Moomu's alert design, or code
    /// that says it plays alerts.
    pub(crate) fn plays_alerts(&self) -> bool {
        matches!(self.builtin.as_deref(), Some("alerts" | SPOTLIGHT))
            || self
                .code
                .as_ref()
                .and_then(|c| c.get("alerts"))
                .and_then(Value::as_bool)
                == Some(true)
    }
}

/// Make sure exactly one alert overlay is active while there is any: the
/// first marked one, else the one with the id `alerts` (what the plain link
/// showed before), else the first alert overlay. Other overlays are never
/// active.
pub(crate) fn with_active(mut list: Vec<Overlay>) -> Vec<Overlay> {
    let pick = list
        .iter()
        .position(|o| o.active && o.plays_alerts())
        .or_else(|| {
            list.iter()
                .position(|o| o.id == "alerts" && o.plays_alerts())
        })
        .or_else(|| list.iter().position(Overlay::plays_alerts));
    for (i, o) in list.iter_mut().enumerate() {
        o.active = Some(i) == pick;
    }
    list
}

/// Source heights an overlay can be made for, with 16:9 widths.
pub(crate) const RESOLUTIONS: [u32; 4] = [720, 1080, 1440, 2160];

const KINDS: [&str; 13] = [
    "any",
    "follow",
    "subscriber",
    "giftedSub",
    "communityGift",
    "cheer",
    "tip",
    "redemption",
    "raid",
    "charity",
    "hypeTrain",
    "chat",
    "alert",
];

/// Check a list sent by the dashboard, and make sure both built-ins are in it.
pub(crate) fn validated(list: Vec<Overlay>) -> std::result::Result<Vec<Overlay>, String> {
    let mut list = with_spotlight(list);
    if list.len() > MAX_OVERLAYS + 1 {
        return Err(format!("Up to {MAX_OVERLAYS} overlays"));
    }
    let mut seen = std::collections::HashSet::new();
    for o in &mut list {
        o.name = o.name.trim().chars().take(60).collect();
        if o.name.is_empty() {
            o.name = "Overlay".into();
        }
        if o.id.is_empty()
            || o.id.len() > 40
            || !o.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            || !seen.insert(o.id.clone())
        {
            return Err("Each overlay needs its own id".into());
        }
        match o.builtin.as_deref() {
            // Alerts can run the streamer's own code in place of Moomu's
            // design (a pasted StreamElements widget, say). It always plays
            // alerts, since it is the alert overlay.
            Some("alerts") => {
                if let Some(code) = o.code.as_mut() {
                    let Some(obj) = code.as_object_mut() else {
                        return Err("Alerts code must be an object".into());
                    };
                    obj.insert("alerts".into(), Value::Bool(true));
                }
            }
            Some("chat" | SPOTLIGHT) => o.code = None,
            Some(_) => return Err("Unknown built-in overlay".into()),
            None if BUILTINS.contains(&o.id.as_str()) => {
                return Err("That id belongs to a built-in overlay".into())
            }
            None => {
                if !o.code.as_ref().is_some_and(Value::is_object) {
                    return Err(format!("{} has no code", o.name));
                }
                o.values = None;
            }
        }
        match o.resolution {
            None | Some(1080) => o.resolution = None,
            Some(r) if RESOLUTIONS.contains(&r) => {}
            Some(_) => return Err("Pick 720p, 1080p, 1440p or 4K".into()),
        }
        if o.sounds.len() > MAX_SOUNDS {
            return Err(format!("Up to {MAX_SOUNDS} sounds on one overlay"));
        }
        for s in &mut o.sounds {
            if !KINDS.contains(&s.on.as_str()) {
                return Err("Unknown event for a sound".into());
            }
            if s.media.is_empty() || s.media.len() > 120 || s.media.contains('/') {
                return Err("Pick a sound file".into());
            }
            s.volume = if s.volume.is_finite() {
                s.volume.clamp(0.0, 1.0)
            } else {
                1.0
            };
        }
    }
    let list = with_active(list);
    let bytes = serde_json::to_string(&list).map_or(usize::MAX, |s| s.len());
    if bytes > MAX_BYTES {
        return Err("Your overlays are too large. Remove some code or images.".into());
    }
    Ok(list)
}

fn default_overlay(id: &str, builtin: &str) -> Overlay {
    Overlay {
        id: id.into(),
        name: match builtin {
            "chat" => "Chat",
            SPOTLIGHT => "Spotlight",
            _ => "Alerts",
        }
        .into(),
        builtin: Some(builtin.into()),
        values: None,
        code: None,
        sounds: Vec::new(),
        resolution: None,
        active: false,
    }
}

/// A new channel's overlays: Moomu's own alert (the active one) and chat.
/// The older Pill alert (`alerts`) isn't made any more: it is gone from the
/// dashboard, and an `alerts` overlay a channel kept shows Spotlight.
fn defaults() -> Vec<Overlay> {
    let mut list = with_spotlight(vec![default_overlay("chat", "chat")]);
    list[0].active = true;
    list
}

/// Marks a channel whose Alerts overlay settings were moved to the Alerts
/// page (see [`merge_alert_overlay`]), so it happens once.
pub(crate) const MERGED_KEY: &str = "alerts_merged_v1";

/// Field values of the built-in Alerts overlay that only StreamElements had a
/// use for. Moomu's queue has its own limit, and these events never reach it.
const DROPPED: [&str; 7] = [
    "testAlerts",
    "maxQueue",
    "enableHost",
    "enableStore",
    "enableMerch",
    "enableCharity",
    "enableOther",
];

/// The Alerts overlay's own switches and minimums, and the alert kind each
/// one stands for.
const SWITCHES: [(&str, EventKind); 7] = [
    ("enableFollow", EventKind::Follow),
    ("enableSub", EventKind::Subscriber),
    ("enableGift", EventKind::CommunityGift),
    ("enableTip", EventKind::Tip),
    ("enableCheer", EventKind::Cheer),
    ("enableRaid", EventKind::Raid),
    ("enableChannelPoints", EventKind::Redemption),
];
const MINIMUMS: [(&str, EventKind, f64); 3] = [
    ("minTip", EventKind::Tip, 0.0),
    ("minCheer", EventKind::Cheer, 1.0),
    ("minRaid", EventKind::Raid, 0.0),
];

/// The kinds a sound rule on the Alerts overlay rang for.
fn rule_kinds(on: &str) -> Vec<EventKind> {
    if on == "alert" || on == "any" {
        return ALERT_KINDS.to_vec();
    }
    ALERT_KINDS
        .into_iter()
        .filter(|k| {
            serde_json::to_value(k)
                .ok()
                .and_then(|v| v.as_str().map(|s| s == on))
                == Some(true)
        })
        .collect()
}

/// The file id in a link to one of this channel's uploads
/// (`.../media/{channel}/{id}`), if it is one.
fn media_id(url: &str) -> Option<&str> {
    let path = url.split(['?', '#']).next()?;
    let (_, rest) = path.rsplit_once("/media/")?;
    let id = rest.rsplit('/').next()?;
    (!id.is_empty()).then_some(id)
}

/// Move what the built-in Alerts overlay used to decide on its own to the
/// Alerts page, so each setting lives in one place: which events play and
/// their smallest amounts, how long alerts stay up, whether viewers'
/// messages show, and the overlay's sounds. `others` says another overlay
/// plays alerts too; the Alerts page's switches and minimums apply to every
/// overlay, so then the Alerts overlay keeps its own. `is_sound` says whether
/// an id is one of the channel's uploaded sounds. Returns whether the overlay
/// and the alert settings changed.
pub(crate) fn merge_alert_overlay(
    values: &mut serde_json::Map<String, Value>,
    sounds: &mut Vec<Sound>,
    settings: &mut AlertSettings,
    others: bool,
    is_sound: &dyn Fn(&str) -> bool,
) -> (bool, bool) {
    let before = (values.clone(), sounds.len());
    let mut kinds = settings.clone().kinds;
    let get = |kinds: &mut Vec<KindSettings>, kind: EventKind| -> usize {
        if let Some(i) = kinds.iter().position(|k| k.kind == kind) {
            return i;
        }
        kinds.push(default_for(kind));
        kinds.len() - 1
    };

    for key in DROPPED {
        values.remove(key);
    }
    if !others {
        for (key, kind) in SWITCHES {
            if values.remove(key) == Some(Value::Bool(false)) {
                let i = get(&mut kinds, kind);
                kinds[i].enabled = false;
            }
        }
        for (key, kind, default) in MINIMUMS {
            let Some(n) = values.remove(key).and_then(|v| v.as_f64()) else {
                continue;
            };
            if n.is_finite() && n > default {
                let i = get(&mut kinds, kind);
                kinds[i].min_amount = kinds[i].min_amount.max(n.min(1_000_000.0));
            }
        }
    }
    if let Some(seconds) = values.remove("duration").and_then(|v| v.as_f64()) {
        let ms = (seconds * 1000.0).round();
        if ms.is_finite() && ms as u32 != DEFAULT_DURATION_MS {
            let ms = ms.clamp(MIN_DURATION_MS as f64, MAX_DURATION_MS as f64) as u32;
            for k in kinds
                .iter_mut()
                .filter(|k| k.duration_ms == DEFAULT_DURATION_MS)
            {
                k.duration_ms = ms;
            }
        }
    }
    if values.remove("showMessages") == Some(Value::Bool(false)) {
        for k in &mut kinds {
            k.show_message = false;
        }
    }

    // The overlay's alert sound: an upload becomes the sound of each kind
    // that has none. A link elsewhere stays, and the overlay plays it for
    // the kinds without a sound of their own, as before.
    let url = values
        .get("alertSound")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let volume = values
        .get("volume")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .map_or(50, |v| v.clamp(0.0, 100.0).round() as u8);
    let upload = media_id(&url).filter(|id| is_sound(id)).map(str::to_string);
    if url.is_empty() || upload.is_some() {
        values.remove("alertSound");
        values.remove("volume");
    }
    if let Some(id) = upload {
        for k in kinds.iter_mut().filter(|k| k.sound.is_none()) {
            k.sound = Some(id.clone());
            k.volume = volume;
        }
    }

    // Its sound rules: one for alerts becomes the sound of those kinds.
    sounds.retain(|rule| {
        let targets = rule_kinds(&rule.on);
        if targets.is_empty() {
            return true;
        }
        if !is_sound(&rule.media) {
            return false;
        }
        for kind in targets {
            let i = get(&mut kinds, kind);
            if kinds[i].sound.is_none() {
                kinds[i].sound = Some(rule.media.clone());
                kinds[i].volume = (rule.volume.clamp(0.0, 1.0) * 100.0).round() as u8;
            }
        }
        false
    });

    let merged = AlertSettings { kinds };
    let merged = merged.validated().unwrap_or_else(|_| settings.clone());
    let settings_changed = merged != *settings;
    *settings = merged;
    (
        *values != before.0 || sounds.len() != before.1,
        settings_changed,
    )
}

impl ChannelDo {
    /// Once per channel: move the Alerts overlay's own event settings to the
    /// Alerts page (see [`merge_alert_overlay`]).
    pub(crate) fn merge_alerts_once(&self) -> Result<()> {
        if self.config(MERGED_KEY)?.is_some() {
            return Ok(());
        }
        let saved = self
            .config(KEY)?
            .and_then(|v| serde_json::from_str::<Vec<Overlay>>(&v).ok());
        if let Some(mut list) = saved {
            let others = list.iter().any(|o| {
                o.builtin.is_none()
                    && o.code
                        .as_ref()
                        .and_then(|c| c.get("alerts"))
                        .and_then(Value::as_bool)
                        == Some(true)
            });
            let media = self.media_list()?;
            let is_sound = |id: &str| {
                moomu_core::media::valid_id(id)
                    && moomu_core::media::is_sound(id)
                    && media.iter().any(|m| m.id == id)
            };
            let mut settings = self.stored_alert_settings()?;
            let mut overlay_changed = false;
            let mut settings_changed = false;
            if let Some(o) = list
                .iter_mut()
                .find(|o| o.builtin.as_deref() == Some("alerts"))
            {
                let mut values = match o.values.take() {
                    Some(Value::Object(m)) => m,
                    _ => serde_json::Map::new(),
                };
                let (a, b) = merge_alert_overlay(
                    &mut values,
                    &mut o.sounds,
                    &mut settings,
                    others,
                    &is_sound,
                );
                overlay_changed = a;
                settings_changed = b;
                o.values = (!values.is_empty()).then_some(Value::Object(values));
            }
            if overlay_changed {
                self.set_config(KEY, &serde_json::to_string(&list)?)?;
            }
            if settings_changed {
                self.store_alert_settings(&settings)?;
            }
        }
        self.set_config(MERGED_KEY, "1")
    }

    /// The channel's overlays, the built-ins first when nothing is saved yet.
    pub(crate) fn overlays(&self) -> Result<Vec<Overlay>> {
        self.merge_alerts_once()?;
        let saved = self
            .config(KEY)?
            .and_then(|v| serde_json::from_str::<Vec<Overlay>>(&v).ok());
        Ok(with_active(match saved {
            Some(list) => with_spotlight(list),
            None => defaults(),
        }))
    }

    /// Save the list and send it to every overlay on screen.
    pub(crate) fn save_overlays(
        &self,
        list: Vec<Overlay>,
    ) -> std::result::Result<Vec<Overlay>, String> {
        let list = validated(list)?;
        let text = serde_json::to_string(&list).map_err(|e| e.to_string())?;
        self.set_config(KEY, &text).map_err(|e| e.to_string())?;
        self.send_widget_data().map_err(|e| e.to_string())?;
        Ok(list)
    }

    /// For the widget data: the same list the dashboard sees, Moomu's own
    /// alert included. The active alert is marked, so the alert link knows
    /// what to show.
    pub(crate) fn overlays_for_widgets(&self) -> Result<Option<Value>> {
        Ok(serde_json::to_value(self.overlays()?).ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn custom(id: &str) -> Overlay {
        Overlay {
            id: id.into(),
            name: "Mine".into(),
            builtin: None,
            values: None,
            code: Some(serde_json::json!({ "html": "<p>hi</p>" })),
            sounds: vec![],
            resolution: None,
            active: false,
        }
    }

    #[test]
    fn builtins_can_be_deleted_and_made_again() {
        let list = validated(vec![custom("a1")]).unwrap();
        let ids: Vec<_> = list.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, [SPOTLIGHT, "a1"], "Moomu's own alert always stays");
        let mut again = custom("o2");
        again.builtin = Some("alerts".into());
        again.code = None;
        assert!(validated(vec![again]).is_ok());
        let mut odd = custom("o3");
        odd.builtin = Some("ticker".into());
        assert!(validated(vec![odd]).is_err());
    }

    #[test]
    fn spotlight_plays_alerts_and_takes_no_code() {
        let mut s = custom("s1");
        s.builtin = Some(SPOTLIGHT.into());
        s.values = Some(serde_json::json!({ "layout": "banner" }));
        s.active = true;
        let list = validated(vec![alert("alerts"), s]).unwrap();
        assert_eq!(
            list.len(),
            2,
            "a Spotlight of the streamer's own counts as Moomu's"
        );
        let s = &list[1];
        assert!(s.plays_alerts() && s.active && !list[0].active);
        assert!(s.code.is_none());
        assert_eq!(s.values.as_ref().unwrap()["layout"], "banner");
    }

    /// The list without the Spotlight that is put in when missing.
    fn mine(list: Vec<Overlay>) -> Vec<Overlay> {
        list.into_iter().filter(|o| o.id != SPOTLIGHT).collect()
    }

    #[test]
    fn spotlight_always_stays() {
        let mut taken = custom(SPOTLIGHT);
        taken.code = Some(serde_json::json!({ "html": "<p>a</p>", "alerts": true }));
        taken.active = true;
        let list = validated(vec![taken]).unwrap();
        assert_eq!(list[0].id, "moomu-spotlight");
        assert_eq!(list[0].builtin.as_deref(), Some(SPOTLIGHT));
        assert!(list[1].active, "the streamer's pick stays active");
        let fresh = with_active(defaults());
        assert!(fresh[0].active && fresh[0].builtin.as_deref() == Some(SPOTLIGHT));
        assert_eq!(fresh.iter().filter(|o| o.active).count(), 1);
        assert_eq!(validated(fresh.clone()).unwrap().len(), fresh.len());
    }

    fn alert(id: &str) -> Overlay {
        let mut o = custom(id);
        o.builtin = Some("alerts".into());
        o.code = None;
        o
    }

    #[test]
    fn one_alert_is_active() {
        // Nothing marked: the old `alerts` id wins, as the plain link showed it.
        let list = validated(vec![custom("c1"), alert("a1"), alert("alerts")]).unwrap();
        let active: Vec<_> = list
            .iter()
            .filter(|o| o.active)
            .map(|o| o.id.as_str())
            .collect();
        assert_eq!(active, ["alerts"]);
        // The streamer's pick stays, and only one can be picked.
        let mut a = alert("a1");
        a.active = true;
        let mut b = alert("alerts");
        b.active = true;
        let list = mine(validated(vec![a, b]).unwrap());
        assert!(list[0].active && !list[1].active);
        // Code that plays alerts counts; other overlays never are active.
        let mut own = custom("own");
        own.code = Some(serde_json::json!({ "html": "<p>a</p>", "alerts": true }));
        let mut chat = custom("c2");
        chat.active = true;
        let mut own2 = own.clone();
        own2.active = true;
        let list = mine(validated(vec![chat.clone(), own2]).unwrap());
        assert!(!list[0].active && list[1].active);
        // With none of them picked, Moomu's own alert is.
        let list = validated(vec![chat, own]).unwrap();
        assert!(list[0].active && list[0].id == SPOTLIGHT);
        // Deleting the active one moves it to the next alert, and there is
        // always one: Moomu's own.
        let list = mine(validated(vec![custom("c3"), alert("alerts")]).unwrap());
        assert!(list[1].active);
        let list = validated(vec![custom("c4")]).unwrap();
        assert!(list[0].active && !list[1].active);
    }

    #[test]
    fn saved_tags_are_dropped() {
        let old: Vec<Overlay> = serde_json::from_str(
            r#"[{"id":"o1","name":"Mine","code":{"html":""},"sounds":[],"tags":["Just chatting"]}]"#,
        )
        .unwrap();
        let text = serde_json::to_string(&validated(old).unwrap()).unwrap();
        assert!(!text.contains("tags"));
    }

    #[test]
    fn alerts_can_run_own_code_but_chat_cannot() {
        let builtin = |id: &str, code: Value| Overlay {
            id: id.into(),
            name: id.into(),
            builtin: Some(id.into()),
            values: None,
            code: Some(code),
            sounds: vec![],
            resolution: None,
            active: false,
        };
        let list = validated(vec![
            builtin(
                "alerts",
                serde_json::json!({ "html": "<p>hi</p>", "alerts": false }),
            ),
            builtin("chat", serde_json::json!({ "html": "<p>hi</p>" })),
        ])
        .unwrap();
        let alerts = list.iter().find(|o| o.id == "alerts").unwrap();
        let code = alerts.code.as_ref().unwrap();
        assert_eq!(code["html"], "<p>hi</p>");
        assert_eq!(code["alerts"], true);
        assert!(list.iter().find(|o| o.id == "chat").unwrap().code.is_none());
        assert!(validated(vec![builtin("alerts", serde_json::json!("x"))]).is_err());
    }

    #[test]
    fn rejects_bad_lists() {
        assert!(validated(vec![custom("a1"), custom("a1")]).is_err());
        assert!(validated(vec![custom("chat")]).is_err());
        let mut no_code = custom("x");
        no_code.code = None;
        assert!(validated(vec![no_code]).is_err());
        let mut bad_sound = custom("y");
        bad_sound.sounds.push(Sound {
            on: "nope".into(),
            media: "a.mp3".into(),
            volume: 1.0,
        });
        assert!(validated(vec![bad_sound]).is_err());
        let mut odd = custom("z");
        odd.resolution = Some(1200);
        assert!(validated(vec![odd]).is_err());
    }

    fn merged(
        values: Value,
        rules: Vec<Sound>,
        others: bool,
    ) -> (serde_json::Map<String, Value>, Vec<Sound>, AlertSettings) {
        let mut values = values.as_object().cloned().unwrap();
        let mut rules = rules;
        let mut settings = AlertSettings::default();
        let uploads = ["0123456789abcdef.mp3", "fedcba9876543210.ogg"];
        merge_alert_overlay(&mut values, &mut rules, &mut settings, others, &|id| {
            uploads.contains(&id)
        });
        (values, rules, settings)
    }

    #[test]
    fn alert_overlay_settings_move_to_the_alerts_page() {
        let (values, rules, s) = merged(
            serde_json::json!({
                "cardColor": "#112233", "enableFollow": false, "enableChannelPoints": false,
                "enableHost": true, "minCheer": 100, "minTip": 0, "minRaid": 5, "duration": 8,
                "showMessages": false, "maxQueue": 20, "testAlerts": "test",
                "alertSound": "https://moomu.live/media/twitch%3A1/0123456789abcdef.mp3", "volume": 40
            }),
            vec![
                Sound {
                    on: "raid".into(),
                    media: "fedcba9876543210.ogg".into(),
                    volume: 0.5,
                },
                Sound {
                    on: "chat".into(),
                    media: "fedcba9876543210.ogg".into(),
                    volume: 1.0,
                },
            ],
            false,
        );
        let keys: Vec<_> = values.keys().map(String::as_str).collect();
        assert_eq!(keys, ["cardColor"], "only the look stays on the overlay");
        assert_eq!(rules.len(), 1, "a chat sound is not an alert's");
        assert_eq!(rules[0].on, "chat");
        let follow = s.get(EventKind::Follow);
        assert!(!follow.enabled);
        assert!(!s.get(EventKind::Redemption).enabled);
        assert!(s.get(EventKind::Subscriber).enabled);
        assert_eq!(s.get(EventKind::Cheer).min_amount, 100.0);
        assert_eq!(s.get(EventKind::Raid).min_amount, 5.0);
        assert_eq!(s.get(EventKind::Tip).min_amount, 0.0);
        assert_eq!(follow.duration_ms, 8000);
        assert!(!follow.show_message);
        // The overlay's sound plays for every kind, and the raid rule came first.
        assert_eq!(follow.sound.as_deref(), Some("0123456789abcdef.mp3"));
        assert_eq!(follow.volume, 40);
        let raid = s.get(EventKind::Raid);
        assert_eq!(raid.sound.as_deref(), Some("0123456789abcdef.mp3"));
    }

    #[test]
    fn alert_page_settings_win_and_odd_values_are_kept_safe() {
        let mut settings = AlertSettings::default();
        let mut kinds = settings.kinds.clone();
        kinds[0].duration_ms = 12_000;
        kinds[0].sound = Some("fedcba9876543210.ogg".into());
        settings.kinds = kinds;
        let mut values =
            serde_json::json!({ "duration": 60, "alertSound": "https://example.com/a.mp3" })
                .as_object()
                .cloned()
                .unwrap();
        let mut rules = vec![Sound {
            on: "alert".into(),
            media: "gone.mp3".into(),
            volume: 1.0,
        }];
        merge_alert_overlay(&mut values, &mut rules, &mut settings, false, &|id| {
            id == "fedcba9876543210.ogg"
        });
        assert_eq!(
            settings.kinds[0].duration_ms, 12_000,
            "the Alerts page's own length stays"
        );
        assert_eq!(
            settings.kinds[1].duration_ms, MAX_DURATION_MS,
            "too long is cut to the most"
        );
        assert_eq!(
            settings.kinds[0].sound.as_deref(),
            Some("fedcba9876543210.ogg")
        );
        assert_eq!(settings.kinds[1].sound, None, "a deleted file is not used");
        assert!(rules.is_empty(), "a rule for a deleted file goes");
        assert_eq!(
            values.get("alertSound").and_then(Value::as_str),
            Some("https://example.com/a.mp3"),
            "a sound from elsewhere stays with the overlay"
        );
    }

    #[test]
    fn switches_stay_when_another_overlay_plays_alerts() {
        let (values, _, s) = merged(
            serde_json::json!({ "enableFollow": false, "minRaid": 9, "enableOther": false }),
            vec![],
            true,
        );
        assert!(
            s.get(EventKind::Follow).enabled,
            "other overlays still show follows"
        );
        assert_eq!(values.get("enableFollow"), Some(&Value::Bool(false)));
        assert!(values.contains_key("minRaid"));
        assert!(!values.contains_key("enableOther"));
    }

    #[test]
    fn nothing_to_move() {
        let mut values = serde_json::Map::new();
        let mut rules = vec![];
        let mut settings = AlertSettings::default();
        let changed = merge_alert_overlay(&mut values, &mut rules, &mut settings, false, &|_| true);
        assert_eq!(changed, (false, false));
        assert_eq!(
            media_id("https://x/media/twitch:1/a.mp3?v=2"),
            Some("a.mp3")
        );
        assert_eq!(media_id("https://x/sounds/a.mp3"), None);
    }

    #[test]
    fn resolutions() {
        let mut sharp = custom("a1");
        sharp.resolution = Some(1440);
        let mut plain = custom("a2");
        plain.resolution = Some(1080);
        let list = mine(validated(vec![sharp, plain]).unwrap());
        assert_eq!(list[0].resolution, Some(1440));
        assert_eq!(list[1].resolution, None, "1080p is the default");
        let old: Overlay =
            serde_json::from_str(r#"{"id":"alerts","name":"Alerts","builtin":"alerts"}"#).unwrap();
        assert_eq!(old.resolution, None, "saved lists without it still load");
    }
}
