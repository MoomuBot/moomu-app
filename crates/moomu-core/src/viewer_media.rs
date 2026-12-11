//! Viewer media: YouTube videos viewers ask to play on stream, and short
//! sound or video clips (the streamer's own uploads) they set off with
//! points or a tip.
//!
//! Who owns what:
//! * The channel's Durable Object keeps the settings and one [`MediaState`]:
//!   what waits, what plays and what played last.
//! * The media overlay (its own OBS source) plays what it is told and says
//!   when each item ends. Videos and clips are two lanes: a clip plays over a
//!   video, which gets quieter meanwhile, so a sound never waits on a video.
//! * YouTube's own player enforces the longest play time (its `end` setting),
//!   so a long video is cut, never refused for its length.
//!
//! Nothing here touches the network.

use serde::{Deserialize, Serialize};

use crate::alerts::Invalid;
use crate::media::valid_id;
use crate::songs::SongWho;

/// The most items waiting, videos and clips together.
pub const MAX_QUEUE: u32 = 50;
/// The most clips a channel can offer.
pub const MAX_CLIPS: usize = 40;
pub const MIN_SECONDS: u32 = 10;
/// The longest play time a streamer may allow (15 minutes).
pub const MAX_SECONDS: u32 = 900;
/// How long a clip may play before the overlay is told to stop it.
pub const CLIP_SECONDS: u32 = 60;
/// Extra time past the play time before the server gives up on an item
/// the overlay never finished (a slow start, a buffering video).
pub const SLACK_MS: i64 = 20_000;
/// How many played items the dashboard can show.
pub const HISTORY: usize = 10;
pub const MAX_WORD: usize = 20;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoRules {
    pub enabled: bool,
    pub who: SongWho,
    /// Points a request costs. 0 is free (and works with points off).
    pub points: u32,
    /// The smallest tip, in the streamer's currency, that can add a video.
    /// 0 means tips can't add videos.
    pub tip: f64,
    /// The longest a video plays, in seconds. Longer ones are cut there.
    pub max_seconds: u32,
    /// The most videos waiting.
    pub max_queue: u32,
    /// The most videos one viewer can have waiting (moderators have no limit).
    pub per_viewer: u32,
    /// Viewers' videos wait for a moderator's OK on the dashboard.
    pub approve: bool,
}

impl Default for VideoRules {
    fn default() -> Self {
        VideoRules {
            enabled: false,
            who: SongWho::Everyone,
            points: 0,
            tip: 0.0,
            max_seconds: 180,
            max_queue: 20,
            per_viewer: 2,
            approve: true,
        }
    }
}

/// One clip viewers can play: `!play {name}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    /// The word viewers type, lower case.
    pub name: String,
    /// An uploaded sound or video (see [`crate::media`]).
    pub file: String,
    #[serde(default)]
    pub points: u32,
    /// The smallest tip that plays it; 0 means tips can't.
    #[serde(default)]
    pub tip: f64,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClipRules {
    pub enabled: bool,
    pub who: SongWho,
    /// Seconds between two clips from chat (moderators skip it).
    pub cooldown_s: u32,
    pub list: Vec<Clip>,
}

