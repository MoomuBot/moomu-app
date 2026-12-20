//! Channel point redeems that Moomu makes on the streamer's platforms.
//!
//! The streamer lists them once on the Point redeems page and Moomu creates
//! the matching reward on Twitch and on Kick. With Text to speech, a viewer
//! types a message and Moomu reads it aloud after filtering it, or gives the
//! points back when there is nothing safe left to read.
//!
//! Every redemption, Moomu's rewards and the platforms' own, plays on the
//! redeems overlay, a browser source of its own with a queue of its own, so
//! a long message never holds up a follow or a raid on the alerts overlay.
//!
//! YouTube has no channel points, so these rewards are Twitch and Kick only.

use serde::{Deserialize, Serialize};

use crate::blocklist::speech_blocked;
use crate::moderation::{has_banned_word, is_link};
use crate::tips::{fold, WordMode};
use crate::{Event, Platform};

/// The built-in text to speech redeem's id.
pub const TTS_ID: &str = "tts";
/// Twitch lets a channel have 50 custom rewards.
pub const MAX_REDEEMS: usize = 50;
/// Twitch's limit on a reward title. Kick allows 50.
pub const TITLE_MAX: usize = 45;
/// Twitch's and Kick's limit on the text under a reward.
pub const PROMPT_MAX: usize = 200;
pub const COST_MAX: u32 = 1_000_000;
/// Twitch's longest cooldown, a week.
pub const COOLDOWN_MAX: u32 = 604_800;
pub const TTS_CHARS_MIN: u32 = 20;
pub const TTS_CHARS_MAX: u32 = 300;
pub const TTS_DELAY_MAX: u32 = 10_000;
/// A word longer than this is keyboard mashing or a trick, and is not read.
const LONG_WORD: usize = 30;
/// A letter repeated more than this many times is cut back to it.
const REPEAT_MAX: usize = 3;
/// How long a redemption stays on the redeems overlay, unless its message
/// is read for longer.
pub const SHOW_MS_MIN: u32 = 3_000;
pub const SHOW_MS_MAX: u32 = 15_000;
/// The longest a redemption stays up, its message read aloud included.
pub const SHOW_MS_CAP: u32 = 30_000;

/// The icons a redeem can show, drawn for the redeems overlay: id, name,
/// and the inside of a 24 by 24 outline SVG (stroke 2, round ends).
pub const ICONS: &[(&str, &str, &str)] = &[
    (
        "gem",
        "Gem",
        r#"<path d="M7 4h10l4 5-9 11L3 9z"/><path d="M3 9h18M9.5 4 8 9l4 11 4-11-1.5-5"/>"#,
    ),
    (
        "mic",
        "Microphone",
        r#"<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>"#,
    ),
    (
        "drop",
        "Water",
        r#"<path d="M12 3.5s-6.5 7-6.5 11.5a6.5 6.5 0 0 0 13 0C18.5 10.5 12 3.5 12 3.5z"/><path d="M9 15.5a3 3 0 0 0 3 3"/>"#,
    ),
    (
        "note",
        "Music",
        r#"<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>"#,
    ),
    (
        "gamepad",
        "Game",
        r#"<path d="M7 7.5h10a4.5 4.5 0 0 1 4.4 5.4l-.6 3a3 3 0 0 1-5.3 1.2L14 15h-4l-1.5 2.1a3 3 0 0 1-5.3-1.2l-.6-3A4.5 4.5 0 0 1 7 7.5z"/><path d="M8 10.5v3M6.5 12h3"/><circle cx="15.5" cy="11" r=".6" fill="currentColor"/><circle cx="17.5" cy="13" r=".6" fill="currentColor"/>"#,
    ),
    (
        "heart",
        "Heart",
        r#"<path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.3 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z"/>"#,
    ),
    (
        "star",
        "Star",
        r#"<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>"#,
    ),
    (
        "flame",
        "Fire",
        r#"<path d="M12 21a6.5 6.5 0 0 0 6.5-6.5c0-4-3-6-4.2-9.5-1.3 2.2-2.3 3.2-3.3 3.2.2-2-.6-3.8-2.3-5.2.3 3.6-4.2 6.3-4.2 11.5A7.5 7.5 0 0 0 12 21z"/><path d="M12 21a3 3 0 0 1-3-3c0-2 3-4 3-4s3 2 3 4a3 3 0 0 1-3 3z"/>"#,
    ),
    (
        "bolt",
        "Lightning",
        r#"<path d="M13.5 3 5 13.5h6.5L10.5 21 19 10.5h-6.5z"/>"#,
    ),
    (
        "cup",
        "Drink",
        r#"<path d="M4.5 9h12v4.5a5.5 5.5 0 0 1-5.5 5.5h-1a5.5 5.5 0 0 1-5.5-5.5z"/><path d="M16.5 10.5h1.5a2.5 2.5 0 0 1 0 5h-1.8M8 3.5v2.5M12 3.5v2.5"/>"#,
    ),
    (
        "camera",
        "Camera",
        r#"<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8 7l1.6-3h4.8L16 7"/><circle cx="12" cy="13.5" r="3.5"/>"#,
    ),
    (
        "smile",
        "Smile",
        r#"<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><circle cx="9" cy="10" r=".6" fill="currentColor"/><circle cx="15" cy="10" r=".6" fill="currentColor"/>"#,
    ),
    (
        "clock",
        "Timer",
        r#"<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.5M9.5 3h5M12 3v3"/>"#,
    ),
    (
        "dice",
        "Dice",
        r#"<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="8.5" cy="8.5" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="15.5" cy="15.5" r=".9" fill="currentColor"/>"#,
    ),
    (
        "megaphone",
        "Shout",
        r#"<path d="M4 10v4h3l8 5V5L7 10z"/><path d="M18 9.5a3.5 3.5 0 0 1 0 5M7 14l1.5 5.5"/>"#,
    ),
    (
        "sparkle",
        "Sparkle",
        r#"<path d="M12 3.5 13.8 10l6.7 2-6.7 2L12 20.5 10.2 14l-6.7-2 6.7-2z"/>"#,
    ),
];

