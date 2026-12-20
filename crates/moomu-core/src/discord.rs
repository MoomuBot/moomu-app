//! Discord posts: a go-live post when the streamer goes live on any platform,
//! the same post turned into an "ended" card when the stream is over, and a
//! recap of the stream after it.
//!
//! Each destination uses the bot or a webhook. Everything here is plain
//! data. The worker sends the requests and stores results per destination.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::event::Platform;

/// The royal blue accent, for the live post and the recap.
pub const LIVE_COLOR: u32 = 0x2f56d6;
/// The grey a post turns when the stream ended.
pub const ENDED_COLOR: u32 = 0x8a8f96;
/// The longest go-live message the streamer can write. Discord's own limit is
/// 2000, which leaves room for the mention and long titles.
pub const MESSAGE_MAX: usize = 500;
/// A stream that comes back within this long after it ended is the same
/// stream: Twitch and Kick both drop and reconnect when a connection blips.
pub const GRACE_MS: i64 = 5 * 60_000;
/// A stream still live after this long missed its end somewhere.
pub const STALE_MS: i64 = 36 * 3_600_000;
/// The platforms that can announce a stream.
pub const PLATFORMS: [Platform; 3] = [Platform::Twitch, Platform::Kick, Platform::Youtube];

pub const DEFAULT_MESSAGE: &str = "{name} is live! {title}";
pub const DEFAULT_ENDED: &str = "{name} was live for {duration}.";
pub const DEFAULT_RECAP: &str = "Thanks for hanging out! Here's how {name}'s stream went.";
pub const DEFAULT_VIDEO_MESSAGE: &str = "{name} posted a new video: {title}";
pub const DEFAULT_VIDEO_FOOTER: &str = "New on YouTube";
/// YouTube's red, for the new video post.
pub const VIDEO_COLOR: u32 = 0xff0033;
/// How often Moomu looks for new videos.
pub const VIDEO_CHECK_MS: i64 = 15 * 60_000;
/// Videos older than this when first seen are not announced.
pub const VIDEO_FRESH_MS: i64 = 24 * 3_600_000;
pub const DEFAULT_LIVE_FOOTER: &str = "Live now";
pub const DEFAULT_WATCH_LABEL: &str = "Watch on";
pub const DEFAULT_ENDED_DESCRIPTION: &str = "Streamed for {duration} on {platforms}";
pub const DEFAULT_ENDED_FOOTER: &str = "Stream ended";
pub const DEFAULT_RECAP_TITLE: &str = "Stream recap";
pub const DEFAULT_THANKS_LABEL: &str = "Thanks to";
/// The longest card label (a footer, a field name, the recap's title).
pub const LABEL_MAX: usize = 100;
/// Stream titles longer than this are cut, at a word, for the card's headline.
pub const HEADLINE_MAX: usize = 100;
/// The longest custom ping.
pub const CUSTOM_PING_MAX: usize = 200;

/// Check Discord's computed member permissions, including channel overrides.
/// Missing or malformed data must never look like a successful check.
pub fn missing_permissions(response: &Value) -> Option<Vec<&'static str>> {
    let bits: u64 = response["permissions"].as_str()?.parse().ok()?;
    if bits & (1 << 3) != 0 {
        return Some(vec![]); // Administrator
    }
    Some(
        [
            (10, "View Channel"),
            (11, "Send Messages"),
            (14, "Embed Links"),
        ]
        .into_iter()
        .filter_map(|(bit, label)| (bits & (1 << bit) == 0).then_some(label))
        .collect(),
    )
}

/// Never send Discord's raw message, nested errors or request URL to a
/// dashboard or logs. HTTP status and numeric API code are safe to report.
pub fn refusal(status: u16, body: &Value, bot: bool) -> String {
    let code = body["code"].as_u64();
    let reason = match (status, code) {
        (401, _) if bot => "Discord rejected Moomu's bot credentials. Contact Moomu support.",
        (404, Some(10008)) => "The original post is gone. Moomu could not update it.",
        (404, Some(10003)) => "Discord could not find this channel. Choose it again.",
        (401 | 404, _) if !bot => "Reconnect this Discord webhook.",
        (403, Some(50001)) => "Moomu lacks access. Check server membership and channel visibility.",
        (403, Some(50013)) if bot => "Discord denied permission. Check View Channel, Send Messages and Embed Links for Moomu.",
        (403, _) => "Discord refused this request. Check access to the selected destination.",
        (400, Some(50035)) => "Discord rejected the post format. Check the message, links and mentions.",
        (429, _) => "Discord rate-limited this request. Wait before trying again.",
        (500..=599, _) => "Discord is temporarily unavailable. Check the channel before trying again.",
        _ => "Discord could not complete this request.",
    };
    let detail = code.map(|c| format!(", code {c}")).unwrap_or_default();
    format!("{reason} (HTTP {status}{detail})")
}

/// Both bot sends and webhooks with wait=true return the created message.
/// A timeout can leave a delivered message behind. Never replay it blindly.
pub fn post_result(response: Option<(u16, Value)>, bot: bool) -> Result<String, String> {
    match response {
        Some((200..=299, body)) => body["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit()))
            .map(str::to_owned)
            .ok_or_else(|| {
                "Discord returned no post ID. Check the channel before trying again.".into()
            }),
        Some((status, body)) => Err(refusal(status, &body, bot)),
        None => Err("No response from Discord. Check the channel before trying again.".into()),
    }
}

/// Apply the limit after expanding placeholders and adding any ping.
fn content(text: &str) -> &str {
    let text = text.trim();
    let mut len = 0;
    for (index, ch) in text.char_indices() {
        len += ch.len_utf16();
        if len > 2_000 {
            return text[..index].trim_end();
        }
    }
    text
}

/// Who the go-live post pings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mention {
    #[default]
    None,
    /// `@here`: people online in the channel.
    Here,
    /// `@everyone`.
    Everyone,
    /// One role, `mention_role`.
    Role,
    /// What the streamer typed in `mention_custom`: any mix of `@here`,
    /// `@everyone`, `<@user id>` and `<@&role id>`.
    Custom,
}

