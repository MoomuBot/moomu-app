//! Stream moderation and speech filters share spelling normalization.
//! Chat and general stream visuals use the broad list. Speech and tip alerts
//! use a narrower list of severe slurs with optional sound-alike checks.
//!
//! The list is kept ROT13-encoded so the words themselves do not show up in
//! searches of the code. It is never sent to a page.
//!
//! How text is checked:
//! 1. Each word is folded to plain `a`-`z`: look-alike letters (Cyrillic,
//!    Greek, small capitals, fullwidth, maths letters, accents) become the
//!    letter they look like, numbers and symbols that stand for letters
//!    (`0`, `1`, `3`, `@`, `$`, ...) become that letter, `ph` becomes `f`,
//!    and everything else (dots, dashes, zero-width spaces, emoji) is dropped.
//! 2. Repeated letters may repeat any number of times: a term's double
//!    letters still need at least two, so a stretched slur matches while an
//!    ordinary word that happens to be one letter short does not.
//! 3. `INSIDE` terms are found anywhere in a word, also across two words
//!    ("ab cd"), and in runs of one or two letter pieces ("a b c d").
//!    `WHOLE` terms are short and only count as the whole word (or with a
//!    plural ending), so ordinary words that contain them are left alone.
//!    `PHRASES` are words in a row.

use crate::{Event, EventKind};

/// Found anywhere in a word.
const INSIDE: &[&str] = &[
    "avttre",
    "avttn",
    "avttnu",
    "avtthu",
    "avttnm",
    "avoon",
    "avoore",
    "avddn",
    "avddre",
    "xarrtebj",
    "snttbg",
    "snttrg",
    "snttvg",
    "furznyr",
    "puvatpubat",
];

/// Found anywhere in a word, but made of two ordinary words, so not looked
/// for across a space (the ones that need that are in [`PHRASES`]).
const COMPOUND: &[&str] = &[
    "jrgonpx",
    "gbjryurnq",
    "enturnq",
    "cbepuzbaxrl",
    "whatyrohaal",
    "fcrnepuhpxre",
    "mvccreurnq",
    "xvyylbhefrys",
    "xvyyhefrys",
    "unatlbhefrys",
];

/// Only the whole word, or the word with a plural ending.
const WHOLE: &[&str] = &[
    "avt", "snt", "xvxr", "xlxr", "fcvp", "tbbx", "puvax", "pbba", "cnxv", "qlxr", "genaal",
    "genaavr", "ornare", "ergneq", "ergneqrq", "xlf",
];

/// Words in a row.
const PHRASES: &[&str] = &[
    "xvyy lbhefrys",
    "xvyy hefrys",
    "xvyy he frys",
    "xvyy lbhe frys",
    "xvyy lbfrys",
    "unat lbhefrys",
    "urvy uvgyre",
    "fvrt urvy",
    "tnf gur wrjf",
    "gbjry urnq",
    "ent urnq",
    "cbepu zbaxrl",
    "whatyr ohaal",
    "fcrnep puhpxre",
    "mvccre urnq",
];

/// Ordinary words that hold an `INSIDE` term. They are set aside wherever
/// they appear in a word, and the rest of the word is still checked.
const STEMS: &[&str] = &["favttre", "avttneq", "avoonan"];

/// A `WHOLE` term that is ordinary next to this word: (term, word before, word after).
const NEIGHBOURS: &[(&str, &str, &str)] = &[
    ("puvax", "", "va"),
    ("puvax", "", "bs"),
    ("pbba", "znvar", ""),
];

/// Endings a `WHOLE` term may have.
const ENDINGS: &[&str] = &["s", "z"];

fn rot13(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'a'..='m' => (c as u8 + 13) as char,
            'n'..='z' => (c as u8 - 13) as char,
            _ => c,
        })
        .collect()
}