impl Default for ClipRules {
    fn default() -> Self {
        ClipRules {
            enabled: false,
            who: SongWho::Everyone,
            cooldown_s: 30,
            list: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaSettings {
    pub videos: VideoRules,
    pub clips: ClipRules,
    /// The overlay's volume, 0 to 100.
    pub volume: u32,
    /// Chat can only add things while the stream is live (moderators can
    /// always). Tips always can.
    pub live_only: bool,
}

impl Default for MediaSettings {
    fn default() -> Self {
        MediaSettings {
            videos: VideoRules::default(),
            clips: ClipRules::default(),
            volume: 70,
            live_only: false,
        }
    }
}

/// A word for `!play`: letters and digits, lower case.
pub fn clean_word(word: &str) -> Option<String> {
    let w = word.trim().trim_start_matches('!').to_lowercase();
    (!w.is_empty()
        && w.chars().count() <= MAX_WORD
        && w.chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == '_'))
    .then_some(w)
}

fn price(n: f64) -> bool {
    n.is_finite() && (0.0..=1_000_000.0).contains(&n)
}

impl MediaSettings {
    /// Check settings from the dashboard and put them in canonical form.
    pub fn validated(mut self) -> Result<Self, Invalid> {
        let bad = |m: &str| Err(Invalid(m.into()));
        self.volume = self.volume.min(100);
        let v = &mut self.videos;
        if !(MIN_SECONDS..=MAX_SECONDS).contains(&v.max_seconds) {
            return bad("A video can play from 10 seconds to 15 minutes.");
        }
        if v.max_queue == 0 || v.max_queue > MAX_QUEUE {
            return bad("The video queue can hold from 1 to 50 videos.");
        }
        v.per_viewer = v.per_viewer.clamp(1, v.max_queue);
        if !price(v.tip) {
            return bad("That tip amount isn't a number Moomu can use.");
        }
        let c = &mut self.clips;
        c.cooldown_s = c.cooldown_s.min(3600);
        if c.list.len() > MAX_CLIPS {
            return bad("You can offer up to 40 clips.");
        }
        let mut seen = Vec::new();
        for clip in &mut c.list {
            let Some(name) = clean_word(&clip.name) else {
                return bad("Each clip needs a short name of letters or digits, such as airhorn.");
            };
            if seen.contains(&name) {
                return bad(&format!("Two clips are called {name}. Rename one."));
            }
            if !valid_id(&clip.file) {
                return bad(&format!("Pick a sound or video for {name}."));
            }
            if !price(clip.tip) {
                return bad("That tip amount isn't a number Moomu can use.");
            }
            clip.name = name.clone();
            seen.push(name);
        }
        Ok(self)
    }

    pub fn clip(&self, word: &str) -> Option<&Clip> {
        let w = clean_word(word)?;
        self.clips.list.iter().find(|c| c.enabled && c.name == w)
    }

    /// The clips a tip can play.
    pub fn tip_clips(&self) -> impl Iterator<Item = &Clip> {
        self.clips
            .list
            .iter()
            .filter(move |c| self.clips.enabled && c.enabled && c.tip > 0.0)
    }

    /// The smallest tip that can add a video, if tips can.
    pub fn video_tip(&self) -> Option<f64> {
        (self.videos.enabled && self.videos.tip > 0.0).then_some(self.videos.tip)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Lane {
    Video,
    Clip,
}

/// How an item was paid for, so a refund knows what to give back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Paid {
    #[default]
    Free,
    Points {
        points: u32,
    },
    /// A tip: never given back by Moomu. `amount` is as the viewer paid it.
    Tip {
        amount: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub lane: Lane,
    /// A YouTube video id, or an uploaded file's id for a clip.
    pub source: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Who asked, as shown.
    pub by: String,
    /// The viewer's id on their platform, empty for a tip or the dashboard.
    #[serde(default)]
    pub by_id: String,
    #[serde(default)]
    pub by_login: String,
    #[serde(default)]
    pub paid: Paid,
    /// Waiting for a moderator's OK.
    #[serde(default)]
    pub held: bool,
    pub at: i64,
}

impl MediaItem {
    /// The longest this item may play, in seconds.
    pub fn play_seconds(&self, s: &MediaSettings) -> u32 {
        match self.lane {
            Lane::Video => s.videos.max_seconds,
            Lane::Clip => CLIP_SECONDS,
        }
    }

    pub fn points(&self) -> u32 {
        match self.paid {
            Paid::Points { points } => points,
            _ => 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playing {
    pub item: MediaItem,
    /// When it started, in ms.
    pub started: i64,
    /// When the server gives up on it, in ms.
    pub deadline: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaState {
    pub queue: Vec<MediaItem>,
    pub playing: Vec<Playing>,
    /// When the streamer paused, in ms; nothing new starts meanwhile.
    pub paused: Option<i64>,
    /// When a clip from chat last played, for the cooldown.
    pub last_clip: i64,
    pub history: Vec<MediaItem>,
}

impl MediaState {
    pub fn playing(&self, lane: Lane) -> Option<&Playing> {
        self.playing.iter().find(|p| p.item.lane == lane)
    }

    /// The next item to start, if its lane is free and nothing is paused.
    pub fn next(&self) -> Option<usize> {
        if self.paused.is_some() {
            return None;
        }
        self.queue
            .iter()
            .position(|i| !i.held && self.playing(i.lane).is_none())
    }

    /// Start item `i` now. `seconds` is its longest play time.
    pub fn start(&mut self, i: usize, now: i64, seconds: u32) -> Playing {
        let item = self.queue.remove(i);
        let p = Playing {
            item,
            started: now,
            deadline: now + i64::from(seconds) * 1000 + SLACK_MS,
        };
        self.playing.push(p.clone());
        p
    }

    /// End what plays with this id and keep it in the history.
    pub fn finish(&mut self, id: &str) -> Option<MediaItem> {
        let at = self.playing.iter().position(|p| p.item.id == id)?;
        let item = self.playing.remove(at).item;
        self.history.insert(0, item.clone());
        self.history.truncate(HISTORY);
        Some(item)
    }

    /// The items that ran past their deadline.
    pub fn overdue(&self, now: i64) -> Vec<String> {
        self.playing
            .iter()
            .filter(|p| now >= p.deadline)
            .map(|p| p.item.id.clone())
            .collect()
    }

    pub fn pause(&mut self, now: i64) {
        self.paused.get_or_insert(now);
    }

    /// Resume, moving every deadline on by the time spent paused.
    pub fn resume(&mut self, now: i64) {
        if let Some(at) = self.paused.take() {
            let gap = (now - at).max(0);
            for p in &mut self.playing {
                p.deadline += gap;
            }
        }
    }

    /// When the server next has something to do, in ms.
    pub fn next_at(&self) -> Option<i64> {
        if self.paused.is_some() {
            return None;
        }
        self.playing.iter().map(|p| p.deadline).min()
    }

    pub fn waiting(&self, lane: Lane) -> impl Iterator<Item = &MediaItem> {
        self.queue.iter().filter(move |i| i.lane == lane)
    }
}

/// What the media overlay is told to play.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub id: String,
    pub lane: Lane,
    /// True for a YouTube video id, false for an uploaded file's id.
    pub youtube: bool,
    pub source: String,
    pub title: String,
    pub by: String,
    /// Seconds already played (the overlay reloaded mid-item).
    pub start: u32,
    /// Stop at this many seconds into it.
    pub end: u32,
    pub volume: u32,
}

impl Playing {
    pub fn cue(&self, s: &MediaSettings, now: i64) -> Cue {
        let i = &self.item;
        let start = ((now - self.started).max(0) / 1000) as u32;
        Cue {
            id: i.id.clone(),
            lane: i.lane,
            youtube: i.lane == Lane::Video,
            source: i.source.clone(),
            title: i.title.clone(),
            by: i.by.clone(),
            start: start.min(i.play_seconds(s).saturating_sub(1)),
            end: i.play_seconds(s),
            volume: s.volume,
        }
    }
}

/// Why chat can't add this video, worded for chat. `None` means it can.
pub fn video_refusal(
    s: &MediaSettings,
    state: &MediaState,
    video: &str,
    by_id: &str,
    is_mod: bool,
) -> Option<String> {
    let v = &s.videos;
    if state.waiting(Lane::Video).count() as u32 >= v.max_queue {
        return Some("The video queue is full. Try again later.".into());
    }
    let queued = state
        .queue
        .iter()
        .chain(state.playing.iter().map(|p| &p.item))
        .any(|i| i.lane == Lane::Video && i.source == video);
    if queued {
        return Some("That video is already in the queue.".into());
    }
    if !is_mod && !by_id.is_empty() {
        let mine = state
            .waiting(Lane::Video)
            .filter(|i| i.by_id == by_id)
            .count() as u32;
        if mine >= v.per_viewer {
            return Some(format!(
                "You already have {mine} video{} waiting. Wait for one to play first.",
                if mine == 1 { "" } else { "s" }
            ));
        }
    }
    None
}

/// Seconds until chat can play another clip, or 0.
pub fn clip_wait(s: &MediaSettings, state: &MediaState, now: i64, is_mod: bool) -> u32 {
    if is_mod {
        return 0;
    }
    let ready = state.last_clip + i64::from(s.clips.cooldown_s) * 1000;
    if now >= ready {
        0
    } else {
        ((ready - now + 999) / 1000) as u32
    }
}

/// Clips waiting before chat's next one is refused: a small backlog, since a
/// clip is meant to play right away.
pub const MAX_CLIPS_WAITING: usize = 5;

/// What a tip asks to play, as the tip page sends it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TipMedia {
    /// A YouTube link.
    pub video: String,
    /// A clip's name.
    pub clip: String,
}

impl TipMedia {
    pub fn is_empty(&self) -> bool {
        self.video.trim().is_empty() && self.clip.trim().is_empty()
    }
}

/// Check what a tip asks to play against `amount`, the tip in the
/// streamer's currency. `Ok` holds what to keep with the tip (a clean video
/// id or clip name), `Err` is worded for the tip page.
pub fn tip_media(s: &MediaSettings, m: &TipMedia, amount: f64) -> Result<TipMedia, String> {
    let mut out = TipMedia::default();
    let video = m.video.trim();
    if !video.is_empty() {
        let Some(min) = s.video_tip() else {
            return Err("Tips can't add videos on this channel.".into());
        };
        let Some(id) = crate::songs::video_id(video) else {
            return Err("That isn't a YouTube video link.".into());
        };
        if amount + 1e-9 < min {
            return Err("Your tip is too small to add a video.".into());
        }
        out.video = id;
    }
    let clip = m.clip.trim();
    if !clip.is_empty() {
        let Some(c) = s
            .tip_clips()
            .find(|c| Some(c.name.clone()) == clean_word(clip))
        else {
            return Err("That clip can't be played with a tip.".into());
        };
        if amount + 1e-9 < c.tip {
            return Err(format!("Your tip is too small to play {}.", c.name));
        }
        out.clip = c.name.clone();
    }
    Ok(out)
}

/// Seconds from YouTube's ISO 8601 durations, such as `PT1H2M3S`.
pub fn iso_seconds(text: &str) -> Option<u32> {
    let rest = text.strip_prefix("PT")?;
    let (mut total, mut n) = (0u32, 0u32);
    for c in rest.chars() {
        if let Some(d) = c.to_digit(10) {
            n = n.checked_mul(10)?.checked_add(d)?;
        } else {
            let unit = match c {
                'H' => 3600,
                'M' => 60,
                'S' => 1,
                _ => return None,
            };
            total = total.checked_add(n.checked_mul(unit)?)?;
            n = 0;
        }
    }
    Some(total)
}

/// `3:05` or `1:02:03`.
pub fn clock(seconds: u32) -> String {
    let (h, m, s) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, lane: Lane, by: &str) -> MediaItem {
        MediaItem {
            id: id.into(),
            lane,
            source: format!("src{id}"),
            title: id.into(),
            author: String::new(),
            by: by.into(),
            by_id: by.into(),
            by_login: by.into(),
            paid: Paid::Free,
            held: false,
            at: 0,
        }
    }

    #[test]
    fn settings_are_checked() {
        let mut s = MediaSettings::default();
        assert!(s.clone().validated().is_ok());
        s.videos.max_seconds = 5;
        assert!(s.clone().validated().is_err());
        s.videos.max_seconds = 120;
        s.clips.list.push(Clip {
            name: "!AirHorn".into(),
            file: "0123456789abcdef.mp3".into(),
            points: 100,
            tip: 0.0,
            enabled: true,
        });
        let ok = s.clone().validated().unwrap();
        assert_eq!(ok.clips.list[0].name, "airhorn");
        s.clips.list.push(Clip {
            name: "airhorn".into(),
            file: "0123456789abcdef.webm".into(),
            points: 0,
            tip: 0.0,
            enabled: true,
        });
        assert!(s.clone().validated().is_err());
        s.clips.list[1].name = "bonk".into();
        s.clips.list[1].file = "../x.mp3".into();
        assert!(s.validated().is_err());
    }

    #[test]
    fn lanes_play_side_by_side() {
        let mut st = MediaState::default();
        st.queue.push(item("v1", Lane::Video, "a"));
        st.queue.push(item("v2", Lane::Video, "b"));
        st.queue.push(item("c1", Lane::Clip, "c"));
        let i = st.next().unwrap();
        st.start(i, 0, 60);
        // The second video waits for the first; the clip goes right away.
        let i = st.next().unwrap();
        assert_eq!(st.queue[i].id, "c1");
        st.start(i, 0, 60);
        assert_eq!(st.next(), None);
        assert_eq!(st.finish("v1").unwrap().id, "v1");
        assert_eq!(st.queue[st.next().unwrap()].id, "v2");
        assert_eq!(st.history.len(), 1);
    }

    #[test]
    fn held_items_wait_and_pause_moves_deadlines() {
        let mut st = MediaState::default();
        let mut v = item("v1", Lane::Video, "a");
        v.held = true;
        st.queue.push(v);
        assert_eq!(st.next(), None);
        st.queue[0].held = false;
        st.start(0, 1_000, 30);
        assert_eq!(st.next_at(), Some(1_000 + 30_000 + SLACK_MS));
        st.pause(2_000);
        assert_eq!(st.next_at(), None);
        st.resume(12_000);
        assert_eq!(st.next_at(), Some(11_000 + 30_000 + SLACK_MS));
        assert_eq!(st.overdue(100_000), vec!["v1".to_string()]);
    }

    #[test]
    fn video_rules() {
        let s = MediaSettings::default();
        let mut st = MediaState::default();
        st.queue.push(item("1", Lane::Video, "a"));
        st.queue.push(item("2", Lane::Video, "a"));
        assert!(video_refusal(&s, &st, "src1", "z", false)
            .unwrap()
            .contains("already"));
        assert!(video_refusal(&s, &st, "new", "a", false)
            .unwrap()
            .contains("2 videos"));
        assert_eq!(video_refusal(&s, &st, "new", "a", true), None);
        assert_eq!(video_refusal(&s, &st, "new", "b", false), None);
    }

    #[test]
    fn clip_cooldown() {
        let s = MediaSettings::default();
        let st = MediaState {
            last_clip: 10_000,
            ..Default::default()
        };
        assert_eq!(clip_wait(&s, &st, 20_000, false), 20);
        assert_eq!(clip_wait(&s, &st, 20_000, true), 0);
        assert_eq!(clip_wait(&s, &st, 40_000, false), 0);
    }

    #[test]
    fn tips_buy_what_they_cover() {
        let mut s = MediaSettings::default();
        let m = TipMedia {
            video: "https://youtu.be/dQw4w9WgXcQ".into(),
            clip: String::new(),
        };
        assert!(tip_media(&s, &m, 50.0).is_err());
        s.videos.enabled = true;
        s.videos.tip = 5.0;
        assert!(tip_media(&s, &m, 4.0).is_err());
        assert_eq!(tip_media(&s, &m, 5.0).unwrap().video, "dQw4w9WgXcQ");
        s.clips.enabled = true;
        s.clips.list.push(Clip {
            name: "bonk".into(),
            file: "0123456789abcdef.mp3".into(),
            points: 0,
            tip: 2.0,
            enabled: true,
        });
        let c = TipMedia {
            video: String::new(),
            clip: "Bonk".into(),
        };
        assert_eq!(tip_media(&s, &c, 2.0).unwrap().clip, "bonk");
        assert!(tip_media(&s, &c, 1.0).is_err());
        assert!(tip_media(&s, &TipMedia::default(), 0.5).unwrap().is_empty());
    }

    #[test]
    fn durations() {
        assert_eq!(iso_seconds("PT1H2M3S"), Some(3723));
        assert_eq!(iso_seconds("PT45S"), Some(45));
        assert_eq!(iso_seconds("P1D"), None);
        assert_eq!(clock(185), "3:05");
        assert_eq!(clock(3723), "1:02:03");
        assert_eq!(clean_word("Air Horn"), None);
        assert_eq!(clean_word("!BONK").as_deref(), Some("bonk"));
    }
}
