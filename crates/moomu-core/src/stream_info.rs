//! A stream's title and category changing, on any platform, in one shape.
//!
//! Twitch sends `channel.update` and Kick `livestream.metadata.updated` with
//! the stream's whole info, not what changed. Moomu keeps what each platform
//! last said, so the feed can say "Title changed" or "Category changed"
//! instead of "Stream info changed". YouTube sends nothing, so Moomu notes a
//! YouTube change itself when it or Moomu Control makes one
//! (`youtube.channel.update`).
//!
//! The same change made on several platforms at once (Moomu Control's stream
//! info, or `!settitle` in chat) comes in once per platform. The first one is
//! kept and the others join it, so the feed shows one entry that names every
//! platform. What Moomu worked out goes on the event's payload under
//! [`KEY`], which every feed reads.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Event, Platform};

/// Where the change goes on an event's `raw`.
pub const KEY: &str = "moomuInfo";

/// The raw type Moomu gives a YouTube title or category change.
pub const YOUTUBE_TYPE: &str = "youtube.channel.update";

/// How long after a change the same change from another platform still joins
/// it, in milliseconds. Twitch and Kick usually send theirs within seconds.
pub const JOIN_MS: i64 = 3 * 60 * 1000;

/// What can change.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    Title,
    Category,
    Language,
    /// Twitch's content classification labels, Kick's mature flag.
    Labels,
}

/// One platform's stream info as an event carries it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub labels: Vec<String>,
}

/// What Moomu adds to a stream info event (`raw.moomuInfo`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// What changed, in a fixed order. Empty when Moomu had nothing to
    /// compare with: the feed then says "Stream info changed".
    pub changed: Vec<Field>,
    pub title: String,
    pub category: String,
    /// Every platform the change reached, the first one first.
    pub platforms: Vec<Platform>,
    /// The category each platform has, where it differs from `category`
    /// (YouTube's are broad kinds such as Gaming).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub categories: Vec<PlatformCategory>,
}

/// One platform's own category in a change that reached several.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCategory {
    pub platform: Platform,
    pub name: String,
}

fn s(v: &Value) -> String {
    v.as_str().unwrap_or_default().trim().to_string()
}

/// Whether `e` is a title or category update on some platform.
pub fn is_update(raw_type: &str) -> bool {
    matches!(
        raw_type,
        "channel.update" | "kick.livestream.metadata.updated" | YOUTUBE_TYPE
    )
}