/// An icon's outline by id, or None for an unknown id.
pub fn icon_svg(id: &str) -> Option<&'static str> {
    ICONS
        .iter()
        .find(|(i, _, _)| *i == id)
        .map(|(_, _, svg)| *svg)
}

/// What a redeem does when a viewer uses it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum RedeemKind {
    /// Reads the viewer's message aloud on the redeems overlay.
    Tts,
    /// Shows as a redemption, like any other reward.
    #[default]
    Plain,
}

/// Where a redeem stands on one platform. Only Moomu writes this.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlatformReward {
    /// The platform's id for the reward Moomu made, or empty.
    pub id: String,
    /// Why the platform refused it last time, in plain words, or empty.
    pub error: String,
}

/// One channel point redeem.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Redeem {
    pub id: String,
    pub kind: RedeemKind,
    pub title: String,
    /// Shown to viewers under the title.
    pub prompt: String,
    pub cost: u32,
    pub enabled: bool,
    /// Viewers type a message when they redeem it. Always on for text to speech.
    pub input: bool,
    /// Seconds before anyone can redeem it again. 0 for none.
    pub cooldown: u32,
    pub twitch: bool,
    pub kick: bool,
    /// The icon on the redeems overlay, from [`ICONS`]. Empty: the default,
    /// a microphone for text to speech and a gem for the rest.
    pub icon: String,
    /// Show only the icon, the viewer and the reward, for redeems that need
    /// no more, like a reminder to drink water.
    pub icon_only: bool,
    /// The rewards Moomu made, kept by the server whatever the dashboard sends.
    pub on_twitch: PlatformReward,
    pub on_kick: PlatformReward,
}

impl Default for Redeem {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: RedeemKind::Plain,
            title: String::new(),
            prompt: String::new(),
            cost: 100,
            enabled: true,
            input: false,
            cooldown: 0,
            twitch: true,
            kick: true,
            icon: String::new(),
            icon_only: false,
            on_twitch: PlatformReward::default(),
            on_kick: PlatformReward::default(),
        }
    }
}

impl Redeem {
    /// The built-in text to speech redeem as it starts: off until the
    /// streamer switches it on.
    pub fn tts() -> Self {
        Self {
            id: TTS_ID.into(),
            kind: RedeemKind::Tts,
            title: "Text to speech".into(),
            prompt: "Type a message for the stream to hear. Links and filtered words are not read."
                .into(),
            cost: 500,
            enabled: false,
            input: true,
            cooldown: 30,
            ..Self::default()
        }
    }

    /// Whether the redeem should exist on a platform: switched on for it and
    /// switched on at all.
    pub fn wanted_on(&self, twitch: bool) -> bool {
        self.enabled && if twitch { self.twitch } else { self.kick }
    }

    /// The icon shown for it, the default filled in.
    pub fn shown_icon(&self) -> &str {
        if !self.icon.is_empty() {
            &self.icon
        } else if self.kind == RedeemKind::Tts {
            "mic"
        } else {
            "gem"
        }
    }
}

/// How text to speech messages are cleaned and read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TtsRules {
    /// Also check for sound-alike slurs across all speech sources.
    pub guard: bool,
    /// Play speech on its own browser source. Existing setups use the
    /// alerts and redeems overlays until the creator switches over.
    pub separate: bool,
    pub bits: bool,
    pub kicks: bool,
    pub youtube_supers: bool,
    pub youtube_gifts: bool,
    pub subscriptions: bool,
    pub gift_subs: bool,
    pub charity: bool,

    /// Messages are cut to this many characters.
    pub max_chars: u32,
    /// Words never read aloud, besides the channel's banned words.
    pub words: Vec<String>,
    /// What happens to a message with one of `words`.
    pub word_mode: WordMode,
    /// Say who redeemed it before the message.
    pub read_name: bool,
    /// How loud it is read, 0 to 100.
    pub volume: u8,
    /// The wait after the redeem sound before the message is read.
    pub delay_ms: u32,
    /// Play the redeems overlay's sound before the message. Off: the
    /// message is read straight away, with no sound and no wait.
    pub alert_sound: bool,
}

impl Default for TtsRules {
    fn default() -> Self {
        Self {
            guard: true,
            separate: false,
            bits: false,
            kicks: false,
            youtube_supers: false,
            youtube_gifts: false,
            subscriptions: false,
            gift_subs: false,
            charity: false,
            max_chars: 150,
            words: Vec::new(),
            word_mode: WordMode::Remove,
            read_name: true,
            volume: 80,
            delay_ms: 500,
            alert_sound: false,
        }
    }
}

/// Local fonts only. Older overlays can still render the original card.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RedeemFont {
    Serif,
    Mono,
    #[default]
    #[serde(other)]
    Moomu,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RedeemCard {
    pub background: String,
    pub font: RedeemFont,
    /// Sixteenths of an em, scaled with the rest of the card.
    pub radius: u8,
}

impl Default for RedeemCard {
    fn default() -> Self {
        Self {
            background: "#111214".into(),
            font: RedeemFont::Moomu,
            radius: 8,
        }
    }
}

/// How redemptions show on the redeems overlay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RedeemOverlay {
    /// Show redemptions at all. Off: nothing plays, text to speech included.
    pub enabled: bool,
    /// An uploaded sound played as a redemption shows (a media id).
    pub sound: Option<String>,
    /// How loud the sound plays, 0 to 100.
    pub volume: u8,
    /// How long a redemption stays up when nothing is read aloud.
    pub duration_ms: u32,
    /// Show what the reward cost.
    pub show_cost: bool,
    /// The colour of the icon tile and the read-along, as #rrggbb.
    pub accent: String,
    pub card: RedeemCard,
}