/// The card's headline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Headline {
    /// The stream's title, cut to fit.
    #[default]
    Title,
    /// `headline_text`, with the message placeholders.
    Custom,
    /// No headline.
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DiscordSettings {
    /// Post when the stream goes live.
    pub live: bool,
    /// The go-live text, with `{name}`, `{title}`, `{category}`,
    /// `{platforms}` and `{link}`.
    pub message: String,
    pub mention: Mention,
    /// The role's id when `mention` is a role.
    pub mention_role: String,
    /// The ping when `mention` is custom.
    pub mention_custom: String,
    /// Change the go-live post when the stream ends (grey, with how long it
    /// ran). Off leaves the post as it was.
    pub ended: bool,
    pub headline: Headline,
    pub headline_text: String,
    /// The card's own words. Each falls back to Moomu's when left empty.
    pub live_footer: String,
    pub watch_label: String,
    /// With the message placeholders and `{duration}`.
    pub ended_description: String,
    pub ended_footer: String,
    pub recap_title: String,
    pub thanks_label: String,
    /// Post each new YouTube video.
    pub videos: bool,
    /// Post videos in their own channel (the second webhook) rather than
    /// with the go-live posts.
    pub video_own_channel: bool,
    /// With `{name}`, `{title}` and `{link}`.
    pub video_message: String,
    pub video_mention: Mention,
    pub video_mention_role: String,
    pub video_mention_custom: String,
    pub video_footer: String,
    /// The text the go-live post changes to once the stream ended, with the
    /// same placeholders and `{duration}`. Empty leaves just the card.
    pub ended_message: String,
    /// The text above the recap card, placeholders as `ended_message`.
    pub recap_message: String,
    /// Platforms whose going live is announced.
    pub platforms: Vec<Platform>,
    /// Post a recap when the stream ends.
    pub recap: bool,
    /// Streams shorter than this get no recap (a test or a false start).
    pub recap_min_minutes: u32,
}

impl Default for DiscordSettings {
    fn default() -> Self {
        Self {
            live: true,
            message: DEFAULT_MESSAGE.into(),
            mention: Mention::None,
            mention_role: String::new(),
            mention_custom: String::new(),
            ended: true,
            headline: Headline::Title,
            headline_text: String::new(),
            live_footer: DEFAULT_LIVE_FOOTER.into(),
            watch_label: DEFAULT_WATCH_LABEL.into(),
            ended_description: DEFAULT_ENDED_DESCRIPTION.into(),
            ended_footer: DEFAULT_ENDED_FOOTER.into(),
            recap_title: DEFAULT_RECAP_TITLE.into(),
            thanks_label: DEFAULT_THANKS_LABEL.into(),
            videos: false,
            video_own_channel: false,
            video_message: DEFAULT_VIDEO_MESSAGE.into(),
            video_mention: Mention::None,
            video_mention_role: String::new(),
            video_mention_custom: String::new(),
            video_footer: DEFAULT_VIDEO_FOOTER.into(),
            ended_message: DEFAULT_ENDED.into(),
            recap_message: DEFAULT_RECAP.into(),
            platforms: PLATFORMS.to_vec(),
            recap: true,
            recap_min_minutes: 10,
        }
    }
}

impl DiscordSettings {
    /// Keep what was sent within bounds.
    pub fn clean(mut self) -> Self {
        let cut = |m: &str| m.trim().chars().take(MESSAGE_MAX).collect::<String>();
        self.message = cut(&self.message);
        self.ended_message = cut(&self.ended_message);
        self.recap_message = cut(&self.recap_message);
        let label = |m: &str, or: &str| {
            let m: String = m.trim().chars().take(LABEL_MAX).collect();
            if m.is_empty() {
                or.to_string()
            } else {
                m
            }
        };
        self.live_footer = label(&self.live_footer, DEFAULT_LIVE_FOOTER);
        self.watch_label = label(&self.watch_label, DEFAULT_WATCH_LABEL);
        self.ended_description = label(&self.ended_description, DEFAULT_ENDED_DESCRIPTION);
        self.ended_footer = label(&self.ended_footer, DEFAULT_ENDED_FOOTER);
        self.recap_title = label(&self.recap_title, DEFAULT_RECAP_TITLE);
        self.thanks_label = label(&self.thanks_label, DEFAULT_THANKS_LABEL);
        self.headline_text = self.headline_text.trim().chars().take(LABEL_MAX).collect();
        if self.headline == Headline::Custom && self.headline_text.is_empty() {
            self.headline = Headline::Title;
        }
        clean_ping(
            &mut self.mention,
            &mut self.mention_role,
            &mut self.mention_custom,
        );
        self.video_message = cut(&self.video_message);
        if self.video_message.is_empty() {
            self.video_message = DEFAULT_VIDEO_MESSAGE.into();
        }
        self.video_footer = label(&self.video_footer, DEFAULT_VIDEO_FOOTER);
        clean_ping(
            &mut self.video_mention,
            &mut self.video_mention_role,
            &mut self.video_mention_custom,
        );
        self.platforms = PLATFORMS
            .into_iter()
            .filter(|p| self.platforms.contains(p))
            .collect();
        self.recap_min_minutes = self.recap_min_minutes.min(240);
        self
    }
}

/// Keep a ping's role id and custom text within bounds; a role ping without a
/// role, or a custom ping with no text, pings nobody.
fn clean_ping(mention: &mut Mention, role: &mut String, custom: &mut String) {
    *custom = custom
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(CUSTOM_PING_MAX)
        .collect();
    *role = role.trim().to_string();
    let role_ok = !role.is_empty() && role.len() <= 24 && role.bytes().all(|b| b.is_ascii_digit());
    if !role_ok {
        role.clear();
    }
    if (*mention == Mention::Role && role.is_empty())
        || (*mention == Mention::Custom && custom.is_empty())
    {
        *mention = Mention::None;
    }
}

/// What a post opens with, and who Discord lets it ping.
pub fn ping(mention: Mention, role: &str, custom: &str) -> (String, Value) {
    match mention {
        Mention::None => (String::new(), json!({ "parse": [] })),
        Mention::Here => ("@here".into(), json!({ "parse": ["everyone"] })),
        Mention::Everyone => ("@everyone".into(), json!({ "parse": ["everyone"] })),
        Mention::Role if !role.is_empty() => (
            format!("<@&{role}>"),
            json!({ "parse": [], "roles": [role] }),
        ),
        Mention::Role => (String::new(), json!({ "parse": [] })),
        Mention::Custom => (custom.to_string(), custom_allowed(custom)),
    }
}

/// A webhook Moomu can post through.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Webhook {
    pub id: String,
    pub token: String,
    #[serde(default)]
    pub guild_id: String,
    #[serde(default)]
    pub channel_id: String,
    /// The name Discord shows on the posts.
    #[serde(default)]
    pub name: String,
}

impl Webhook {
    /// Where posts go, `{api}/webhooks/{id}/{token}`.
    pub fn url(&self, api: &str) -> String {
        format!("{api}/webhooks/{}/{}", self.id, self.token)
    }
}

