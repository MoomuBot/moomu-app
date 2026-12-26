//! Chat stats for the public page at /c/{login}: how many messages a channel's
//! chat has sent, how fast it moves while live, the top chatters, the top
//! native and extension emotes and the top commands across all linked chats.
//!
//! Counting starts the first time a chat line arrives after this shipped. Test
//! events never count, lines the chat rules removed never count, and neither
//! does the bot.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

use crate::channel::ChannelDo;
use moomu_core::{Platform, StoredEvent};

pub(crate) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS chat_meta (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    since         INTEGER NOT NULL,
    total         INTEGER NOT NULL DEFAULT 0,
    live_messages INTEGER NOT NULL DEFAULT 0,
    live_ms       INTEGER NOT NULL DEFAULT 0,
    live_started  INTEGER
);
CREATE TABLE IF NOT EXISTS chat_users (
    user_id  TEXT PRIMARY KEY,
    login    TEXT NOT NULL,
    name     TEXT NOT NULL,
    messages INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chat_users_top ON chat_users(messages);
CREATE INDEX IF NOT EXISTS chat_users_twitch_login ON chat_users(login COLLATE NOCASE)
    WHERE instr(user_id, ':') = 0;
CREATE TABLE IF NOT EXISTS chat_emotes (
    provider TEXT NOT NULL,
    id       TEXT NOT NULL,
    name     TEXT NOT NULL,
    uses     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, id)
);
CREATE INDEX IF NOT EXISTS chat_emotes_top ON chat_emotes(provider, uses DESC, name);
CREATE TABLE IF NOT EXISTS chat_commands (
    name TEXT PRIMARY KEY,
    uses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chat_commands_top ON chat_commands(uses DESC, name);
CREATE TABLE IF NOT EXISTS chat_hashtags (
    name TEXT PRIMARY KEY,
    uses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chat_hashtags_top ON chat_hashtags(uses DESC, name);
CREATE TABLE IF NOT EXISTS chat_se (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    at   INTEGER NOT NULL,
    body TEXT NOT NULL
)
"#;

/// Chat bots that StreamElements counted as chatters. Left off the lists.
const BOTS: &[&str] = &[
    "streamelements",
    "nightbot",
    "fossabot",
    "moobot",
    "moomubot",
    "wizebot",
    "streamlabs",
    "soundalerts",
    "sery_bot",
    "botrixoficial",
    "kofistreambot",
];

/// How often a channel tells the directory its total, for the top list.
const REPORT_MS: f64 = 60_000.0;

/// How long the channel's third party emote list is trusted.
const EMOTES_KEEP_MS: f64 = 3_600_000.0;
/// Rows per list on the page.
const TOP: i64 = 10;
const TOP_CHATTERS: i64 = 25;

type Dictionary = HashMap<String, (String, String)>;
pub(crate) struct Catalog {
    owner: String,
    loaded: f64,
    names: Rc<Dictionary>,
}
pub(crate) type EmoteMap = RefCell<Option<HashMap<&'static str, Catalog>>>;

#[derive(Clone, Copy, Deserialize)]
pub(crate) struct SourceTotals {
    kick: f64,
    twitch: f64,
    youtube: f64,
}

#[derive(Deserialize)]
struct MetaRow {
    since: f64,
    total: f64,
    live_messages: f64,
    live_ms: f64,
    live_started: Option<f64>,
}

fn emote_url(provider: &str, id: &str) -> String {
    match provider {
        "kick" => moomu_core::kick::emote_url(id),
        "twitch" => format!("https://static-cdn.jtvnw.net/emoticons/v2/{id}/default/dark/2.0"),
        "youtube" => crate::chat_assets::youtube_image(id).unwrap_or_default(),
        "7tv" => format!("https://cdn.7tv.app/emote/{id}/2x.webp"),
        "bttv" => format!("https://cdn.betterttv.net/emote/{id}/2x.webp"),
        "ffz" => format!("https://cdn.frankerfacez.com/emote/{id}/2"),
        _ => String::new(),
    }
}

type CountedEmote = (String, String, String);

fn kick_emotes(e: &moomu_core::Event) -> impl Iterator<Item = (&str, &str, usize)> {
    let native = e
        .chat
        .as_ref()
        .filter(|_| e.platform == Platform::Kick)
        .map_or(&[][..], |chat| chat.emotes.as_slice());
    // Kick normalizes repeated emotes to a single name/URL pair. Count
    // actual occurrences from the raw codes or position spans, while
    // excluding those names from extension-token matching.
    native.iter().filter_map(move |emote| {
        let id = emote
            .url
            .strip_prefix("https://files.kick.com/emotes/")
            .and_then(|s| s.strip_suffix("/fullsize"))
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))?;
        let tag = format!("[emote:{id}:{}]", emote.text);
        let tags = e.raw["content"]
            .as_str()
            .unwrap_or_default()
            .matches(&tag)
            .count();
        let positions = e.raw["emotes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| {
                m["emote_id"].as_str() == Some(id)
                    || m["emote_id"].as_u64().is_some_and(|n| n.to_string() == id)
            })
            .filter_map(|m| m["positions"].as_array())
            .map(Vec::len)
            .sum::<usize>();
        // Some payloads describe the same occurrence using both forms.
        Some((id, emote.text.as_str(), tags.max(positions).max(1)))
    })
}