/// A letter's look-alike in plain `a`-`z`, or None for anything that is not
/// a letter or a stand-in for one.
fn plain(c: char) -> Option<char> {
    let c = c.to_lowercase().next().unwrap_or(c);
    if c.is_ascii_lowercase() {
        return Some(c);
    }
    let u = c as u32;
    // Fullwidth a-z.
    if (0xFF41..=0xFF5A).contains(&u) {
        return char::from_u32(u - 0xFF41 + 'a' as u32);
    }
    // Circled letters.
    if (0x24D0..=0x24E9).contains(&u) {
        return char::from_u32(u - 0x24D0 + 'a' as u32);
    }
    if (0x24B6..=0x24CF).contains(&u) {
        return char::from_u32(u - 0x24B6 + 'a' as u32);
    }
    // Regional indicator letters (flag letters).
    if (0x1F1E6..=0x1F1FF).contains(&u) {
        return char::from_u32(u - 0x1F1E6 + 'a' as u32);
    }
    // Mathematical bold, italic, script, fraktur, double-struck, sans and
    // monospace letters: 52 a style, A-Z then a-z.
    if (0x1D400..=0x1D6A3).contains(&u) {
        return char::from_u32((u - 0x1D400) % 26 + 'a' as u32);
    }
    let mapped = match c {
        // Numbers and symbols used for letters.
        '0' => 'o',
        '1' | '!' | '|' | '¡' => 'i',
        '3' | '€' => 'e',
        '4' | '@' => 'a',
        '5' | '$' | '§' => 's',
        '6' | '9' => 'g',
        '7' | '+' => 't',
        '8' | 'ß' => 'b',
        // Accented Latin letters.
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' | 'ª' => 'a',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' | '¢' => 'c',
        'ď' | 'đ' | 'ð' => 'd',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' | 'ɡ' | 'ǵ' => 'g',
        'ĥ' | 'ħ' => 'h',
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' | 'ǐ' => 'i',
        'ĵ' => 'j',
        'ķ' => 'k',
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
        'ñ' | 'ń' | 'ņ' | 'ň' | 'ŉ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'ǒ' | 'º' => 'o',
        'ŕ' | 'ŗ' | 'ř' => 'r',
        'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => 's',
        'ţ' | 'ť' | 'ŧ' | 'ț' => 't',
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ǔ' => 'u',
        'ŵ' => 'w',
        'ý' | 'ÿ' | 'ŷ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        // Small capitals.
        'ᴀ' => 'a',
        'ʙ' => 'b',
        'ᴄ' => 'c',
        'ᴅ' => 'd',
        'ᴇ' => 'e',
        'ꜰ' => 'f',
        'ɢ' => 'g',
        'ʜ' => 'h',
        'ɪ' => 'i',
        'ᴊ' => 'j',
        'ᴋ' => 'k',
        'ʟ' => 'l',
        'ᴍ' => 'm',
        'ɴ' => 'n',
        'ᴏ' => 'o',
        'ᴘ' => 'p',
        'ʀ' => 'r',
        'ꜱ' => 's',
        'ᴛ' => 't',
        'ᴜ' => 'u',
        'ᴠ' => 'v',
        'ᴡ' => 'w',
        'ʏ' => 'y',
        'ᴢ' => 'z',
        // Cyrillic look-alikes.
        'а' => 'a',
        'в' | 'ь' => 'b',
        'с' => 'c',
        'ԁ' => 'd',
        'е' | 'ё' | 'є' => 'e',
        'г' => 'r',
        'һ' | 'н' => 'h',
        'і' | 'ї' | 'ӏ' => 'i',
        'ј' => 'j',
        'к' => 'k',
        'м' => 'm',
        'п' => 'n',
        'о' => 'o',
        'р' => 'p',
        'ԛ' => 'q',
        'ѕ' => 's',
        'т' => 't',
        'у' => 'y',
        'х' => 'x',
        'ԝ' => 'w',
        // Greek look-alikes.
        'α' | 'ά' => 'a',
        'β' => 'b',
        'ε' | 'έ' => 'e',
        'η' | 'ή' => 'n',
        'ι' | 'ί' => 'i',
        'κ' => 'k',
        'ν' => 'v',
        'ο' | 'ό' => 'o',
        'ρ' => 'p',
        'τ' => 't',
        'υ' | 'ύ' => 'u',
        'χ' => 'x',
        'γ' => 'y',
        'ω' => 'w',
        _ => return None,
    };
    Some(mapped)
}

/// A word folded to plain letters (see the module notes).
fn skeleton(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    for c in word.chars() {
        if let Some(p) = plain(c) {
            out.push(p);
        }
    }
    out.replace("ph", "f")
}