/// Read a webhook link the streamer pasted. Only Discord's own addresses are
/// accepted, so Moomu never posts anywhere else.
pub fn parse_webhook_url(input: &str) -> Option<(String, String)> {
    let s = input.trim();
    let rest = s.strip_prefix("https://")?;
    let (host, path) = rest.split_once('/')?;
    if !matches!(
        host,
        "discord.com"
            | "discordapp.com"
            | "ptb.discord.com"
            | "canary.discord.com"
            | "ptb.discordapp.com"
            | "canary.discordapp.com"
    ) {
        return None;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let parts: Vec<&str> = path.trim_end_matches('/').split('/').collect();
    let (id, token) = match parts.as_slice() {
        ["api", "webhooks", id, token] => (*id, *token),
        ["api", v, "webhooks", id, token] if v.starts_with('v') => (*id, *token),
        _ => return None,
    };
    let id_ok = !id.is_empty() && id.len() <= 24 && id.bytes().all(|b| b.is_ascii_digit());
    let token_ok = (20..=100).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    (id_ok && token_ok).then(|| (id.to_string(), token.to_string()))
}

/// One platform the stream is (or was) on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spot {
    pub platform: Platform,
    /// Where to watch.
    pub url: String,
}

/// What the go-live post says.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Live {
    pub name: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub category: String,
    /// In the order the stream went live on them.
    pub spots: Vec<Spot>,
    /// Unix ms.
    pub started_at: i64,
}

fn iso(ms: i64) -> Option<String> {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// "Twitch", "Twitch and Kick", "Twitch, Kick, and YouTube".
pub fn platform_list(spots: &[Spot]) -> String {
    let names: Vec<&str> = spots.iter().map(|s| s.platform.label()).collect();
    match names.as_slice() {
        [] => String::new(),
        [one] => (*one).into(),
        [first, second] => format!("{first} and {second}"),
        [rest @ .., last] => format!("{}, and {last}", rest.join(", ")),
    }
}

/// Who a custom ping reaches: `allowed_mentions` for the users, roles,
/// `@here` and `@everyone` it names. Anything else in it is plain text.
pub fn custom_allowed(ping: &str) -> Value {
    let mut users: Vec<String> = Vec::new();
    let mut roles: Vec<String> = Vec::new();
    let mut rest = ping;
    while let Some(i) = rest.find("<@") {
        rest = &rest[i + 2..];
        let (is_role, body) = match rest.as_bytes().first() {
            Some(b'&') => (true, &rest[1..]),
            Some(b'!') => (false, &rest[1..]),
            _ => (false, rest),
        };
        let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() && digits.len() <= 24 && body[digits.len()..].starts_with('>') {
            let list = if is_role { &mut roles } else { &mut users };
            if !list.contains(&digits) && list.len() < 100 {
                list.push(digits);
            }
        }
    }
    let mut parse: Vec<&str> = Vec::new();
    if ping.contains("@everyone") || ping.contains("@here") {
        parse.push("everyone");
    }
    json!({ "parse": parse, "users": users, "roles": roles })
}

/// "2h 14m", "45m", "under a minute".
pub fn duration(ms: i64) -> String {
    let m = ms.max(0) / 60_000;
    match (m / 60, m % 60) {
        (0, 0) => "under a minute".into(),
        (0, m) => format!("{m}m"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h {m}m"),
    }
}

/// Fill the go-live message. Links are wrapped in `<>` so Discord does not
/// add its own preview under Moomu's card.
pub fn fill(template: &str, live: &Live) -> String {
    fill_ended(template, live, "")
}

/// [`fill`] with `{duration}`, for the ended post and the recap.
pub fn fill_ended(template: &str, live: &Live, duration: &str) -> String {
    let link = live
        .spots
        .first()
        .filter(|s| !s.url.is_empty())
        .map(|s| format!("<{}>", s.url))
        .unwrap_or_default();
    let out = template
        .replace("{name}", &live.name)
        .replace("{title}", &live.title)
        .replace("{category}", &live.category)
        .replace("{platforms}", &platform_list(&live.spots))
        .replace("{link}", &link)
        .replace("{duration}", duration);
    // A placeholder left empty can leave stray spaces.
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn author(live: &Live) -> Value {
    let mut a = json!({ "name": live.name });
    if live.avatar.starts_with("https://") {
        a["icon_url"] = json!(live.avatar);
    }
    a
}

fn watch_links(spots: &[Spot]) -> String {
    spots
        .iter()
        .filter(|s| !s.url.is_empty())
        .map(|s| format!("[{}]({})", s.platform.label(), s.url))
        .collect::<Vec<_>>()
        .join("  ·  ")
}

/// Cut `text` to `max` characters at a word, with an ellipsis when cut.
pub fn shorten(text: &str, max: usize) -> String {
    let t = text.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    let cut: String = t.chars().take(max.saturating_sub(1)).collect();
    let at_word = match cut.rfind(char::is_whitespace) {
        Some(i) if i > max / 2 => &cut[..i],
        _ => cut.as_str(),
    };
    format!(
        "{}…",
        at_word.trim_end_matches(|c: char| c.is_whitespace() || ",.;:-–|".contains(c))
    )
}

/// The card's headline, or None for no headline.
pub fn headline(s: &DiscordSettings, live: &Live) -> Option<String> {
    match s.headline {
        Headline::None => None,
        Headline::Custom => {
            Some(shorten(&fill(&s.headline_text, live), 256)).filter(|h| !h.is_empty())
        }
        Headline::Title => {
            let t = live.title.trim();
            Some(if t.is_empty() {
                format!("{} is live", live.name)
            } else {
                shorten(t, HEADLINE_MAX)
            })
        }
    }
}

/// The go-live post: Moomu's card, with the streamer's message above it.
pub fn live_post(s: &DiscordSettings, live: &Live) -> Value {
    let text = fill(&s.message, live);
    let (ping, allowed) = ping(s.mention, &s.mention_role, &s.mention_custom);
    let message = format!("{ping} {text}");
    let mut embed = json!({
        "author": author(live),
        "color": LIVE_COLOR,
        "footer": { "text": s.live_footer },
    });
    if let Some(h) = headline(s, live) {
        embed["title"] = json!(h);
        if let Some(first) = live.spots.first().filter(|s| !s.url.is_empty()) {
            embed["url"] = json!(first.url);
        }
    }
    if !live.category.is_empty() {
        embed["description"] = json!(live.category);
    }
    let links = watch_links(&live.spots);
    if !links.is_empty() {
        embed["fields"] = json!([{ "name": s.watch_label, "value": links }]);
    }
    if let Some(t) = iso(live.started_at) {
        embed["timestamp"] = json!(t);
    }
    json!({
        "content": content(&message),
        "embeds": [embed],
        "allowed_mentions": allowed,
    })
}

/// The go-live post as it is edited when another platform joins: the same
/// text without the ping, since an edit pings nobody and the ping would only
/// show as text.
pub fn live_edit(s: &DiscordSettings, live: &Live) -> Value {
    let quiet = DiscordSettings {
        mention: Mention::None,
        ..s.clone()
    };
    live_post(&quiet, live)
}

/// The go-live post once the stream is over: grey, with how long it ran.
/// Editing a post pings nobody.
pub fn ended_post(s: &DiscordSettings, live: &Live, ended_at: i64) -> Value {
    let took = duration(ended_at - live.started_at);
    let mut embed = json!({
        "author": author(live),
        "color": ENDED_COLOR,
        "description": fill_ended(&s.ended_description, live, &took),
        "footer": { "text": s.ended_footer },
    });
    if let Some(h) = headline(s, live) {
        embed["title"] = json!(h);
    }
    if let Some(t) = iso(ended_at) {
        embed["timestamp"] = json!(t);
    }
    json!({
        "content": content(&fill_ended(&s.ended_message, live, &took)),
        "embeds": [embed],
        "allowed_mentions": { "parse": [] },
    })
}

/// The person who did the most of something.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Top {
    pub name: String,
    pub amount: f64,
}

/// The numbers a recap shows.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RecapNumbers {
    pub peak_viewers: Option<u64>,
    pub avg_viewers: Option<u64>,
    pub follows: u64,
    pub subs: u64,
    pub gifted: u64,
    pub bits: u64,
    pub raids: u64,
    pub raiders: u64,
    /// In `tip_currency`.
    pub tips: f64,
    pub tip_currency: String,
    pub redemptions: u64,
    pub chat_lines: u64,
    pub chatters: u64,
    pub top_chatter: Option<Top>,
    pub top_cheerer: Option<Top>,
    pub top_gifter: Option<Top>,
}

fn n(v: u64) -> String {
    let s = v.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// No markdown or mentions out of a chatter's name.
fn plain(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().take(40) {
        if matches!(
            c,
            '*' | '_' | '~' | '`' | '|' | '>' | '\\' | '[' | ']' | '(' | ')'
        ) {
            out.push('\\');
        }
        out.push(c);
    }
    out.replace('@', "@\u{200b}")
}

/// The recap fields, only those with something in them.
pub fn recap_fields(r: &RecapNumbers) -> Vec<(String, String)> {
    let mut f: Vec<(String, String)> = Vec::new();
    let mut put = |name: &str, v: String| f.push((name.into(), v));
    if let Some(p) = r.peak_viewers.filter(|p| *p > 0) {
        put("Peak viewers", n(p));
    }
    if let Some(a) = r.avg_viewers.filter(|a| *a > 0) {
        put("Average viewers", n(a));
    }
    if r.follows > 0 {
        put("New followers", n(r.follows));
    }
    if r.subs > 0 {
        put("New subs", n(r.subs));
    }
    if r.gifted > 0 {
        put("Gifted subs", n(r.gifted));
    }
    if r.bits > 0 {
        put("Bits", n(r.bits));
    }
    if r.tips > 0.0 {
        let cur = r.tip_currency.to_ascii_uppercase();
        put("Tips", format!("{:.2} {cur}", r.tips).trim().to_string());
    }
    if r.raids > 0 {
        let v = if r.raiders > 0 {
            format!("{} ({} raiders)", n(r.raids), n(r.raiders))
        } else {
            n(r.raids)
        };
        put("Raids", v);
    }
    if r.redemptions > 0 {
        put("Redeems", n(r.redemptions));
    }
    if r.chat_lines > 0 {
        put("Chat messages", n(r.chat_lines));
    }
    if r.chatters > 0 {
        put("Chatters", n(r.chatters));
    }
    f
}

fn thanks(r: &RecapNumbers) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(t) = &r.top_chatter {
        out.push(format!(
            "Most chat: **{}** ({} messages)",
            plain(&t.name),
            n(t.amount as u64)
        ));
    }
    if let Some(t) = &r.top_gifter {
        out.push(format!(
            "Most gifts: **{}** ({} subs)",
            plain(&t.name),
            n(t.amount as u64)
        ));
    }
    if let Some(t) = &r.top_cheerer {
        out.push(format!(
            "Most bits: **{}** ({})",
            plain(&t.name),
            n(t.amount as u64)
        ));
    }
    out
}

/// The recap posted after the stream.
pub fn recap_post(s: &DiscordSettings, live: &Live, ended_at: i64, r: &RecapNumbers) -> Value {
    let mut desc = format!(
        "{} on {}",
        duration(ended_at - live.started_at),
        platform_list(&live.spots)
    );
    if !live.category.is_empty() {
        desc.push_str(&format!(" · {}", live.category));
    }
    let mut fields: Vec<Value> = recap_fields(r)
        .into_iter()
        .map(|(name, value)| json!({ "name": name, "value": value, "inline": true }))
        .collect();
    let t = thanks(r);
    if !t.is_empty() {
        fields.push(json!({ "name": s.thanks_label, "value": t.join("\n"), "inline": false }));
    }
    let mut embed = json!({
        "author": author(live),
        "title": s.recap_title,
        "description": desc,
        "color": LIVE_COLOR,
        "fields": fields,
    });
    if let Some(h) = headline(s, live)
        .filter(|_| !live.title.trim().is_empty() || s.headline == Headline::Custom)
    {
        embed["footer"] = json!({ "text": h });
    }
    if let Some(t) = iso(ended_at) {
        embed["timestamp"] = json!(t);
    }
    let took = duration(ended_at - live.started_at);
    json!({
        "content": content(&fill_ended(&s.recap_message, live, &took)),
        "embeds": [embed],
        "allowed_mentions": { "parse": [] },
    })
}

/// A video on the streamer's YouTube channel, from its public feed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Video {
    pub id: String,
    pub title: String,
    /// Unix ms.
    pub published: i64,
}