/// Moomu's royal blue, the redeems overlay's accent until the streamer
/// picks another.
pub const ACCENT: &str = "#3a5fd9";

impl Default for RedeemOverlay {
    fn default() -> Self {
        Self {
            enabled: true,
            sound: None,
            volume: 70,
            duration_ms: 6_000,
            show_cost: true,
            accent: ACCENT.into(),
            card: RedeemCard::default(),
        }
    }
}

/// Everything on the Point redeems page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RedeemSettings {
    pub redeems: Vec<Redeem>,
    pub tts: TtsRules,
    pub overlay: RedeemOverlay,
}

impl Default for RedeemSettings {
    fn default() -> Self {
        Self {
            redeems: vec![Redeem::tts()],
            tts: TtsRules::default(),
            overlay: RedeemOverlay::default(),
        }
    }
}

/// Speech made for a text to speech redemption.
#[derive(Debug, Clone, PartialEq)]
pub struct Speech {
    /// Served at `/tts/{channel}/{id}`.
    pub id: String,
    /// How long it is read for.
    pub ms: u32,
    /// The words read, shown in place of what was typed.
    pub text: String,
}

/// One redemption, ready for the redeems overlay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemView {
    /// Who redeemed it.
    pub name: String,
    /// The reward's name.
    pub reward: String,
    /// What it cost, ready to show ("1,000"), when the streamer shows costs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<String>,
    /// `twitch`, `kick`, or `moomu` for a test.
    pub platform: String,
    /// The viewer's message, or the words read aloud for text to speech.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The icon's id and its outline, from [`ICONS`].
    pub icon: String,
    pub icon_svg: String,
    /// Show only the icon, the viewer and the reward.
    #[serde(default)]
    pub icon_only: bool,
    /// The accent colour, as #rrggbb.
    pub accent: String,
    #[serde(default)]
    pub card: RedeemCard,
    pub duration_ms: u32,
    /// An uploaded sound (a media id), played as it shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<String>,
    pub volume: u8,
    /// The message read aloud, served at `/tts/{channel}/{id}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tts: Option<String>,
    /// The wait after `sound` before `tts` is read.
    #[serde(default)]
    pub tts_delay_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tts_volume: Option<u8>,
    /// How long `tts` is read for, so the words can follow the voice.
    #[serde(default)]
    pub tts_ms: u32,
    /// How many characters are read before `message`, such as
    /// "Rowan says:", which the card already shows as its name.
    #[serde(default)]
    pub tts_lead: u32,
}

/// Whether a colour is plain #rrggbb.
fn is_hex_colour(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())
}

/// Why settings from the dashboard were refused, in words for the streamer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid(pub String);

impl RedeemSettings {
    /// The built-in text to speech redeem.
    pub fn tts_redeem(&self) -> Option<&Redeem> {
        self.redeems.iter().find(|r| r.kind == RedeemKind::Tts)
    }

    /// The redeem Moomu made with this platform reward id.
    pub fn by_reward(&self, twitch: bool, reward_id: &str) -> Option<&Redeem> {
        if reward_id.is_empty() {
            return None;
        }
        self.redeems.iter().find(|r| {
            let on = if twitch { &r.on_twitch } else { &r.on_kick };
            on.id == reward_id
        })
    }

    /// Check settings from the dashboard, tidying what can be tidied.
    /// `kept` is what is stored now: the platform ids and errors come from
    /// there, never from the dashboard, and the built-in redeem is put back
    /// if it went missing.
    pub fn validate(mut self, kept: &RedeemSettings) -> Result<Self, Invalid> {
        let bad = |m: &str| Err(Invalid(m.into()));
        // Exactly one text to speech redeem, first, with the built-in id.
        let mut tts = None;
        let mut rest = Vec::new();
        for r in self.redeems.drain(..) {
            if r.kind == RedeemKind::Tts || r.id == TTS_ID {
                if tts.is_none() {
                    tts = Some(r);
                }
            } else {
                rest.push(r);
            }
        }
        let mut tts = tts.unwrap_or_else(Redeem::tts);
        tts.id = TTS_ID.into();
        tts.kind = RedeemKind::Tts;
        tts.input = true;
        let mut redeems = vec![tts];
        redeems.extend(rest);
        if redeems.len() > MAX_REDEEMS {
            return Err(Invalid(format!(
                "You can have up to {MAX_REDEEMS} redeems, text to speech included."
            )));
        }
        let mut titles: Vec<String> = Vec::new();
        for r in &mut redeems {
            if r.id.is_empty()
                || r.id.len() > 24
                || !r.id.chars().all(|c| c.is_ascii_alphanumeric())
            {
                return bad("A redeem could not be read. Refresh and try again.");
            }
            r.title = r.title.split_whitespace().collect::<Vec<_>>().join(" ");
            r.prompt = r.prompt.split_whitespace().collect::<Vec<_>>().join(" ");
            if r.title.is_empty() {
                return bad("Every redeem needs a name.");
            }
            if r.title.chars().count() > TITLE_MAX {
                return Err(Invalid(format!(
                    "A redeem's name can be up to {TITLE_MAX} characters."
                )));
            }
            if r.title.chars().any(char::is_control) || r.prompt.chars().any(char::is_control) {
                return bad("Names and descriptions can only hold plain text.");
            }
            let folded = r.title.to_lowercase();
            if titles.contains(&folded) {
                return Err(Invalid(format!(
                    "Two redeems are called \u{201c}{}\u{201d}. Twitch needs every name to be different.",
                    r.title
                )));
            }
            titles.push(folded);
            if r.prompt.chars().count() > PROMPT_MAX {
                return Err(Invalid(format!(
                    "A redeem's description can be up to {PROMPT_MAX} characters."
                )));
            }
            if r.cost == 0 || r.cost > COST_MAX {
                return bad("A redeem costs between 1 and 1,000,000 points.");
            }
            if r.cooldown > COOLDOWN_MAX {
                return bad("The cooldown can be up to a week.");
            }
            if !r.icon.is_empty() && icon_svg(&r.icon).is_none() {
                r.icon = String::new();
            }
            let old = kept.redeems.iter().find(|o| o.id == r.id);
            r.on_twitch = old.map(|o| o.on_twitch.clone()).unwrap_or_default();
            r.on_kick = old.map(|o| o.on_kick.clone()).unwrap_or_default();
        }
        self.redeems = redeems;

        let t = &mut self.tts;
        t.max_chars = t.max_chars.clamp(TTS_CHARS_MIN, TTS_CHARS_MAX);
        t.volume = t.volume.min(100);
        if t.delay_ms > TTS_DELAY_MAX {
            return bad("The wait before reading can be up to 10 seconds.");
        }
        let mut words: Vec<String> = t
            .words
            .iter()
            .map(|w| fold(w))
            .filter(|w| !w.is_empty())
            .collect();
        words.sort();
        words.dedup();
        if words.len() > 200 || words.iter().any(|w| w.chars().count() > 40) {
            return bad("Filter up to 200 words of up to 40 letters each.");
        }
        t.words = words;

        let o = &mut self.overlay;
        o.volume = o.volume.min(100);
        o.duration_ms = o.duration_ms.clamp(SHOW_MS_MIN, SHOW_MS_MAX);
        o.accent = o.accent.trim().to_lowercase();
        if !is_hex_colour(&o.accent) {
            o.accent = ACCENT.into();
        }
        o.card.background = o.card.background.trim().to_ascii_lowercase();
        if !is_hex_colour(&o.card.background) {
            o.card.background = RedeemCard::default().background;
        }
        o.card.radius = o.card.radius.min(24);
        if o.sound
            .as_deref()
            .is_some_and(|m| !crate::media::valid_id(m))
        {
            o.sound = None;
        }
        Ok(self)
    }