pub(crate) fn kick_emote_count(e: &moomu_core::Event) -> usize {
    kick_emotes(e).map(|(_, _, n)| n).sum()
}

fn message_parts(e: &moomu_core::Event) -> (Vec<CountedEmote>, Vec<String>) {
    let mut found = Vec::new();
    let mut words = Vec::new();
    if e.platform == Platform::Twitch {
        if let Some(fragments) = e.raw["message"]["fragments"].as_array() {
            for f in fragments {
                let text = f["text"].as_str().unwrap_or_default();
                match (f["type"].as_str(), f["emote"]["id"].as_str()) {
                    (Some("emote"), Some(id)) => {
                        found.push(("twitch".into(), id.into(), text.into()))
                    }
                    (Some("text"), _) => words.extend(text.split_whitespace().map(String::from)),
                    _ => {}
                }
            }
            return (found, words);
        }
    }
    let message = e.message.as_deref().unwrap_or_default();
    let native = e
        .chat
        .as_ref()
        .filter(|_| e.platform == Platform::Kick)
        .map_or(&[][..], |chat| chat.emotes.as_slice());
    for (id, name, n) in kick_emotes(e) {
        for _ in 0..n.min(50 - found.len()) {
            found.push(("kick".into(), id.to_string(), name.to_owned()));
        }
        if found.len() == 50 {
            break;
        }
    }
    words.extend(
        message
            .split_whitespace()
            .filter(|word| !native.iter().any(|m| m.text == *word))
            .map(String::from),
    );
    (found, words)
}

fn count_word(p: Platform, word: &str, map: &Dictionary, found: &mut Vec<CountedEmote>) {
    if found.len() >= 50 {
        return;
    }
    if let Some((provider, id)) = map.get(word) {
        found.push((provider.clone(), id.clone(), word.into()));
    } else if p == Platform::Youtube && word.contains(':') && !word.contains("://") {
        // YouTube shortcuts can be adjacent to punctuation or one another.
        // Membership and unknown shortcuts stay text.
        let mut open = None;
        for (end, _) in word.match_indices(':') {
            if let Some(start) = open {
                let code = &word[start..=end];
                if let Some((provider, id)) = map.get(code).filter(|(p, _)| p == "youtube") {
                    found.push((provider.clone(), id.clone(), code.into()));
                    if found.len() >= 50 {
                        break;
                    }
                    open = None;
                    continue;
                }
            }
            open = Some(end);
        }
    }
}

impl ChannelDo {
    fn chat_meta(&self) -> Result<Option<MetaRow>> {
        Ok(self
            .sql
            .exec(
                "SELECT since, total, live_messages, live_ms, live_started FROM chat_meta WHERE id = 1",
                None,
            )?
            .to_array::<MetaRow>()?
            .into_iter()
            .next())
    }

