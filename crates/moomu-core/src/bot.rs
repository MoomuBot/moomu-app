//! The chat bot: commands, who may use them, cooldowns and how a reply is
//! written.
//!
//! A command is a trigger such as `!lurk`, a reply with variables in it, and
//! a few rules. Variables use StreamElements' `${...}` style so commands
//! imported from StreamElements keep working:
//!
//! | Variable | Becomes |
//! | --- | --- |
//! | `${user}` | The viewer who used the command |
//! | `${touser}` | The first word after the command without `@`, or the viewer |
//! | `${1}` to `${9}` | That word after the command, or nothing |
//! | `${args}` | Everything after the command |
//! | `${channel}` | The streamer's name |
//! | `${count}` | How many times the command has been used, this time included |
//! | `${uptime}` | How long the stream has been live |
//! | `${random.1-100}` | A whole number in that range |
//! | `${commands}` | Every command anyone may use |
//!
//! Nothing here sends chat. The channel's Durable Object decides when a reply
//! goes out and sends it through Twitch.

use serde::{Deserialize, Serialize};

use crate::alerts::Invalid;
use crate::builtins::{self, BuiltinSetting};
use crate::community::{validate_counters, Counter, QuoteSettings};

pub const MAX_COMMANDS: usize = 100;
pub const MAX_NAME: usize = 25;
pub const MAX_ALIASES: usize = 5;
/// Twitch refuses chat messages longer than 500 characters.
pub const MAX_REPLY: usize = 500;
pub const MAX_COOLDOWN_S: u32 = 3600;

/// Who may use a command. Each level includes the ones above it in rank, so a
/// moderator may use a subscriber command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UserLevel {
    Everyone,
    Subscriber,
    Vip,
    Moderator,
    Broadcaster,
}

impl UserLevel {
    /// The level of a chatter from their Twitch badges (`set_id`s).
    pub fn from_badges<'a>(
        badges: impl IntoIterator<Item = &'a str>,
        is_broadcaster: bool,
    ) -> Self {
        if is_broadcaster {
            return UserLevel::Broadcaster;
        }
        let mut level = UserLevel::Everyone;
        for b in badges {
            let l = match b {
                "broadcaster" => UserLevel::Broadcaster,
                "moderator" | "lead_moderator" => UserLevel::Moderator,
                "vip" => UserLevel::Vip,
                "subscriber" | "founder" => UserLevel::Subscriber,
                _ => UserLevel::Everyone,
            };
            level = level.max(l);
        }
        level
    }
}

/// One command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    /// The trigger without `!`, in lower case, such as `lurk`.
    pub name: String,
    /// Other triggers for the same command.
    #[serde(default)]
    pub aliases: Vec<String>,
    pub reply: String,
    #[serde(default = "everyone")]
    pub level: UserLevel,
    /// Seconds before anyone may use it again. Moderators skip cooldowns.
    #[serde(default)]
    pub cooldown: u32,
    /// Seconds before the same viewer may use it again.
    #[serde(default)]
    pub user_cooldown: u32,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// How many times it has been used. Kept by the server; a save keeps the
    /// stored count.
    #[serde(default)]
    pub count: u64,
}

fn everyone() -> UserLevel {
    UserLevel::Everyone
}
fn yes() -> bool {
    true
}

/// Everything the bot is set to do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSettings {
    /// Off until the streamer turns the bot on.
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub commands: Vec<Command>,
    #[serde(default)]
    pub timers: Vec<Timer>,
    #[serde(default)]
    pub counters: Vec<Counter>,
    #[serde(default)]
    pub quotes: QuoteSettings,
    /// Each built-in command's switch, level and cooldown, in the order of
    /// [`builtins::BUILTINS`]. Empty only in settings saved before built-in
    /// commands existed; [`BotSettings::upgraded`] fills it.
    #[serde(default)]
    pub builtins: Vec<BuiltinSetting>,
}

impl Default for BotSettings {
    fn default() -> Self {
        BotSettings {
            enabled: false,
            commands: default_commands(),
            timers: Vec::new(),
            counters: Vec::new(),
            quotes: QuoteSettings::default(),
            builtins: builtins::normalize(&[]),
        }
    }
}