    /// A redemption as the redeems overlay shows it. `event` is the copy
    /// cleaned for the stream; `redeem` the Moomu redeem it came from, if
    /// any; `speech` what is read aloud for text to speech.
    pub fn view(
        &self,
        event: &Event,
        redeem: Option<&Redeem>,
        speech: Option<&Speech>,
    ) -> RedeemView {
        let o = &self.overlay;
        let name = event
            .actor
            .as_ref()
            .map(|a| a.display_name.clone())
            .unwrap_or_else(|| "Someone".into());
        let reward = event
            .redemption
            .clone()
            .filter(|r| !r.trim().is_empty())
            .or_else(|| redeem.map(|r| r.title.clone()))
            .unwrap_or_else(|| "Channel points".into());
        let cost = event
            .amount
            .filter(|a| o.show_cost && *a > 0.0)
            .map(crate::alerts::amount_text);
        let platform = match event.platform {
            Platform::Kick => "kick",
            Platform::Moomu => "moomu",
            _ => "twitch",
        };
        let icon = redeem.map_or("gem", |r| r.shown_icon()).to_string();
        let icon_only = redeem.is_some_and(|r| r.icon_only);
        // "Rowan says: hi" is read; the card shows the name already, so
        // its message is "hi", and the words after the name follow the voice.
        let mut tts_lead = 0;
        let message = match speech {
            Some(sp) => match sp.text.split_once(" says: ").filter(|_| self.tts.read_name) {
                Some((who, said)) => {
                    tts_lead = who.chars().count() as u32 + 7;
                    Some(said.to_string())
                }
                None => Some(sp.text.clone()),
            },
            None if icon_only => None,
            None => event.message.clone().filter(|m| !m.trim().is_empty()),
        };
        let mut view = RedeemView {
            name,
            reward,
            cost,
            platform: platform.into(),
            message,
            icon_svg: icon_svg(&icon).unwrap_or_default().into(),
            icon,
            icon_only,
            accent: o.accent.clone(),
            card: o.card.clone(),
            duration_ms: o.duration_ms,
            sound: o.sound.clone(),
            volume: o.volume,
            tts: None,
            tts_delay_ms: 0,
            tts_volume: None,
            tts_ms: 0,
            tts_lead,
        };
        if let Some(sp) = speech {
            view.tts = Some(sp.id.clone());
            view.tts_volume = Some(self.tts.volume);
            view.tts_ms = sp.ms;
            if self.tts.alert_sound && o.sound.is_some() {
                view.tts_delay_ms = self.tts.delay_ms;
            } else {
                // Read straight away, with no sound before it.
                view.sound = None;
            }
            // The sound and the wait come before the voice: allow for both.
            let lead = if view.sound.is_some() {
                view.tts_delay_ms + 1_500
            } else {
                400
            };
            view.duration_ms = view.duration_ms.max(sp.ms + lead + 1_500);
        } else if let Some(m) = &view.message {
            // Time to read a typed message: about 15 characters a second.
            let read = (m.chars().count() as u32).saturating_mul(65);
            view.duration_ms = view.duration_ms.max(read + 2_000);
        }
        view.duration_ms = view.duration_ms.min(SHOW_MS_CAP);
        view
    }

    /// Redeems that were removed: still made on a platform, gone from `self`.
    pub fn removed<'a>(&self, before: &'a RedeemSettings) -> Vec<&'a Redeem> {
        before
            .redeems
            .iter()
            .filter(|o| !self.redeems.iter().any(|r| r.id == o.id))
            .filter(|o| !o.on_twitch.id.is_empty() || !o.on_kick.id.is_empty())
            .collect()
    }
}