    /// The stream went live or offline: keeps the live time that messages
    /// per second is worked out over.
    pub(crate) fn chat_stream(&self, raw_type: &str, at: i64) -> Result<()> {
        match raw_type {
            "stream.online" => {
                self.sql.exec(
                    "UPDATE chat_meta SET live_started = ? WHERE id = 1",
                    vec![(at as f64).into()],
                )?;
            }
            "stream.offline" => {
                self.sql.exec(
                    "UPDATE chat_meta SET live_ms = live_ms + MAX(0, ? - live_started), live_started = NULL
                     WHERE id = 1 AND live_started IS NOT NULL",
                    vec![(at as f64).into()],
                )?;
            }
            _ => {}
        }
        Ok(())
    }

    async fn emote_names(&self, p: Platform, user_id: &str) -> Rc<Dictionary> {
        let now = Date::now().as_millis() as f64;
        if let Some(catalog) = self
            .emote_map
            .borrow()
            .as_ref()
            .and_then(|m| m.get(p.as_str()))
        {
            if catalog.owner == user_id && now - catalog.loaded < EMOTES_KEEP_MS {
                return Rc::clone(&catalog.names);
            }
        }
        let all = crate::chat_assets::build_for(&self.env, p, user_id).await;
        let mut map = HashMap::new();
        if let Some(e) = all["emotes"].as_object() {
            for (name, v) in e {
                if let (Some(p), Some(id)) = (v["provider"].as_str(), v["id"].as_str()) {
                    map.insert(name.clone(), (p.to_string(), id.to_string()));
                }
            }
        }
        let names = Rc::new(map);
        self.emote_map
            .borrow_mut()
            .get_or_insert_with(HashMap::new)
            .insert(
                p.as_str(),
                Catalog {
                    owner: user_id.into(),
                    loaded: now,
                    names: Rc::clone(&names),
                },
            );
        names
    }

    /// Counts one chat line. Called after the bot had its turn, so replies
    /// never wait on the emote lists. Problems are logged, never raised.
    pub(crate) async fn count_chat(&self, line: &StoredEvent, command: Option<String>) {
        if let Err(e) = self.count_chat_inner(line, command).await {
            console_error!("Chat stats could not be counted: {e}");
        }
    }