impl Video {
    pub fn url(&self) -> String {
        format!("https://www.youtube.com/watch?v={}", self.id)
    }
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn tag<'a>(block: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&format!("</{name}>"))? + start;
    Some(&block[start..end])
}

/// Read a channel's YouTube feed (`/feeds/videos.xml?channel_id=`), newest
/// first as YouTube lists it. Entries Moomu cannot read are left out.
pub fn parse_feed(xml: &str) -> Vec<Video> {
    xml.split("<entry>")
        .skip(1)
        .filter_map(|e| {
            let id = tag(e, "yt:videoId")?.trim();
            if id.is_empty()
                || id.len() > 20
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return None;
            }
            let published = tag(e, "published")
                .and_then(|p| chrono::DateTime::parse_from_rfc3339(p.trim()).ok())
                .map(|d| d.timestamp_millis())?;
            Some(Video {
                id: id.into(),
                title: unescape(tag(e, "title").unwrap_or_default().trim()),
                published,
            })
        })
        .collect()
}

/// What Moomu remembers about the streamer's videos between checks.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoWatch {
    /// The YouTube channel watched. Another channel starts over.
    pub channel: String,
    /// The first check only learns what is there; nothing old is posted.
    pub primed: bool,
    /// Videos already seen, newest last, at most 50.
    pub seen: Vec<String>,
    pub next_at: i64,
    pub checked_at: i64,
    pub retry_preview: bool,
    pub latest: Option<Video>,
}