impl TtsRules {
    /// Native paid alerts only. Stripe tips retain their approval, amount and template rules.
    pub fn alert_line(&self, event: &Event, banned: &[String]) -> Option<String> {
        use crate::{EventKind::*, Platform::*};
        let n = event
            .amount
            .filter(|n| n.is_finite() && *n > 0.)
            .unwrap_or(1.);
        let plural = if n == 1. { "" } else { "s" };
        let announcement = match (event.platform, event.kind) {
            (Twitch, Cheer) if self.bits => format!("cheered {n} bit{plural}"),
            (Kick, Cheer) if self.kicks => format!("sent {n} Kick{plural}"),
            (Youtube, Cheer) if self.youtube_gifts => format!("sent {n} Jewel{plural}"),
            (Youtube, Tip) if self.youtube_supers => if event.raw_type.contains("superSticker") {
                "sent a Super Sticker"
            } else {
                "sent a Super Chat"
            }
            .to_string(),
            (Youtube, Subscriber) if self.subscriptions => "became a member".into(),
            (Kick | Twitch, Subscriber) if self.subscriptions => "subscribed".into(),
            (Youtube, CommunityGift) if self.gift_subs => format!("gifted {n} membership{plural}"),
            (Kick | Twitch, CommunityGift) if self.gift_subs => {
                format!("gifted {n} subscription{plural}")
            }
            (Twitch, Charity) if self.charity => "donated to charity".into(),
            _ => return None,
        };
        let name = event
            .actor
            .as_ref()
            .map_or("Someone", |a| a.display_name.as_str());
        let message = event.message.as_deref().unwrap_or("").trim();
        if !message.is_empty() {
            return self.speech(banned, name, message);
        }
        let who = if self.read_name {
            self.safe_name(name, banned)
        } else {
            "Someone".into()
        };
        self.checked_line(format!("{who} {announcement}."))
    }

    /// What is read aloud for a redemption, or None when nothing safe is
    /// left, in which case the viewer gets their points back. `banned` is
    /// the channel's banned words from its chat rules.
    pub fn speech(&self, banned: &[String], name: &str, message: &str) -> Option<String> {
        if speech_blocked(message, self.guard) {
            return None;
        }
        // Links go first, while they still look like links. Then only
        // letters, digits and everyday punctuation are read: no control or
        // invisible characters, no symbols that a voice spells out one by one.
        let keep = |c: &char| c.is_alphanumeric() || ".,!?'\u{2019}-:;()\"&%$#@".contains(*c);
        let plain: Vec<String> = message
            .split(|c: char| c.is_whitespace())
            .filter(|w| !is_link(w))
            .map(|w| w.chars().filter(keep).collect::<String>())
            .filter(|w| !w.is_empty() && !is_link(w))
            .collect();
        let cleaned = plain.join(" ");
        if has_banned_word(banned, &cleaned) {
            return None;
        }
        let filtered = |w: &str| {
            let f = fold(w);
            !f.is_empty() && self.words.iter().any(|b| f.contains(b.as_str()))
        };
        let mut words: Vec<String> = plain
            .iter()
            .filter(|w| w.chars().count() <= LONG_WORD)
            .map(|w| cut_repeats(w))
            .collect();
        if words.iter().any(|w| filtered(w)) {
            match self.word_mode {
                WordMode::Remove => words.retain(|w| !filtered(w)),
                WordMode::Skip => return None,
            }
        }
        let max = self.max_chars.clamp(TTS_CHARS_MIN, TTS_CHARS_MAX) as usize;
        let mut msg = String::new();
        for w in words {
            let len = msg.chars().count() + usize::from(!msg.is_empty()) + w.chars().count();
            if len > max {
                break;
            }
            if !msg.is_empty() {
                msg.push(' ');
            }
            msg.push_str(&w);
        }
        // Link and word removal can bring previously separated pieces together.
        if !msg.chars().any(char::is_alphanumeric)
            || (msg != message && speech_blocked(&msg, self.guard))
            || (msg != cleaned && has_banned_word(banned, &msg))
        {
            return None;
        }
        if !self.read_name {
            return Some(msg);
        }
        self.checked_line(format!("{} says: {msg}", self.safe_name(name, banned)))
    }

    fn checked_line(&self, line: String) -> Option<String> {
        (!speech_blocked(&line, self.guard)).then_some(line)
    }

    fn safe_name(&self, name: &str, banned: &[String]) -> String {
        let filtered = |w: &str| {
            let f = fold(w);
            !f.is_empty() && self.words.iter().any(|b| f.contains(b.as_str()))
        };
        let raw_name = name;
        let name: String = name
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == ' ')
            .take(25)
            .collect();
        let name = name.trim();
        let name = if name.is_empty()
            || speech_blocked(raw_name, self.guard)
            || (name != raw_name && speech_blocked(name, self.guard))
            || has_banned_word(banned, name)
            || name.split(['_', ' ']).any(filtered)
        {
            "Someone"
        } else {
            name
        };
        name.to_string()
    }
}

/// "loooooool" -> "looolol": a letter at most [`REPEAT_MAX`] times in a row.
fn cut_repeats(word: &str) -> String {
    let mut out = String::new();
    let mut last = None;
    let mut run = 0;
    for c in word.chars() {
        if Some(c) == last {
            run += 1;
        } else {
            last = Some(c);
            run = 1;
        }
        if run <= REPEAT_MAX {
            out.push(c);
        }
    }
    out
}

/// The platform's refusal of a reward, in words for the streamer.
pub fn twitch_refusal(status: u16, message: &str) -> String {
    let m = message.to_ascii_lowercase();
    if status == 403 && (m.contains("partner") || m.contains("affiliate")) {
        return "Twitch channel points need a Twitch affiliate or partner channel.".into();
    }
    if status == 401 || status == 403 {
        return "Moomu needs your OK on Twitch to make channel point rewards.".into();
    }
    if m.contains("duplicate") || m.contains("already exists") {
        return "Twitch already has a reward with this name. Rename one of them.".into();
    }
    if m.contains("maximum") || m.contains("limit") {
        return "Twitch allows 50 rewards per channel, and yours has no room left.".into();
    }
    if message.is_empty() {
        format!("Twitch said no ({status}).")
    } else {
        format!("Twitch said no: {message}")
    }
}