    async fn count_chat_inner(&self, line: &StoredEvent, command: Option<String>) -> Result<()> {
        let e = &line.event;
        if e.id.starts_with("moomu:test:") {
            return Ok(());
        }
        let Some(actor) = e.actor.as_ref() else {
            return Ok(());
        };
        let Some(account) = self.linked(e.platform)? else {
            return Ok(());
        };
        let bot = if e.platform == Platform::Twitch {
            let from = crate::bot::sender(&self.env, &account.id);
            actor.id == from.id && from.kind == "moomu"
        } else {
            e.chat
                .as_ref()
                .is_some_and(|chat| chat.badges.iter().any(|b| b.kind == "bot"))
        };
        if bot
            || (actor.id == e.platform.user_id(&account.id) || e.platform == Platform::Kick)
                && e.message.as_ref().is_some_and(|m| {
                    self.is_echo(e.platform, m, line.received_at)
                        .unwrap_or(false)
                })
        {
            return Ok(());
        }
        let now = line.received_at as f64;
        if self.chat_meta()?.is_none() {
            let live = self.uptime_ms()?.is_some().then_some(now);
            self.sql.exec(
                "INSERT INTO chat_meta (id, since, live_started) VALUES (1, ?, ?)",
                vec![now.into(), live.into()],
            )?;
        }
        self.sql.exec(
            "UPDATE chat_meta SET total = total + 1,
               live_messages = live_messages + (CASE WHEN live_started IS NULL THEN 0 ELSE 1 END)
             WHERE id = 1",
            None,
        )?;
        self.sql.exec(
            "INSERT INTO chat_users (user_id, login, name, messages) VALUES (?, ?, ?, 1)
             ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, name = excluded.name,
               messages = messages + 1",
            vec![
                actor.id.as_str().into(),
                actor.login.as_str().into(),
                actor.display_name.as_str().into(),
            ],
        )?;
        if let Some(mut totals) = self.chat_sources.get() {
            match e.platform {
                Platform::Kick => totals.kick += 1.0,
                Platform::Twitch => totals.twitch += 1.0,
                Platform::Youtube => totals.youtube += 1.0,
                _ => {}
            }
            self.chat_sources.set(Some(totals));
        }
        if let Some(name) = command {
            self.sql.exec(
                "INSERT INTO chat_commands (name, uses) VALUES (?, 1)
                 ON CONFLICT(name) DO UPDATE SET uses = uses + 1",
                vec![name.into()],
            )?;
        }

        let (mut found, words) = message_parts(e);
        for w in &words {
            if let Some(tag) = w.strip_prefix('#') {
                let tag: String = tag
                    .trim_end_matches(|c: char| !c.is_alphanumeric())
                    .to_lowercase();
                if !tag.is_empty() && tag.len() <= 50 {
                    self.sql.exec(
                        "INSERT INTO chat_hashtags (name, uses) VALUES (?, 1)
                         ON CONFLICT(name) DO UPDATE SET uses = uses + 1",
                        vec![tag.into()],
                    )?;
                }
            }
        }
        if !words.is_empty() {
            let map = self.emote_names(e.platform, &account.id).await;
            for w in words {
                count_word(e.platform, &w, &map, &mut found);
            }
        }
        // Repeats in the same message should cost one SQL write.
        let mut counts = HashMap::new();
        for key in found.into_iter().take(50) {
            *counts.entry(key).or_insert(0.0) += 1.0;
        }
        for ((provider, id, name), uses) in counts {
            if id.is_empty() || id.len() > 64 || name.len() > 100 {
                continue;
            }
            self.sql.exec(
                "INSERT INTO chat_emotes (provider, id, name, uses) VALUES (?, ?, ?, ?)
                 ON CONFLICT(provider, id) DO UPDATE SET name = excluded.name, uses = uses + excluded.uses",
                vec![provider.into(), id.into(), name.into(), uses.into()],
            )?;
        }
        if now - self.chat_reported.get() > REPORT_MS {
            self.chat_reported.set(now);
            self.report_chat_total().await?;
        }
        Ok(())
    }

    fn se_snapshot(&self) -> Result<Option<moomu_core::import::SeChatStats>> {
        #[derive(Deserialize)]
        struct Row {
            body: String,
        }
        Ok(self
            .sql
            .exec("SELECT body FROM chat_se WHERE id = 1", None)?
            .to_array::<Row>()?
            .into_iter()
            .next()
            .and_then(|r| serde_json::from_str(&r.body).ok()))
    }

    /// Replace just the historical snapshot. Replaying an export never
    /// removes a live row, resets a session or adds the same baseline twice.
    pub(crate) async fn import_chat_stats(
        &self,
        se: &moomu_core::import::SeChatStats,
    ) -> Result<()> {
        let now = Date::now().as_millis() as f64;
        self.sql.exec(
            "INSERT OR REPLACE INTO chat_se (id, at, body) VALUES (1, ?, ?)",
            vec![now.into(), serde_json::to_string(se)?.into()],
        )?;
        self.report_chat_total().await
    }

    /// Tells the directory this channel's message total, for the list of top
    /// streamers on /c.
    async fn report_chat_total(&self) -> Result<()> {
        let Some(key) = self.key().filter(|k| crate::valid_key(k)) else {
            return Ok(());
        };
        let Some((p, id)) = key
            .split_once(':')
            .and_then(|(label, id)| Platform::parse(label).map(|p| (p, id)))
        else {
            return Ok(());
        };
        let Some(account) = self.linked(p)?.filter(|a| a.id == id) else {
            return Ok(());
        };
        let Some(login) = crate::public_login(&account.login).or_else(|| {
            self.channel_login()
                .ok()
                .flatten()
                .and_then(|v| crate::public_login(&v))
        }) else {
            return Ok(());
        };
        let name = if account.name.is_empty() {
            self.channel_name()?
        } else {
            account.name
        };
        let total = self.chat_meta()?.map_or(0.0, |m| m.total)
            + self.se_snapshot()?.map_or(0, |s| s.total) as f64;
        let dir = self
            .env
            .durable_object("DIRECTORY")?
            .get_by_name("directory")?;
        crate::auth::post(
            &dir,
            "/chat/report",
            &json!({ "channel": key, "login": login, "name": name, "avatar":account.avatar, "total": total }),
        )
        .await?;
        Ok(())
    }