impl VideoWatch {
    /// Only a fresh candidate can trigger a post or be retried. Baseline
    /// videos can supply a preview but must never be sent automatically.
    pub fn confirm(
        &mut self,
        candidates: &[Video],
        verified: &[Video],
        pending: &[String],
    ) -> Vec<Video> {
        let eligible = |id: &str| candidates.iter().any(|c| c.id == id);
        self.seen
            .retain(|id| !eligible(id) || !pending.contains(id));
        candidates
            .iter()
            .filter_map(|c| verified.iter().find(|v| v.id == c.id).cloned())
            .collect()
    }

    /// The new videos in `feed` worth a post, oldest first, and remember all
    /// of them. A video already posted, older than a day, or seen on the
    /// first check is skipped.
    pub fn take_new(&mut self, feed: &[Video], now: i64) -> Vec<Video> {
        // A scheduled release may appear in the feed before it is public.
        let mut ids = std::collections::HashSet::new();
        let mut out: Vec<Video> = feed
            .iter()
            .filter(|v| {
                self.primed
                    && v.published <= now
                    && !self.seen.contains(&v.id)
                    && now.saturating_sub(v.published) < VIDEO_FRESH_MS
                    && ids.insert(&v.id)
            })
            .cloned()
            .collect();
        out.sort_by_key(|v| v.published);
        for v in feed.iter().rev() {
            if v.published <= now && !self.seen.contains(&v.id) {
                self.seen.push(v.id.clone());
            }
        }
        let extra = self.seen.len().saturating_sub(50);
        self.seen.drain(..extra);
        self.primed = true;
        out
    }
}

/// A feed entry is only a candidate. Missing items, incomplete processing,
/// and missing status fields are inconclusive and must be checked again.
#[derive(Debug, PartialEq)]
pub enum Upload {
    Verified(Video),
    Skip,
    Pending,
}

pub fn classify_video(candidate: &Video, items: &[Value], channel: &str) -> Upload {
    let Some(item) = items
        .iter()
        .find(|v| v["id"].as_str() == Some(candidate.id.as_str()))
    else {
        return Upload::Pending;
    };
    let snippet = &item["snippet"];
    if item["liveStreamingDetails"].is_object()
        || matches!(
            snippet["liveBroadcastContent"].as_str(),
            Some("live" | "upcoming")
        )
        || snippet["channelId"]
            .as_str()
            .is_some_and(|id| id != channel)
        || matches!(
            item["status"]["privacyStatus"].as_str(),
            Some("private" | "unlisted")
        )
    {
        return Upload::Skip;
    }
    if snippet["channelId"].as_str() != Some(channel)
        || snippet["liveBroadcastContent"].as_str() != Some("none")
        || item["status"]["privacyStatus"].as_str() != Some("public")
        || item["status"]["uploadStatus"].as_str() != Some("processed")
    {
        return Upload::Pending;
    }
    let mut video = candidate.clone();
    if let Some(title) = snippet["title"].as_str().filter(|t| !t.trim().is_empty()) {
        video.title = title.to_string();
    }
    Upload::Verified(video)
}

/// The post for a new video.
pub fn video_post(s: &DiscordSettings, name: &str, avatar: &str, v: &Video) -> Value {
    let url = v.url();
    let text = s
        .video_message
        .replace("{name}", name)
        .replace("{title}", &v.title)
        .replace("{link}", &format!("<{url}>"));
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let (ping, allowed) = ping(
        s.video_mention,
        &s.video_mention_role,
        &s.video_mention_custom,
    );
    let mut author = json!({ "name": name });
    if avatar.starts_with("https://") {
        author["icon_url"] = json!(avatar);
    }
    let mut embed = json!({
        "author": author,
        "title": shorten(&v.title, 256),
        "url": url,
        "color": VIDEO_COLOR,
        "image": { "url": format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", v.id) },
        "footer": { "text": s.video_footer },
    });
    if let Some(t) = iso(v.published) {
        embed["timestamp"] = json!(t);
    }
    json!({
        "content": content(&format!("{ping} {text}")),
        "embeds": [embed],
        "allowed_mentions": allowed,
    })
}

/// The stream as Moomu follows it across platforms, kept between events.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    /// The post card's contents, kept current.
    pub live: Live,
    /// Key metadata by source, so a departing or excluded platform cannot
    /// lend its identity, title or category to a different watch link.
    pub sources: Vec<(Platform, Live)>,
    pub broadcasts: Vec<(Platform, String)>,
    /// Platforms live right now.
    pub on: Vec<Platform>,
    /// The go-live post, once posted.
    pub message_id: Option<String>,
    /// When the last platform ended; the recap waits `GRACE_MS` after it.
    pub ended_at: Option<i64>,
}

/// What a platform going live means for the stream.
#[derive(Debug, Clone, PartialEq)]
pub enum Online {
    /// A new stream: post.
    Started,
    /// Another platform joined, or the same one came back: update the post.
    Joined,
}

impl Session {
    /// If an offline webhook never arrived, a distinct broadcast on the
    /// only remaining source must not silently edit yesterday's post.
    pub fn broadcast(&mut self, spot: Spot, at: i64, fresh: Live, raw: &Value) -> Online {
        let p = spot.platform;
        let key = match p {
            Platform::Twitch => "id",
            Platform::Youtube => "broadcastId",
            Platform::Kick => "started_at",
            _ => "",
        };
        let id = raw[key].as_str().filter(|id| !id.is_empty());
        if let Some(id) = id {
            if self.on == [p]
                && at - self.live.started_at > GRACE_MS
                && self.broadcasts.iter().any(|(q, old)| *q == p && old != id)
            {
                *self = Self::default();
            }
        }
        let change = self.online(spot, at, fresh);
        if let Some(id) = id {
            self.broadcasts.retain(|(q, _)| *q != p);
            self.broadcasts.push((p, id.to_owned()));
        }
        change
    }

    /// A platform went live. `fresh` is the session to start when this is a
    /// new stream.
    pub fn online(&mut self, spot: Spot, at: i64, fresh: Live) -> Online {
        let back_in_time = self.ended_at.is_some_and(|e| at - e <= GRACE_MS);
        let going = !self.on.is_empty() && at - self.live.started_at < STALE_MS;
        if !(going || back_in_time) {
            *self = Session {
                sources: vec![(spot.platform, fresh.clone())],
                broadcasts: Vec::new(),
                live: Live {
                    spots: vec![spot.clone()],
                    started_at: at,
                    ..fresh
                },
                on: vec![spot.platform],
                message_id: None,
                ended_at: None,
            };
            return Online::Started;
        }
        self.ended_at = None;
        self.sources.retain(|(p, _)| *p != spot.platform);
        self.sources.push((spot.platform, fresh));
        if !self.on.contains(&spot.platform) {
            self.on.push(spot.platform);
        }
        match self
            .live
            .spots
            .iter_mut()
            .find(|s| s.platform == spot.platform)
        {
            Some(s) => s.url = spot.url,
            None => self.live.spots.push(spot),
        }
        Online::Joined
    }