/// Kick's refusal of a reward, in words for the streamer.
pub fn kick_refusal(status: u16, message: &str) -> String {
    if status == 401 || status == 403 {
        return "Moomu needs your OK on Kick to make channel rewards.".into();
    }
    let m = message.to_ascii_lowercase();
    if m.contains("duplicate") || m.contains("already exists") || m.contains("unique") {
        return "Kick already has a reward with this name. Rename one of them.".into();
    }
    if message.is_empty() {
        format!("Kick said no ({status}).")
    } else {
        format!("Kick said no: {message}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> TtsRules {
        TtsRules::default()
    }

    fn redemption(platform: Platform, message: Option<&str>) -> Event {
        Event {
            id: "r1".into(),
            channel: "twitch:1".into(),
            platform,
            kind: crate::EventKind::Redemption,
            raw_type: "x".into(),
            created_at: "2026-12-11T00:00:00Z".into(),
            actor: Some(crate::Actor {
                id: "1".into(),
                login: "rowan".into(),
                display_name: "Rowan".into(),
            }),
            amount: Some(1500.0),
            currency: None,
            message: message.map(Into::into),
            tier: None,
            gifted: false,
            sender: None,
            redemption: Some("Hydrate".into()),
            chat: None,
            raw: serde_json::Value::Null,
        }
    }

    #[test]
    fn native_alert_speech_is_opt_in_and_filtered() {
        use crate::EventKind::*;
        use Platform::*;
        let all = TtsRules {
            bits: true,
            kicks: true,
            youtube_supers: true,
            youtube_gifts: true,
            subscriptions: true,
            gift_subs: true,
            charity: true,
            ..rules()
        };
        for (platform, kind) in [
            (Twitch, Cheer),
            (Kick, Cheer),
            (Youtube, Cheer),
            (Youtube, Tip),
            (Twitch, Subscriber),
            (Kick, Subscriber),
            (Youtube, Subscriber),
            (Kick, CommunityGift),
            (Twitch, CommunityGift),
            (Youtube, CommunityGift),
            (Twitch, Charity),
        ] {
            let mut e = redemption(platform, Some("hello chat"));
            e.kind = kind;
            assert_eq!(rules().alert_line(&e, &[]), None);
            assert_eq!(
                all.alert_line(&e, &[]).as_deref(),
                Some("Rowan says: hello chat")
            );
            assert_eq!(all.alert_line(&e, &["hello".into()]), None);
            e.message = None;
            assert!(all.alert_line(&e, &[]).unwrap().starts_with("Rowan "));
        }
        let mut e = redemption(Stripe, Some("approved only"));
        e.kind = Tip;
        assert_eq!(all.alert_line(&e, &[]), None);
        e.platform = Twitch;
        e.kind = GiftedSub;
        assert_eq!(all.alert_line(&e, &[]), None);
        e.kind = Cheer;
        assert_eq!(
            TtsRules {
                kicks: true,
                ..rules()
            }
            .alert_line(&e, &[]),
            None
        );
    }

    #[test]
    fn every_icon_has_an_outline_and_a_unique_id() {
        for (i, (id, name, svg)) in ICONS.iter().enumerate() {
            assert!(!name.is_empty() && svg.starts_with('<'), "{id}");
            assert!(!svg.contains("script") && !svg.contains("on"), "{id}");
            assert!(ICONS[i + 1..].iter().all(|(o, _, _)| o != id), "{id} twice");
        }
        assert!(icon_svg("mic").is_some());
        assert!(icon_svg("nope").is_none());
    }

    #[test]
    fn view_of_a_plain_redemption() {
        let s = RedeemSettings::default();
        let v = s.view(&redemption(Platform::Kick, Some("go team")), None, None);
        assert_eq!(v.name, "Rowan");
        assert_eq!(v.reward, "Hydrate");
        assert_eq!(v.cost.as_deref(), Some("1,500"));
        assert_eq!(v.platform, "kick");
        assert_eq!(v.icon, "gem");
        assert!(!v.icon_svg.is_empty());
        assert_eq!(v.message.as_deref(), Some("go team"));
        assert_eq!(v.accent, ACCENT);
        assert_eq!(v.duration_ms, 6_000);
        assert!(v.tts.is_none());
    }

    #[test]
    fn view_follows_the_redeem() {
        let mut s = RedeemSettings::default();
        s.overlay.show_cost = false;
        let r = Redeem {
            id: "r1".into(),
            title: "Hydrate".into(),
            icon: "drop".into(),
            icon_only: true,
            ..Redeem::default()
        };
        let v = s.view(&redemption(Platform::Twitch, Some("drink")), Some(&r), None);
        assert_eq!(v.icon, "drop");
        assert!(v.icon_only);
        // Icon only: the message is left out, and the cost when it is hidden.
        assert!(v.message.is_none());
        assert!(v.cost.is_none());
        assert_eq!(v.platform, "twitch");
    }

    #[test]
    fn long_messages_stay_up_longer_within_the_cap() {
        let s = RedeemSettings::default();
        let long = "word ".repeat(60);
        let v = s.view(&redemption(Platform::Twitch, Some(&long)), None, None);
        assert!(v.duration_ms > 6_000 && v.duration_ms <= SHOW_MS_CAP);
        let longer = "word ".repeat(400);
        let v = s.view(&redemption(Platform::Twitch, Some(&longer)), None, None);
        assert_eq!(v.duration_ms, SHOW_MS_CAP);
    }

    #[test]
    fn spoken_redemptions_last_as_long_as_the_voice() {
        let mut s = RedeemSettings::default();
        let tts = Redeem::tts();
        let sp = Speech {
            id: "rdm_1".into(),
            ms: 9_000,
            text: "Rowan says hi".into(),
        };
        let v = s.view(
            &redemption(Platform::Twitch, Some("hi <3")),
            Some(&tts),
            Some(&sp),
        );
        assert_eq!(v.icon, "mic");
        assert_eq!(v.message.as_deref(), Some("Rowan says hi"));
        assert_eq!(v.tts_lead, 0);
        // The name read first is the card's name: the message is what follows.
        let said = Speech {
            text: "Rowan says: hi there".into(),
            ..sp.clone()
        };
        let v = s.view(&redemption(Platform::Twitch, None), Some(&tts), Some(&said));
        assert_eq!(v.message.as_deref(), Some("hi there"));
        assert_eq!(v.tts_lead, 12);
        assert_eq!(v.tts.as_deref(), Some("rdm_1"));
        assert_eq!(v.tts_ms, 9_000);
        assert!(v.sound.is_none());
        assert!(v.duration_ms >= 9_000 + 400 + 1_500);
        // With a sound picked and switched on, the voice waits for it.
        s.overlay.sound = Some("abc".into());
        s.tts.alert_sound = true;
        let v = s.view(&redemption(Platform::Twitch, None), Some(&tts), Some(&sp));
        assert_eq!(v.sound.as_deref(), Some("abc"));
        assert_eq!(v.tts_delay_ms, s.tts.delay_ms);
        // A very long reading is still capped.
        let sp = Speech { ms: 60_000, ..sp };
        let v = s.view(&redemption(Platform::Twitch, None), Some(&tts), Some(&sp));
        assert_eq!(v.duration_ms, SHOW_MS_CAP);
    }

    #[test]
    fn validate_tidies_the_overlay_and_icons() {
        let mut s = RedeemSettings::default();
        s.overlay.accent = "red".into();
        s.overlay.duration_ms = 99_000;
        s.overlay.volume = 200;
        s.redeems[0].icon = "unknown".into();
        let s = s.validate(&RedeemSettings::default()).unwrap();
        assert_eq!(s.overlay.accent, ACCENT);
        assert_eq!(s.overlay.duration_ms, SHOW_MS_MAX);
        assert_eq!(s.overlay.volume, 100);
        assert_eq!(s.redeems[0].icon, "");
        let mut s = RedeemSettings::default();
        s.overlay.accent = " #FF8800 ".into();
        s.redeems[0].icon = "drop".into();
        let s = s.validate(&RedeemSettings::default()).unwrap();
        assert_eq!(s.overlay.accent, "#ff8800");
        assert_eq!(s.redeems[0].icon, "drop");
    }

    #[test]
    fn older_settings_read_with_the_overlay_on() {
        let s: RedeemSettings = serde_json::from_str(r#"{"redeems":[],"tts":{}}"#).unwrap();
        assert!(s.overlay.enabled);
        assert_eq!(s.overlay.accent, ACCENT);
        let old: RedeemOverlay = serde_json::from_str(r##"{"accent":"#ee6655"}"##).unwrap();
        assert_eq!(old.accent, "#ee6655");
        assert_eq!(old.card, RedeemCard::default());
    }

    #[test]
    fn custom_card_round_trips_without_changing_playback() {
        let kept = RedeemSettings::default();
        let mut sent = kept.clone();
        sent.overlay.card =
            serde_json::from_str(r##"{"background":" #EFF0FF ","font":"mono","radius":30}"##)
                .unwrap();
        let saved = sent.validate(&kept).unwrap();
        let saved: RedeemSettings =
            serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        let event = redemption(Platform::Kick, Some("go team"));
        let speech = Speech {
            id: "voice".into(),
            ms: 7_000,
            text: "Rowan says: go team".into(),
        };
        let mut view = saved.view(&event, None, Some(&speech));
        assert_eq!(view.card.background, "#eff0ff");
        assert_eq!(view.card.radius, 24);
        assert_eq!(view.card.font, RedeemFont::Mono);
        view.card = RedeemCard::default();
        assert_eq!(view, kept.view(&event, None, Some(&speech)));
    }

    #[test]
    fn invalid_card_options_fall_back_to_the_original_design() {
        let sent: RedeemSettings = serde_json::from_str(
            r#"{"overlay":{"card":{"background":"url(bad)","font":"unknown"}}}"#,
        )
        .unwrap();
        let saved = sent.validate(&RedeemSettings::default()).unwrap();
        assert_eq!(saved.overlay.card, RedeemCard::default());
    }

    #[test]
    fn starts_with_tts_switched_off() {
        let s = RedeemSettings::default();
        assert_eq!(s.redeems.len(), 1);
        let t = s.tts_redeem().unwrap();
        assert_eq!(t.id, TTS_ID);
        assert!(!t.enabled);
        assert!(t.input);
    }

    #[test]
    fn validate_keeps_the_built_in_and_server_fields() {
        let mut kept = RedeemSettings::default();
        kept.redeems[0].on_twitch.id = "tw-1".into();
        let sent = RedeemSettings {
            redeems: vec![
                Redeem {
                    id: "abc".into(),
                    title: "  Hydrate   now ".into(),
                    on_twitch: PlatformReward {
                        id: "forged".into(),
                        error: String::new(),
                    },
                    ..Redeem::default()
                },
                Redeem {
                    title: "Read it".into(),
                    input: false,
                    ..Redeem::tts()
                },
            ],
            tts: TtsRules {
                max_chars: 9999,
                words: vec![" Foo! ".into(), "foo".into()],
                ..rules()
            },
            overlay: RedeemOverlay::default(),
        };
        let v = sent.validate(&kept).unwrap();
        assert_eq!(v.redeems[0].id, TTS_ID);
        assert_eq!(v.redeems[0].title, "Read it");
        assert!(v.redeems[0].input);
        assert_eq!(v.redeems[0].on_twitch.id, "tw-1");
        assert_eq!(v.redeems[1].title, "Hydrate now");
        assert_eq!(v.redeems[1].on_twitch.id, "");
        assert_eq!(v.tts.max_chars, TTS_CHARS_MAX);
        assert_eq!(v.tts.words, ["foo"]);

        // The built-in comes back when it is left out.
        let v = RedeemSettings {
            redeems: vec![],
            tts: rules(),
            overlay: RedeemOverlay::default(),
        }
        .validate(&kept)
        .unwrap();
        assert_eq!(v.redeems[0].on_twitch.id, "tw-1");
    }

    #[test]
    fn validate_refuses_bad_redeems() {
        let kept = RedeemSettings::default();
        let with = |r: Redeem| RedeemSettings {
            redeems: vec![Redeem::tts(), r],
            tts: rules(),
            overlay: RedeemOverlay::default(),
        };
        let ok = Redeem {
            id: "a1".into(),
            title: "Hydrate".into(),
            ..Redeem::default()
        };
        assert!(with(ok.clone()).validate(&kept).is_ok());
        for r in [
            Redeem {
                title: "".into(),
                ..ok.clone()
            },
            Redeem {
                title: "x".repeat(46),
                ..ok.clone()
            },
            Redeem {
                title: "text TO speech".into(),
                ..ok.clone()
            },
            Redeem {
                cost: 0,
                ..ok.clone()
            },
            Redeem {
                cooldown: COOLDOWN_MAX + 1,
                ..ok.clone()
            },
            Redeem {
                id: "../x".into(),
                ..ok.clone()
            },
            Redeem {
                prompt: "p".repeat(201),
                ..ok.clone()
            },
        ] {
            assert!(with(r).validate(&kept).is_err());
        }
        let many = RedeemSettings {
            redeems: (0..MAX_REDEEMS)
                .map(|i| Redeem {
                    id: format!("r{i}"),
                    title: format!("R {i}"),
                    ..Redeem::default()
                })
                .collect(),
            tts: rules(),
            overlay: RedeemOverlay::default(),
        };
        assert!(many.validate(&kept).is_err());
    }

    #[test]
    fn removed_lists_made_rewards_only() {
        let mut before = RedeemSettings::default();
        before.redeems.push(Redeem {
            id: "a".into(),
            title: "A".into(),
            on_kick: PlatformReward {
                id: "k1".into(),
                error: String::new(),
            },
            ..Redeem::default()
        });
        before.redeems.push(Redeem {
            id: "b".into(),
            title: "B".into(),
            ..Redeem::default()
        });
        let after = RedeemSettings::default();
        let gone: Vec<_> = after
            .removed(&before)
            .iter()
            .map(|r| r.id.clone())
            .collect();
        assert_eq!(gone, ["a"]);
        assert_eq!(before.by_reward(false, "k1").unwrap().id, "a");
        assert!(before.by_reward(true, "").is_none());
    }

    #[test]
    fn speech_is_cleaned() {
        let r = rules();
        let none: Vec<String> = vec![];
        assert_eq!(
            r.speech(&none, "Mia", "hello chat").as_deref(),
            Some("Mia says: hello chat")
        );
        // Links, long words, control characters and repeats.
        assert_eq!(
            r.speech(
                &none,
                "Mia",
                "go to https://x.com and cheap.xyz now\u{200b}\u{0007} soooooo good aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            )
            .as_deref(),
            Some("Mia says: go to and now sooo good")
        );
        // Nothing left: the points go back.
        assert_eq!(r.speech(&none, "Mia", "https://x.com"), None);
        assert_eq!(r.speech(&none, "Mia", "   "), None);
        assert_eq!(r.speech(&none, "Mia", "\u{1F600}\u{1F600}"), None);
        // The channel's banned words skip the whole message.
        let banned = vec!["bad phrase".to_string()];
        assert_eq!(r.speech(&banned, "Mia", "a BAD phrase here"), None);
        assert!(r.speech(&banned, "Mia", "a badphrase here").is_some());
        // Filtered words are removed, or skip the message.
        let mut r2 = TtsRules {
            words: vec!["darn".into()],
            ..rules()
        };
        assert_eq!(
            r2.speech(&none, "Mia", "oh D.A.R.N it").as_deref(),
            Some("Mia says: oh it")
        );
        assert_eq!(
            r2.speech(&none, "darnfan", "hi").as_deref(),
            Some("Someone says: hi")
        );
        r2.word_mode = WordMode::Skip;
        assert_eq!(r2.speech(&none, "Mia", "oh darn it"), None);
        // Without the name, and cut to length on a word.
        let r3 = TtsRules {
            read_name: false,
            max_chars: 20,
            ..rules()
        };
        assert_eq!(
            r3.speech(&none, "Mia", "one two three four five six")
                .as_deref(),
            Some("one two three four")
        );
    }

    #[test]
    fn block_list_is_always_on() {
        // A listed slur, spelled with numbers and spaces.
        let slur: String = "avttre"
            .chars()
            .map(|c| match c {
                'a'..='m' => (c as u8 + 13) as char,
                _ => (c as u8 - 13) as char,
            })
            .collect();
        let disguised = slur.replace('i', "1").replace('e', "3");
        let r = TtsRules::default();
        assert_eq!(r.speech(&[], "Mia", &format!("hey {disguised} lol")), None);
        assert_eq!(
            r.speech(&[], &format!("{slur}_fan"), "hello chat")
                .as_deref(),
            Some("Someone says: hello chat")
        );
        assert!(!r.alert_sound);
    }

    #[test]
    fn refusals_are_plain() {
        assert!(twitch_refusal(
            403,
            "The broadcaster must have partner or affiliate status."
        )
        .contains("affiliate"));
        assert!(twitch_refusal(401, "").contains("OK on Twitch"));
        assert!(twitch_refusal(400, "CREATE_CUSTOM_REWARD_DUPLICATE_REWARD").contains("Rename"));
        assert!(kick_refusal(403, "").contains("OK on Kick"));
    }
}