/// Letters and how many times each repeats in a row.
type Runs = Vec<(u8, usize)>;

fn runs(s: &str) -> Runs {
    let mut out: Runs = Vec::new();
    for b in s.bytes() {
        match out.last_mut() {
            Some((c, n)) if *c == b => *n += 1,
            _ => out.push((b, 1)),
        }
    }
    out
}

/// Where `term` ends when it starts at run `at` of `text`, if it matches there.
fn match_at(text: &Runs, at: usize, term: &Runs) -> Option<usize> {
    if at + term.len() > text.len() {
        return None;
    }
    term.iter()
        .zip(&text[at..])
        .all(|((tc, tn), (c, n))| tc == c && n >= tn)
        .then_some(at + term.len())
}

fn has_inside(text: &Runs, term: &Runs) -> bool {
    (0..text.len()).any(|at| match_at(text, at, term).is_some())
}

/// Whether the whole word is `term`, alone or with one of [`ENDINGS`].
fn is_whole(text: &Runs, term: &Runs) -> bool {
    match match_at(text, 0, term) {
        Some(end) if end == text.len() => true,
        Some(end) => {
            let rest: String = text[end..].iter().map(|(c, _)| *c as char).collect();
            ENDINGS.contains(&rest.as_str())
        }
        None => false,
    }
}

struct Terms {
    inside: Vec<Runs>,
    compound: Vec<Runs>,
    whole: Vec<(String, Runs)>,
    phrases: Vec<Vec<Runs>>,
    stems: Vec<String>,
    neighbours: Vec<(String, String, String)>,
}

thread_local! {
    static TERMS: Terms = Terms {
        inside: INSIDE.iter().map(|t| runs(&skeleton(&rot13(t)))).collect(),
        compound: COMPOUND.iter().map(|t| runs(&skeleton(&rot13(t)))).collect(),
        whole: WHOLE
            .iter()
            .map(|t| {
                let w = skeleton(&rot13(t));
                let r = runs(&w);
                (w, r)
            })
            .collect(),
        phrases: PHRASES
            .iter()
            .map(|p| rot13(p).split(' ').map(|w| runs(&skeleton(w))).collect())
            .collect(),
        stems: STEMS.iter().map(|s| rot13(s)).collect(),
        neighbours: NEIGHBOURS
            .iter()
            .map(|(t, b, a)| (rot13(t), rot13(b), rot13(a)))
            .collect(),
    };
}

/// A word with any ordinary word in [`STEMS`] cut out. A space stands where
/// it was, so the letters on either side are not joined up.
fn without_stem(word: &str, t: &Terms) -> String {
    t.stems
        .iter()
        .fold(word.to_string(), |w, s| w.replace(s.as_str(), " "))
}

/// An `INSIDE` term in the word, with ordinary words in it set aside.
fn inside_hit(word: &str, t: &Terms) -> bool {
    let r = runs(&without_stem(word, t));
    t.inside.iter().any(|term| has_inside(&r, term))
}

/// An `INSIDE` term in the word as written, ordinary start or not.
fn raw_inside_hit(word: &str, t: &Terms) -> bool {
    let r = runs(word);
    t.inside.iter().any(|term| has_inside(&r, term))
}

fn compound_hit(word: &str, t: &Terms) -> bool {
    let r = runs(word);
    t.compound.iter().any(|term| has_inside(&r, term))
}

fn whole_hit(words: &[String], i: usize, t: &Terms) -> bool {
    let r = runs(&words[i]);
    t.whole.iter().any(|(name, term)| {
        is_whole(&r, term)
            && !t.neighbours.iter().any(|(n, before, after)| {
                n == name
                    && ((!before.is_empty() && i > 0 && words[i - 1] == *before)
                        || (!after.is_empty() && words.get(i + 1).is_some_and(|w| w == after)))
            })
    })
}