    /// Live cards show only active watch links. Ended cards can name all
    /// participating sources, including ones that finished earlier.
    pub fn card(&self, allowed: &[Platform], active: bool) -> Option<Live> {
        let spots: Vec<_> = self
            .live
            .spots
            .iter()
            .filter(|s| allowed.contains(&s.platform) && (!active || self.on.contains(&s.platform)))
            .cloned()
            .collect();
        let primary = spots.first()?.platform;
        let mut card = self
            .sources
            .iter()
            .find(|(p, _)| *p == primary)
            .map(|(_, info)| info.clone())
            .unwrap_or_else(|| {
                // Sessions already open during deployment had a single snapshot.
                if self
                    .live
                    .spots
                    .first()
                    .is_some_and(|s| s.platform == primary)
                {
                    self.live.clone()
                } else {
                    Live {
                        name: primary.label().into(),
                        ..Default::default()
                    }
                }
            });
        card.spots = spots;
        card.started_at = self.live.started_at;
        Some(card)
    }

    /// A platform ended. True when that was the last one live.
    pub fn offline(&mut self, p: Platform, at: i64) -> bool {
        let was = !self.on.is_empty();
        self.on.retain(|x| *x != p);
        if was && self.on.is_empty() {
            self.ended_at = Some(at);
            return true;
        }
        false
    }