    /// `GET /public/chatstats`: everything the chat stats page shows, with
    /// StreamElements' imported stats added in.
    pub(crate) fn chat_stats(&self) -> Result<Value> {
        #[derive(Deserialize)]
        struct UserRow {
            user_id: String,
            login: String,
            name: String,
            messages: f64,
        }
        #[derive(Deserialize)]
        struct EmoteRow {
            id: String,
            name: String,
            uses: f64,
        }
        #[derive(Deserialize)]
        struct NameRow {
            name: String,
            uses: f64,
        }
        let now = Date::now().as_millis() as f64;
        let meta = self.chat_meta()?;
        let se = self.se_snapshot()?.unwrap_or_default();
        // Match historical Twitch counts before ranking. Fetch candidates
        // outside the native top 100 too, since a small live count plus its
        // history may qualify. Names are never used to link wallets.
        let mut history = HashMap::<String, i64>::new();
        for (login, n) in &se.chatters {
            let key = login.trim().trim_start_matches('@').to_ascii_lowercase();
            if !key.is_empty() && *n > 0 {
                let value = history.entry(key).or_default();
                *value = (*value).max(*n);
            }
        }
        let top =
            "SELECT user_id,login,name,messages FROM chat_users ORDER BY messages DESC LIMIT 100";
        let rows = if history.is_empty() {
            self.sql.exec(top, None)?
        } else {
            self.sql.exec(&format!(
                "WITH candidates AS ({top})
                 SELECT * FROM candidates
                 UNION SELECT user_id,login,name,messages FROM chat_users
                    WHERE user_id IN (SELECT value FROM json_each(?1))
                 UNION SELECT user_id,login,name,messages FROM chat_users
                    WHERE instr(user_id, ':') = 0 AND login COLLATE NOCASE IN (SELECT value FROM json_each(?2))"
            ),vec![serde_json::to_string(&se.twitch_ids)?.into(),
                    serde_json::to_string(&history.keys().collect::<Vec<_>>())?.into()])?
        };
        let mut users = HashMap::new();
        let mut aliases = HashMap::<String, Option<String>>::new();
        for row in rows.to_array::<UserRow>()? {
            if Platform::of_user_id(&row.user_id) == Platform::Twitch {
                aliases
                    .entry(row.login.to_ascii_lowercase())
                    .and_modify(|id| *id = None)
                    .or_insert_with(|| Some(row.user_id.clone()));
            }
            users.insert(row.user_id.clone(), row);
        }
        let mut chatters = Vec::new();
        for (login, messages) in history {
            // On older snapshots only an unambiguous Twitch login is eligible.
            // Never assign a known ID to a subsequent owner of the login.
            let id = se
                .twitch_ids
                .get(&login)
                .or_else(|| aliases.get(&login)?.as_ref());
            if let Some(row) = id.and_then(|id| users.get_mut(id)) {
                row.messages += messages as f64;
            } else {
                chatters.push((login.clone(), login, messages as f64, Platform::Twitch));
            }
        }
        chatters.extend(users.into_values().map(|r| {
            (
                r.login,
                r.name,
                r.messages,
                Platform::of_user_id(&r.user_id),
            )
        }));
        chatters.retain(|(l, _, _, _)| !BOTS.contains(&l.to_ascii_lowercase().as_str()));
        chatters.sort_by(|a, b| {
            b.2.total_cmp(&a.2)
                .then(a.1.cmp(&b.1))
                .then(a.3.as_str().cmp(b.3.as_str()))
                .then(a.0.cmp(&b.0))
        });
        chatters.truncate(TOP_CHATTERS as usize);

        // Read historical counts in one pass when a channel first receives
        // a stats request. Keep them current while this object stays awake.
        let counts = match self.chat_sources.get() {
            Some(counts) => counts,
            None => {
                let counts = self
                    .sql
                    .exec(
                        "SELECT TOTAL(messages) FILTER (WHERE user_id LIKE 'kick:%') AS kick,
                            TOTAL(messages) FILTER (WHERE instr(user_id, ':') = 0) AS twitch,
                            TOTAL(messages) FILTER (WHERE user_id LIKE 'youtube:%') AS youtube
                       FROM chat_users",
                        None,
                    )?
                    .one::<SourceTotals>()?;
                self.chat_sources.set(Some(counts));
                counts
            }
        };
        let sources: Vec<Value> = [
            (Platform::Kick, counts.kick),
            (Platform::Twitch, counts.twitch + se.total as f64),
            (Platform::Youtube, counts.youtube),
        ]
        .into_iter()
        .filter(|(_, messages)| *messages > 0.0)
        .map(|(platform, messages)| json!({ "platform": platform, "messages": messages }))
        .collect();
        // The (provider, uses, name) index can stop at ten rows per provider.
        // When a provider has imports, add its counts before taking the top.
        let mut emotes = serde_json::Map::new();
        for provider in ["kick", "twitch", "youtube", "7tv", "bttv", "ffz"] {
            let mut entries: HashMap<String, (String, f64)> = se
                .emotes
                .iter()
                .filter(|(p, _, _, _)| p == provider)
                .map(|(_, id, name, uses)| (id.clone(), (name.clone(), *uses as f64)))
                .collect();
            let query = if entries.is_empty() {
                "SELECT id, name, uses FROM chat_emotes WHERE provider = ?
                 ORDER BY uses DESC, name LIMIT 10"
            } else {
                "SELECT id, name, uses FROM chat_emotes WHERE provider = ?"
            };
            for row in self
                .sql
                .exec(query, vec![provider.into()])?
                .to_array::<EmoteRow>()?
            {
                entries.entry(row.id).or_insert((row.name, 0.0)).1 += row.uses;
            }
            let mut list: Vec<_> = entries.into_iter().collect();
            list.sort_by(|(a, (an, ac)), (b, (bn, bc))| {
                bc.total_cmp(ac).then(an.cmp(bn)).then(a.cmp(b))
            });
            let rows = list.into_iter().take(TOP as usize).map(|(id, (name, uses))| {
                json!({ "id": id, "name": name, "uses": uses, "url": emote_url(provider, &id) })
            }).collect();
            emotes.insert(provider.to_string(), Value::Array(rows));
        }

        let merged = |table: &str, from_se: &[(String, i64)]| -> Result<Vec<Value>> {
            let mut m: HashMap<String, f64> = from_se
                .iter()
                .map(|(n, a)| (n.clone(), *a as f64))
                .collect();
            for r in self
                .sql
                .exec(
                    &format!(
                        "SELECT name, uses FROM {table} {}",
                        if from_se.is_empty() {
                            "ORDER BY uses DESC, name LIMIT 10"
                        } else {
                            ""
                        }
                    ),
                    None,
                )?
                .to_array::<NameRow>()?
            {
                *m.entry(r.name).or_default() += r.uses;
            }
            let mut v: Vec<(String, f64)> = m.into_iter().collect();
            v.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
            Ok(v.into_iter()
                .take(TOP as usize)
                .map(|(name, uses)| json!({ "name": name, "uses": uses }))
                .collect())
        };

        let (since, total, per_second) = match &meta {
            Some(m) => {
                let live_ms = m.live_ms + m.live_started.map_or(0.0, |s| (now - s).max(0.0));
                let rate = if live_ms >= 60_000.0 {
                    Some(m.live_messages / (live_ms / 1000.0))
                } else {
                    None
                };
                (Some(m.since), m.total, rate)
            }
            None => (None, 0.0, None),
        };
        Ok(json!({
            "since": since.filter(|_| se.total == 0),
            "total": total + se.total as f64,
            "perSecond": per_second,
            "live": meta.as_ref().is_some_and(|m| m.live_started.is_some()),
            "sources": sources,
            "chatters": chatters.into_iter().map(|(login, name, messages, platform)| json!({ "login": login, "name": name, "messages": messages, "platform":platform })).collect::<Vec<_>>(),
            "emotes": emotes,
            "commands": merged("chat_commands", &se.commands)?,
            "hashtags": merged("chat_hashtags", &se.hashtags)?,
        }))
    }

