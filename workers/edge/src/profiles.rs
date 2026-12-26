//! The @ namespace belongs to Moomu. Provider names, credentials and public
//! names are separate. Historical bare links still use their original resolver.
use crate::{account::Me, auth, channel::ChannelDo, tips::PublicChannel, util::random_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use worker::*;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS public_profiles (
 channel TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 avatar TEXT NOT NULL, about TEXT NOT NULL, revision INTEGER NOT NULL,
 synced INTEGER NOT NULL DEFAULT 0, renamed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS public_addresses (
 digest TEXT PRIMARY KEY, channel TEXT
);
CREATE INDEX IF NOT EXISTS public_addresses_channel ON public_addresses(channel);
";

#[derive(Deserialize, Serialize, Clone)]
struct Profile {
    channel: String,
    handle: String,
    name: String,
    avatar: String,
    about: String,
    revision: u32,
    synced: u32,
    renamed: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    channel: String,
    handle: String,
    name: String,
    about: String,
    revision: u32,
}

#[derive(Deserialize, Serialize)]
struct Candidate {
    key: String,
    role: String,
    login: String,
    name: String,
    avatar: String,
}

#[derive(Deserialize)]
struct Found {
    value: String,
}

fn digest(handle: &str) -> String {
    format!("{:x}", Sha256::digest(format!("moomu-address-v1/{handle}")))
}

pub(crate) fn valid(s: &str) -> bool {
    let edge = |b: &u8| b.is_ascii_alphanumeric();
    let bytes = s.as_bytes();
    (3..=30).contains(&s.len())
        && bytes.first().is_some_and(edge)
        && bytes.last().is_some_and(edge)
        && bytes
            .iter()
            .all(|b| edge(b) || matches!(b, b'_' | b'-' | b'.'))
        && !s.contains("..")
        && !s.starts_with("moomu")
        && !matches!(
            s,
            "admin" | "administrator" | "security" | "support" | "staff" | "official"
        )
}

fn available(sql: &SqlStorage, handle: &str, key: &str) -> Result<bool> {
    // Old addresses keep working after a rename. Deleted accounts leave only
    // a digest, so an old tip URL cannot start paying a different person.
    let rows: Vec<Found> = sql
        .exec(
            "SELECT COALESCE(channel,'') AS value FROM public_addresses WHERE digest=?",
            vec![digest(handle).into()],
        )?
        .to_array()?;
    Ok(rows.first().is_none_or(|r| r.value == key))
}

pub(crate) fn forget(sql: &SqlStorage, key: &str) -> Result<()> {
    sql.exec(
        "UPDATE public_addresses SET channel=NULL WHERE channel=?",
        vec![key.into()],
    )?;
    sql.exec(
        "DELETE FROM public_profiles WHERE channel=?",
        vec![key.into()],
    )?;
    Ok(())
}

fn get(sql: &SqlStorage, key: &str) -> Result<Option<Profile>> {
    Ok(sql
        .exec(
            "SELECT * FROM public_profiles WHERE channel=?",
            vec![key.into()],
        )?
        .to_array::<Profile>()?
        .into_iter()
        .next())
}

fn owns(sql: &SqlStorage, id: &str, key: &str) -> Result<bool> {
    let Some((provider, uid)) = key.split_once(':') else {
        return Ok(false);
    };
    Ok(!sql.exec("SELECT account_id AS value FROM identities WHERE platform=? AND platform_user_id=? AND account_id=?",
        vec![provider.into(),uid.into(),id.into()])?.to_array::<Found>()?.is_empty())
}

fn save(sql: &SqlStorage, p: &Profile) -> Result<()> {
    // Both writes and the uniqueness checks run synchronously on DirectoryDo.
    sql.exec(
        "INSERT OR IGNORE INTO public_addresses(digest, channel) VALUES(?,?)",
        vec![digest(&p.handle).into(), p.channel.as_str().into()],
    )?;
    sql.exec("INSERT INTO public_profiles(channel, handle, name, avatar, about, revision, renamed)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(channel) DO UPDATE SET handle=excluded.handle,
        name=excluded.name, avatar=excluded.avatar, about=excluded.about, revision=excluded.revision, renamed=excluded.renamed",
        vec![p.channel.as_str().into(),p.handle.as_str().into(),p.name.as_str().into(),
          p.avatar.as_str().into(),p.about.as_str().into(),i64::from(p.revision).into(),p.renamed.into()])?;
    Ok(())
}

pub(crate) async fn directory(sql: &SqlStorage, op: &str, mut req: Request) -> Result<Response> {
    match op {
        "by-channel" => {
            let key: String = req.json().await?;
            Response::from_json(&get(sql, &key)?)
        }
        "resolve" => {
            let handle: String = req.json().await?;
            let found = sql
                .exec(
                    "SELECT p.* FROM public_addresses a JOIN public_profiles p
                ON p.channel=a.channel WHERE a.digest=?",
                    vec![digest(&handle).into()],
                )?
                .to_array::<Profile>()?
                .into_iter()
                .next();
            Response::from_json(&found)
        }
        "list" => {
            let (id, channels): (String, Vec<Candidate>) = req.json().await?;
            let mut profiles = Vec::new();
            for c in channels {
                if !crate::valid_key(&c.key) {
                    continue;
                }
                let existing = get(sql, &c.key)?;
                let avatar = if c.avatar.starts_with("https://") {
                    c.avatar
                } else {
                    String::new()
                };
                if let Some(mut p) = existing {
                    if c.role == "owner" && p.avatar != avatar && owns(sql, &id, &c.key)? {
                        sql.exec(
                            "UPDATE public_profiles SET avatar=? WHERE channel=?",
                            vec![avatar.as_str().into(), c.key.as_str().into()],
                        )?;
                        p.avatar = avatar;
                    }
                    profiles.push(p);
                    continue;
                }
                if c.role != "owner" || !owns(sql, &id, &c.key)? {
                    continue;
                }
                let mut handle = c.login.trim().trim_start_matches('@').to_ascii_lowercase();
                if !valid(&handle) || !available(sql, &handle, &c.key)? {
                    let base = if valid(&handle) {
                        &handle[..handle.len().min(19)]
                    } else {
                        "creator"
                    };
                    handle = format!("{}-{}", base, random_hex(5)?);
                    if !available(sql, &handle, &c.key)? {
                        continue;
                    }
                }
                let p = Profile {
                    channel: c.key,
                    name: if c.name.trim().is_empty() {
                        handle.clone()
                    } else {
                        c.name
                    },
                    handle,
                    avatar,
                    about: String::new(),
                    revision: 1,
                    synced: 0,
                    renamed: 0.0,
                };
                save(sql, &p)?;
                profiles.push(p);
            }
            Response::from_json(&profiles)
        }
        "edit" => {
            let (id, edit): (String, Edit) = req.json().await?;
            if !owns(sql, &id, &edit.channel)? {
                return Response::error("Channel owner access required.", 403);
            }
            let Some(mut p) = get(sql, &edit.channel)? else {
                return Response::error("Reload the profile to continue.", 409);
            };
            if p.revision != edit.revision {
                return Response::error(
                    "This profile changed elsewhere. Refresh before editing.",
                    409,
                );
            }
            let handle = edit.handle.trim().to_ascii_lowercase();
            if !valid(&handle) {
                return Response::error("Choose an available name of 3 to 30 letters, numbers, dots, dashes or underscores. Start and end with a letter or number.",400);
            }
            let name = edit.name.trim();
            let about = edit.about.trim();
            if name.is_empty()
                || name.chars().count() > 64
                || about.chars().count() > 300
                || name.chars().chain(about.chars()).any(|c| {
                    c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
            {
                return Response::error("Use a display name up to 64 characters and a single-line bio up to 300 characters.",400);
            }
            if !available(sql, &handle, &edit.channel)? {
                return Response::error("That username is already taken. Choose another.", 409);
            }
            if handle != p.handle {
                // Aliases permanently reserve addresses. Bound new claims without
                // blocking display name or description changes.
                let now = Date::now().as_millis() as f64;
                if now < p.renamed + 86_400_000.0 {
                    return Response::error(
                        "You can change your username once every 24 hours.",
                        429,
                    );
                }
                p.renamed = now;
                p.handle = handle;
            }
            p.name = name.into();
            p.about = about.into();
            p.revision += 1;
            save(sql, &p)?;
            Response::from_json(&p)
        }
        "synced" => {
            let (key, revision): (String, u32) = req.json().await?;
            sql.exec(
                "UPDATE public_profiles SET synced=revision WHERE channel=? AND revision=?",
                vec![key.into(), i64::from(revision).into()],
            )?;
            Response::ok("ok")
        }
        _ => Response::error("Not found", 404),
    }
}

impl Profile {
    fn public(&self) -> Value {
        json!({"handle": self.handle, "name":self.name, "about":self.about, "revision":self.revision,
               "renameAt": if self.renamed > 0.0 { self.renamed + 86_400_000.0 } else { 0.0 }})
    }
    async fn sync(&self, env: &Env) -> Result<()> {
        if self.synced == self.revision {
            return Ok(());
        }
        let res = crate::channel_post(
            env,
            &self.channel,
            "public-address",
            &(&self.handle, self.revision),
        )
        .await?;
        if res.status_code() == 200 {
            let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
            auth::post(&dir, "/profiles/synced", &(&self.channel, self.revision)).await?;
        }
        Ok(())
    }
}

pub(crate) async fn session_view(env: &Env, me: &Me) -> Result<Value> {
    let mut view = json!(me);
    if me.channels.is_empty() {
        return Ok(view);
    }
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut response = auth::post(&dir, "/profiles/list", &(&me.account_id, &me.channels)).await?;
    let profiles: Vec<Profile> = response.json().await?;
    for (i, c) in me.channels.iter().enumerate() {
        if let Some(p) = profiles.iter().find(|p| p.channel == c.key) {
            view["channels"][i]["profile"] = p.public();
            if c.role == "owner" && p.sync(env).await.is_err() {
                console_warn!("Public address sync will retry next time the dashboard opens");
            }
        }
    }
    Ok(view)
}

pub(crate) async fn edit(mut req: Request, env: &Env) -> Result<Response> {
    if !auth::same_origin(&req) {
        return Response::error("Forbidden", 403);
    }
    let Some(session) = auth::session(&req, env).await? else {
        return Response::error("Sign in first.", 401);
    };
    let Ok(edit) = req.json::<Edit>().await else {
        return Response::error("Invalid profile.", 400);
    };
    if session.me.role(&edit.channel) != Some(moomu_core::team::Role::Owner) {
        return Response::error("Channel owner access required.", 403);
    }
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = auth::post(&dir, "/profiles/edit", &(session.me.account_id, edit)).await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    let p: Profile = res.json().await?;
    if p.sync(env).await.is_err() {
        console_warn!("Public address sync pending");
    }
    Response::from_json(&p.public())
}

pub(crate) async fn canonical(env: &Env, mut legacy: PublicChannel) -> Result<PublicChannel> {
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = auth::post(&dir, "/profiles/by-channel", &legacy.key).await?;
    if let Some(profile) = res.json::<Option<Profile>>().await? {
        legacy.login = format!("@{}", profile.handle);
        legacy.name = profile.name;
        legacy.avatar = profile.avatar;
        legacy.description = profile.about;
    }
    Ok(legacy)
}

pub(crate) async fn resolve(env: &Env, handle: &str) -> Result<Option<PublicChannel>> {
    let handle = handle.to_ascii_lowercase();
    if !valid(&handle) {
        return Ok(None);
    }
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = auth::post(&dir, "/profiles/resolve", &handle).await?;
    let profile: Option<Profile> = res.json().await?;
    Ok(profile
        .filter(|p| crate::valid_key(&p.channel))
        .map(|p| PublicChannel {
            key: p.channel,
            login: format!("@{}", p.handle),
            name: p.name,
            avatar: p.avatar,
            banner: String::new(),
            description: p.about,
        }))
}

impl ChannelDo {
    pub(crate) fn save_public_address(&self, handle: &str, version: u32) -> Result<()> {
        if valid(handle)
            && self
                .config("public_address_revision")?
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0)
                < version
        {
            self.set_config("public_address", &format!("@{handle}"))?;
            self.set_config("public_address_revision", &version.to_string())?;
            self.notify_feed(json!({"type":"profile"}));
        }
        Ok(())
    }
    pub(crate) fn page_address(&self) -> Result<Option<String>> {
        // A provider name is never evidence that this channel owns a bare URL.
        // Hold the link until the directory supplies a verified address.
        self.config("public_address")
    }
}