/// The stream info an update event carries.
pub fn info_of(e: &Event) -> Option<Info> {
    let r = &e.raw;
    match e.raw_type.as_str() {
        "channel.update" => {
            let mut labels: Vec<String> = r["content_classification_labels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|l| l.as_str().or(l["id"].as_str()))
                .map(str::to_string)
                .collect();
            labels.sort();
            Some(Info {
                title: s(&r["title"]),
                category: s(&r["category_name"]),
                language: s(&r["language"]),
                labels,
            })
        }
        "kick.livestream.metadata.updated" => {
            let m = &r["metadata"];
            Some(Info {
                title: s(&m["title"]),
                category: s(&m["category"]["name"]),
                language: s(&m["language"]),
                labels: if m["has_mature_content"].as_bool() == Some(true) {
                    vec!["mature".into()]
                } else {
                    Vec::new()
                },
            })
        }
        YOUTUBE_TYPE => Some(Info {
            title: s(&r["title"]),
            category: s(&r["category_name"]),
            ..Info::default()
        }),
        _ => None,
    }
}

/// What differs between `before` and `after`. YouTube's notes only carry what
/// was changed, so an empty title or category there means "not changed".
pub fn diff(before: &Info, after: &Info) -> Vec<Field> {
    let mut out = Vec::new();
    if !after.title.is_empty() && before.title != after.title {
        out.push(Field::Title);
    }
    if !after.category.is_empty() && !same_name(&before.category, &after.category) {
        out.push(Field::Category);
    }
    if !after.language.is_empty()
        && !before.language.is_empty()
        && before.language != after.language
    {
        out.push(Field::Language);
    }
    if before.labels != after.labels && !(before.labels.is_empty() && after.labels.is_empty()) {
        out.push(Field::Labels);
    }
    out
}

/// What is left of a name to compare: lower case letters and digits, "&" as "and".
fn norm(name: &str) -> String {
    name.to_lowercase()
        .replace('&', "and")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Two category names that mean the same, as Twitch and Kick spell them.
pub fn same_name(a: &str, b: &str) -> bool {
    norm(a) == norm(b)
}

/// Whether a change on `platform` that found `changed` and `info` is the same
/// change as `earlier`, made on another platform at about the same time.
/// The title must match; the category too, except on YouTube, whose
/// categories are broad kinds.
pub fn joins(earlier: &Change, platform: Platform, changed: &[Field], info: &Info) -> bool {
    if earlier.platforms.contains(&platform) {
        return false;
    }
    let youtube_involved =
        platform == Platform::Youtube || earlier.platforms.iter().all(|p| *p == Platform::Youtube);
    // Moomu had nothing to compare one side with (the first update after
    // linking): the same title and category means the same change.
    if earlier.changed.is_empty() || changed.is_empty() {
        return !info.title.is_empty()
            && earlier.title == info.title
            && (youtube_involved || same_name(&earlier.category, &info.category));
    }
    let core = |c: &[Field]| -> Vec<Field> {
        c.iter()
            .copied()
            .filter(|f| matches!(f, Field::Title | Field::Category))
            .collect()
    };
    let theirs = core(&earlier.changed);
    // YouTube notes only what Moomu changed there, so its fields may be a
    // part of the others' (a title-only YouTube note next to Twitch's title).
    let mine = core(changed);
    if mine.is_empty() || theirs.is_empty() {
        return false;
    }
    let fits = if platform == Platform::Youtube {
        mine.iter().all(|f| theirs.contains(f))
    } else if earlier.platforms.iter().all(|p| *p == Platform::Youtube) {
        theirs.iter().all(|f| mine.contains(f))
    } else {
        mine == theirs
    };
    if !fits {
        return false;
    }
    if mine.contains(&Field::Title) && earlier.title != info.title {
        return false;
    }
    if mine.contains(&Field::Category)
        && !youtube_involved
        && !same_name(&earlier.category, &info.category)
    {
        return false;
    }
    true
}

/// Whether an update on `platform` only repeats a change already on the feed:
/// Moomu noted it from Moomu Control or a chat command, and now the
/// platform's own webhook says the same.
pub fn repeats(earlier: &Change, platform: Platform, info: &Info) -> bool {
    if !earlier.platforms.contains(&platform) {
        return false;
    }
    // Nothing to compare with when it was noted: hold it to both fields.
    let all = earlier.changed.is_empty();
    let title_same =
        !(all || earlier.changed.contains(&Field::Title)) || earlier.title == info.title;
    let category_same = !(all || earlier.changed.contains(&Field::Category))
        || earlier
            .categories
            .iter()
            .any(|c| c.platform == platform && same_name(&c.name, &info.category))
        || same_name(&earlier.category, &info.category);
    title_same && category_same
}

/// The order platforms are listed in.
fn rank(p: Platform) -> u8 {
    match p {
        Platform::Twitch => 0,
        Platform::Kick => 1,
        Platform::Youtube => 2,
        _ => 3,
    }
}

/// Add `platform` to an earlier change it joins.
pub fn join(earlier: &mut Change, platform: Platform, changed: &[Field], info: &Info) {
    // A YouTube note came first with less: take the fuller platform's words.
    let youtube_only = earlier.platforms.iter().all(|p| *p == Platform::Youtube);
    earlier.platforms.push(platform);
    earlier.platforms.sort_by_key(|p| rank(*p));
    // The first had nothing to compare with: take what this one knows.
    if earlier.changed.is_empty() {
        earlier.changed = changed.to_vec();
    }
    if youtube_only {
        for f in changed {
            if !earlier.changed.contains(f) {
                earlier.changed.push(*f);
            }
        }
        earlier.changed.sort();
        if !info.title.is_empty() {
            earlier.title = info.title.clone();
        }
        if earlier.category.is_empty() {
            earlier.category = info.category.clone();
        } else if !info.category.is_empty() && changed.contains(&Field::Category) {
            if !same_name(&earlier.category, &info.category) {
                earlier.categories.push(PlatformCategory {
                    platform: Platform::Youtube,
                    name: earlier.category.clone(),
                });
            }
            earlier.category = info.category.clone();
        }
        return;
    }
    if changed.contains(&Field::Category)
        && !info.category.is_empty()
        && !same_name(&earlier.category, &info.category)
    {
        earlier.categories.push(PlatformCategory {
            platform,
            name: info.category.clone(),
        });
    }
}

/// The feed's words for what changed: "Title changed", "Title and category
/// changed" and so on.
pub fn headline(changed: &[Field]) -> String {
    let words: Vec<&str> = changed
        .iter()
        .map(|f| match f {
            Field::Title => "title",
            Field::Category => "category",
            Field::Language => "language",
            Field::Labels => "content labels",
        })
        .collect();
    let list = match words.len() {
        0 => return "Stream info changed".into(),
        1 => words[0].to_string(),
        n => format!("{} and {}", words[..n - 1].join(", "), words[n - 1]),
    };
    let mut c = list.chars();
    match c.next() {
        Some(f) => format!("{}{} changed", f.to_uppercase(), c.as_str()),
        None => "Stream info changed".into(),
    }
}

/// "Twitch", "Twitch and Kick", "Twitch, Kick and YouTube".
pub fn platform_list(ps: &[Platform]) -> String {
    let n: Vec<&str> = ps.iter().map(|p| p.label()).collect();
    match n.len() {
        0 => String::new(),
        1 => n[0].to_string(),
        k => format!("{} and {}", n[..k - 1].join(", "), n[k - 1]),
    }
}

/// The change Moomu noted on an event, if any.
pub fn change_of(e: &Event) -> Option<Change> {
    serde_json::from_value(e.raw.get(KEY)?.clone()).ok()
}

/// Note `change` on the event.
pub fn set_change(e: &mut Event, change: &Change) {
    if !e.raw.is_object() {
        e.raw = Value::Object(Default::default());
    }
    if let Ok(v) = serde_json::to_value(change) {
        e.raw[KEY] = v;
    }
}

/// The note for a YouTube title or category change Moomu made or heard about.
pub fn youtube_raw(title: Option<&str>, category: Option<&str>) -> Value {
    let mut v = serde_json::json!({});
    if let Some(t) = title.map(str::trim).filter(|t| !t.is_empty()) {
        v["title"] = t.into();
    }
    if let Some(c) = category.map(str::trim).filter(|c| !c.is_empty()) {
        v["category_name"] = c.into();
    }
    v
}

/// YouTube's own category for a Twitch or Kick one: games are Gaming, and
/// the rest the kind of video closest to it. The id and its name.
pub fn youtube_category(name: &str) -> (&'static str, &'static str) {
    let n = norm(name);
    match n.as_str() {
        "justchatting" | "irl" | "chatting" | "poolshottubsandbeaches" => ("22", "People & Blogs"),
        "talkshowsandpodcasts"
        | "asmr"
        | "specialevents"
        | "alwayson"
        | "virtualcasino"
        | "slotsandcasino"
        | "slots" => ("24", "Entertainment"),
        "sports" | "fitnessandhealth" => ("17", "Sports"),
        "scienceandtechnology" | "softwareandgamedevelopment" => ("28", "Science & Technology"),
        "art" | "makersandcrafting" | "foodanddrink" | "beautyandbodyart" => {
            ("26", "Howto & Style")
        }
        "travelandoutdoors" => ("19", "Travel & Events"),
        "politics" => ("25", "News & Politics"),
        "animalsaquariumsandzoos" => ("15", "Pets & Animals"),
        "education" => ("27", "Education"),
        _ if n.contains("music") || n == "djs" => ("10", "Music"),
        _ => ("20", "Gaming"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EventKind;
    use serde_json::json;

    fn ev(raw_type: &str, platform: Platform, raw: Value) -> Event {
        Event {
            id: "x".into(),
            channel: "twitch:1".into(),
            platform,
            kind: EventKind::Other,
            raw_type: raw_type.into(),
            created_at: "2026-12-11T00:00:00Z".into(),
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
        }
    }

    fn twitch(title: &str, cat: &str) -> Info {
        info_of(&ev(
            "channel.update",
            Platform::Twitch,
            json!({"title": title, "category_name": cat, "language": "en", "content_classification_labels": []}),
        ))
        .unwrap()
    }

    fn kick(title: &str, cat: &str) -> Info {
        info_of(&ev(
            "kick.livestream.metadata.updated",
            Platform::Kick,
            json!({"metadata": {"title": title, "language": "en", "has_mature_content": false,
                    "category": {"id": 1, "name": cat}}}),
        ))
        .unwrap()
    }

    #[test]
    fn says_what_changed() {
        let a = twitch("Ranked", "Chess");
        assert_eq!(diff(&a, &twitch("Casual", "Chess")), vec![Field::Title]);
        assert_eq!(
            diff(&a, &twitch("Ranked", "Minecraft")),
            vec![Field::Category]
        );
        assert_eq!(
            diff(&a, &twitch("Casual", "Minecraft")),
            vec![Field::Title, Field::Category]
        );
        assert!(diff(&a, &twitch("Ranked", "chess")).is_empty());
        assert_eq!(headline(&[Field::Title]), "Title changed");
        assert_eq!(headline(&[Field::Category]), "Category changed");
        assert_eq!(
            headline(&[Field::Title, Field::Category]),
            "Title and category changed"
        );
        assert_eq!(headline(&[]), "Stream info changed");
        assert_eq!(
            headline(&[Field::Title, Field::Category, Field::Language]),
            "Title, category and language changed"
        );
    }

    #[test]
    fn the_same_change_on_kick_joins_twitch() {
        let first = Change {
            changed: vec![Field::Title],
            title: "New run".into(),
            category: "Celeste".into(),
            platforms: vec![Platform::Twitch],
            categories: vec![],
        };
        let k = kick("New run", "Celeste");
        assert!(joins(&first, Platform::Kick, &[Field::Title], &k));
        // Another title is another change.
        assert!(!joins(
            &first,
            Platform::Kick,
            &[Field::Title],
            &kick("Other", "Celeste")
        ));
        // Twitch again is not a second platform.
        assert!(!joins(&first, Platform::Twitch, &[Field::Title], &k));
        let mut merged = first.clone();
        join(&mut merged, Platform::Kick, &[Field::Title], &k);
        assert_eq!(merged.platforms, vec![Platform::Twitch, Platform::Kick]);
        assert_eq!(platform_list(&merged.platforms), "Twitch and Kick");
    }

    #[test]
    fn youtube_joins_with_its_own_kind_of_category() {
        let first = Change {
            changed: vec![Field::Title, Field::Category],
            title: "Speedruns".into(),
            category: "Celeste".into(),
            platforms: vec![Platform::Twitch, Platform::Kick],
            categories: vec![],
        };
        let y = info_of(&ev(
            YOUTUBE_TYPE,
            Platform::Youtube,
            youtube_raw(Some("Speedruns"), Some("Gaming")),
        ))
        .unwrap();
        let changed = diff(&Info::default(), &y);
        assert!(joins(&first, Platform::Youtube, &changed, &y));
        let mut merged = first.clone();
        join(&mut merged, Platform::Youtube, &changed, &y);
        assert_eq!(
            merged.categories,
            vec![PlatformCategory {
                platform: Platform::Youtube,
                name: "Gaming".into()
            }]
        );
        assert_eq!(platform_list(&merged.platforms), "Twitch, Kick and YouTube");
    }

    #[test]
    fn a_youtube_note_first_takes_the_fuller_words_later() {
        let mut first = Change {
            changed: vec![Field::Title],
            title: "Speedruns".into(),
            category: String::new(),
            platforms: vec![Platform::Youtube],
            categories: vec![],
        };
        let t = twitch("Speedruns", "Celeste");
        assert!(joins(&first, Platform::Twitch, &[Field::Title], &t));
        join(&mut first, Platform::Twitch, &[Field::Title], &t);
        assert_eq!(first.platforms, vec![Platform::Twitch, Platform::Youtube]);
        assert_eq!(first.category, "Celeste");
    }

    #[test]
    fn a_webhook_after_moomus_own_note_repeats_it() {
        let noted = Change {
            changed: vec![Field::Title],
            title: "Speedruns".into(),
            category: "Celeste".into(),
            platforms: vec![Platform::Twitch, Platform::Kick],
            categories: vec![],
        };
        assert!(repeats(
            &noted,
            Platform::Kick,
            &kick("Speedruns", "Celeste")
        ));
        assert!(!repeats(
            &noted,
            Platform::Kick,
            &kick("Something else", "Celeste")
        ));
        assert!(!repeats(&noted, Platform::Youtube, &Info::default()));
    }

    #[test]
    fn youtube_categories() {
        assert_eq!(youtube_category("Minecraft"), ("20", "Gaming"));
        assert_eq!(youtube_category("Just Chatting").1, "People & Blogs");
        assert_eq!(youtube_category("Music").0, "10");
    }

    #[test]
    fn change_round_trips_on_the_event() {
        let mut e = ev("channel.update", Platform::Twitch, json!({"title": "a"}));
        let c = Change {
            changed: vec![Field::Category],
            title: "a".into(),
            category: "Chess".into(),
            platforms: vec![Platform::Twitch],
            categories: vec![],
        };
        set_change(&mut e, &c);
        assert_eq!(e.raw[KEY]["changed"], json!(["category"]));
        assert_eq!(e.raw[KEY]["platforms"], json!(["twitch"]));
        assert_eq!(change_of(&e), Some(c));
    }

    #[test]
    fn the_first_update_after_linking_still_joins_on_the_same_words() {
        let info = Info {
            title: "Hi".into(),
            category: "Just Chatting".into(),
            ..Info::default()
        };
        let mut first = Change {
            title: "Hi".into(),
            category: "Just Chatting".into(),
            platforms: vec![Platform::Twitch],
            ..Change::default()
        };
        assert!(joins(&first, Platform::Kick, &[], &info));
        let other = Info {
            title: "Bye".into(),
            ..info.clone()
        };
        assert!(!joins(&first, Platform::Kick, &[], &other));
        join(&mut first, Platform::Kick, &[Field::Title], &info);
        assert_eq!(first.platforms, vec![Platform::Twitch, Platform::Kick]);
        assert_eq!(first.changed, vec![Field::Title]);
    }

    #[test]
    fn a_new_category_after_an_unknown_first_change_is_not_a_repeat() {
        let first = Change {
            title: "Hi".into(),
            category: "Just Chatting".into(),
            platforms: vec![Platform::Twitch, Platform::Kick],
            ..Change::default()
        };
        let same = Info {
            title: "Hi".into(),
            category: "Just Chatting".into(),
            ..Info::default()
        };
        assert!(repeats(&first, Platform::Kick, &same));
        let moved = Info {
            category: "Minecraft".into(),
            ..same
        };
        assert!(!repeats(&first, Platform::Kick, &moved));
    }
}