/// Whether `text` has a slur or hate phrase in it, in any of the usual
/// disguises. Never blocks on a channel's settings: this list is always on.
pub fn blocked(text: &str) -> bool {
    if text.trim().is_empty() {
        return false;
    }
    // Numbers that stand for a hate slogan, as numbers.
    let digits: Vec<String> = text
        .split_whitespace()
        .map(|w| w.chars().filter(char::is_ascii_digit).collect::<String>())
        .collect();
    if digits.iter().any(|d| d == "1488") || digits.windows(2).any(|w| w[0] == "14" && w[1] == "88")
    {
        return true;
    }
    let words: Vec<String> = text
        .split_whitespace()
        .map(skeleton)
        .filter(|w| !w.is_empty())
        .collect();
    TERMS.with(|t| {
        for (i, w) in words.iter().enumerate() {
            if inside_hit(w, t) || compound_hit(w, t) || whole_hit(&words, i, t) {
                return true;
            }
        }
        // Split across two words. A word that holds a term as written but
        // was let through (an ordinary word like the one in "snigger") does
        // not count, so joining it to its neighbour finds nothing new.
        for pair in words.windows(2) {
            if raw_inside_hit(&pair[0], t) || raw_inside_hit(&pair[1], t) {
                continue;
            }
            let joined = format!("{}{}", pair[0], pair[1]);
            if raw_inside_hit(&joined, t) {
                return true;
            }
        }
        // Spelled out in one or two letter pieces: "a b c" or "ab c d".
        let mut piece = String::new();
        let mut count = 0;
        let flush = |piece: &str, count: usize| {
            count >= 3
                && (inside_hit(piece, t)
                    || t.whole.iter().any(|(_, term)| is_whole(&runs(piece), term)))
        };
        for w in &words {
            if w.chars().count() <= 2 {
                piece.push_str(w);
                count += 1;
            } else {
                if flush(&piece, count) {
                    return true;
                }
                piece.clear();
                count = 0;
            }
        }
        if flush(&piece, count) {
            return true;
        }
        // Phrases, word by word.
        let word_runs: Vec<Runs> = words.iter().map(|w| runs(w)).collect();
        t.phrases.iter().any(|p| {
            word_runs.windows(p.len()).any(|ws| {
                ws.iter()
                    .zip(p)
                    .all(|(w, term)| match_at(w, 0, term) == Some(w.len()))
            })
        })
    })
}

/// Additional matching for tip alerts and speech. Unlike the always-on filter, these
/// ambiguous sounds must occupy complete tokens (possibly split up).
/// Keep the encoded dictionary server-side, in the same format as INSIDE.
const SOUNDS: &[&str] = &[
    "atn",
    "attn",
    "attnu",
    "atte",
    "avtn",
    "avtnu",
    "avthu",
    "avtreu",
    "avtne",
    "avtun",
    "avtuhu",
    "avtuhe",
    "avtutre",
    "xarrtnu",
    "xarrtn",
    "xarrthu",
    "xarrthe",
    "xarrtre",
    "xarrtebj",
    "arrtnu",
    "arrthu",
    "arrtre",
    "arrthe",
    "arrtn",
    "arttnu",
    "avddn",
    "ahutn",
    "alttn",
    "altn",
    "avutn",
    "avutnu",
    "avuthu",
    "avutre",
    "ahttn",
    "avte",
    "avtthe",
    "avtrem",
    "rarlrtrrtrrn",
    "rarlrtrrtrrre",
    "stg",
    "snt",
    "sntf",
    "sntvg",
    "snthg",
    "snttrg",
    "cunttrg",
    "snttvg",
    "snttbg",
    "sntthg",
    "genaal",
    "puvatpubat",
    "puvatpuhat",
    "jrgonpx",
    "fnaqavttre",
];
/// Tips and speech deliberately use a narrower list than general chat moderation.
/// Check explicit slurs inside longer words and across split spellings.
/// Do not apply the general phrase, numeric or harassment rules here.
pub fn tip_slur(text: &str) -> bool {
    let words: Vec<_> = text
        .split_whitespace()
        .map(skeleton)
        .filter(|w| !w.is_empty())
        .collect();
    TERMS.with(|t| {
        if words.iter().any(|w| inside_hit(w, t)) {
            return true;
        }
        for pair in words.windows(2) {
            if !raw_inside_hit(&pair[0], t)
                && !raw_inside_hit(&pair[1], t)
                && inside_hit(&format!("{}{}", pair[0], pair[1]), t)
            {
                return true;
            }
        }
        let mut pieces = String::new();
        for word in &words {
            if word.len() <= 2 {
                pieces.push_str(word);
            } else {
                if inside_hit(&pieces, t) {
                    return true;
                }
                pieces.clear();
            }
        }
        inside_hit(&pieces, t)
    })
}