    /// When the recap is due, if the stream ended.
    pub fn due_at(&self) -> Option<i64> {
        self.ended_at.map(|e| e + GRACE_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spot(p: Platform) -> Spot {
        Spot {
            platform: p,
            url: format!("https://example.test/{}", p.as_str()),
        }
    }

    fn live() -> Live {
        Live {
            name: "Haru".into(),
            avatar: "https://img.test/a.png".into(),
            title: "Ranked grind".into(),
            category: "Valorant".into(),
            spots: vec![spot(Platform::Twitch), spot(Platform::Kick)],
            started_at: 1_700_000_000_000,
        }
    }

    #[test]
    fn delivery_results_distinguish_missing_access_and_unconfirmed_delivery() {
        let fail = |status, code, bot| {
            let body = json!({"code":code,"message":"private", "errors":{"token":"private"}});
            let reason = post_result(Some((status, body)), bot).unwrap_err();
            assert!(reason.contains(&format!("HTTP {status}, code {code}")));
            assert!(!reason.contains("private"));
            reason
        };
        assert!(fail(401, 0, true).contains("credentials"));
        assert!(fail(401, 0, false).contains("webhook"));
        assert!(fail(403, 50001, true).contains("lacks access"));
        assert!(fail(403, 50013, true).contains("Send Messages"));
        assert!(fail(404, 10003, true).contains("channel"));
        assert!(fail(404, 10008, false).contains("original post"));
        assert!(fail(400, 50035, true).contains("format"));
        assert!(fail(429, 0, true).contains("rate-limited"));
        assert!(fail(503, 0, true).contains("unavailable"));
        assert!(post_result(None, true).unwrap_err().contains("No response"));
        assert!(post_result(Some((200, Value::Null)), false).is_err());
        assert_eq!(
            post_result(Some((200, json!({"id":"42"}))), true).unwrap(),
            "42"
        );
    }

    #[test]
    fn channel_access_requires_positive_evidence() {
        let missing = |bits: &str| missing_permissions(&json!({"permissions":bits})).unwrap();
        assert!(missing("19456").is_empty());
        assert!(missing("8").is_empty());
        assert_eq!(missing("3072"), ["Embed Links"]);
        assert_eq!(missing("1024"), ["Send Messages", "Embed Links"]);
        assert_eq!(
            missing("0"),
            ["View Channel", "Send Messages", "Embed Links"]
        );
        assert_eq!(missing_permissions(&json!({"permissions":"unknown"})), None);
        assert_eq!(missing_permissions(&Value::Null), None);
    }

    #[test]
    fn expanded_messages_fit_even_with_repeated_placeholders_and_pings() {
        let message = "{title}".repeat(50);
        let settings = DiscordSettings {
            message: message.clone(),
            ended_message: message.clone(),
            recap_message: message.clone(),
            video_message: message,
            mention: Mention::Here,
            ..Default::default()
        };
        let live = Live {
            title: "🎮".repeat(90),
            ..live()
        };
        let video = Video {
            title: live.title.clone(),
            published: 0,
            id: "abc".into(),
        };
        for post in [
            live_post(&settings, &live),
            ended_post(&settings, &live, 0),
            recap_post(&settings, &live, 0, &RecapNumbers::default()),
            video_post(&settings, "Haru", "", &video),
        ] {
            let text = post["content"].as_str().unwrap();
            assert!((1999..=2000).contains(&text.encode_utf16().count()));
        }
    }

    #[test]
    fn videos() {
        let xml = r#"<feed><title>Haru</title>
<entry><id>yt:video:abc123DEF45</id><yt:videoId>abc123DEF45</yt:videoId><title>Ranked &amp; chill</title>
<published>2026-12-11T20:00:00+00:00</published></entry>
<entry><yt:videoId>old_video_01</yt:videoId><title>Old one</title><published>2026-12-01T20:00:00+00:00</published></entry>
<entry><yt:videoId>bad id!</yt:videoId><title>x</title><published>2026-12-11T20:00:00+00:00</published></entry>
</feed>"#;
        let feed = parse_feed(xml);
        assert_eq!(feed.len(), 2);
        assert_eq!(feed[0].title, "Ranked & chill");
        let now = feed[0].published + 3_600_000;
        let mut w = VideoWatch::default();
        assert!(
            w.take_new(&feed, now).is_empty(),
            "the first check posts nothing"
        );
        let newer = Video {
            id: "zzz999".into(),
            title: "New".into(),
            published: now - 60_000,
        };
        let mut next = vec![newer.clone()];
        next.extend(feed.clone());
        assert_eq!(w.take_new(&next, now), vec![newer.clone()]);
        assert!(w.take_new(&next, now).is_empty(), "posted once");
        let s = DiscordSettings {
            video_mention: Mention::Here,
            ..Default::default()
        };
        let p = video_post(&s, "Haru", "", &newer);
        assert_eq!(p["content"], "@here Haru posted a new video: New");
        assert_eq!(
            p["embeds"][0]["url"],
            "https://www.youtube.com/watch?v=zzz999"
        );
    }

    #[test]
    fn headlines() {
        let long = "Ranked grind with friends until we hit Diamond, then chill games, then a giveaway at the end, come hang";
        let l = Live {
            title: long.into(),
            ..live()
        };
        let s = DiscordSettings::default();
        let h = headline(&s, &l).unwrap();
        assert!(h.ends_with('…') && h.chars().count() <= HEADLINE_MAX, "{h}");
        assert!(long.starts_with(h.trim_end_matches('…')));
        let custom = DiscordSettings {
            headline: Headline::Custom,
            headline_text: "{name} is on!".into(),
            ..Default::default()
        };
        assert_eq!(live_post(&custom, &l)["embeds"][0]["title"], "Haru is on!");
        let none = DiscordSettings {
            headline: Headline::None,
            ..Default::default()
        };
        let p = live_post(&none, &l);
        assert!(p["embeds"][0].get("title").is_none());
        assert!(p["embeds"][0].get("url").is_none());
        assert_eq!(
            platform_list(&[
                spot(Platform::Twitch),
                spot(Platform::Kick),
                spot(Platform::Youtube)
            ]),
            "Twitch, Kick, and YouTube"
        );
    }

    #[test]
    fn webhook_links() {
        let t = "abcdefghijklmnopqrstuvwxyz_ABCDEFG-123456";
        let ok = format!("https://discord.com/api/webhooks/123456789012345678/{t}");
        assert_eq!(
            parse_webhook_url(&ok),
            Some(("123456789012345678".into(), t.into()))
        );
        assert!(parse_webhook_url(&format!(
            "https://canary.discordapp.com/api/v10/webhooks/1/{t}?wait=true"
        ))
        .is_some());
        for bad in [
            format!("http://discord.com/api/webhooks/1/{t}"),
            format!("https://discord.com.evil.test/api/webhooks/1/{t}"),
            format!("https://evil.test/discord.com/api/webhooks/1/{t}"),
            format!("https://discord.com/api/webhooks/abc/{t}"),
            format!("https://discord.com/api/webhooks/1/{t}/messages/2"),
            "https://discord.com/api/webhooks/1/short".to_string(),
            format!("https://user@discord.com/api/webhooks/1/{t}"),
        ] {
            assert_eq!(parse_webhook_url(&bad), None, "{bad}");
        }
    }

    #[test]
    fn filling() {
        let l = live();
        assert_eq!(fill(DEFAULT_MESSAGE, &l), "Haru is live! Ranked grind");
        assert_eq!(
            fill("{name} on {platforms} {link}", &l),
            "Haru on Twitch and Kick <https://example.test/twitch>"
        );
        let no_title = Live {
            title: String::new(),
            ..l
        };
        assert_eq!(fill(DEFAULT_MESSAGE, &no_title), "Haru is live!");
    }

    #[test]
    fn mentions() {
        let l = live();
        let quiet = live_post(&DiscordSettings::default(), &l);
        assert_eq!(quiet["allowed_mentions"]["parse"], json!([]));
        let s = DiscordSettings {
            mention: Mention::Here,
            ..Default::default()
        };
        let loud = live_post(&s, &l);
        assert!(loud["content"].as_str().unwrap().starts_with("@here "));
        assert_eq!(loud["allowed_mentions"]["parse"], json!(["everyone"]));
        assert_eq!(loud["embeds"][0]["url"], "https://example.test/twitch");
        // Editing never pings.
        let quiet_edit = live_edit(&s, &l);
        assert_eq!(quiet_edit["allowed_mentions"]["parse"], json!([]));
        assert!(quiet_edit["content"].as_str().unwrap().starts_with("Haru"));
        let ended = ended_post(&s, &l, l.started_at + 90 * 60_000);
        assert_eq!(ended["allowed_mentions"]["parse"], json!([]));
        assert_eq!(ended["content"], "Haru was live for 1h 30m.");
        let role = DiscordSettings {
            mention: Mention::Role,
            mention_role: "123456789".into(),
            ..Default::default()
        }
        .clean();
        let pinged = live_post(&role, &l);
        assert!(pinged["content"]
            .as_str()
            .unwrap()
            .starts_with("<@&123456789> Haru"));
        assert_eq!(
            pinged["allowed_mentions"],
            json!({ "parse": [], "roles": ["123456789"] })
        );
        let bad = DiscordSettings {
            mention: Mention::Role,
            mention_role: "<@&1>".into(),
            ..Default::default()
        }
        .clean();
        assert_eq!(bad.mention, Mention::None);
        let custom = DiscordSettings {
            mention: Mention::Custom,
            mention_custom: "  <@&42>   <@!7> <@9> @here <@&x> ".into(),
            ..Default::default()
        }
        .clean();
        let p = live_post(&custom, &l);
        assert!(p["content"]
            .as_str()
            .unwrap()
            .starts_with("<@&42> <@!7> <@9> @here <@&x> Haru"));
        assert_eq!(
            p["allowed_mentions"],
            json!({ "parse": ["everyone"], "users": ["7", "9"], "roles": ["42"] })
        );
        assert_eq!(
            live_edit(&custom, &l)["allowed_mentions"]["parse"],
            json!([])
        );
    }

    #[test]
    fn durations() {
        assert_eq!(duration(30_000), "under a minute");
        assert_eq!(duration(45 * 60_000), "45m");
        assert_eq!(duration(2 * 3_600_000), "2h");
        assert_eq!(duration(134 * 60_000), "2h 14m");
        let l = live();
        assert_eq!(
            ended_post(&DiscordSettings::default(), &l, l.started_at + 134 * 60_000)["embeds"][0]
                ["description"],
            "Streamed for 2h 14m on Twitch and Kick"
        );
    }

    #[test]
    fn recap_skips_zeros() {
        let r = RecapNumbers {
            peak_viewers: Some(1234),
            follows: 12,
            tips: 5.5,
            tip_currency: "usd".into(),
            top_chatter: Some(Top {
                name: "@x_y".into(),
                amount: 40.0,
            }),
            ..Default::default()
        };
        let f = recap_fields(&r);
        assert_eq!(
            f,
            vec![
                ("Peak viewers".into(), "1,234".into()),
                ("New followers".into(), "12".into()),
                ("Tips".into(), "5.50 USD".into()),
            ]
        );
        let l = live();
        let post = recap_post(
            &DiscordSettings::default(),
            &l,
            l.started_at + 3_600_000,
            &r,
        );
        let thanks = post["embeds"][0]["fields"][3]["value"].as_str().unwrap();
        assert_eq!(thanks, "Most chat: **@\u{200b}x\\_y** (40 messages)");
    }

    #[test]
    fn announcements_never_mix_sources_or_leave_offline_links() {
        use Platform::{Kick, Twitch, Youtube};
        let mut s = Session::default();
        let fields = |p: Platform| Live {
            name: p.label().into(),
            avatar: format!("https://img.test/{}", p.as_str()),
            title: format!("{} title", p.label()),
            category: format!("{} category", p.label()),
            ..Default::default()
        };
        s.online(spot(Twitch), 1, fields(Twitch));
        assert!(s.card(&[Kick, Youtube], true).is_none());
        assert!(s.card(&[Kick, Youtube], false).is_none());
        s.online(spot(Kick), 2, fields(Kick));
        let card = s.card(&[Kick], true).unwrap();
        let post = live_post(
            &DiscordSettings {
                message: "{name} {category} {link}".into(),
                ..Default::default()
            },
            &card,
        );
        assert_eq!(post["embeds"][0]["author"]["name"], "Kick");
        assert_eq!(
            post["embeds"][0]["author"]["icon_url"],
            "https://img.test/kick"
        );
        assert_eq!(post["embeds"][0]["url"], spot(Kick).url);
        assert_eq!(post["embeds"][0]["title"], "Kick title");
        assert!(!post.to_string().to_lowercase().contains("twitch"));
        s.offline(Twitch, 3);
        assert_eq!(s.card(&PLATFORMS, true).unwrap(), card);
        s.online(spot(Youtube), 4, fields(Youtube));
        s.offline(Kick, 5);
        let restored: Session = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        let current = restored.card(&PLATFORMS, true).unwrap();
        assert_eq!(current.name, "YouTube");
        assert_eq!(current.spots, vec![spot(Youtube)]);
        assert_eq!(current.started_at, 1);
        assert_eq!(
            restored.card(&[Kick, Youtube], false).unwrap().spots,
            vec![spot(Kick), spot(Youtube)]
        );
        s.offline(Youtube, 6);
        assert!(s.card(&PLATFORMS, true).is_none());
        assert_eq!(s.card(&PLATFORMS, false).unwrap().spots.len(), 3);
    }

    #[test]
    fn verification_failure_retries_only_fresh_candidates() {
        let mut watch = VideoWatch::default();
        let make = |id: &str| Video {
            id: id.into(),
            title: id.into(),
            published: 100,
        };
        let old = make("baseline");
        let new = make("upload");
        let stream = make("stream");
        let feed = vec![new.clone(), stream.clone(), old.clone()];
        let first = watch.take_new(std::slice::from_ref(&old), 101);
        assert!(watch
            .confirm(&first, &[], std::slice::from_ref(&old.id))
            .is_empty());
        let candidates = watch.take_new(&feed, 102);
        assert!(watch
            .confirm(&candidates, &[], std::slice::from_ref(&new.id))
            .is_empty());
        let retry = watch.take_new(&feed, 103);
        assert_eq!(retry, std::slice::from_ref(&new));
        assert_eq!(watch.confirm(&retry, &[old, new.clone()], &[]), vec![new]);
        assert!(watch.take_new(&feed, 104).is_empty());
    }

    #[test]
    fn repeated_delivery_and_a_missed_end_are_different() {
        let mut s = Session::default();
        let twitch = spot(Platform::Twitch);
        s.broadcast(twitch.clone(), 1, live(), &json!({"id":"first"}));
        s.message_id = Some("123".into());
        assert_eq!(
            s.broadcast(twitch.clone(), GRACE_MS + 2, live(), &json!({"id":"first"})),
            Online::Joined
        );
        assert_eq!(s.message_id.as_deref(), Some("123"));
        assert_eq!(
            s.broadcast(twitch, GRACE_MS + 3, live(), &json!({"id":"next"})),
            Online::Started
        );
        assert!(s.message_id.is_none());
    }

    #[test]
    fn uploads_require_positive_evidence_and_ignore_feed_duplicates() {
        let v = Video {
            id: "abc".into(),
            title: "feed".into(),
            published: 200,
        };
        let item = json!({"id":"abc","snippet":{"channelId":"owner","title":"Updated","liveBroadcastContent":"none"},
            "status":{"privacyStatus":"public","uploadStatus":"processed"}});
        let classify = |value| classify_video(&v, &[value], "owner");
        assert!(matches!(classify(item.clone()),Upload::Verified(video) if video.title=="Updated"));
        assert_eq!(classify_video(&v, &[], "owner"), Upload::Pending);
        assert_eq!(
            classify_video(&v, std::slice::from_ref(&item), "other"),
            Upload::Skip
        );
        let mut stream = item.clone();
        stream["liveStreamingDetails"] = json!({"actualEndTime":"yesterday"});
        assert_eq!(classify(stream), Upload::Skip);
        for state in ["live", "upcoming"] {
            let mut b = item.clone();
            b["snippet"]["liveBroadcastContent"] = json!(state);
            assert_eq!(classify(b), Upload::Skip);
        }
        for privacy in ["private", "unlisted"] {
            let mut b = item.clone();
            b["status"]["privacyStatus"] = json!(privacy);
            assert_eq!(classify(b), Upload::Skip);
        }
        let mut processing = item;
        processing["status"]["uploadStatus"] = json!("uploaded");
        assert_eq!(classify(processing), Upload::Pending);
        let mut watch = VideoWatch::default();
        let feed = vec![v.clone(), v.clone()];
        assert!(watch.take_new(&feed, 100).is_empty());
        assert!(watch.take_new(&feed, 199).is_empty());
        assert_eq!(watch.take_new(&feed, 200), vec![v]);
        assert!(watch.take_new(&feed, 201).is_empty());
    }

    #[test]
    fn sessions_follow_platforms() {
        let mut s = Session::default();
        let t0 = 1_700_000_000_000;
        assert_eq!(
            s.online(spot(Platform::Twitch), t0, live()),
            Online::Started
        );
        assert_eq!(s.live.spots.len(), 1);
        assert_eq!(
            s.online(spot(Platform::Kick), t0 + 60_000, live()),
            Online::Joined
        );
        assert!(!s.offline(Platform::Kick, t0 + 120_000));
        assert!(s.offline(Platform::Twitch, t0 + 180_000));
        assert_eq!(s.due_at(), Some(t0 + 180_000 + GRACE_MS));
        // A blip: back within the grace, same stream.
        assert_eq!(
            s.online(spot(Platform::Twitch), t0 + 240_000, live()),
            Online::Joined
        );
        assert_eq!(s.due_at(), None);
        assert_eq!(s.live.started_at, t0);
        // Ends, then a new stream hours later.
        assert!(s.offline(Platform::Twitch, t0 + 300_000));
        assert_eq!(
            s.online(spot(Platform::Youtube), t0 + 300_000 + GRACE_MS + 1, live()),
            Online::Started
        );
        assert_eq!(s.live.spots, vec![spot(Platform::Youtube)]);
        // An end that never arrived: a day and a half later is a new stream.
        assert_eq!(
            s.online(spot(Platform::Kick), s.live.started_at + STALE_MS, live()),
            Online::Started
        );
    }

    #[test]
    fn settings_are_cleaned() {
        let s = DiscordSettings {
            message: "x".repeat(900),
            platforms: vec![Platform::Twitch, Platform::Tiktok, Platform::Twitch],
            recap_min_minutes: 9999,
            ..Default::default()
        }
        .clean();
        assert_eq!(s.message.len(), MESSAGE_MAX);
        assert_eq!(s.platforms, vec![Platform::Twitch]);
        assert_eq!(s.recap_min_minutes, 240);
    }
}
