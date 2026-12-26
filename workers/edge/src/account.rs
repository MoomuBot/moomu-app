//! Moomu accounts.
//!
//! * `AccountDo`, one per account (named `account:<id>`), holds the linked
//!   platform identities with their tokens encrypted, the web sessions (only
//!   a hash of each session secret) and the channels the account manages.
//! * `DirectoryDo`, a single object named `directory`, maps a platform
//!   identity such as Twitch user 12826 to its account id, and holds each
//!   channel's team (see `moomu_core::team`). It is asked at sign in and when
//!   an owner changes their team, never on ordinary requests: a teammate's
//!   roles are copied into their own `AccountDo` as memberships.
//!
//! Neither object is reachable from outside: only the Worker calls them, with
//! the internal routes below. Accounts move to Postgres when Moomu needs to
//! query across accounts; until then a Durable Object per account needs no
//! extra service.

mod unlink;

use moomu_core::apps::{AppBuild, AppToken};
use moomu_core::team::Role;
use serde::{Deserialize, Serialize};
use worker::*;

const ACCOUNT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS identities (
    platform         TEXT NOT NULL,
    platform_user_id TEXT NOT NULL,
    login            TEXT NOT NULL,
    display_name     TEXT NOT NULL,
    avatar           TEXT NOT NULL,
    scopes           TEXT NOT NULL,
    access_token     TEXT NOT NULL,
    refresh_token    TEXT NOT NULL,
    expires_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (platform, platform_user_id)
);
CREATE TABLE IF NOT EXISTS sessions (
    hash       TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
    hash         TEXT PRIMARY KEY,
    id           TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS channels (
    channel  TEXT PRIMARY KEY,
    role     TEXT NOT NULL,
    added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
    channel  TEXT PRIMARY KEY,
    role     TEXT NOT NULL,
    name     TEXT NOT NULL,
    login    TEXT NOT NULL,
    avatar   TEXT NOT NULL,
    added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grants (
    purpose          TEXT NOT NULL,
    platform         TEXT NOT NULL,
    platform_user_id TEXT NOT NULL,
    scopes           TEXT NOT NULL,
    access_token     TEXT NOT NULL,
    refresh_token    TEXT NOT NULL,
    expires_at       INTEGER NOT NULL,
    PRIMARY KEY (purpose, platform, platform_user_id)
);
";

const DIRECTORY_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS identities (
    platform         TEXT NOT NULL,
    platform_user_id TEXT NOT NULL,
    account_id       TEXT NOT NULL,
    PRIMARY KEY (platform, platform_user_id)
);
CREATE INDEX IF NOT EXISTS account_identities ON identities (account_id);
CREATE TABLE IF NOT EXISTS devices (
    device_hash  TEXT PRIMARY KEY,
    user_code    TEXT NOT NULL UNIQUE,
    app_name     TEXT NOT NULL,
    expires_at   INTEGER NOT NULL,
    last_poll_at INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL DEFAULT 'pending',
    account_id   TEXT,
    sealed_token TEXT
);
CREATE TABLE IF NOT EXISTS team (
    channel          TEXT NOT NULL,
    platform         TEXT NOT NULL,
    platform_user_id TEXT NOT NULL,
    login            TEXT NOT NULL,
    name             TEXT NOT NULL,
    avatar           TEXT NOT NULL,
    role             TEXT NOT NULL,
    added_at         INTEGER NOT NULL,
    channel_name     TEXT NOT NULL,
    channel_login    TEXT NOT NULL,
    channel_avatar   TEXT NOT NULL,
    PRIMARY KEY (channel, platform, platform_user_id)
);
CREATE INDEX IF NOT EXISTS team_member ON team (platform, platform_user_id);
CREATE TABLE IF NOT EXISTS team_ids (
    channel      TEXT PRIMARY KEY,
    account_id   TEXT NOT NULL,
    code         TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS stripe_accounts (
    account TEXT PRIMARY KEY,
    channel TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_board (
    channel TEXT PRIMARY KEY,
    login   TEXT NOT NULL,
    name    TEXT NOT NULL,
    total   INTEGER NOT NULL,
    updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_board_login ON chat_board(login);
CREATE INDEX IF NOT EXISTS chat_board_top ON chat_board(total DESC, login);
CREATE TABLE IF NOT EXISTS platform_links (
    platform         TEXT NOT NULL,
    platform_user_id TEXT NOT NULL,
    channel          TEXT NOT NULL,
    PRIMARY KEY (platform, platform_user_id)
);
CREATE INDEX IF NOT EXISTS points_connections ON platform_links(channel);
CREATE TABLE IF NOT EXISTS handles (
    login   TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    name    TEXT NOT NULL,
    avatar  TEXT NOT NULL,
    url     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tip_blocks (
    hash       TEXT PRIMARY KEY,
    reason     TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
";

fn apply_schema(sql: &SqlStorage, schema: &str) {
    for stmt in schema.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        sql.exec(stmt, None).expect("schema");
    }
}

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/// A platform identity as stored. Tokens arrive already encrypted.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityRecord {
    pub platform: String,
    pub platform_user_id: String,
    pub login: String,
    pub display_name: String,
    pub avatar: String,
    pub scopes: Vec<String>,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRequest {
    pub account_id: String,
    pub identity: IdentityRecord,
    /// The channel this identity owns, such as `twitch:12826`.
    pub channel: String,
}

/// The public view of an identity: never the tokens.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub platform: String,
    pub id: String,
    pub login: String,
    pub display_name: String,
    pub avatar: String,
    pub scopes: Vec<String>,
}

/// A channel the account can open, with its role there and how to show it.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChannelRole {
    pub key: String,
    pub role: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub avatar: String,
}

/// A channel someone else owns that this account helps run.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Membership {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    pub channel: String,
    pub role: String,
    pub name: String,
    pub login: String,
    pub avatar: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelOnly {
    pub channel: String,
}

/// `GET /v1/me`: who is signed in and which channels they manage.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Me {
    pub account_id: String,
    pub identities: Vec<Identity>,
    pub channels: Vec<ChannelRole>,
}

impl Me {
    /// This account's role on `channel`, if it has one.
    pub fn role(&self, channel: &str) -> Option<Role> {
        self.channels
            .iter()
            .find(|c| c.key == channel)
            .and_then(|c| Role::parse(&c.role))
    }
}

/// Internal session check. A viewer sign-in can belong to a creator, so the
/// account's channel roles alone cannot establish how this browser signed in.
#[derive(Serialize, Deserialize)]
pub struct CheckedSession {
    #[serde(flatten)]
    pub me: Me,
    #[serde(default)]
    pub creator_browser: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRequest {
    pub hash: String,
    #[serde(default)]
    pub viewer: Option<ViewerProof>,
    #[serde(default)]
    pub expires_at: i64,
}

#[derive(Serialize, Deserialize)]
pub struct ViewerProof {
    pub platform: String,
    pub id: String,
}

#[derive(Deserialize)]
struct IdentityRow {
    platform: String,
    platform_user_id: String,
    login: String,
    display_name: String,
    avatar: String,
    scopes: String,
}

#[derive(Serialize, Deserialize)]
pub struct TokenCreate {
    pub hash: String,
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
pub struct TokenCheck {
    pub hash: String,
    #[serde(default)]
    pub build: Option<AppBuild>,
}

/// No credential is retained by a channel. The optional id is the public
/// identifier in the owner's connected-app list, scoped to its account.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct SocketOwner {
    pub account_id: String,
    pub app_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct TokenDelete {
    pub id: String,
}

/// Tokens kept for one purpose, such as `moderation`, separate from the sign
/// in tokens. A later sign in that asks for fewer scopes replaces the sign in
/// tokens but leaves these alone, so moderation keeps working. Tokens are
/// sealed with `MOOMU_TOKEN_KEY`.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub purpose: String,
    pub platform: String,
    pub platform_user_id: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: String,
    #[serde(default)]
    pub expires_at: i64,
}

/// The Twitch account that chats and moderates for Moomu in every channel.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct BotIdentity {
    pub id: String,
    pub login: String,
    /// The Worker var `MOOMU_BOT_NEXT_LOGIN` this bot was connected under.
    /// While the var still says the same, nobody can replace the bot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chosen: Option<String>,
}

#[derive(Deserialize)]
struct GrantRow {
    scopes: String,
    access_token: String,
    refresh_token: String,
    expires_at: f64,
}

/// What an account held that the Worker still has to clean up elsewhere.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Erased {
    pub sealed_tokens: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Forget {
    pub account_id: String,
    /// The channels the account owned: their teams go too.
    #[serde(default)]
    pub channels: Vec<String>,
}

/// A teammate's account that lost access to a channel.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dropped {
    pub account_id: String,
    pub channel: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Forgotten {
    pub dropped: Vec<Dropped>,
}

#[derive(Deserialize)]
struct TokenRow {
    id: String,
    name: String,
    created_at: f64,
    last_used_at: Option<f64>,
    version: Option<String>,
    os: Option<String>,
}

#[derive(Deserialize)]
struct ChannelRow {
    channel: String,
    role: String,
}

#[derive(Deserialize)]
struct MembershipRow {
    channel: String,
    role: String,
    name: String,
    login: String,
    avatar: String,
}

#[derive(Deserialize)]
struct TextRow {
    value: String,
}

#[durable_object]
pub struct AccountDo {
    sql: SqlStorage,
    state: State,
    env: Env,
}

impl DurableObject for AccountDo {
    fn new(state: State, env: Env) -> Self {
        let sql = state.storage().sql();
        apply_schema(&sql, ACCOUNT_SCHEMA);
        // Existing and new accounts use the same additive migrations.
        let _ = sql.exec("ALTER TABLE api_tokens ADD COLUMN version TEXT", None);
        let _ = sql.exec("ALTER TABLE api_tokens ADD COLUMN os TEXT", None);
        apply_schema(&sql, crate::login_store::ACCOUNT_SCHEMA);
        apply_schema(&sql, crate::market_gallery::ACCOUNT_SCHEMA);
        let _ = sql.exec("ALTER TABLE sessions ADD COLUMN viewer TEXT", None);
        let account = Self { sql, state, env };
        account.recover_unlink();
        account
    }

    async fn alarm(&self) -> Result<Response> {
        crate::market_gallery::sweep(&self.sql, &self.state, &self.env).await
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        let path = req.path();
        if let Some(op) = path.strip_prefix("/login/") {
            return crate::login_store::account(&self.sql, op, req).await;
        }
        if path == "/v1/marketplace/upload" || path.starts_with("/gallery/") {
            return crate::market_gallery::account(&self.sql, &self.state, req).await;
        }
        match (req.method(), path.as_str()) {
            (Method::Post, "/link") => {
                let link: LinkRequest = req.json().await?;
                if !self
                    .accepts_identity(
                        &link.account_id,
                        &link.identity.platform,
                        &link.identity.platform_user_id,
                    )
                    .await?
                {
                    return Response::error("This profile has been unlinked", 409);
                }
                // A legacy Twitch reconnect URL may be opened by a viewer.
                // Only explicit activation can promote their viewer identity.
                if link.identity.platform == "twitch" && link.channel.starts_with("twitch:") {
                    let me = self.me()?;
                    if me
                        .identities
                        .iter()
                        .any(|i| i.platform == "twitch" && i.id == link.identity.platform_user_id)
                        && !me
                            .channels
                            .iter()
                            .any(|c| c.key == link.channel && c.role == "owner")
                    {
                        return Ok(Response::empty()?.with_status(204));
                    }
                }
                self.link(link)?;
                Response::from_json(&self.me()?)
            }
            (Method::Post, "/viewer/unlink") => self.unlink_viewer(req.json().await?).await,
            (Method::Post, "/viewer/activate") => {
                let link: LinkRequest = req.json().await?;
                let me = self.me()?;
                let i = &link.identity;
                if me.account_id != link.account_id
                    || me.channels.iter().any(|c| c.role == "owner")
                    || link.channel != format!("{}:{}", i.platform, i.platform_user_id)
                    || !me
                        .identities
                        .iter()
                        .any(|v| v.platform == i.platform && v.id == i.platform_user_id)
                {
                    return Response::error("Check the account before creating a channel.", 409);
                }
                self.link(link)?;
                Response::from_json(&self.me()?)
            }
            (Method::Post, "/viewer/identity") => {
                // A viewer proof must never touch channel roles, tokens or feature grants.
                let (account_id, i): (String, Identity) = req.json().await?;
                if !self
                    .accepts_identity(&account_id, &i.platform, &i.id)
                    .await?
                {
                    return Response::error("This profile has been unlinked", 409);
                }
                self.sql.exec(
                    "INSERT OR IGNORE INTO meta(key,value) VALUES ('id',?), ('created_at',?)",
                    vec![account_id.into(), now_ms().to_string().into()],
                )?;
                self.sql.exec(
                    "INSERT INTO identities(platform,platform_user_id,login,display_name,avatar,scopes,
                         access_token,refresh_token,expires_at,updated_at)
                     VALUES (?,?,?,?,?,'','','',0,?)
                     ON CONFLICT(platform,platform_user_id) DO UPDATE SET
                         login=excluded.login, display_name=excluded.display_name, avatar=excluded.avatar",
                    vec![i.platform.into(),i.id.into(),i.login.into(),i.display_name.into(),i.avatar.into(),now_ms().into()])?;
                Response::from_json(&self.me()?)
            }
            (Method::Post, "/sessions") => {
                let s: SessionRequest = req.json().await?;
                let now = now_ms();
                self.sql.exec(
                    "DELETE FROM sessions WHERE expires_at < ?",
                    vec![now.into()],
                )?;
                let viewer = if let Some(v) = s.viewer {
                    if !self
                        .me()?
                        .identities
                        .iter()
                        .any(|i| i.platform == v.platform && i.id == v.id)
                    {
                        return Response::error("Sign-in changed", 409);
                    }
                    format!("{}:{}", v.platform, v.id)
                } else {
                    String::new()
                };
                self.sql.exec(
                    "INSERT INTO sessions (hash, created_at, expires_at,viewer) VALUES (?, ?, ?,?)",
                    vec![
                        s.hash.into(),
                        now.into(),
                        s.expires_at.into(),
                        viewer.into(),
                    ],
                )?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/sessions/check") => {
                let s: SessionRequest = req.json().await?;
                let live = self
                    .sql
                    .exec(
                        "SELECT COALESCE(viewer, '') AS value FROM sessions WHERE hash = ? AND expires_at > ?",
                        vec![s.hash.into(), now_ms().into()],
                    )?
                    .to_array::<TextRow>()?;
                let Some(session) = live.first() else {
                    return Response::error("No session", 401);
                };
                let me = self.me()?;
                let creator_browser = session.value.is_empty()
                    && me.channels.iter().any(|channel| channel.role == "owner");
                Response::from_json(&CheckedSession {
                    me,
                    creator_browser,
                })
            }
            (Method::Post, "/tokens") => {
                let t: TokenCreate = req.json().await?;
                self.sql.exec(
                    "INSERT INTO api_tokens (hash, id, name, created_at) VALUES (?, ?, ?, ?)",
                    vec![t.hash.into(), t.id.into(), t.name.into(), now_ms().into()],
                )?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/tokens/check") => {
                let s: TokenCheck = req.json().await?;
                let now = now_ms();
                let found = self
                    .sql
                    .exec(
                        "SELECT id AS value FROM api_tokens WHERE hash = ?",
                        vec![s.hash.clone().into()],
                    )?
                    .to_array::<TextRow>()?;
                let Some(id) = found.first() else {
                    return Response::error("No token", 401);
                };
                if let Some(build) = s.build {
                    // Chat can borrow Control's sign-in. Report the version
                    // of the app this token was issued to, even in that case.
                    self.sql.exec(
                        "UPDATE api_tokens SET version = ?1, os = ?2
                         WHERE id = ?3 AND name = ?4 COLLATE NOCASE
                           AND (version IS NOT ?1 OR os IS NOT ?2)",
                        vec![
                            build.version.into(),
                            build.os.into(),
                            id.value.as_str().into(),
                            build.client.into(),
                        ],
                    )?;
                }
                // Note when it was last used, at most once a minute.
                self.sql.exec(
                    "UPDATE api_tokens SET last_used_at = ?
                     WHERE hash = ? AND COALESCE(last_used_at, 0) < ?",
                    vec![now.into(), s.hash.into(), (now - 60_000).into()],
                )?;
                Response::from_json(&(&id.value, self.me()?))
            }
            // Recheck only at socket registration, to close the interval
            // between the Worker's initial authorization and the upgrade.
            (Method::Post, "/socket/check") => {
                let (channel, app_id): (String, Option<String>) = req.json().await?;
                if let Some(id) = app_id {
                    if self
                        .sql
                        .exec(
                            "SELECT id AS value FROM api_tokens WHERE id = ?",
                            vec![id.into()],
                        )?
                        .to_array::<TextRow>()?
                        .is_empty()
                    {
                        return Response::error("App revoked", 401);
                    }
                }
                if self.me()?.role(&channel).is_none() {
                    return Response::error("Access changed", 403);
                }
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Get, "/tokens") => {
                let rows = self
                    .sql
                    .exec(
                        "SELECT id, name, created_at, last_used_at, version, os FROM api_tokens ORDER BY created_at DESC",
                        None,
                    )?
                    .to_array::<TokenRow>()?;
                let list: Vec<AppToken> = rows
                    .into_iter()
                    .map(|r| AppToken {
                        id: r.id,
                        name: r.name,
                        created_at: r.created_at as i64,
                        last_used_at: r.last_used_at.map(|v| v as i64),
                        version: r.version,
                        os: r.os,
                    })
                    .collect();
                Response::from_json(&list)
            }
            (Method::Post, "/tokens/delete") => {
                let t: TokenDelete = req.json().await?;
                self.sql.exec(
                    "DELETE FROM api_tokens WHERE id = ?",
                    vec![t.id.as_str().into()],
                )?;
                // Read the current channel set in the same turn as deletion.
                // No new upgrade can authenticate from this point onwards.
                let me = self.me()?;
                self.disconnect(
                    &me.account_id,
                    Some(t.id),
                    me.channels.into_iter().map(|c| c.key).collect(),
                )
                .await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/grant") => {
                let g: Grant = req.json().await?;
                let row = self
                    .sql
                    .exec(
                        "SELECT scopes, access_token, refresh_token, expires_at FROM grants
                         WHERE purpose = ? AND platform = ? AND platform_user_id = ?",
                        vec![
                            g.purpose.clone().into(),
                            g.platform.clone().into(),
                            g.platform_user_id.clone().into(),
                        ],
                    )?
                    .to_array::<GrantRow>()?
                    .into_iter()
                    .next();
                match row {
                    Some(r) => Response::from_json(&Grant {
                        scopes: r.scopes.split_whitespace().map(String::from).collect(),
                        access_token: r.access_token,
                        refresh_token: r.refresh_token,
                        expires_at: r.expires_at as i64,
                        ..g
                    }),
                    None => Response::error("No grant", 404),
                }
            }
            // Which Twitch account is Moomu's shared bot, kept on the bot's
            // own account object once an operator connects it.
            (Method::Get, "/bot") => {
                let row = self
                    .sql
                    .exec("SELECT value FROM meta WHERE key = 'bot'", None)?
                    .to_array::<TextRow>()?
                    .into_iter()
                    .next()
                    .and_then(|r| serde_json::from_str::<BotIdentity>(&r.value).ok());
                match row {
                    Some(b) => Response::from_json(&b),
                    None => Response::error("No bot", 404),
                }
            }
            (Method::Post, "/bot") => {
                let b: BotIdentity = req.json().await?;
                self.sql.exec(
                    "INSERT INTO meta (key, value) VALUES ('bot', ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    vec![serde_json::to_string(&b)?.into()],
                )?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/grant/save") => {
                let g: Grant = req.json().await?;
                self.save_grant(&g)?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/grant/delete") => {
                let g: Grant = req.json().await?;
                self.sql.exec(
                    "DELETE FROM grants WHERE purpose = ? AND platform = ? AND platform_user_id = ?",
                    vec![
                        g.purpose.into(),
                        g.platform.into(),
                        g.platform_user_id.into(),
                    ],
                )?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/erase") => {
                let previous = self.me()?;
                // Hand back the sealed Twitch tokens so the Worker can revoke
                // them, then forget everything.
                let tokens: Vec<String> = self
                    .sql
                    .exec(
                        "SELECT access_token AS value FROM identities WHERE platform='twitch' AND access_token!=''
                         UNION SELECT access_token AS value FROM grants WHERE platform='twitch' AND access_token!=''",
                        None,
                    )?
                    .to_array::<TextRow>()?
                    .into_iter()
                    .map(|r| r.value)
                    .collect();
                for table in [
                    "identities",
                    "grants",
                    "sessions",
                    "api_tokens",
                    "channels",
                    "memberships",
                    "market_gallery_chunks",
                    "market_gallery",
                    "meta",
                ]
                .into_iter()
                .chain(crate::login_store::ACCOUNT_TABLES)
                {
                    self.sql.exec(&format!("DELETE FROM {table}"), None)?;
                }
                // The credentials are already gone. A shared channel being
                // unreachable must not strand the owner's channel data or
                // prevent the Worker from revoking the provider grants.
                if self.disconnect_changed(previous).await.is_err() {
                    console_error!("Could not close all shared feeds during account deletion");
                }
                Response::from_json(&Erased {
                    sealed_tokens: tokens,
                })
            }
            (Method::Post, "/team/profile") => {
                let c: ChannelOnly = req.json().await?;
                let account = self.me()?;
                if account.role(&c.channel) != Some(Role::Owner) {
                    return Response::error("No team ID found", 404);
                }
                // A linked login can help manage this channel. Only the
                // original owner identity may represent it in an invitation.
                let Some(identity) = account
                    .identities
                    .into_iter()
                    .find(|i| c.channel == format!("{}:{}", i.platform, i.id))
                else {
                    return Response::error("No team ID found", 404);
                };
                Response::from_json(&Person {
                    id: identity.id,
                    login: identity.login,
                    name: identity.display_name,
                    avatar: identity.avatar,
                })
            }
            (Method::Post, "/memberships/put") => {
                let m: Membership = req.json().await?;
                let previous = self.me()?;
                Self::put_membership(&self.sql, &m)?;
                self.disconnect_changed(previous).await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/memberships/remove") => {
                let c: ChannelOnly = req.json().await?;
                let previous = self.me()?;
                self.sql.exec(
                    "DELETE FROM memberships WHERE channel = ?",
                    vec![c.channel.into()],
                )?;
                self.disconnect_changed(previous).await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/memberships/sync") => {
                // At sign in: the directory's list is the truth.
                let list: Vec<Membership> = req.json().await?;
                let previous = self.me()?;
                self.sql.exec("DELETE FROM memberships", None)?;
                for m in &list {
                    Self::put_membership(&self.sql, m)?;
                }
                self.disconnect_changed(previous).await?;
                Response::empty().map(|r| r.with_status(204))
            }
            (Method::Post, "/sessions/delete") => {
                let s: SessionRequest = req.json().await?;
                self.sql
                    .exec("DELETE FROM sessions WHERE hash = ?", vec![s.hash.into()])?;
                Response::empty().map(|r| r.with_status(204))
            }
            _ => Response::error("Not found", 404),
        }
    }
}

impl AccountDo {
    async fn disconnect_changed(&self, previous: Me) -> Result<()> {
        // Editing a teammate's name or signing in again with the same role
        // should leave a running feed alone. Owner deletion closes all
        // sockets separately when the owned channel is wiped.
        let current = self.me()?;
        let changed = previous
            .channels
            .into_iter()
            .filter(|c| c.role != "owner" && current.role(&c.key) != Role::parse(&c.role))
            .map(|c| c.key)
            .collect();
        self.disconnect(&previous.account_id, None, changed).await
    }

    async fn disconnect(
        &self,
        id: &str,
        app_id: Option<String>,
        channels: Vec<String>,
    ) -> Result<()> {
        use futures_util::StreamExt;
        let owner = SocketOwner {
            account_id: id.into(),
            app_id,
        };
        let responses = futures_util::stream::iter(channels.iter())
            .map(|channel| crate::channel_post(&self.env, channel, "revoke-sockets", &owner))
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await;
        for response in responses {
            if response?.status_code() >= 300 {
                return Err(Error::RustError(
                    "Could not close the live connection".into(),
                ));
            }
        }
        Ok(())
    }

    fn put_membership(sql: &SqlStorage, m: &Membership) -> Result<()> {
        // Never over an owned channel, and never as owner.
        if Role::parse(&m.role).is_none_or(|r| r == Role::Owner) {
            return Ok(());
        }
        // A role change or a full sync may have been sent before unlink.
        if let Some(key) = &m.source {
            if sql
                .exec(
                    "SELECT 1 FROM identities WHERE platform||':'||platform_user_id=?",
                    vec![key.as_str().into()],
                )?
                .raw()
                .next()
                .transpose()?
                .is_none()
            {
                return Ok(());
            }
        }
        sql.exec(
            "INSERT INTO memberships (channel, role, name, login, avatar, added_at)
             SELECT ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM channels WHERE channel = ?)
             ON CONFLICT(channel) DO UPDATE SET role = excluded.role, name = excluded.name,
                login = excluded.login, avatar = excluded.avatar",
            vec![
                m.channel.clone().into(),
                m.role.clone().into(),
                m.name.clone().into(),
                m.login.clone().into(),
                m.avatar.clone().into(),
                now_ms().into(),
                m.channel.clone().into(),
            ],
        )?;
        Ok(())
    }

    fn save_grant(&self, g: &Grant) -> Result<()> {
        self.sql.exec(
            "INSERT INTO grants (purpose, platform, platform_user_id, scopes, access_token,
                                 refresh_token, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(purpose, platform, platform_user_id) DO UPDATE SET
                scopes = excluded.scopes, access_token = excluded.access_token,
                refresh_token = excluded.refresh_token, expires_at = excluded.expires_at",
            vec![
                g.purpose.clone().into(),
                g.platform.clone().into(),
                g.platform_user_id.clone().into(),
                g.scopes.join(" ").into(),
                g.access_token.clone().into(),
                g.refresh_token.clone().into(),
                g.expires_at.into(),
            ],
        )?;
        Ok(())
    }

    fn link(&self, link: LinkRequest) -> Result<()> {
        let now = now_ms();
        self.sql.exec(
            "INSERT INTO meta (key, value) VALUES ('id', ?) ON CONFLICT(key) DO NOTHING",
            vec![link.account_id.into()],
        )?;
        self.sql.exec(
            "INSERT INTO meta (key, value) VALUES ('created_at', ?) ON CONFLICT(key) DO NOTHING",
            vec![now.to_string().into()],
        )?;
        let i = link.identity;
        for (purpose, _) in moomu_core::auth::GRANTS {
            if !moomu_core::auth::has_grant(purpose, &i.scopes) {
                continue;
            }
            self.save_grant(&Grant {
                purpose: (*purpose).into(),
                platform: i.platform.clone(),
                platform_user_id: i.platform_user_id.clone(),
                scopes: i.scopes.clone(),
                access_token: i.access_token.clone(),
                refresh_token: i.refresh_token.clone(),
                expires_at: i.expires_at,
            })?;
        }
        self.sql.exec(
            "INSERT INTO identities (platform, platform_user_id, login, display_name, avatar, scopes,
                                     access_token, refresh_token, expires_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(platform, platform_user_id) DO UPDATE SET
                login = excluded.login, display_name = excluded.display_name,
                avatar = excluded.avatar, scopes = excluded.scopes,
                access_token = excluded.access_token, refresh_token = excluded.refresh_token,
                expires_at = excluded.expires_at, updated_at = excluded.updated_at",
            vec![
                i.platform.into(),
                i.platform_user_id.into(),
                i.login.into(),
                i.display_name.into(),
                i.avatar.into(),
                i.scopes.join(" ").into(),
                i.access_token.into(),
                i.refresh_token.into(),
                i.expires_at.into(),
                now.into(),
            ],
        )?;
        // Empty when the identity joins an account without a channel of its
        // own, such as Twitch linked to a channel made with Kick.
        if !link.channel.is_empty() {
            self.sql.exec(
                "INSERT INTO channels (channel, role, added_at) VALUES (?, 'owner', ?)
                 ON CONFLICT(channel) DO UPDATE SET role = 'owner'",
                vec![link.channel.into(), now.into()],
            )?;
        }
        Ok(())
    }

    fn me(&self) -> Result<Me> {
        let account_id = self
            .sql
            .exec("SELECT value FROM meta WHERE key = 'id'", None)?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
            .map(|r| r.value)
            .unwrap_or_default();
        let identities: Vec<Identity> = self
            .sql
            .exec(
                "SELECT platform, platform_user_id, login, display_name, avatar, scopes
                 FROM identities ORDER BY updated_at DESC",
                None,
            )?
            .to_array::<IdentityRow>()?
            .into_iter()
            .map(|r| Identity {
                platform: r.platform,
                id: r.platform_user_id,
                login: r.login,
                display_name: r.display_name,
                avatar: r.avatar,
                scopes: r.scopes.split_whitespace().map(String::from).collect(),
            })
            .collect();
        let mut channels: Vec<ChannelRole> = self
            .sql
            .exec("SELECT channel, role FROM channels ORDER BY added_at", None)?
            .to_array::<ChannelRow>()?
            .into_iter()
            .map(|r| {
                // An owned channel is shown as the identity it belongs to.
                let own = identities
                    .iter()
                    .find(|i| r.channel == format!("{}:{}", i.platform, i.id));
                ChannelRole {
                    name: own.map(|i| i.display_name.clone()).unwrap_or_default(),
                    login: own.map(|i| i.login.clone()).unwrap_or_default(),
                    avatar: own.map(|i| i.avatar.clone()).unwrap_or_default(),
                    key: r.channel,
                    role: r.role,
                }
            })
            .collect();
        let shared = self
            .sql
            .exec(
                "SELECT channel, role, name, login, avatar FROM memberships
                 WHERE channel NOT IN (SELECT channel FROM channels)
                 ORDER BY added_at",
                None,
            )?
            .to_array::<MembershipRow>()?;
        channels.extend(shared.into_iter().map(|r| ChannelRole {
            key: r.channel,
            role: r.role,
            name: r.name,
            login: r.login,
            avatar: r.avatar,
        }));
        Ok(Me {
            account_id,
            identities,
            channels,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveRequest {
    pub platform: String,
    pub platform_user_id: String,
    /// Used as the account id when this identity has never signed in.
    pub new_account_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResult {
    pub account_id: String,
    pub created: bool,
}

/// Which account holds a platform identity, without making one.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub platform: String,
    pub platform_user_id: String,
}

/// A channel made with Kick or YouTube, by the name it has there.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handle {
    pub login: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: String,
    #[serde(default)]
    pub url: String,
}

/// A Kick, YouTube or TikTok account linked to a Moomu channel, so its
/// webhooks find the channel.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlatformLink {
    platform: String,
    platform_user_id: String,
    #[serde(default)]
    channel: String,
}

#[durable_object]
pub struct DirectoryDo {
    sql: SqlStorage,
    state: State,
    env: Env,
}

impl DurableObject for DirectoryDo {
    fn new(state: State, env: Env) -> Self {
        let sql = state.storage().sql();
        apply_schema(&sql, DIRECTORY_SCHEMA);
        apply_schema(&sql, crate::profiles::SCHEMA);
        // Keep the public image with the stats report so /c needs no
        // platform API calls. Older boards gain it on the next report.
        let _ = sql.exec(
            "ALTER TABLE chat_board ADD COLUMN avatar TEXT NOT NULL DEFAULT ''",
            None,
        );
        apply_schema(&sql, crate::login_store::DIRECTORY_SCHEMA);
        apply_schema(&sql, crate::market_store::DIRECTORY_SCHEMA);
        apply_schema(&sql, crate::market_billing::SCHEMA);
        apply_schema(&sql, crate::viewer_points::SCHEMA);
        Self { sql, state, env }
    }

    async fn fetch(&self, mut req: Request) -> Result<Response> {
        if req.method() != Method::Post {
            return Response::error("Not found", 404);
        }
        if let Some(op) = req.path().strip_prefix("/profiles/") {
            return crate::profiles::directory(&self.sql, op, req).await;
        }
        if let Some(op) = req.path().strip_prefix("/login/") {
            return crate::login_store::directory(&self.sql, op, req).await;
        }
        if let Some(op) = req.path().strip_prefix("/market/billing/") {
            return crate::market_billing::directory(&self.sql, op, req).await;
        }
        if let Some(op) = req.path().strip_prefix("/market/") {
            return crate::market_store::directory(&self.sql, &self.state, &self.env, op, req)
                .await;
        }
        match req.path().as_str() {
            "/operator/stats" => {
                // One registration can have several sign-in methods. The
                // account ID format matches SessionToken::parse, excluding
                // internal objects such as the shared bot.
                #[derive(Deserialize)]
                struct Count {
                    total: f64,
                }
                let count = self
                    .sql
                    .exec(
                        "SELECT COUNT(DISTINCT account_id) AS total FROM identities
                         WHERE length(account_id) = 32 AND account_id NOT GLOB '*[^0-9a-f]*'",
                        None,
                    )?
                    .one::<Count>()?;
                Response::from_json(&serde_json::json!({ "totalAccounts": count.total as u64 }))
            }
            "/points/activity" => crate::viewer_points::record(&self.sql, req.json().await?),
            "/points/channels" => crate::viewer_points::channels(&self.sql, req.json().await?),
            "/viewer/claim" => self.claim_viewer(req.json().await?),
            "/viewer/release" => self.release_viewer(req.json().await?),
            "/points/links" => crate::wallets::directory(&self.sql, req.json().await?),
            "/resolve" => self.resolve(req.json().await?),
            "/lookup" => {
                let r: Lookup = req.json().await?;
                let found = self
                    .sql
                    .exec(
                        "SELECT account_id AS value FROM identities
                         WHERE platform = ? AND platform_user_id = ?",
                        vec![r.platform.into(), r.platform_user_id.into()],
                    )?
                    .to_array::<TextRow>()?
                    .into_iter()
                    .next();
                match found {
                    Some(row) => {
                        Response::from_json(&serde_json::json!({ "accountId": row.value }))
                    }
                    None => Response::error("No account", 404),
                }
            }
            "/device/start" => self.device_start(req.json().await?),
            "/device/lookup" => self.device_lookup(req.json().await?),
            "/device/decide" => self.device_decide(req.json().await?),
            "/device/poll" => self.device_poll(req.json().await?),
            "/forget" => self.forget(req.json().await?),
            "/chat/report" => {
                #[derive(Deserialize)]
                struct Report {
                    channel: String,
                    login: String,
                    name: String,
                    #[serde(default)]
                    avatar: String,
                    total: f64,
                }
                let r: Report = req.json().await?;
                let avatar = if r.avatar.starts_with("https://") {
                    r.avatar
                } else {
                    String::new()
                };
                self.sql.exec(
                    "INSERT OR REPLACE INTO chat_board (channel, login, name, total, updated, avatar)
                     VALUES (?, ?, ?, ?, ?, ?)",
                    vec![
                        r.channel.into(),
                        r.login.into(),
                        r.name.into(),
                        r.total.into(),
                        (Date::now().as_millis() as f64).into(),
                        avatar.into(),
                    ],
                )?;
                Response::ok("ok")
            }
            "/chat/top" => {
                #[derive(Deserialize, Serialize)]
                struct Row {
                    login: String,
                    name: String,
                    avatar: String,
                    total: f64,
                }
                // Only link owners of public handles, including the existing
                // public_channel precedence when two channels share a name.
                let rows = self
                    .sql
                    .exec(
                        "SELECT COALESCE('@' || p.handle,b.login) AS login, COALESCE(p.name,b.name) AS name,
                                b.avatar,b.total FROM chat_board b LEFT JOIN public_profiles p ON p.channel=b.channel
                         WHERE b.total > 0 AND (p.channel IS NOT NULL OR
                            b.channel LIKE 'twitch:%' OR (
                                EXISTS (SELECT 1 FROM handles h
                                        WHERE h.login = b.login AND h.channel = b.channel)
                                AND NOT EXISTS (SELECT 1 FROM chat_board t
                                                WHERE t.login = b.login AND t.channel LIKE 'twitch:%')
                            )
                         ) ORDER BY b.total DESC, b.login LIMIT 50",
                        None,
                    )?
                    .to_array::<Row>()?;
                Response::from_json(&rows)
            }
            "/team/list" => {
                let c: ChannelOnly = req.json().await?;
                let mut res = Response::from_json(&serde_json::json!({
                    "team": self.team_list(&c.channel)?,
                    "teamId": self.team_id(&c.channel)?,
                    "max": moomu_core::team::MAX_TEAM,
                }))?;
                res.headers_mut().set("Cache-Control", "no-store")?;
                Ok(res)
            }
            "/team/resolve" => {
                let code = req.json::<String>().await?;
                let found = self.team_channel(&code)?;
                Response::from_json(&found)
            }
            "/team/put" => self.team_put(req.json().await?),
            "/team/role" => self.team_role(req.json().await?),
            "/team/remove" => self.team_remove(req.json().await?),
            "/team/sign-in" => self.team_sign_in(req.json().await?),
            "/platform/put" => {
                let l: PlatformLink = req.json().await?;
                let Some((home, id)) = l.channel.split_once(':') else {
                    return Response::error("Invalid channel", 400);
                };
                // Only the original account may renew a channel's home connection.
                // Never overwrite a different creator's event destination.
                let owner = self.account_of(home, id)?;
                if owner.is_none()
                    || (home == l.platform && id != l.platform_user_id)
                    || self
                        .account_of(&l.platform, &l.platform_user_id)?
                        .is_some_and(|other| owner.as_ref() != Some(&other))
                {
                    return Response::error("Already linked", 409);
                }
                let destination:Vec<TextRow> = self.sql.exec(
                    "SELECT channel AS value FROM platform_links WHERE platform=? AND platform_user_id=?",
                    vec![l.platform.as_str().into(),l.platform_user_id.as_str().into()])?.to_array()?;
                if destination
                    .first()
                    .is_some_and(|row| row.value != l.channel)
                {
                    return Response::error("Already linked", 409);
                }
                self.sql.exec(
                    "INSERT OR IGNORE INTO platform_links (platform, platform_user_id, channel)
                     VALUES (?, ?, ?)",
                    vec![
                        l.platform.into(),
                        l.platform_user_id.into(),
                        l.channel.into(),
                    ],
                )?;
                Response::ok("ok")
            }
            // A public page address for a channel made with Kick or YouTube:
            // the name it has there. The first channel to take a name keeps it.
            "/handle/put" => {
                let h: Handle = req.json().await?;
                self.sql.exec(
                    "INSERT INTO handles (login, channel, name, avatar, url) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT(login) DO UPDATE SET name = excluded.name,
                        avatar = excluded.avatar, url = excluded.url
                     WHERE handles.channel = excluded.channel",
                    vec![
                        h.login.to_ascii_lowercase().into(),
                        h.channel.into(),
                        h.name.into(),
                        h.avatar.into(),
                        h.url.into(),
                    ],
                )?;
                Response::ok("ok")
            }
            "/handle/get" => {
                let h: Handle = req.json().await?;
                let found = self
                    .sql
                    .exec(
                        "SELECT login, channel, name, avatar, url FROM handles WHERE login = ?",
                        vec![h.login.to_ascii_lowercase().into()],
                    )?
                    .to_array::<Handle>()?
                    .into_iter()
                    .next();
                match found {
                    Some(h) => Response::from_json(&h),
                    None => Response::error("No channel", 404),
                }
            }
            "/platform/remove" => {
                let l: PlatformLink = req.json().await?;
                self.sql.exec(
                    "DELETE FROM platform_links
                     WHERE platform = ? AND platform_user_id = ? AND channel = ?",
                    vec![
                        l.platform.into(),
                        l.platform_user_id.into(),
                        l.channel.into(),
                    ],
                )?;
                Response::ok("ok")
            }
            "/platform/channel" => {
                let l: PlatformLink = req.json().await?;
                let found = self
                    .sql
                    .exec(
                        "SELECT channel AS value FROM platform_links
                         WHERE platform = ? AND platform_user_id = ?",
                        vec![l.platform.into(), l.platform_user_id.into()],
                    )?
                    .to_array::<TextRow>()?
                    .into_iter()
                    .next();
                match found {
                    Some(row) => Response::from_json(&serde_json::json!({ "channel": row.value })),
                    None => Response::error("No channel", 404),
                }
            }
            "/stripe/link" => {
                let l: StripeLink = req.json().await?;
                self.sql.exec(
                    "INSERT OR REPLACE INTO stripe_accounts (account, channel) VALUES (?, ?)",
                    vec![l.account.into(), l.channel.into()],
                )?;
                Response::ok("ok")
            }
            "/stripe/unlink" => {
                let l: StripeLink = req.json().await?;
                self.sql.exec(
                    "DELETE FROM stripe_accounts WHERE account = ? AND channel = ?",
                    vec![l.account.into(), l.channel.into()],
                )?;
                Response::ok("ok")
            }
            "/stripe/channel" => {
                let l: StripeLink = req.json().await?;
                let found = self
                    .sql
                    .exec(
                        "SELECT channel AS value FROM stripe_accounts WHERE account = ?",
                        vec![l.account.into()],
                    )?
                    .to_array::<TextRow>()?
                    .into_iter()
                    .next();
                match found {
                    Some(row) => Response::from_json(&serde_json::json!({ "channel": row.value })),
                    None => Response::error("No channel", 404),
                }
            }
            // The Moomu-wide tip blocklist: whoever disputed a tip anywhere.
            "/tips/blocked" => {
                let b: TipBlock = req.json().await?;
                let mut blocked = false;
                for h in b.hashes.iter().take(8) {
                    let n = self
                        .sql
                        .exec(
                            "SELECT hash AS value FROM tip_blocks WHERE hash = ?",
                            vec![h.as_str().into()],
                        )?
                        .to_array::<TextRow>()?
                        .len();
                    blocked |= n > 0;
                }
                Response::from_json(&serde_json::json!({ "blocked": blocked }))
            }
            "/tips/block" => {
                let b: TipBlock = req.json().await?;
                for h in b.hashes.iter().take(8) {
                    self.sql.exec(
                        "INSERT OR IGNORE INTO tip_blocks (hash, reason, created_at) VALUES (?, ?, ?)",
                        vec![h.as_str().into(), b.reason.as_str().into(), (now_ms() as f64).into()],
                    )?;
                }
                Response::ok("ok")
            }
            _ => Response::error("Not found", 404),
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct StripeLink {
    pub account: String,
    #[serde(default)]
    pub channel: String,
}

#[derive(Serialize, Deserialize)]
pub struct TipBlock {
    pub hashes: Vec<String>,
    #[serde(default)]
    pub reason: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub device_hash: String,
    pub user_code: String,
    pub app_name: String,
    pub expires_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceLookup {
    pub user_code: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePending {
    pub app_name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceDecide {
    pub user_code: String,
    pub approve: bool,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub sealed_token: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePoll {
    pub device_hash: String,
}

/// `status` is `pending`, `slow_down`, `denied`, `expired` or `approved`
/// (with the account and the sealed token, handed out once).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePollResult {
    pub status: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub sealed_token: Option<String>,
}

#[derive(Deserialize)]
struct DeviceRow {
    app_name: String,
    expires_at: f64,
    last_poll_at: f64,
    status: String,
    account_id: Option<String>,
    sealed_token: Option<String>,
}

/// One teammate, as the owner sees them.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    pub id: String,
    pub platform: String,
    pub login: String,
    pub name: String,
    pub avatar: String,
    pub role: String,
    pub added_at: i64,
    /// They have signed in to Moomu, so the channel shows for them.
    pub joined: bool,
}

/// Public fields only. IDs are local to the specified platform.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: String,
    pub login: String,
    pub name: String,
    pub avatar: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPut {
    pub channel: String,
    pub platform: String,
    /// Legacy Twitch invites can predate the recipient's first sign-in.
    pub team_id: Option<String>,
    pub owner: Person,
    pub member: Person,
    pub role: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamRemove {
    pub channel: String,
    pub platform: String,
    pub id: String,
}

#[derive(Serialize, Deserialize)]
pub struct TeamRole {
    pub member: TeamRemove,
    pub role: String,
}

/// The teammate's account, if they have one, to update their memberships.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamChange {
    pub account_id: Option<String>,
    pub membership: Membership,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSignIn {
    pub person: Person,
    pub platform: String,
    pub account_id: String,
}

#[derive(Deserialize)]
struct TeamRow {
    platform: String,
    platform_user_id: String,
    login: String,
    name: String,
    avatar: String,
    role: String,
    added_at: f64,
    joined: f64,
}

#[derive(Deserialize)]
struct MemberOfRow {
    source: String,
    channel: String,
    role: String,
    channel_name: String,
    channel_login: String,
    channel_avatar: String,
}

impl From<MemberOfRow> for Membership {
    fn from(r: MemberOfRow) -> Self {
        Self {
            channel: r.channel,
            source: Some(r.source),
            role: r.role,
            name: r.channel_name,
            login: r.channel_login,
            avatar: r.channel_avatar,
        }
    }
}

#[derive(Deserialize)]
struct DroppedRow {
    account_id: String,
    channel: String,
}

impl DirectoryDo {
    fn account_of(&self, platform: &str, id: &str) -> Result<Option<String>> {
        Ok(self
            .sql
            .exec(
                "SELECT account_id AS value FROM identities
                 WHERE platform = ? AND platform_user_id = ?",
                vec![platform.into(), id.into()],
            )?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
            .map(|r| r.value))
    }

    /// Random IDs prevent profile lookup by guessing numeric platform IDs.
    /// Issuing one never changes who has access to a channel.
    fn team_id(&self, channel: &str) -> Result<Option<String>> {
        let Some((platform, id)) = channel.split_once(':') else {
            return Ok(None);
        };
        let Some(account) = self.account_of(platform, id)? else {
            return Ok(None);
        };
        let existing = self
            .sql
            .exec(
                "SELECT code AS value FROM team_ids WHERE channel = ? AND account_id = ?",
                vec![channel.into(), account.as_str().into()],
            )?
            .to_array::<TextRow>()?;
        if let Some(row) = existing.into_iter().next() {
            return Ok(Some(row.value));
        }
        let code = format!("team-{}", crate::util::random_hex(16)?);
        self.sql.exec(
            "INSERT INTO team_ids (channel, account_id, code) VALUES (?, ?, ?)
             ON CONFLICT(channel) DO UPDATE SET account_id = excluded.account_id, code = excluded.code",
            vec![channel.into(), account.into(), code.as_str().into()],
        )?;
        Ok(Some(code))
    }

    fn team_channel(&self, code: &str) -> Result<Option<String>> {
        Ok(self
            .sql
            .exec(
                "SELECT t.channel AS value FROM team_ids t JOIN identities i
             ON i.account_id = t.account_id AND t.channel = i.platform || ':' || i.platform_user_id
             WHERE t.code = ?",
                vec![code.into()],
            )?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
            .map(|row| row.value))
    }

    fn team_list(&self, channel: &str) -> Result<Vec<TeamMember>> {
        Ok(self
            .sql
            .exec(
                "SELECT t.platform, t.platform_user_id, t.login, t.name, t.avatar, t.role, t.added_at,
                        CASE WHEN i.account_id IS NULL THEN 0 ELSE 1 END AS joined
                 FROM team t LEFT JOIN identities i
                   ON i.platform = t.platform AND i.platform_user_id = t.platform_user_id
                 WHERE t.channel = ? ORDER BY t.added_at",
                vec![channel.into()],
            )?
            .to_array::<TeamRow>()?
            .into_iter()
            .map(|r| TeamMember {
                // Existing API clients use bare numeric Twitch IDs.
                id: if r.platform == "twitch" { r.platform_user_id }
                    else { format!("{}:{}", r.platform, r.platform_user_id) },
                platform: r.platform,
                login: r.login,
                name: r.name,
                avatar: r.avatar,
                role: r.role,
                added_at: r.added_at as i64,
                joined: r.joined > 0.0,
            })
            .collect())
    }

    /// Add a teammate or change their role.
    fn team_put(&self, t: TeamPut) -> Result<Response> {
        if Role::parse(&t.role).is_none_or(|r| r == Role::Owner) {
            return Response::error("Pick Editor, Moderator or Viewer", 400);
        }
        if let Some(code) = &t.team_id {
            let expected = format!("{}:{}", t.platform, t.member.id);
            if self.team_channel(code)?.as_deref() != Some(expected.as_str()) {
                return Response::error("No team ID found", 404);
            }
        }
        let account_id = self.account_of(&t.platform, &t.member.id)?;
        if let Some(account) = account_id.as_deref() {
            let Some((home, owner)) = t.channel.split_once(':') else {
                return Response::error("No such channel", 404);
            };
            if self.account_of(home, owner)?.as_deref() == Some(account) {
                return Response::error("You own this channel already", 400);
            }
            // Two identities on a single account must not have independent
            // grants. Removing just one could otherwise restore the other.
            let existing = self
                .sql
                .exec(
                    "SELECT 1 AS value FROM team t JOIN identities i
                   ON i.platform = t.platform AND i.platform_user_id = t.platform_user_id
                 WHERE t.channel = ? AND i.account_id = ?
                   AND (t.platform != ? OR t.platform_user_id != ?) LIMIT 1",
                    vec![
                        t.channel.as_str().into(),
                        account.into(),
                        t.platform.as_str().into(),
                        t.member.id.as_str().into(),
                    ],
                )?
                .to_array::<serde_json::Value>()?;
            if !existing.is_empty() {
                return Response::error("This person is already on the team", 409);
            }
        } else if t.team_id.is_some() || t.platform != "twitch" {
            return Response::error("No team ID found", 404);
        }
        let known = self.sql.exec(
            "SELECT login AS value FROM team WHERE channel = ? AND platform = ?
             AND platform_user_id = ?",
            vec![
                t.channel.as_str().into(),
                t.platform.as_str().into(),
                t.member.id.as_str().into(),
            ],
        )?;
        let is_new = known.to_array::<TextRow>()?.is_empty();
        if !is_new && t.team_id.is_some() {
            return Response::error(
                "This person is already on the team. Change their role below.",
                409,
            );
        }
        if is_new && self.team_list(&t.channel)?.len() >= moomu_core::team::MAX_TEAM {
            return Response::error(
                format!(
                    "A team can have up to {} people",
                    moomu_core::team::MAX_TEAM
                ),
                409,
            );
        }
        self.sql.exec(
            "INSERT INTO team (channel, platform, platform_user_id, login, name, avatar, role,
                               added_at, channel_name, channel_login, channel_avatar)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(channel, platform, platform_user_id) DO UPDATE SET
                login = excluded.login, name = excluded.name, avatar = excluded.avatar,
                role = excluded.role, channel_name = excluded.channel_name,
                channel_login = excluded.channel_login, channel_avatar = excluded.channel_avatar",
            vec![
                t.channel.clone().into(),
                t.platform.as_str().into(),
                t.member.id.clone().into(),
                t.member.login.into(),
                t.member.name.into(),
                t.member.avatar.into(),
                t.role.clone().into(),
                now_ms().into(),
                t.owner.name.clone().into(),
                t.owner.login.clone().into(),
                t.owner.avatar.clone().into(),
            ],
        )?;
        Response::from_json(&TeamChange {
            account_id,
            membership: Membership {
                channel: t.channel,
                source: Some(format!("{}:{}", t.platform, t.member.id)),
                role: t.role,
                name: t.owner.name,
                login: t.owner.login,
                avatar: t.owner.avatar,
            },
        })
    }

    fn team_role(&self, update: TeamRole) -> Result<Response> {
        if Role::parse(&update.role).is_none_or(|r| r == Role::Owner) {
            return Response::error("Pick Editor, Moderator or Viewer", 400);
        }
        let t = update.member;
        let mut changed = self.sql.exec(
            "UPDATE team SET role = ? WHERE channel = ? AND platform = ? AND platform_user_id = ?
             RETURNING channel, role, channel_name, channel_login, channel_avatar, platform||':'||platform_user_id AS source",
            vec![update.role.into(), t.channel.into(), t.platform.as_str().into(), t.id.as_str().into()]
        )?.to_array::<MemberOfRow>()?;
        let Some(row) = changed.pop() else {
            return Response::error("They are not on the team", 404);
        };
        Response::from_json(&TeamChange {
            account_id: self.account_of(&t.platform, &t.id)?,
            membership: row.into(),
        })
    }

    fn team_remove(&self, t: TeamRemove) -> Result<Response> {
        let gone = self
            .sql
            .exec(
                "DELETE FROM team WHERE channel = ? AND platform = ?
                 AND platform_user_id = ? RETURNING login AS value",
                vec![
                    t.channel.as_str().into(),
                    t.platform.as_str().into(),
                    t.id.as_str().into(),
                ],
            )?
            .to_array::<TextRow>()?;
        if gone.is_empty() {
            return Response::error("They are not on the team", 404);
        }
        Response::from_json(&TeamChange {
            account_id: self.account_of(&t.platform, &t.id)?,
            membership: Membership {
                channel: t.channel,
                source: None,
                role: String::new(),
                name: String::new(),
                login: String::new(),
                avatar: String::new(),
            },
        })
    }

    /// At sign in: refresh how this person and their channel are shown on
    /// teams, and list the channels they help run.
    fn team_sign_in(&self, t: TeamSignIn) -> Result<Response> {
        let p = &t.person;
        if self.account_of(&t.platform, &p.id)?.as_deref() != Some(t.account_id.as_str()) {
            return Response::error("This sign-in is no longer connected", 409);
        }
        self.sql.exec(
            "UPDATE team SET login = ?, name = ?, avatar = ?
             WHERE platform = ? AND platform_user_id = ?",
            vec![
                p.login.clone().into(),
                p.name.clone().into(),
                p.avatar.clone().into(),
                t.platform.as_str().into(),
                p.id.clone().into(),
            ],
        )?;
        self.sql.exec(
            "UPDATE team SET channel_login = ?, channel_name = ?, channel_avatar = ?
             WHERE channel = ?",
            vec![
                p.login.clone().into(),
                p.name.clone().into(),
                p.avatar.clone().into(),
                format!("{}:{}", t.platform, p.id).into(),
            ],
        )?;
        self.memberships_for(&t.account_id)
    }

    fn memberships_for(&self, account_id: &str) -> Result<Response> {
        let list: Vec<Membership> = self
            .sql
            .exec(
                "SELECT t.channel, t.role, t.channel_name, t.channel_login, t.channel_avatar, t.platform||':'||t.platform_user_id AS source FROM team t
                 JOIN identities i ON i.platform = t.platform AND i.platform_user_id = t.platform_user_id
                 WHERE i.account_id = ? ORDER BY t.added_at",
                vec![account_id.into()],
            )?
            .to_array::<MemberOfRow>()?
            .into_iter()
            .map(Membership::from)
            .collect();
        Response::from_json(&list)
    }

    /// A deleted account: its identities can sign up afresh, its pending app
    /// approvals are dropped, it leaves every team, and the teams of the
    /// channels it owned are removed. Answers which other accounts lost a
    /// channel, so the Worker can update them.
    fn forget(&self, f: Forget) -> Result<Response> {
        crate::viewer_points::forget(&self.sql, &f.account_id)?;
        crate::market_billing::forget(&self.sql, &f.account_id)?;
        crate::market_store::forget(&self.sql, &f.account_id)?;
        self.sql.exec(
            "DELETE FROM team_ids WHERE account_id = ?",
            vec![f.account_id.as_str().into()],
        )?;
        for channel in &f.channels {
            crate::profiles::forget(&self.sql, channel)?;
            for table in [
                "chat_board",
                "platform_links",
                "handles",
                "viewer_point_channels",
            ] {
                self.sql.exec(
                    &format!("DELETE FROM {table} WHERE channel = ?"),
                    vec![channel.clone().into()],
                )?;
            }
        }
        self.sql.exec(
            "DELETE FROM team WHERE (platform, platform_user_id) IN
               (SELECT platform, platform_user_id FROM identities WHERE account_id = ?)",
            vec![f.account_id.clone().into()],
        )?;
        let mut dropped = Vec::new();
        for channel in &f.channels {
            let rows = self
                .sql
                .exec(
                    "SELECT i.account_id, t.channel FROM team t JOIN identities i
                       ON i.platform = t.platform AND i.platform_user_id = t.platform_user_id
                     WHERE t.channel = ?",
                    vec![channel.clone().into()],
                )?
                .to_array::<DroppedRow>()?;
            dropped.extend(rows.into_iter().map(|r| Dropped {
                account_id: r.account_id,
                channel: r.channel,
            }));
            self.sql.exec(
                "DELETE FROM team WHERE channel = ?",
                vec![channel.clone().into()],
            )?;
        }
        self.sql.exec(
            "DELETE FROM identities WHERE account_id = ?",
            vec![f.account_id.clone().into()],
        )?;
        self.sql.exec(
            "DELETE FROM passkey_index WHERE account_id = ?",
            vec![f.account_id.clone().into()],
        )?;
        self.sql.exec(
            "DELETE FROM devices WHERE account_id = ?",
            vec![f.account_id.into()],
        )?;
        Response::from_json(&Forgotten { dropped })
    }

    fn device_start(&self, d: DeviceStart) -> Result<Response> {
        let now = now_ms();
        // Codes nobody finished are useless after they expire.
        self.sql
            .exec("DELETE FROM devices WHERE expires_at < ?", vec![now.into()])?;
        let taken = self
            .sql
            .exec(
                "SELECT user_code AS value FROM devices WHERE user_code = ?",
                vec![d.user_code.clone().into()],
            )?
            .to_array::<TextRow>()?;
        if !taken.is_empty() {
            return Response::error("That code is in use", 409);
        }
        self.sql.exec(
            "INSERT INTO devices (device_hash, user_code, app_name, expires_at) VALUES (?, ?, ?, ?)",
            vec![
                d.device_hash.into(),
                d.user_code.into(),
                d.app_name.into(),
                d.expires_at.into(),
            ],
        )?;
        Response::empty().map(|r| r.with_status(204))
    }

    fn pending(&self, user_code: &str) -> Result<Option<DeviceRow>> {
        let rows = self
            .sql
            .exec(
                "SELECT app_name, expires_at, last_poll_at, status, account_id, sealed_token
                 FROM devices WHERE user_code = ?",
                vec![user_code.into()],
            )?
            .to_array::<DeviceRow>()?;
        Ok(rows
            .into_iter()
            .next()
            .filter(|r| r.status == "pending" && (r.expires_at as i64) > now_ms()))
    }

    fn device_lookup(&self, d: DeviceLookup) -> Result<Response> {
        match self.pending(&d.user_code)? {
            Some(r) => Response::from_json(&DevicePending {
                app_name: r.app_name,
            }),
            None => Response::error("That code has expired or was already used", 404),
        }
    }

    fn device_decide(&self, d: DeviceDecide) -> Result<Response> {
        if self.pending(&d.user_code)?.is_none() {
            return Response::error("That code has expired or was already used", 404);
        }
        if d.approve {
            self.sql.exec(
                "UPDATE devices SET status = 'approved', account_id = ?, sealed_token = ?
                 WHERE user_code = ?",
                vec![
                    d.account_id.unwrap_or_default().into(),
                    d.sealed_token.unwrap_or_default().into(),
                    d.user_code.into(),
                ],
            )?;
        } else {
            self.sql.exec(
                "UPDATE devices SET status = 'denied' WHERE user_code = ?",
                vec![d.user_code.into()],
            )?;
        }
        Response::empty().map(|r| r.with_status(204))
    }

    fn device_poll(&self, d: DevicePoll) -> Result<Response> {
        let now = now_ms();
        let rows = self
            .sql
            .exec(
                "SELECT app_name, expires_at, last_poll_at, status, account_id, sealed_token
                 FROM devices WHERE device_hash = ?",
                vec![d.device_hash.clone().into()],
            )?
            .to_array::<DeviceRow>()?;
        let result = |status: &str| DevicePollResult {
            status: status.into(),
            account_id: None,
            sealed_token: None,
        };
        let Some(row) = rows.into_iter().next() else {
            return Response::from_json(&result("expired"));
        };
        let gone = |s: &Self| {
            s.sql.exec(
                "DELETE FROM devices WHERE device_hash = ?",
                vec![d.device_hash.clone().into()],
            )
        };
        match row.status.as_str() {
            "approved" => {
                // The token is handed out once, then forgotten.
                gone(self)?;
                Response::from_json(&DevicePollResult {
                    status: "approved".into(),
                    account_id: row.account_id,
                    sealed_token: row.sealed_token,
                })
            }
            "denied" => {
                gone(self)?;
                Response::from_json(&result("denied"))
            }
            _ if (row.expires_at as i64) <= now => {
                gone(self)?;
                Response::from_json(&result("expired"))
            }
            _ => {
                let too_soon =
                    now - (row.last_poll_at as i64) < (moomu_core::apps::POLL_SECS - 1) * 1000;
                self.sql.exec(
                    "UPDATE devices SET last_poll_at = ? WHERE device_hash = ?",
                    vec![now.into(), d.device_hash.into()],
                )?;
                Response::from_json(&result(if too_soon { "slow_down" } else { "pending" }))
            }
        }
    }

    /// Serialize competing login and link callbacks with the broadcaster
    /// connection directory. Never match a handle, email or display name.
    fn claim_viewer(
        &self,
        (platform, id, target, fresh): (String, String, Option<String>, String),
    ) -> Result<Response> {
        if !crate::valid_key(&format!("{platform}:{id}")) {
            return Response::error("failed", 400);
        }
        let existing = self.account_of(&platform, &id)?;
        let connection = self
            .sql
            .exec(
                "SELECT i.account_id AS value FROM platform_links l
             JOIN identities i ON i.platform=substr(l.channel,1,instr(l.channel,':')-1)
                 AND i.platform_user_id=substr(l.channel,instr(l.channel,':')+1)
             WHERE l.platform=? AND l.platform_user_id=?",
                vec![platform.as_str().into(), id.as_str().into()],
            )?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
            .map(|r| r.value);
        if matches!((&existing,&connection),(Some(a),Some(b)) if a!=b) {
            return Response::error("claimed", 409);
        }
        let owner = existing.or(connection);
        if let Some(who) = &target {
            if owner.as_ref().is_some_and(|account| account != who) {
                return Response::error("claimed", 409);
            }
            // An old session from a deleted account cannot reclaim identities.
            if self
                .sql
                .exec(
                    "SELECT 1 FROM identities WHERE account_id=? LIMIT 1",
                    vec![who.as_str().into()],
                )?
                .raw()
                .next()
                .transpose()?
                .is_none()
            {
                return Response::error("expired", 401);
            }
            if self.sql.exec("SELECT 1 FROM identities WHERE account_id=? AND platform=? AND platform_user_id!=? LIMIT 1",
                vec![who.as_str().into(),platform.as_str().into(),id.as_str().into()])?.raw().next().transpose()?.is_some() {
                return Response::error("connected",409);
            }
        }
        self.resolve(ResolveRequest {
            platform,
            platform_user_id: id,
            new_account_id: owner.or(target).unwrap_or(fresh),
        })
    }

    fn resolve(&self, r: ResolveRequest) -> Result<Response> {
        // Statements run with no await in between, so two sign ins at
        // once cannot create two accounts for one identity.
        let inserted = self
            .sql
            .exec(
                "INSERT INTO identities (platform, platform_user_id, account_id) VALUES (?, ?, ?)
             ON CONFLICT(platform, platform_user_id) DO NOTHING RETURNING account_id AS value",
                vec![
                    r.platform.clone().into(),
                    r.platform_user_id.clone().into(),
                    r.new_account_id.clone().into(),
                ],
            )?
            .to_array::<TextRow>()?;
        // Legacy Twitch invitations may predate sign-in. If that identity
        // now joins an account already on a team, keep its established role.
        // A second grant could otherwise survive removal or elevate access.
        if r.platform == "twitch" && !inserted.is_empty() {
            self.sql.exec(
                "DELETE FROM team WHERE platform = 'twitch' AND platform_user_id = ?1
                 AND channel IN (
                    SELECT t.channel FROM team t JOIN identities i
                      ON i.platform = t.platform AND i.platform_user_id = t.platform_user_id
                    WHERE i.account_id = ?2 AND (i.platform != 'twitch' OR i.platform_user_id != ?1)
                    UNION SELECT platform || ':' || platform_user_id FROM identities WHERE account_id = ?2
                 )",
                vec![r.platform_user_id.as_str().into(), r.new_account_id.as_str().into()],
            )?;
        }
        let account_id = self
            .sql
            .exec(
                "SELECT account_id AS value FROM identities WHERE platform = ? AND platform_user_id = ?",
                vec![r.platform.into(), r.platform_user_id.into()],
            )?
            .one::<TextRow>()?
            .value;
        Response::from_json(&ResolveResult {
            created: account_id == r.new_account_id,
            account_id,
        })
    }
}