fn sound_key(s: &str) -> String {
    let mut k = String::new();
    for c in skeleton(s).chars() {
        if !k.ends_with(c) {
            k.push(c);
        }
    }
    k
}

thread_local! {
    static SPEECH_TERMS: std::collections::HashSet<String> =
        SOUNDS.iter().chain(INSIDE)
            .map(|s|sound_key(&rot13(s))).collect();
}

/// Catch short forms and spelled-out slurs across punctuation,
/// emoji and word breaks. Never scan substrings of arbitrary names.
pub fn speech_risk(text: &str) -> bool {
    let tokens: Vec<_> = text
        .split(|c: char| !c.is_alphanumeric() && !matches!(c, '@' | '$' | '|' | '!' | '+'))
        .filter(|s| !s.is_empty())
        .collect();
    let keys: Vec<_> = tokens
        .iter()
        .map(|p| sound_key(p.trim_end_matches('!')))
        .collect();
    SPEECH_TERMS.with(|terms| {
        for (i, token) in tokens.iter().enumerate() {
            if token.trim_end_matches('!').eq_ignore_ascii_case("Niger") {
                continue;
            }
            // Ignore decorative numbers around handles, not inside them.
            let handle = token.trim_matches(|c: char| {
                c.is_ascii_digit() || matches!(c, '!' | '@' | '$' | '|' | '+')
            });
            if handle.len() != token.len() && terms.contains(&sound_key(handle)) {
                return true;
            }
            let mut key = String::new();
            for word in keys[i..].iter().take(32) {
                for c in word.chars() {
                    if !key.ends_with(c) {
                        key.push(c);
                    }
                }
                if key.len() > 36 {
                    break;
                }
                if terms.contains(&key) {
                    return true;
                }
            }
        }
        false
    })
}

/// All speech sources reject explicit slurs. The channel guard adds
/// sound-alikes without applying the broader chat phrase filters.
pub fn speech_blocked(text: &str, guard: bool) -> bool {
    tip_slur(text) || (guard && speech_risk(text))
}

/// The name shown in place of a blocked name.
pub const SOMEONE: &str = "Someone";

/// An event as overlays and widgets may show it on stream, or None when it
/// should not be shown at all.
///
/// A chat line with a blocked word in it, in its name or in the message it
/// answers is dropped whole. Any other event keeps its alert, with a blocked
/// name shown as [`SOMEONE`] and a blocked message left out. Whenever
/// anything is changed the platform's original payload goes too, so an
/// overlay's own code cannot read the words back out of it.
pub fn for_stream(ev: &Event) -> Option<Event> {
    let blocked: fn(&str) -> bool =
        if ev.platform == crate::Platform::Stripe && ev.kind == EventKind::Tip {
            tip_slur
        } else {
            blocked
        };
    let name_blocked = ev
        .actor
        .as_ref()
        .is_some_and(|a| blocked(&a.display_name) || blocked(&a.login));
    let message_blocked = ev.message.as_deref().is_some_and(blocked);
    let sender_blocked = ev.sender.as_deref().is_some_and(blocked);
    let reply_blocked = ev
        .chat
        .as_ref()
        .and_then(|c| c.reply_to.as_ref())
        .is_some_and(|r| blocked(&r.text) || blocked(&r.user_name));
    if ev.kind == EventKind::Chat {
        if name_blocked || message_blocked || reply_blocked {
            return None;
        }
        return Some(ev.clone());
    }
    if !(name_blocked || message_blocked || sender_blocked || reply_blocked) {
        return Some(ev.clone());
    }
    let mut out = ev.clone();
    if name_blocked {
        if let Some(a) = out.actor.as_mut() {
            a.display_name = SOMEONE.into();
            a.login = SOMEONE.to_lowercase();
        }
    }
    if message_blocked {
        out.message = None;
    }
    if sender_blocked {
        out.sender = Some(SOMEONE.into());
    }
    if reply_blocked {
        if let Some(c) = out.chat.as_mut() {
            c.reply_to = None;
        }
    }
    out.raw = serde_json::Value::Null;
    Some(out)
}