    /// The command a chat line used, by its main name, when it is one the bot
    /// knows: the streamer's own, a built-in, a counter or a points game.
    pub(crate) fn chat_command(&self, text: Option<&str>) -> Option<String> {
        let (trigger, _) = moomu_core::bot::parse(text?)?;
        let settings = self.bot_settings().ok()?;
        if let Some(i) = settings.find(&trigger) {
            return Some(settings.commands[i].name.clone());
        }
        if let Some((b, _)) = settings.builtin(&trigger) {
            return Some(b.name.to_string());
        }
        if settings.counter(&trigger).is_some()
            || moomu_core::games::TRIGGERS.contains(&trigger.as_str())
        {
            return Some(trigger);
        }
        None
    }

    /// Whether viewers can tip right now.
    pub(crate) fn tips_open(&self) -> Result<bool> {
        Ok(crate::tips::platform_ready(&self.env)
            && self.tip_settings()?.enabled
            && self.stripe_account()?.is_some_and(|a| a.ready(&self.env)))
    }

    /// `GET /public/profile`: which parts of the channel page have something
    /// to show.
    pub(crate) async fn public_profile(&self) -> Result<Value> {
        let tips = self.tips_open()?;
        let platforms = self.platforms_public()?;
        Ok(json!({
            "bot": self.public_commands()?.is_some(),
            "points": self.loyalty_settings()?.enabled,
            "cover": self.channel_cover()?,
            "avatar": self.channel_picture()?,
            "games": self.page_games_on()?,
            "schedule": self.published_schedule()?,
            "tips": tips,
            "live": platforms.iter().any(|p| p["live"] == true),
            // Enabled streaming destinations only.
            "platforms": platforms,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kick_counts_each_occurrence_once_even_when_the_payload_has_both_forms() {
        for (content, width) in [
            ("[emote:123:Fish] [emote:123:Fish] hello", 16),
            ("Fish Fish hello", 4),
        ] {
            let event = moomu_core::kick::parse(
                "chat.message.sent",
                &json!({
                    "content":content,
                    "sender":{"user_id":15,"username":"Viewer"},
                    "emotes":[{"emote_id":123,"positions":[{"s":0,"e":width-1},{"s":width+1,"e":2*width}]}],
                }),
                "kick:1",
                "1",
                "2026-01-01T00:00:00Z",
            ).unwrap();
            let (found, words) = message_parts(&event);
            assert_eq!(kick_emote_count(&event), 2);
            assert_eq!(found, vec![("kick".into(), "123".into(), "Fish".into()); 2]);
            assert_eq!(words, ["hello"]);
        }
    }

    #[test]
    fn youtube_shortcuts_can_be_adjacent_but_do_not_claim_other_platforms_or_urls() {
        let map = Dictionary::from([
            (":yt:".into(), ("youtube".into(), "yt".into())),
            ("Wave".into(), ("7tv".into(), "abc".into())),
        ]);
        let mut found = Vec::new();
        count_word(Platform::Kick, "hi:yt:!", &map, &mut found);
        count_word(
            Platform::Youtube,
            "https://example.test/:yt:/",
            &map,
            &mut found,
        );
        count_word(Platform::Youtube, "😀:yt::unknown::yt:!", &map, &mut found);
        assert_eq!(
            found,
            vec![("youtube".into(), "yt".into(), ":yt:".into()); 2]
        );
        count_word(Platform::Youtube, "Wave", &map, &mut found);
        assert_eq!(found[2].0, "7tv");
        count_word(Platform::Youtube, &":yt:".repeat(60), &map, &mut found);
        assert_eq!(found.len(), 50);
    }
}
