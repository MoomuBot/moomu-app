//! Channel point redeems that Moomu makes on the streamer's platforms.
//!
//! The streamer lists them once on the Point redeems page and Moomu creates
//! the matching reward on Twitch and on Kick. Text to speech is built in: a
//! viewer types a message when they redeem it, and Moomu reads it aloud on
//! the alerts overlay after cleaning it, or gives the points back when there
//! is nothing safe left to read.
//!
//! YouTube has no channel points, so these rewards are Twitch and Kick only.

use serde::{Deserialize, Serialize};

use crate::moderation::{has_banned_word, is_link};
use crate::tips::{fold, WordMode};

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

/// What a redeem does when a viewer uses it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum RedeemKind {
    /// Reads the viewer's message aloud on the alerts overlay.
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
}

/// How text to speech messages are cleaned and read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TtsRules {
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
    /// The wait after the alert sound before the message is read.
    pub delay_ms: u32,
    /// Play the redemption alert's sound before the message. Off: the
    /// message is read straight away, with no sound and no wait.
    pub alert_sound: bool,
}

impl Default for TtsRules {
    fn default() -> Self {
        Self {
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

/// Everything on the Point redeems page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RedeemSettings {
    pub redeems: Vec<Redeem>,
    pub tts: TtsRules,
}

impl Default for RedeemSettings {
    fn default() -> Self {
        Self {
            redeems: vec![Redeem::tts()],
            tts: TtsRules::default(),
        }
    }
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
        Ok(self)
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
    /// What is read aloud for a redemption, or None when nothing safe is
    /// left, in which case the viewer gets their points back. `banned` is
    /// the channel's banned words from its chat rules.
    pub fn speech(&self, banned: &[String], name: &str, message: &str) -> Option<String> {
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
        if crate::blocklist::blocked(message) || has_banned_word(banned, &plain.join(" ")) {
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
        if !msg.chars().any(char::is_alphanumeric) {
            return None;
        }
        if !self.read_name {
            return Some(msg);
        }
        let raw_name = name;
        let name: String = name
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == ' ')
            .take(25)
            .collect();
        let name = name.trim();
        let name = if name.is_empty()
            || crate::blocklist::blocked(raw_name)
            || has_banned_word(banned, name)
            || name.split(['_', ' ']).any(filtered)
        {
            "Someone"
        } else {
            name
        };
        Some(format!("{name} says: {msg}"))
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