pub const MAX_TIMERS: usize = 20;
pub const MAX_TIMER_NAME: usize = 40;
pub const MIN_INTERVAL_MIN: u32 = 5;
pub const MAX_INTERVAL_MIN: u32 = 180;
pub const MAX_TIMER_LINES: u32 = 100;

/// A message the bot posts on a schedule, such as a reminder to follow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timer {
    /// Given by the server: `t1`, `t2`, ...
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub message: String,
    /// Minutes between messages.
    pub interval: u32,
    /// Chat lines needed since the last message, so the bot never talks to
    /// an empty room. 0 posts on time whatever chat does.
    #[serde(default)]
    pub lines: u32,
    /// Only post while the stream is live.
    #[serde(default = "yes")]
    pub live_only: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
}

/// Variables a timer may use: there is no viewer behind a timer.
fn timer_variable(name: &str) -> bool {
    matches!(name, "channel" | "uptime" | "commands") || parse_random(name).is_some()
}

impl Timer {
    /// When it may post next, given when it last posted, the chat lines since
    /// and whether the stream is live. `None` while it waits for something
    /// other than time (chat lines, going live, being turned on).
    pub fn due_at(&self, last: i64, lines: u32, live: bool) -> Option<i64> {
        if !self.enabled || (self.live_only && !live) || lines < self.lines {
            return None;
        }
        Some(last + self.interval as i64 * 60_000)
    }
}

/// The commands every channel starts with. They are ordinary commands the
/// streamer can change or delete. `!commands`, `!uptime`, `!so` and the rest are
/// built in (see [`builtins`]).
pub fn default_commands() -> Vec<Command> {
    let c = |name: &str, reply: &str, level: UserLevel, cooldown: u32| Command {
        name: name.into(),
        aliases: Vec::new(),
        reply: reply.into(),
        level,
        cooldown,
        user_cooldown: 0,
        enabled: true,
        count: 0,
    };
    vec![c(
        "lurk",
        "${user} is lurking. Enjoy the stream!",
        UserLevel::Everyone,
        0,
    )]
}

/// The reply `!so` had when it came with every channel as a plain command.
const OLD_SO: &str = "Go give ${touser} a follow at twitch.tv/${touser}";

/// Variable names a reply may use (without `${` and `}`).
fn known_variable(name: &str) -> bool {
    matches!(
        name,
        "user" | "touser" | "args" | "channel" | "count" | "uptime" | "commands"
    ) || (name.len() == 1 && (b'1'..=b'9').contains(&name.as_bytes()[0]))
        || parse_random(name).is_some()
}

/// `random.1-100` gives `(1, 100)`.
fn parse_random(name: &str) -> Option<(i64, i64)> {
    let (lo, hi) = name.strip_prefix("random.")?.split_once('-')?;
    let (lo, hi) = (
        lo.trim().parse::<i64>().ok()?,
        hi.trim().parse::<i64>().ok()?,
    );
    (lo <= hi && hi - lo <= 1_000_000_000).then_some((lo, hi))
}

/// A trigger is 1 to 25 letters, digits, `_` or emoji (such as `🛒` or a
/// flag), stored in lower case. Spaces, control characters and other ASCII
/// punctuation are refused, so `!` and words in chat stay unambiguous.
pub(crate) fn clean_trigger(raw: &str) -> Result<String, Invalid> {
    let t = raw.trim().trim_start_matches('!').to_lowercase();
    let ok = !t.is_empty()
        && t.chars().count() <= MAX_NAME
        && t.chars().all(|c| {
            c.is_alphanumeric()
                || c == '_'
                || (!c.is_ascii() && !c.is_whitespace() && !c.is_control())
        });
    if ok {
        Ok(t)
    } else {
        Err(Invalid(format!(
            "\"{}\" cannot be a command. Use up to {MAX_NAME} letters, numbers, emoji or _, with no spaces.",
            raw.trim()
        )))
    }
}

/// The `${...}` names in a reply, in order, or an error for an unclosed one.
fn variables(reply: &str) -> Result<Vec<&str>, Invalid> {
    let mut out = Vec::new();
    let mut rest = reply;
    while let Some(i) = rest.find("${") {
        let after = &rest[i + 2..];
        let Some(end) = after.find('}') else {
            return Err(Invalid("A ${ in the reply is not closed with }".into()));
        };
        out.push(after[..end].trim());
        rest = &after[end + 1..];
    }
    Ok(out)
}