/// A name as it may be shown on stream.
pub fn stream_name(name: &str) -> String {
    if blocked(name) {
        SOMEONE.into()
    } else {
        name.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Actor, Platform};

    fn event(kind: EventKind, name: &str, message: &str) -> Event {
        Event {
            id: "e1".into(),
            channel: "c".into(),
            platform: Platform::Twitch,
            kind,
            raw_type: String::new(),
            created_at: String::new(),
            actor: Some(Actor {
                id: "1".into(),
                login: name.to_lowercase(),
                display_name: name.into(),
            }),
            amount: None,
            currency: None,
            message: Some(message.into()),
            tier: None,
            gifted: false,
            sender: None,
            redemption: None,
            chat: None,
            raw: serde_json::json!({ "message": message }),
        }
    }

    #[test]
    fn stream_copies_hide_blocked_words() {
        let n = term("avttre");
        let ok = event(EventKind::Chat, "mia", "hello chat");
        assert_eq!(for_stream(&ok), Some(ok.clone()));
        assert_eq!(
            for_stream(&event(EventKind::Chat, "mia", &format!("hi {n}"))),
            None
        );
        assert_eq!(
            for_stream(&event(EventKind::Chat, &format!("x{n}x"), "hi")),
            None
        );

        let tip = for_stream(&event(EventKind::Tip, "mia", &format!("go {n}"))).unwrap();
        assert_eq!(tip.message, None);
        assert_eq!(tip.actor.as_ref().unwrap().display_name, "mia");
        assert!(tip.raw.is_null());

        let follow = for_stream(&event(EventKind::Follow, &format!("{n}_99"), "")).unwrap();
        assert_eq!(follow.actor.as_ref().unwrap().display_name, SOMEONE);
        assert!(follow.raw.is_null());
        assert_eq!(stream_name(&n), SOMEONE);
        assert_eq!(stream_name("mia"), "mia");
    }

    /// A term from the list, decoded, so the tests do not spell them out either.
    fn term(encoded: &str) -> String {
        rot13(encoded)
    }

    #[test]
    fn stripe_stream_copy_keeps_context_and_drops_explicit_slurs() {
        let line = "when people say white power they dont mean it";
        let mut tip = event(EventKind::Tip, "Sam", line);
        tip.platform = crate::Platform::Stripe;
        assert_eq!(for_stream(&tip).unwrap().message.as_deref(), Some(line));
        for code in ["avttre", "snttbg"] {
            let word = rot13(code);
            for message in [
                word.clone(),
                format!("hello {word} chat"),
                format!("xx{word}99"),
            ] {
                tip.message = Some(message.clone());
                assert!(tip_slur(&message));
                assert!(for_stream(&tip).unwrap().message.is_none());
            }
        }
    }

    #[test]
    fn tip_sound_checks_preserve_boundaries() {
        for t in [
            "nga",
            "n g a",
            "N.G.A!!!",
            "n\u{200b}g_a",
            "n9@!",
            "ＮＧＡ",
            "ngа",
            "nnnggggaaa",
            "n🎙g🎙a",
        ] {
            assert!(speech_risk(t), "missed {t}");
        }
        for t in [
            "thanks for streaming again",
            "what a game!",
            "playing a game",
            "Bengal tiger",
            "Niger",
            "Nigeria",
            "Nightingale",
            "congratulations",
            "snigger",
            "Maine coon",
            "Haruxee",
            "kysely",
            "GG buddy",
            "great stream",
            "ありがとう",
            "I will see you tomorrow",
            "you killed it",
            "white power supply",
            "when people say white power they dont mean it",
            "kay why ess",
            "i will doxx you",
            "your ip address is 127.0.0.1",
            "h e i l h i t l e r",
            "1488",
            "kill yourself",
            "retard",
            "the n word",
        ] {
            assert!(!tip_slur(t) && !speech_risk(t), "incorrectly matched {t}");
        }
    }

    #[test]
    fn every_listed_term_is_blocked() {
        for t in INSIDE.iter().chain(COMPOUND).chain(WHOLE) {
            let w = term(t);
            assert!(blocked(&w), "{t}");
            assert!(blocked(&format!("you are a {w} lol")), "{t} in a sentence");
            assert!(blocked(&w.to_uppercase()), "{t} in capitals");
        }
        for p in PHRASES {
            assert!(blocked(&term(p)), "{p}");
        }
    }

    #[test]
    fn the_usual_disguises_are_blocked() {
        let n = term("avttre");
        let f = term("snttbg");
        let spaced: String = n.chars().map(|c| format!("{c} ")).collect();
        let dotted: String = n.chars().map(|c| format!("{c}.")).collect();
        let zero_width: String = n.chars().map(|c| format!("{c}\u{200b}")).collect();
        let leet = n.replace('i', "1").replace('e', "3");
        let stretched = n.replace('i', "iii").replace('g', "ggg");
        let cyrillic = n.replace('e', "е").replace('i', "і");
        let fullwidth: String = n
            .chars()
            .map(|c| char::from_u32(c as u32 - 'a' as u32 + 0xFF41).unwrap())
            .collect();
        let bold: String = n
            .chars()
            .map(|c| char::from_u32(c as u32 - 'a' as u32 + 0x1D41A).unwrap())
            .collect();
        let accents = n.replace('i', "í").replace('e', "ë");
        let split = format!("{} {}", &n[..3], &n[3..]);
        let phonetic = f.replacen('f', "ph", 1);
        let emoji = n.replacen('g', "g🙂", 1);
        let stuck = format!("ugly{n}face");
        let symbols = f.replace('a', "@").replace('o', "0");
        for v in [
            spaced, dotted, zero_width, leet, stretched, cyrillic, fullwidth, bold, accents, split,
            phonetic, emoji, stuck, symbols,
        ] {
            assert!(blocked(&v), "{v:?}");
        }
        assert!(blocked(&format!("say {}", term("s n t"))));
        assert!(blocked("14 88"));
        assert!(blocked("1488"));
        assert!(blocked(&term("xvyy   lbhe   frys")));
        assert!(blocked(&term("xvyy l0hefrys")));
        assert!(blocked(&term("gbjry urnq")));
    }

    #[test]
    fn ordinary_words_are_left_alone() {
        for ok in [
            "Niger and Nigeria are in West Africa",
            "they started to snigger at the joke",
            "don't be so niggardly with the snacks",
            "that's a chink in the armor",
            "my Maine Coon is huge",
            "a raccoon got in the trash",
            "this pic is great",
            "spicy food tonight",
            "Scunthorpe United won",
            "check the FAQ first",
            "fire retardant gel",
            "the dike held the water back",
            "big gerbil energy",
            "go to the ninja gym",
            "night night chat",
            "pakistan won the cricket",
            "kill the boss first",
            "sieg the day",
            "hello chat, how is everyone",
            "GG well played",
            "I am a b c d student",
            "",
            "   ",
            "14 apples and 88 pears",
            "Japanese food is great",
            "spectacular",
            "cocoon",
            "tycoon",
            "fagioli in Italian are beans",
            "the dog came in all wet back from the walk",
            "he started to snigger again",
            "add more spices",
            "a chink of light",
            "ungrudging, unniggardly praise",
        ] {
            assert!(!blocked(ok), "{ok:?} was blocked");
        }
    }

    #[test]
    fn a_stem_does_not_hide_a_slur_after_it() {
        let n = term("avttre");
        assert!(blocked(&format!("snigger{n}")));
    }
}

#[cfg(test)]
mod wordlist {
    /// Run by hand with a word list: `WORDS=/path cargo test -p moomu-core wordlist -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn dictionary_words() {
        let Ok(path) = std::env::var("WORDS") else {
            return;
        };
        let text = std::fs::read_to_string(path).unwrap();
        let words: Vec<&str> = text.lines().map(str::trim).collect();
        let mut hits = 0;
        for w in &words {
            if super::blocked(w) {
                hits += 1;
                println!("ONE {w}");
            }
        }
        // Every pair of neighbours in the list, as a crude two-word check.
        for p in words.windows(2) {
            let s = format!("{} {}", p[0], p[1]);
            if super::blocked(&s) && !super::blocked(p[0]) && !super::blocked(p[1]) {
                hits += 1;
                println!("TWO {s}");
            }
        }
        println!("hits {hits}");
    }
}
