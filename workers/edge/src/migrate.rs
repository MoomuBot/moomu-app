//! `POST .../import/other`: bring commands, points, watch time and past tips
//! over from Nightbot, Fossabot, Streamlabs or a file exported from any
//! other bot (see `moomu_core::migrate`). StreamElements has its own route
//! in `import`.
//!
//! Nightbot and Fossabot publish each channel's commands, so those need
//! only the channel name. Everything else comes from a file the dashboard
//! reads in the browser and sends here as rows.

use moomu_core::bot::Command;
use moomu_core::event::{Actor, Platform};
use moomu_core::import::Skipped;
use moomu_core::migrate::{
    add_commands, clean_login, fossabot_channel, fossabot_commands, nightbot_channel,
    nightbot_commands, Incoming, FOSSABOT_API, MAX_FILE_ROWS, NIGHTBOT_API,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use worker::*;

use crate::channel::ChannelDo;
use crate::twitch_api::App;

#[derive(Deserialize)]
pub(crate) struct MigrateRequest {
    /// `preview` or `apply` for the review flow. Existing clients can still
    /// use `nightbot`, `fossabot` or `file` directly.
    source: String,
    /// For source "preview", the actual source. Older deployed workers
    /// reject an unknown source instead of accidentally applying a preview.
    #[serde(default)]
    preview: Option<String>,
    #[serde(default, rename = "viewerPlatform")]
    viewer_platform: Option<Platform>,
    /// The service's name, for the dashboard's words and point reasons.
    #[serde(default)]
    label: String,
    /// The channel's name on Nightbot or Fossabot.
    #[serde(default)]
    login: String,
    #[serde(default)]
    commands: Vec<Incoming>,
    #[serde(default)]
    points: Vec<LoginNumber>,
    #[serde(default)]
    watchtime: Vec<LoginNumber>,
    #[serde(default)]
    tips: Vec<PastTip>,
}

#[derive(Deserialize)]
struct LoginNumber {
    login: String,
    #[serde(default, rename = "userId")]
    user_id: String,
    n: f64,
}

impl LoginNumber {
    fn valid(&self, platform: Platform) -> bool {
        let id = self.user_id.as_str();
        let name = self.login.trim();
        !name.is_empty()
            && name.chars().count() <= 100
            && !name.contains(char::is_control)
            && (1.0..=9_007_199_254_740_991.0).contains(&self.n)
            && match platform {
                Platform::Twitch => clean_login(name).is_some(),
                Platform::Kick => !id.starts_with(['0', '+']) && id.parse::<u64>().is_ok(),
                Platform::Youtube => {
                    id.len() == 24
                        && id.starts_with("UC")
                        && id
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                }
                _ => false,
            }
    }
}

#[derive(Deserialize)]
struct PastTip {
    #[serde(default)]
    name: String,
    amount: f64,
    /// Unix milliseconds.
    at: f64,
}

#[derive(Deserialize)]
struct MaybeRow {
    v: Option<f64>,
}

#[derive(Serialize, Default)]
pub(crate) struct MigrateResult {
    commands: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    prepared: Vec<Command>,
    points: usize,
    watchtime: usize,
    tips: usize,
    skipped: Vec<Skipped>,
}

fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

async fn get_json(url: &str, headers: &[(&str, &str)]) -> Result<(u16, Value)> {
    let h = Headers::new();
    h.set("Accept", "application/json")?;
    h.set("User-Agent", "Moomu import (+https://moomu.live)")?;
    for (k, v) in headers {
        h.set(k, v)?;
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Get).with_headers(h);
    let mut res = Fetch::Request(Request::new_with_init(url, &init)?)
        .send()
        .await?;
    let status = res.status_code();
    let text = res.text().await?;
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// Commands a channel has on Nightbot or Fossabot, or words for the
/// dashboard when they cannot be read.
async fn public_commands(
    source: &str,
    login: &str,
) -> Result<std::result::Result<Vec<Incoming>, String>> {
    let (name, found, list) = match source {
        "nightbot" => {
            let (s, ch) = get_json(&format!("{NIGHTBOT_API}/channels/t/{login}"), &[]).await?;
            let id = nightbot_channel(&ch).filter(|_| s == 200);
            let Some(id) = id else {
                return Ok(Err(format!("Nightbot has no channel named {login}.")));
            };
            let (s, v) = get_json(
                &format!("{NIGHTBOT_API}/commands"),
                &[("Nightbot-Channel", &id)],
            )
            .await?;
            ("Nightbot", s == 200, nightbot_commands(&v))
        }
        _ => {
            let (s, ch) =
                get_json(&format!("{FOSSABOT_API}/channels/by-slug/{login}"), &[]).await?;
            let id = fossabot_channel(&ch).filter(|_| s == 200);
            let Some(id) = id else {
                return Ok(Err(format!("Fossabot has no channel named {login}.")));
            };
            let (s, v) = get_json(&format!("{FOSSABOT_API}/channels/{id}/commands"), &[]).await?;
            ("Fossabot", s == 200, fossabot_commands(&v))
        }
    };
    if !found {
        return Ok(Err(format!(
            "{name} did not send the commands. Try again in a minute."
        )));
    }
    Ok(Ok(list))
}

impl ChannelDo {
    /// Run the import. `Err` holds words for the dashboard.
    pub(crate) async fn import_other(
        &self,
        mut r: MigrateRequest,
    ) -> Result<std::result::Result<MigrateResult, String>> {
        let preview = r.source == "preview";
        let reviewed = preview || r.source == "apply";
        if preview {
            r.source = r.preview.take().unwrap_or_default();
        } else if r.preview.is_some() {
            return Ok(Err("Use the preview source to review an import".into()));
        } else if reviewed {
            // Apply exactly the chosen rows, never fetch the source again.
            r.source = "file".into();
        }
        let label = match r.source.as_str() {
            "nightbot" => "Nightbot".to_string(),
            "fossabot" => "Fossabot".to_string(),
            "file" => r.label.trim().chars().take(30).collect::<String>(),
            _ => return Ok(Err("Choose a service to bring things over from".into())),
        };
        let label = if label.is_empty() {
            "your old bot".to_string()
        } else {
            label
        };
        if r.source != "file" {
            let Some(login) = clean_login(&r.login) else {
                return Ok(Err(format!("Type your channel name on {label}")));
            };
            match public_commands(&r.source, &login).await? {
                Ok(list) => r.commands = list,
                Err(e) => return Ok(Err(e)),
            }
            if r.commands.is_empty() {
                return Ok(Err(format!("{label} has no commands for {login}.")));
            }
        }
        let rows = r.commands.len() + r.points.len() + r.watchtime.len() + r.tips.len();
        if rows == 0 {
            return Ok(Err("There was nothing to bring over in that file".into()));
        }
        if rows > MAX_FILE_ROWS * 3
            || [
                r.commands.len(),
                r.points.len(),
                r.watchtime.len(),
                r.tips.len(),
            ]
            .into_iter()
            .any(|n| n > MAX_FILE_ROWS)
        {
            return Ok(Err(format!("That is more than Moomu reads at once. Split it into files of up to {MAX_FILE_ROWS} rows.")));
        }
        // Older dashboards only imported Twitch logins. Never send another
        // platform's names to Twitch, even if the creator linked both.
        let platform = r.viewer_platform.unwrap_or(Platform::Twitch);
        if !r.points.is_empty() || !r.watchtime.is_empty() {
            if !Platform::SWITCHABLE.contains(&platform) || self.linked(platform)?.is_none() {
                return Ok(Err(
                    "Choose a linked viewer platform for points and watch time".into(),
                ));
            }
            if r.points
                .iter()
                .chain(&r.watchtime)
                .any(|row| !row.valid(platform))
            {
                return Ok(Err(format!(
                    "Check the {} viewer names, IDs and amounts before importing",
                    platform.label()
                )));
            }
        }
        let mut out = MigrateResult::default();
        if reviewed {
            // The editor allows intentionally replacing a built-in. A bulk
            // import must never silently shadow it, even through an alias.
            r.commands.retain(|cmd| {
                let conflict = std::iter::once(&cmd.name)
                    .chain(&cmd.aliases)
                    .map(|s| s.trim().trim_start_matches('!').to_lowercase())
                    .find(|name| moomu_core::builtins::builtin(name).is_some());
                if let Some(name) = conflict {
                    out.skipped.push(Skipped {
                        what: format!("!{}", cmd.name.trim().trim_start_matches('!')),
                        why: format!(
                            "!{name} is built in. Rename it or remove the alias before importing."
                        ),
                    });
                    return false;
                }
                true
            });
        }
        if !r.commands.is_empty() {
            let mut settings = self.bot_settings()?;
            let existing = settings.commands.len();
            let (n, skipped) = add_commands(&mut settings, &r.commands);
            out.commands = n;
            out.skipped.extend(skipped);
            if preview {
                out.prepared = settings.commands.split_off(existing);
            } else if n > 0 {
                self.save_bot_settings(&settings)?;
            }
        }
        // No writes and no remote viewer lookups during review. Points,
        // minutes and tips are checked against current values on apply.
        if preview {
            return Ok(Ok(out));
        }
        if !r.points.is_empty() {
            let now = Date::now().as_millis() as i64;
            let reason = format!("Imported from {label}");
            let users = self.import_viewers(platform, &r.points).await?;
            let ids: Vec<_> = users.iter().map(|(who, _)| who.id.clone()).collect();
            self.sync_wallets(&ids).await?;
            for (who, points) in users {
                let have = self.viewer(&who.id)?.map_or(0, |v| v.balance);
                if points > have {
                    self.credit(&who, points - have, &reason, now)?;
                    out.points += 1;
                }
            }
            let missing = r.points.len().saturating_sub(out.points);
            if missing > 0 {
                out.skipped.push(Skipped {
                    what: format!("Points for {}", plural(missing, "viewer")),
                    why: "Duplicate, unknown viewer or already as many points in Moomu".into(),
                });
            }
        }
        if !r.watchtime.is_empty() {
            for (who, minutes) in self.import_viewers(platform, &r.watchtime).await? {
                if self.add_watch(&who, minutes, true)? {
                    out.watchtime += 1;
                }
            }
            let missing = r.watchtime.len().saturating_sub(out.watchtime);
            if missing > 0 {
                out.skipped.push(Skipped {
                    what: format!("Watch time for {}", plural(missing, "viewer")),
                    why: "Duplicate, unknown viewer or already as much watch time in Moomu".into(),
                });
            }
        }
        if !r.tips.is_empty() {
            // Only tips from before Moomu's first event, so none counts twice.
            let now = Date::now().as_millis() as i64;
            let cutoff = self
                .sql
                .exec("SELECT MIN(received_at) AS v FROM events", None)?
                .to_array::<MaybeRow>()?
                .first()
                .and_then(|x| x.v)
                .map_or(now, |v| v as i64);
            let mut late = 0;
            for t in r.tips.iter().take(MAX_FILE_ROWS) {
                let at = t.at as i64;
                if !(t.amount.is_finite() && t.amount > 0.0) || at <= 0 {
                    continue;
                }
                if at >= cutoff {
                    late += 1;
                    continue;
                }
                let name: String = t.name.trim().chars().take(40).collect();
                let id = format!("file:{at}:{}:{name}", (t.amount * 100.0).round() as i64);
                let insert = self.sql.exec(
                    "INSERT OR IGNORE INTO history_events (id, kind, at, amount, name) VALUES (?, 'tip', ?, ?, ?)",
                    vec![
                        id.as_str().into(),
                        (at as f64).into(),
                        t.amount.into(),
                        (!name.is_empty()).then_some(name.as_str()).into(),
                    ],
                )?;
                out.tips += usize::from(insert.rows_written() > 0);
            }
            if late > 0 {
                out.skipped.push(Skipped {
                    what: plural(late, "tip"),
                    why: "Only tips from before your first Moomu event can be imported".into(),
                });
            }
            if r.tips.len() > late + out.tips {
                out.skipped.push(Skipped {
                    what: plural(r.tips.len() - late - out.tips, "tip"),
                    why: "Duplicate tip or invalid date or amount".into(),
                });
            }
        }
        Ok(Ok(out))
    }

    /// Keep the largest value per viewer, including when two files overlap.
    async fn import_viewers(
        &self,
        platform: Platform,
        rows: &[LoginNumber],
    ) -> Result<Vec<(Actor, i64)>> {
        let mut sorted: Vec<_> = rows.iter().map(|r| (r, r.n.round() as i64)).collect();
        sorted.sort_by_key(|b| std::cmp::Reverse(b.1));
        let mut seen = std::collections::HashSet::new();
        if platform == Platform::Twitch {
            let logins: Vec<_> = sorted
                .into_iter()
                .filter_map(|(r, n)| Some((clean_login(&r.login)?, n)))
                .filter(|(l, _)| seen.insert(l.clone()))
                .collect();
            return self.viewers_by_login(&logins).await;
        }
        Ok(sorted
            .into_iter()
            .filter(|(r, _)| seen.insert(r.user_id.clone()))
            .map(|(r, n)| {
                (
                    Actor {
                        id: platform.user_id(&r.user_id),
                        login: r.login.trim().into(),
                        display_name: r.login.trim().into(),
                    },
                    n,
                )
            })
            .collect())
    }

    /// The Twitch viewer behind each login, with its number.
    async fn viewers_by_login(&self, rows: &[(String, i64)]) -> Result<Vec<(Actor, i64)>> {
        let app = App::new(&self.env).await?;
        let mut out = Vec::new();
        for chunk in rows.chunks(100) {
            let q: Vec<String> = chunk.iter().map(|(l, _)| format!("login={l}")).collect();
            let (status, v) = app
                .helix(Method::Get, &format!("/users?{}", q.join("&")), None)
                .await?;
            if status != 200 {
                continue;
            }
            for u in v["data"].as_array().into_iter().flatten() {
                let (Some(id), Some(login)) = (u["id"].as_str(), u["login"].as_str()) else {
                    continue;
                };
                let Some((_, n)) = chunk.iter().find(|(l, _)| l == login) else {
                    continue;
                };
                out.push((
                    Actor {
                        id: id.into(),
                        login: login.into(),
                        display_name: u["display_name"].as_str().unwrap_or(login).into(),
                    },
                    *n,
                ));
            }
        }
        Ok(out)
    }
}