impl BotSettings {
    /// Fields used by the public command list and desktop autocomplete.
    /// A viewer using a command must not make every reader fetch the list again.
    pub fn same_command_list(&self, other: &Self) -> bool {
        fn commands(
            s: &BotSettings,
        ) -> impl Iterator<Item = (&str, &[String], &str, UserLevel, u32)> {
            s.commands.iter().filter(|c| c.enabled).map(|c| {
                (
                    c.name.as_str(),
                    c.aliases.as_slice(),
                    c.reply.as_str(),
                    c.level,
                    c.cooldown,
                )
            })
        }
        fn counters(s: &BotSettings) -> impl Iterator<Item = (&str, &str)> {
            s.counters
                .iter()
                .filter(|c| c.enabled)
                .map(|c| (c.name.as_str(), c.label.as_str()))
        }
        self.enabled == other.enabled
            && (!self.enabled
                || (self.builtins == other.builtins
                    && self.quotes.enabled == other.quotes.enabled
                    && commands(self).eq(commands(other))
                    && counters(self).eq(counters(other))))
    }

    /// Check settings from the dashboard and tidy them. `stored` gives each
    /// command's use count back, so a save never resets or forges counts.
    pub fn validated(mut self, stored: &BotSettings) -> Result<BotSettings, Invalid> {
        if self.commands.len() > MAX_COMMANDS {
            return Err(Invalid(format!(
                "A channel can have up to {MAX_COMMANDS} commands"
            )));
        }
        let mut seen: Vec<String> = Vec::new();
        for c in &mut self.commands {
            c.name = clean_trigger(&c.name)?;
            let mut aliases = Vec::new();
            for a in &c.aliases {
                if a.trim().is_empty() {
                    continue;
                }
                let a = clean_trigger(a)?;
                if a != c.name && !aliases.contains(&a) {
                    aliases.push(a);
                }
            }
            if aliases.len() > MAX_ALIASES {
                return Err(Invalid(format!(
                    "!{} can have up to {MAX_ALIASES} other names",
                    c.name
                )));
            }
            c.aliases = aliases;
            for t in std::iter::once(&c.name).chain(c.aliases.iter()) {
                if seen.contains(t) {
                    return Err(Invalid(format!("!{t} is used by two commands")));
                }
                seen.push(t.clone());
            }
            c.reply = c.reply.trim().to_string();
            if c.reply.is_empty() {
                return Err(Invalid(format!("!{} needs a reply", c.name)));
            }
            if c.reply.chars().count() > MAX_REPLY {
                return Err(Invalid(format!(
                    "The reply for !{} is longer than {MAX_REPLY} characters",
                    c.name
                )));
            }
            for v in variables(&c.reply)? {
                if !known_variable(v) {
                    return Err(Invalid(format!(
                        "!{} uses ${{{v}}}, which Moomu does not know",
                        c.name
                    )));
                }
            }
            c.cooldown = c.cooldown.min(MAX_COOLDOWN_S);
            c.user_cooldown = c.user_cooldown.min(MAX_COOLDOWN_S);
            c.count = stored
                .commands
                .iter()
                .find(|s| s.name == c.name)
                .map_or(0, |s| s.count);
        }
        self.validate_timers(stored)?;
        validate_counters(&mut self.counters, &stored.counters, clean_trigger)?;
        for c in &self.counters {
            if seen.contains(&c.name) {
                return Err(Invalid(format!(
                    "!{} is both a command and a counter. Rename one of them.",
                    c.name
                )));
            }
        }
        // A command or counter named like a built-in one replaces it.
        self.builtins = builtins::normalize(&self.builtins);
        Ok(self)
    }

    /// Settings as stored before built-in commands existed, brought up to
    /// date: every built-in gets its defaults, the quote commands take the
    /// old "who may add quotes" level, and the old `!commands` and `!uptime`
    /// commands, if never changed, make way for the built-in ones.
    pub fn upgraded(mut self) -> BotSettings {
        // `!so` was a plain command before the built-in one. Left as it came,
        // it makes way, like `!commands` and `!uptime` did.
        if !self.builtins.iter().any(|b| b.name == "so") {
            self.commands.retain(|c| {
                !(c.name == "so"
                    && c.reply == OLD_SO
                    && c.aliases.is_empty()
                    && c.enabled
                    && c.level == UserLevel::Moderator
                    && c.cooldown == 0
                    && c.user_cooldown == 0)
            });
        }
        if self.builtins.is_empty() {
            let add_level = self.quotes.add_level;
            let mut list = builtins::normalize(&[]);
            for b in &mut list {
                if matches!(b.name.as_str(), "addquote" | "editquote" | "deletequote") {
                    b.level = add_level;
                }
            }
            self.builtins = builtins::normalize(&list);
            self.commands.retain(|c| {
                let old = match c.name.as_str() {
                    "commands" => "Commands: ${commands}",
                    "uptime" => "${channel} has been live for ${uptime}.",
                    _ => return true,
                };
                !(c.reply == old && c.aliases.is_empty() && c.enabled)
            });
        } else if self.builtins.len() != builtins::BUILTINS.len() {
            // A newer Moomu added built-ins since this was saved.
            self.builtins = builtins::normalize(&self.builtins);
        }
        self
    }

    /// A built-in command's settings, when `trigger` names one that no
    /// command or counter of the streamer's replaces.
    pub fn builtin(&self, trigger: &str) -> Option<(&'static builtins::Builtin, &BuiltinSetting)> {
        let t = trigger.to_lowercase();
        let b = builtins::builtin(&t)?;
        if self.find(&t).is_some() || self.counters.iter().any(|c| c.name == t) {
            return None;
        }
        let s = self.builtins.iter().find(|s| s.name == b.name)?;
        Some((b, s))
    }

    /// The counter answering to `trigger`, if it is on.
    pub fn counter(&self, trigger: &str) -> Option<usize> {
        let t = trigger.to_lowercase();
        self.counters.iter().position(|c| c.enabled && c.name == t)
    }

    fn validate_timers(&mut self, stored: &BotSettings) -> Result<(), Invalid> {
        if self.timers.len() > MAX_TIMERS {
            return Err(Invalid(format!(
                "A channel can have up to {MAX_TIMERS} timers"
            )));
        }
        // Ids are the server's: keep the stored ones, number new ones after them.
        let number = |id: &str| id.strip_prefix('t').and_then(|n| n.parse::<u32>().ok());
        let mut next = stored
            .timers
            .iter()
            .chain(self.timers.iter())
            .filter_map(|t| number(&t.id))
            .max()
            .unwrap_or(0)
            + 1;
        let mut ids: Vec<String> = Vec::new();
        for t in &mut self.timers {
            let known = stored.timers.iter().any(|s| s.id == t.id);
            if !known || ids.contains(&t.id) {
                t.id = format!("t{next}");
                next += 1;
            }
            ids.push(t.id.clone());
            t.name = t.name.split_whitespace().collect::<Vec<_>>().join(" ");
            if t.name.is_empty() || t.name.chars().count() > MAX_TIMER_NAME {
                return Err(Invalid(format!(
                    "Each timer needs a name of up to {MAX_TIMER_NAME} characters"
                )));
            }
            t.message = t.message.trim().to_string();
            if t.message.is_empty() {
                return Err(Invalid(format!("The timer \"{}\" needs a message", t.name)));
            }
            if t.message.chars().count() > MAX_REPLY {
                return Err(Invalid(format!(
                    "The message for \"{}\" is longer than {MAX_REPLY} characters",
                    t.name
                )));
            }
            for v in variables(&t.message)? {
                if !timer_variable(v) {
                    return Err(Invalid(format!(
                        "The timer \"{}\" uses ${{{v}}}, which a timer cannot fill in. Timers can use ${{channel}}, ${{uptime}}, ${{commands}} and ${{random.1-100}}.",
                        t.name
                    )));
                }
            }
            t.interval = t.interval.clamp(MIN_INTERVAL_MIN, MAX_INTERVAL_MIN);
            t.lines = t.lines.min(MAX_TIMER_LINES);
        }
        Ok(())
    }

    /// The command a trigger names, enabled or not.
    pub fn find(&self, trigger: &str) -> Option<usize> {
        let t = trigger.to_lowercase();
        self.commands
            .iter()
            .position(|c| c.name == t || c.aliases.contains(&t))
    }
}

/// A chat line read as a command: `!so @Maple thanks` gives trigger `so` and
/// args `["@Maple", "thanks"]`.
pub fn parse(text: &str) -> Option<(String, Vec<String>)> {
    let rest = text.trim().strip_prefix('!')?;
    if rest.starts_with(char::is_whitespace) {
        return None;
    }
    let mut words = rest.split_whitespace();
    let trigger = words.next()?.to_lowercase();
    if trigger.is_empty() {
        return None;
    }
    Some((trigger, words.map(String::from).collect()))
}

/// What a reply is written from.
pub struct ReplyContext<'a> {
    pub user: &'a str,
    pub args: &'a [String],
    pub channel: &'a str,
    pub count: u64,
    /// Milliseconds live, or `None` when offline.
    pub uptime_ms: Option<i64>,
    /// Every command, for `${commands}`.
    pub commands: &'a [Command],
    /// A random number from 0 to 1, for `${random}`.
    pub random: f64,
}

/// "2 hours 5 minutes", "12 minutes", "40 seconds".
pub fn duration_words(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    let (h, m) = (s / 3600, (s % 3600) / 60);
    let unit = |n: i64, one: &str| format!("{n} {one}{}", if n == 1 { "" } else { "s" });
    match (h, m) {
        (0, 0) => unit(s, "second"),
        (0, m) => unit(m, "minute"),
        (h, 0) => unit(h, "hour"),
        (h, m) => format!("{} {}", unit(h, "hour"), unit(m, "minute")),
    }
}

/// Write a reply. The result is one line of at most [`MAX_REPLY`] characters.
///
/// A reply that uses `${uptime}` while the stream is offline becomes
/// "<channel> is offline right now." instead of a sentence about live time.
pub fn render(reply: &str, ctx: &ReplyContext) -> String {
    let mut offline = false;
    let mut out = String::new();
    let mut rest = reply;
    while let Some(i) = rest.find("${") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[i..]);
            rest = "";
            break;
        };
        let name = after[..end].trim();
        let arg = |n: usize| ctx.args.get(n).cloned().unwrap_or_default();
        let value = match name {
            "user" => ctx.user.to_string(),
            "touser" => {
                let t = arg(0);
                let t = t.trim_start_matches('@');
                if t.is_empty() {
                    ctx.user.to_string()
                } else {
                    t.to_string()
                }
            }
            "args" => ctx.args.join(" "),
            "channel" => ctx.channel.to_string(),
            "count" => ctx.count.to_string(),
            "uptime" => match ctx.uptime_ms {
                Some(ms) => duration_words(ms),
                None => {
                    offline = true;
                    String::new()
                }
            },
            "commands" => {
                let list: Vec<String> = ctx
                    .commands
                    .iter()
                    .filter(|c| c.enabled && c.level == UserLevel::Everyone)
                    .map(|c| format!("!{}", c.name))
                    .collect();
                list.join(", ")
            }
            n if n.len() == 1 && (b'1'..=b'9').contains(&n.as_bytes()[0]) => {
                arg((n.as_bytes()[0] - b'1') as usize)
            }
            n => match parse_random(n) {
                Some((lo, hi)) => {
                    let span = (hi - lo + 1) as f64;
                    (lo + ((ctx.random.clamp(0.0, 0.999_999_999) * span) as i64)).to_string()
                }
                None => format!("${{{n}}}"),
            },
        };
        out.push_str(&value);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    if offline {
        out = format!("{} is offline right now.", ctx.channel);
    }
    let line = out.split_whitespace().collect::<Vec<_>>().join(" ");
    line.chars().take(MAX_REPLY).collect()
}

/// Why a command did not reply, for the sandbox.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Skip {
    NotACommand,
    Unknown,
    Off,
    Level,
    Cooldown,
}

/// Whether a command may run now. `last_any` and `last_user` are when it last
/// ran for anyone and for this viewer, in milliseconds.
pub fn allowed(
    c: &Command,
    level: UserLevel,
    now: i64,
    last_any: Option<i64>,
    last_user: Option<i64>,
) -> Result<(), Skip> {
    if !c.enabled {
        return Err(Skip::Off);
    }
    if level < c.level {
        return Err(Skip::Level);
    }
    if level >= UserLevel::Moderator {
        return Ok(());
    }
    let waiting = |last: Option<i64>, secs: u32| last.is_some_and(|t| now - t < secs as i64 * 1000);
    if waiting(last_any, c.cooldown) || waiting(last_user, c.user_cooldown) {
        return Err(Skip::Cooldown);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx<'a>(args: &'a [String], commands: &'a [Command]) -> ReplyContext<'a> {
        ReplyContext {
            user: "Maple",
            args,
            channel: "Haruxee",
            count: 7,
            uptime_ms: Some(2 * 3_600_000 + 5 * 60_000),
            commands,
            random: 0.5,
        }
    }

    #[test]
    fn levels_come_from_badges() {
        assert_eq!(UserLevel::from_badges([], false), UserLevel::Everyone);
        assert_eq!(
            UserLevel::from_badges(["subscriber", "vip"], false),
            UserLevel::Vip
        );
        assert_eq!(
            UserLevel::from_badges(["moderator"], false),
            UserLevel::Moderator
        );
        assert_eq!(
            UserLevel::from_badges(["founder"], false),
            UserLevel::Subscriber
        );
        assert_eq!(UserLevel::from_badges([], true), UserLevel::Broadcaster);
        assert!(UserLevel::Moderator > UserLevel::Vip);
    }

    #[test]
    fn replies_fill_variables() {
        let cmds = default_commands();
        let args: Vec<String> = vec!["@Juniper".into(), "two".into()];
        let c = ctx(&args, &cmds);
        assert_eq!(
            render(
                "Hi ${user}, ${touser}! ${1}/${2}/${3} [${args}] ${count}",
                &c
            ),
            "Hi Maple, Juniper! @Juniper/two/ [@Juniper two] 7"
        );
        assert_eq!(
            render("${channel} live ${uptime}", &c),
            "Haruxee live 2 hours 5 minutes"
        );
        let off = ReplyContext {
            uptime_ms: None,
            ..ctx(&args, &cmds)
        };
        assert_eq!(
            render("${channel} has been live for ${uptime}.", &off),
            "Haruxee is offline right now."
        );
        assert_eq!(render("${random.1-10}", &c), "6");
        assert_eq!(render("${commands}", &c), "!lurk");
        assert_eq!(render("${nope} ${unclosed", &c), "${nope} ${unclosed");
        let none: Vec<String> = vec![];
        assert_eq!(render("${touser}", &ctx(&none, &cmds)), "Maple");
        let long = "x".repeat(600);
        assert_eq!(render(&long, &c).len(), MAX_REPLY);
        assert_eq!(render("a\nb   c", &c), "a b c");
    }

    #[test]
    fn built_ins_can_be_replaced_and_old_settings_upgrade() {
        let mut s = BotSettings::default();
        assert_eq!(s.builtin("UPTIME").unwrap().0.name, "uptime");
        assert_eq!(s.builtin("delquote").unwrap().0.name, "deletequote");
        assert!(s.builtin("lurk").is_none());
        s.commands[0].name = "uptime".into();
        assert!(s.builtin("uptime").is_none(), "the streamer's !uptime wins");

        let old: BotSettings = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "commands": [
                {"name": "commands", "reply": "Commands: ${commands}"},
                {"name": "uptime", "reply": "Live for ${uptime}!"},
                {"name": "lurk", "reply": "lurking"}
            ],
            "quotes": {"enabled": true, "addLevel": "vip"}
        }))
        .unwrap();
        let up = old.upgraded();
        let names: Vec<&str> = up.commands.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["uptime", "lurk"], "a changed !uptime is kept");
        assert_eq!(up.builtins.len(), builtins::BUILTINS.len());
        let level = |n: &str| up.builtins.iter().find(|b| b.name == n).unwrap().level;
        assert_eq!(level("addquote"), UserLevel::Vip);
        assert_eq!(level("deletequote"), UserLevel::Vip);
        assert_eq!(level("quote"), UserLevel::Everyone);
        assert_eq!(up.clone().upgraded(), up, "upgrading twice changes nothing");
    }

    #[test]
    fn the_old_so_command_makes_way_for_the_built_in_one() {
        let saved = |so: serde_json::Value| -> BotSettings {
            let mut s = serde_json::to_value(BotSettings::default()).unwrap();
            s["builtins"]
                .as_array_mut()
                .unwrap()
                .retain(|b| b["name"] != "so");
            s["commands"].as_array_mut().unwrap().push(so);
            serde_json::from_value::<BotSettings>(s).unwrap().upgraded()
        };
        let old = serde_json::json!({"name": "so", "level": "moderator", "reply": OLD_SO});
        let up = saved(old.clone());
        assert!(up.commands.iter().all(|c| c.name != "so"));
        assert_eq!(up.builtin("so").unwrap().0.name, "so");
        assert_eq!(up.builtin("shoutout").unwrap().0.name, "so");

        let mine = saved(
            serde_json::json!({"name": "so", "level": "moderator", "reply": "Follow ${touser}!"}),
        );
        assert!(
            mine.builtin("so").is_none(),
            "a changed !so stays the streamer's"
        );
        let off = saved(
            serde_json::json!({"name": "so", "level": "moderator", "reply": OLD_SO, "enabled": false}),
        );
        assert!(off.commands.iter().any(|c| c.name == "so"));
        assert!(!BotSettings::default()
            .commands
            .iter()
            .any(|c| c.name == "so"));
    }

    #[test]
    fn durations_read_well() {
        assert_eq!(duration_words(40_000), "40 seconds");
        assert_eq!(duration_words(60_000), "1 minute");
        assert_eq!(duration_words(3_600_000), "1 hour");
        assert_eq!(duration_words(3_600_000 + 60_000), "1 hour 1 minute");
    }

    #[test]
    fn parsing_chat() {
        assert_eq!(
            parse("!SO @maple hi"),
            Some(("so".into(), vec!["@maple".into(), "hi".into()]))
        );
        assert_eq!(parse("  !lurk"), Some(("lurk".into(), vec![])));
        assert_eq!(parse("!🛒 2"), Some(("🛒".into(), vec!["2".into()])));
        assert_eq!(parse("hello !lurk"), None);
        assert_eq!(parse("!"), None);
        assert_eq!(parse("! lurk"), None);
    }

    #[test]
    fn suggestions_follow_edits_but_ignore_usage_and_score_changes() {
        let mut original = BotSettings {
            enabled: true,
            ..BotSettings::default()
        };
        original.counters.push(Counter {
            name: "wins".into(),
            label: "Wins".into(),
            value: 1,
            enabled: true,
        });
        let mut edited = original.clone();
        edited.commands[0].count += 1;
        edited.counters[0].value += 1;
        assert!(original.same_command_list(&edited));
        edited.counters[0].label.push('!');
        assert!(!original.same_command_list(&edited));
        edited = original.clone();
        edited.quotes.enabled = !edited.quotes.enabled;
        assert!(!original.same_command_list(&edited));
        edited = original.clone();
        edited.commands[0].aliases.push("brb".into());
        assert!(!original.same_command_list(&edited));
        edited = original.clone();
        edited.counters[0].enabled = false;
        assert!(!original.same_command_list(&edited));
    }

    #[test]
    fn settings_are_checked_and_counts_kept() {
        let mut stored = BotSettings::default();
        stored.commands[0].count = 41;
        let mut s = BotSettings::default();
        s.commands[0].count = 9999;
        s.commands[0].name = " !LURK ".into();
        s.commands[0].aliases = vec!["away".into(), "AWAY".into(), "lurk".into(), " ".into()];
        s.commands[0].cooldown = 99_999;
        s.builtins.clear();
        let ok = s.validated(&stored).unwrap();
        assert_eq!(ok.commands[0].name, "lurk");
        assert_eq!(ok.commands[0].aliases, vec!["away".to_string()]);
        assert_eq!(ok.commands[0].count, 41);
        assert_eq!(ok.commands[0].cooldown, MAX_COOLDOWN_S);
        assert_eq!(ok.find("AWAY"), Some(0));
        assert_eq!(ok.builtins.len(), builtins::BUILTINS.len());

        let bad = |f: &dyn Fn(&mut BotSettings)| {
            let mut s = BotSettings::default();
            f(&mut s);
            s.validated(&stored).is_err()
        };
        assert!(bad(&|s| s.commands[0].name = "two words".into()));
        assert!(bad(&|s| s.commands[0].name = "a-b".into()));
        assert!(!bad(&|s| s.commands[0].name = "🛒".into()));
        assert!(!bad(&|s| s.commands[0].name = "👋🏽hi".into()));
        assert!(!bad(&|s| s.commands[0].name = "🇨🇦".into()));
        assert!(bad(&|s| s.commands[0].name = "".into()));
        assert!(bad(&|s| {
            let mut two = s.commands[0].clone();
            two.name = "away".into();
            two.aliases = vec!["lurk".into()];
            s.commands.push(two);
        }));
        assert!(bad(&|s| s.commands[0].reply = "  ".into()));
        assert!(bad(&|s| s.commands[0].reply = "${what}".into()));
        assert!(bad(&|s| s.commands[0].reply = "${user".into()));
        assert!(bad(&|s| s.commands[0].reply = "x".repeat(501)));
        assert!(!bad(&|s| s.commands[0].reply = "${random.5-9} ${9}".into()));
    }

    fn timer(id: &str) -> Timer {
        Timer {
            id: id.into(),
            name: " Follow   reminder ".into(),
            message: "Enjoying ${channel}? Follow!".into(),
            interval: 2,
            lines: 500,
            live_only: true,
            enabled: true,
        }
    }

    #[test]
    fn timers_are_checked_and_numbered() {
        let stored = BotSettings {
            timers: vec![timer("t3")],
            ..Default::default()
        };
        let s = BotSettings {
            timers: vec![timer("t3"), timer("forged"), timer("t3")],
            ..Default::default()
        };
        let ok = s.validated(&stored).unwrap();
        let ids: Vec<&str> = ok.timers.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["t3", "t4", "t5"]);
        assert_eq!(ok.timers[0].name, "Follow reminder");
        assert_eq!(ok.timers[0].interval, MIN_INTERVAL_MIN);
        assert_eq!(ok.timers[0].lines, MAX_TIMER_LINES);

        let bad = |f: &dyn Fn(&mut Timer)| {
            let mut t = timer("");
            f(&mut t);
            let s = BotSettings {
                timers: vec![t],
                ..BotSettings::default()
            };
            s.validated(&stored).is_err()
        };
        assert!(bad(&|t| t.message = "Hi ${user}".into()));
        assert!(bad(&|t| t.message = " ".into()));
        assert!(bad(&|t| t.name = "".into()));
        assert!(!bad(
            &|t| t.message = "${uptime} ${random.1-3} ${commands}".into()
        ));
    }

    #[test]
    fn timers_wait_for_time_chat_and_going_live() {
        let mut t = timer("t1");
        t.interval = 10;
        t.lines = 5;
        assert_eq!(t.due_at(1_000, 5, true), Some(1_000 + 600_000));
        assert_eq!(t.due_at(1_000, 4, true), None, "needs chat");
        assert_eq!(t.due_at(1_000, 9, false), None, "offline");
        t.live_only = false;
        assert_eq!(t.due_at(1_000, 9, false), Some(601_000));
        t.enabled = false;
        assert_eq!(t.due_at(1_000, 9, true), None);
    }

    #[test]
    fn who_may_use_a_command_and_when() {
        let mut c = default_commands().remove(0);
        c.cooldown = 30;
        c.user_cooldown = 60;
        let now = 1_000_000;
        assert_eq!(allowed(&c, UserLevel::Everyone, now, None, None), Ok(()));
        assert_eq!(
            allowed(&c, UserLevel::Everyone, now, Some(now - 10_000), None),
            Err(Skip::Cooldown)
        );
        assert_eq!(
            allowed(&c, UserLevel::Everyone, now, Some(now - 31_000), None),
            Ok(())
        );
        assert_eq!(
            allowed(&c, UserLevel::Everyone, now, None, Some(now - 59_000)),
            Err(Skip::Cooldown)
        );
        assert_eq!(
            allowed(&c, UserLevel::Moderator, now, Some(now), Some(now)),
            Ok(())
        );
        c.level = UserLevel::Vip;
        assert_eq!(
            allowed(&c, UserLevel::Subscriber, now, None, None),
            Err(Skip::Level)
        );
        c.enabled = false;
        assert_eq!(
            allowed(&c, UserLevel::Broadcaster, now, None, None),
            Err(Skip::Off)
        );
    }
}
