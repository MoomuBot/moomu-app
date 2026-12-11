//! Storage for signing in without a platform, inside the two account
//! Durable Objects. `login.rs` is the only caller.
//!
//! In each `AccountDo` (one per account): the verified email address, the
//! username a password signs in with, the password hash, the two-factor secret (sealed with `MOOMU_TOKEN_KEY`),
//! recovery code hashes, passkeys and when each session last confirmed it
//! was really them.
//!
//! In the single `DirectoryDo`: email addresses and usernames map to
//! accounts through the existing `identities` table (platforms `email` and
//! `username`); here are the passkey
//! index, short lived sign-in requests (email links and codes, two-factor
//! steps, passkey challenges), rate limits and whether email can be sent.
//!
//! Secrets never sit here in the clear: links, codes and recovery codes are
//! kept as SHA-256 hashes, passwords as Argon2id hashes.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

pub const ACCOUNT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS login_email (
    email       TEXT PRIMARY KEY,
    verified_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_username (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    username   TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_password (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    phc        TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_totp (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    sealed     TEXT NOT NULL,
    enabled    INTEGER NOT NULL,
    last_step  INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_recovery (
    hash    TEXT PRIMARY KEY,
    used_at INTEGER
);
CREATE TABLE IF NOT EXISTS login_passkeys (
    credential_id TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    jwk           TEXT NOT NULL,
    alg           INTEGER NOT NULL,
    sign_count    INTEGER NOT NULL,
    synced        INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
);
CREATE TABLE IF NOT EXISTS login_reauth (
    session_hash TEXT PRIMARY KEY,
    at           INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_challenge (
    kind       TEXT PRIMARY KEY,
    challenge  TEXT NOT NULL,
    expires_at INTEGER NOT NULL
)
";

pub const DIRECTORY_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS passkey_index (
    credential_id TEXT PRIMARY KEY,
    account_id    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS passkey_index_account ON passkey_index (account_id);
CREATE TABLE IF NOT EXISTS login_requests (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    code_hash  TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_requests_token ON login_requests (token_hash);
CREATE TABLE IF NOT EXISTS login_rate (
    key   TEXT PRIMARY KEY,
    start INTEGER NOT NULL,
    count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
)
";

/// Tables `AccountDo`'s `/erase` empties.
pub const ACCOUNT_TABLES: [&str; 8] = [
    "login_email",
    "login_username",
    "login_password",
    "login_totp",
    "login_recovery",
    "login_passkeys",
    "login_reauth",
    "login_challenge",
];

/// Wrong codes allowed on one request before it is thrown away.
pub const MAX_ATTEMPTS: i64 = 5;

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

fn ok() -> Result<Response> {
    Response::empty().map(|r| r.with_status(204))
}

fn rows(sql: &SqlStorage, q: &str, args: Vec<SqlStorageValue>) -> Result<Vec<Value>> {
    sql.exec(q, if args.is_empty() { None } else { Some(args) })?
        .to_array::<Value>()
}

fn first(sql: &SqlStorage, q: &str, args: Vec<SqlStorageValue>) -> Result<Option<Value>> {
    Ok(rows(sql, q, args)?.into_iter().next())
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

fn n(v: &Value, k: &str) -> i64 {
    v[k].as_f64()
        .or_else(|| v[k].as_i64().map(|i| i as f64))
        .unwrap_or(0.0) as i64
}

/* ------------------------------------------------------------ AccountDo */

/// A passkey as the account keeps it.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StoredPasskey {
    pub credential_id: String,
    pub name: String,
    pub jwk: String,
    pub alg: i64,
    pub sign_count: i64,
    pub synced: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_used_at: Option<i64>,
}

/// `AccountDo` routes under `/login/`. `op` is the rest of the path.
pub async fn account(sql: &SqlStorage, op: &str, mut req: Request) -> Result<Response> {
    let body: Value = if req.method() == Method::Post {
        req.json().await.unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let now = now_ms();
    match op {
        // A new account made by email: give it its id, as linking a platform does.
        "init" => {
            sql.exec(
                "INSERT INTO meta (key, value) VALUES ('id', ?) ON CONFLICT(key) DO NOTHING",
                vec![s(&body, "accountId").into()],
            )?;
            sql.exec(
                "INSERT INTO meta (key, value) VALUES ('created_at', ?) ON CONFLICT(key) DO NOTHING",
                vec![now.to_string().into()],
            )?;
            ok()
        }
        "state" => {
            let email = first(
                sql,
                "SELECT email, verified_at FROM login_email LIMIT 1",
                vec![],
            )?;
            let username = first(sql, "SELECT username FROM login_username", vec![])?;
            let password = first(sql, "SELECT updated_at FROM login_password", vec![])?;
            let totp = first(sql, "SELECT enabled, created_at FROM login_totp", vec![])?;
            let recovery = first(
                sql,
                "SELECT COUNT(*) AS n FROM login_recovery WHERE used_at IS NULL",
                vec![],
            )?;
            let passkeys = rows(
                sql,
                "SELECT credential_id, name, synced, created_at, last_used_at FROM login_passkeys
                 ORDER BY created_at",
                vec![],
            )?;
            let platforms = rows(sql, "SELECT platform FROM identities", vec![])?;
            Response::from_json(&json!({
                "email": email.as_ref().map(|e| s(e, "email")),
                "emailVerifiedAt": email.as_ref().map(|e| n(e, "verified_at")),
                "username": username.as_ref().map(|u| s(u, "username")),
                "password": password.is_some(),
                "passwordUpdatedAt": password.as_ref().map(|p| n(p, "updated_at")),
                "totp": totp.as_ref().is_some_and(|t| n(t, "enabled") == 1),
                "totpSince": totp.as_ref().filter(|t| n(t, "enabled") == 1).map(|t| n(t, "created_at")),
                "recoveryLeft": recovery.as_ref().map(|r| n(r, "n")).unwrap_or(0),
                "passkeys": passkeys.iter().map(|p| json!({
                    "id": s(p, "credential_id"),
                    "name": s(p, "name"),
                    "synced": n(p, "synced") == 1,
                    "createdAt": n(p, "created_at"),
                    "lastUsedAt": p["last_used_at"].as_f64().map(|v| v as i64),
                })).collect::<Vec<_>>(),
                "platforms": platforms.iter().map(|r| s(r, "platform")).collect::<Vec<_>>(),
            }))
        }
        "email/set" => {
            sql.exec("DELETE FROM login_email", None)?;
            sql.exec(
                "INSERT INTO login_email (email, verified_at) VALUES (?, ?)",
                vec![s(&body, "email").into(), now.into()],
            )?;
            ok()
        }
        "email/remove" => {
            sql.exec("DELETE FROM login_email", None)?;
            ok()
        }
        "username/set" => {
            sql.exec(
                "INSERT INTO login_username (id, username, updated_at) VALUES (1, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET username = excluded.username, updated_at = excluded.updated_at",
                vec![s(&body, "username").into(), now.into()],
            )?;
            ok()
        }
        "password/get" => {
            let row = first(sql, "SELECT phc FROM login_password", vec![])?;
            Response::from_json(&json!({ "phc": row.map(|r| s(&r, "phc")) }))
        }
        "password/set" => {
            sql.exec(
                "INSERT INTO login_password (id, phc, updated_at) VALUES (1, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET phc = excluded.phc, updated_at = excluded.updated_at",
                vec![s(&body, "phc").into(), now.into()],
            )?;
            ok()
        }
        "password/remove" => {
            sql.exec("DELETE FROM login_password", None)?;
            ok()
        }
        "totp/get" => {
            let row = first(
                sql,
                "SELECT sealed, enabled, last_step FROM login_totp",
                vec![],
            )?;
            Response::from_json(&json!({
                "sealed": row.as_ref().map(|r| s(r, "sealed")),
                "enabled": row.as_ref().is_some_and(|r| n(r, "enabled") == 1),
                "lastStep": row.as_ref().map(|r| n(r, "last_step")).unwrap_or(0),
            }))
        }
        // A new secret waiting for its first code. Never replaces one in use.
        "totp/pending" => {
            sql.exec("DELETE FROM login_totp WHERE enabled = 0", None)?;
            sql.exec(
                "INSERT INTO login_totp (id, sealed, enabled, last_step, created_at) VALUES (1, ?, 0, 0, ?)
                 ON CONFLICT(id) DO NOTHING",
                vec![s(&body, "sealed").into(), now.into()],
            )?;
            ok()
        }
        // Records the step a code matched; refuses a step already used, so
        // two requests with one code cannot both pass.
        "totp/use" => {
            let step = n(&body, "step");
            sql.exec(
                "UPDATE login_totp SET last_step = ? WHERE last_step < ?",
                vec![step.into(), step.into()],
            )?;
            let row = first(sql, "SELECT last_step FROM login_totp", vec![])?;
            if row.is_some_and(|r| n(&r, "last_step") == step) {
                ok()
            } else {
                Response::error("Used", 409)
            }
        }
        "totp/enable" => {
            sql.exec(
                "UPDATE login_totp SET enabled = 1, created_at = ?, last_step = ? WHERE enabled = 0",
                vec![now.into(), n(&body, "step").into()],
            )?;
            replace_recovery(sql, &body)?;
            ok()
        }
        "totp/remove" => {
            sql.exec("DELETE FROM login_totp", None)?;
            sql.exec("DELETE FROM login_recovery", None)?;
            ok()
        }
        "recovery/set" => {
            replace_recovery(sql, &body)?;
            ok()
        }
        "recovery/use" => {
            sql.exec(
                "UPDATE login_recovery SET used_at = ? WHERE hash = ? AND used_at IS NULL",
                vec![now.into(), s(&body, "hash").into()],
            )?;
            let used = first(
                sql,
                "SELECT used_at FROM login_recovery WHERE hash = ? AND used_at = ?",
                vec![s(&body, "hash").into(), now.into()],
            )?;
            if used.is_some() {
                ok()
            } else {
                Response::error("No such code", 404)
            }
        }
        "challenge/put" => {
            sql.exec(
                "INSERT INTO login_challenge (kind, challenge, expires_at) VALUES (?, ?, ?)
                 ON CONFLICT(kind) DO UPDATE SET challenge = excluded.challenge, expires_at = excluded.expires_at",
                vec![
                    s(&body, "kind").into(),
                    s(&body, "challenge").into(),
                    n(&body, "expiresAt").into(),
                ],
            )?;
            ok()
        }
        // Single use: read and forget.
        "challenge/take" => {
            let kind = s(&body, "kind");
            let row = first(
                sql,
                "SELECT challenge FROM login_challenge WHERE kind = ? AND expires_at > ?",
                vec![kind.clone().into(), now.into()],
            )?;
            sql.exec(
                "DELETE FROM login_challenge WHERE kind = ?",
                vec![kind.into()],
            )?;
            match row {
                Some(r) => Response::from_json(&json!({ "challenge": s(&r, "challenge") })),
                None => Response::error("No challenge", 404),
            }
        }
        "passkey/list" => {
            let list = rows(sql, "SELECT credential_id FROM login_passkeys", vec![])?;
            Response::from_json(
                &list
                    .iter()
                    .map(|r| s(r, "credential_id"))
                    .collect::<Vec<_>>(),
            )
        }
        "passkey/add" => {
            let p: StoredPasskey = serde_json::from_value(body)?;
            sql.exec(
                "INSERT INTO login_passkeys (credential_id, name, jwk, alg, sign_count, synced, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                vec![
                    p.credential_id.into(),
                    p.name.into(),
                    p.jwk.into(),
                    p.alg.into(),
                    p.sign_count.into(),
                    (p.synced as i64).into(),
                    now.into(),
                ],
            )?;
            ok()
        }
        "passkey/get" => {
            let row = first(
                sql,
                "SELECT credential_id, name, jwk, alg, sign_count, synced FROM login_passkeys
                 WHERE credential_id = ?",
                vec![s(&body, "id").into()],
            )?;
            match row {
                Some(r) => Response::from_json(&StoredPasskey {
                    credential_id: s(&r, "credential_id"),
                    name: s(&r, "name"),
                    jwk: s(&r, "jwk"),
                    alg: n(&r, "alg"),
                    sign_count: n(&r, "sign_count"),
                    synced: n(&r, "synced") == 1,
                    created_at: 0,
                    last_used_at: None,
                }),
                None => Response::error("No passkey", 404),
            }
        }
        "passkey/used" => {
            sql.exec(
                "UPDATE login_passkeys SET sign_count = MAX(sign_count, ?), last_used_at = ?
                 WHERE credential_id = ?",
                vec![n(&body, "count").into(), now.into(), s(&body, "id").into()],
            )?;
            ok()
        }
        "passkey/rename" => {
            sql.exec(
                "UPDATE login_passkeys SET name = ? WHERE credential_id = ?",
                vec![s(&body, "name").into(), s(&body, "id").into()],
            )?;
            ok()
        }
        "passkey/remove" => {
            sql.exec(
                "DELETE FROM login_passkeys WHERE credential_id = ?",
                vec![s(&body, "id").into()],
            )?;
            ok()
        }
        // When this session last proved it was really them, and when it began.
        "session/age" => {
            let hash = s(&body, "hash");
            let session = first(
                sql,
                "SELECT created_at FROM sessions WHERE hash = ? AND expires_at > ?",
                vec![hash.clone().into(), now.into()],
            )?;
            let reauth = first(
                sql,
                "SELECT at FROM login_reauth WHERE session_hash = ?",
                vec![hash.into()],
            )?;
            Response::from_json(&json!({
                "createdAt": session.as_ref().map(|r| n(r, "created_at")),
                "reauthAt": reauth.as_ref().map(|r| n(r, "at")),
            }))
        }
        "session/reauth" => {
            sql.exec(
                "DELETE FROM login_reauth WHERE session_hash NOT IN (SELECT hash FROM sessions)",
                None,
            )?;
            sql.exec(
                "INSERT INTO login_reauth (session_hash, at) VALUES (?, ?)
                 ON CONFLICT(session_hash) DO UPDATE SET at = excluded.at",
                vec![s(&body, "hash").into(), now.into()],
            )?;
            ok()
        }
        "session/count" => {
            let row = first(
                sql,
                "SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?",
                vec![now.into()],
            )?;
            Response::from_json(&json!({ "count": row.map(|r| n(&r, "n")).unwrap_or(0) }))
        }
        // Sign out everywhere else: browsers only. Apps keep their own tokens,
        // which Settings > Connected apps removes.
        "session/others" => {
            sql.exec(
                "DELETE FROM sessions WHERE hash != ?",
                vec![s(&body, "keep").into()],
            )?;
            sql.exec(
                "DELETE FROM login_reauth WHERE session_hash != ?",
                vec![s(&body, "keep").into()],
            )?;
            ok()
        }
        _ => Response::error("Not found", 404),
    }
}

fn replace_recovery(sql: &SqlStorage, body: &Value) -> Result<()> {
    sql.exec("DELETE FROM login_recovery", None)?;
    for h in body["recovery"].as_array().into_iter().flatten() {
        if let Some(h) = h.as_str() {
            sql.exec(
                "INSERT INTO login_recovery (hash, used_at) VALUES (?, NULL) ON CONFLICT(hash) DO NOTHING",
                vec![h.into()],
            )?;
        }
    }
    Ok(())
}

/* ---------------------------------------------------------- DirectoryDo */

/// A short lived sign-in request: an email link and code, a two-factor
/// step, a passkey challenge or an address being added.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct LoginRequest {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub token_hash: String,
    #[serde(default)]
    pub code_hash: String,
    #[serde(default)]
    pub expires_at: i64,
}

fn request_from(row: &Value) -> LoginRequest {
    LoginRequest {
        id: s(row, "id"),
        kind: s(row, "kind"),
        data: serde_json::from_str(&s(row, "data")).unwrap_or(Value::Null),
        token_hash: String::new(),
        code_hash: String::new(),
        expires_at: n(row, "expires_at"),
    }
}

/// `DirectoryDo` routes under `/login/`.
pub async fn directory(sql: &SqlStorage, op: &str, mut req: Request) -> Result<Response> {
    let body: Value = req.json().await.unwrap_or(Value::Null);
    let now = now_ms();
    match op {
        // An address (or other identity) for an account: refused when it
        // already belongs to another account.
        "identity/put" => {
            let (platform, id, account) =
                (s(&body, "platform"), s(&body, "id"), s(&body, "accountId"));
            sql.exec(
                "INSERT INTO identities (platform, platform_user_id, account_id) VALUES (?, ?, ?)
                 ON CONFLICT(platform, platform_user_id) DO NOTHING",
                vec![
                    platform.clone().into(),
                    id.clone().into(),
                    account.clone().into(),
                ],
            )?;
            let owner = first(
                sql,
                "SELECT account_id FROM identities WHERE platform = ? AND platform_user_id = ?",
                vec![platform.into(), id.into()],
            )?;
            if owner.is_some_and(|o| s(&o, "account_id") == account) {
                ok()
            } else {
                Response::error("Taken", 409)
            }
        }
        "identity/remove" => {
            sql.exec(
                "DELETE FROM identities WHERE platform = ? AND platform_user_id = ? AND account_id = ?",
                vec![
                    s(&body, "platform").into(),
                    s(&body, "id").into(),
                    s(&body, "accountId").into(),
                ],
            )?;
            ok()
        }
        "request/put" => {
            let r: LoginRequest = serde_json::from_value(body)?;
            sql.exec(
                "DELETE FROM login_requests WHERE expires_at < ?",
                vec![now.into()],
            )?;
            sql.exec(
                "INSERT INTO login_requests (id, kind, data, token_hash, code_hash, attempts, expires_at)
                 VALUES (?, ?, ?, ?, ?, 0, ?)",
                vec![
                    r.id.into(),
                    r.kind.into(),
                    r.data.to_string().into(),
                    r.token_hash.into(),
                    r.code_hash.into(),
                    r.expires_at.into(),
                ],
            )?;
            ok()
        }
        // Redeem a link: the request is used up whatever happens next.
        "request/token" => {
            let hash = s(&body, "tokenHash");
            let row = first(
                sql,
                "SELECT id, kind, data, expires_at FROM login_requests
                 WHERE token_hash = ? AND token_hash != '' AND kind = ? AND expires_at > ?",
                vec![hash.clone().into(), s(&body, "kind").into(), now.into()],
            )?;
            match row {
                Some(r) => {
                    sql.exec(
                        "DELETE FROM login_requests WHERE id = ?",
                        vec![s(&r, "id").into()],
                    )?;
                    Response::from_json(&request_from(&r))
                }
                None => Response::error("No request", 404),
            }
        }
        // Try a typed code against one request. A match uses the request up;
        // a miss counts, and the fifth miss throws the request away.
        "request/code" => {
            let id = s(&body, "id");
            let row = first(
                sql,
                "SELECT id, kind, data, code_hash, attempts, expires_at FROM login_requests
                 WHERE id = ? AND kind = ? AND expires_at > ?",
                vec![id.clone().into(), s(&body, "kind").into(), now.into()],
            )?;
            let Some(r) = row else {
                return Response::error("No request", 404);
            };
            if moomu_core::login::constant_eq(
                s(&r, "code_hash").as_bytes(),
                s(&body, "codeHash").as_bytes(),
            ) && !s(&r, "code_hash").is_empty()
            {
                sql.exec("DELETE FROM login_requests WHERE id = ?", vec![id.into()])?;
                return Response::from_json(&request_from(&r));
            }
            if n(&r, "attempts") + 1 >= MAX_ATTEMPTS {
                sql.exec("DELETE FROM login_requests WHERE id = ?", vec![id.into()])?;
                return Response::error("Too many tries", 429);
            }
            sql.exec(
                "UPDATE login_requests SET attempts = attempts + 1 WHERE id = ?",
                vec![id.into()],
            )?;
            Response::error("Wrong code", 403)
        }
        // A two-factor step: read it, counting the try. The Worker checks
        // the code against the account and then deletes the request.
        "request/attempt" => {
            let id = s(&body, "id");
            let row = first(
                sql,
                "SELECT id, kind, data, token_hash, attempts, expires_at FROM login_requests
                 WHERE id = ? AND kind = ? AND expires_at > ?",
                vec![id.clone().into(), s(&body, "kind").into(), now.into()],
            )?;
            let Some(r) = row else {
                return Response::error("No request", 404);
            };
            if !moomu_core::login::constant_eq(
                s(&r, "token_hash").as_bytes(),
                s(&body, "tokenHash").as_bytes(),
            ) {
                return Response::error("No request", 404);
            }
            if n(&r, "attempts") >= MAX_ATTEMPTS {
                sql.exec("DELETE FROM login_requests WHERE id = ?", vec![id.into()])?;
                return Response::error("Too many tries", 429);
            }
            if body["count"].as_bool().unwrap_or(true) {
                sql.exec(
                    "UPDATE login_requests SET attempts = attempts + 1 WHERE id = ?",
                    vec![id.into()],
                )?;
            }
            Response::from_json(&request_from(&r))
        }
        "request/delete" => {
            sql.exec(
                "DELETE FROM login_requests WHERE id = ?",
                vec![s(&body, "id").into()],
            )?;
            ok()
        }
        // Fixed windows: `limit` uses of `key` per `windowMs`. Answers 429
        // once spent; `peek` only reads.
        "rate" => {
            let key = s(&body, "key");
            let window = n(&body, "windowMs").max(1);
            let limit = n(&body, "limit").max(1);
            if body["reset"].as_bool().unwrap_or(false) {
                sql.exec("DELETE FROM login_rate WHERE key = ?", vec![key.into()])?;
                return ok();
            }
            sql.exec(
                "DELETE FROM login_rate WHERE start < ?",
                vec![(now - 86_400_000).into()],
            )?;
            let row = first(
                sql,
                "SELECT start, count FROM login_rate WHERE key = ?",
                vec![key.clone().into()],
            )?;
            let (start, count) = match row {
                Some(r) if n(&r, "start") + window > now => (n(&r, "start"), n(&r, "count")),
                _ => (now, 0),
            };
            if count >= limit {
                return Response::error("Too many", 429);
            }
            if !body["peek"].as_bool().unwrap_or(false) {
                sql.exec(
                    "INSERT INTO login_rate (key, start, count) VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET start = excluded.start, count = excluded.count",
                    vec![key.into(), start.into(), (count + 1).into()],
                )?;
            }
            ok()
        }
        "passkey/put" => {
            sql.exec(
                "INSERT INTO passkey_index (credential_id, account_id) VALUES (?, ?)
                 ON CONFLICT(credential_id) DO NOTHING",
                vec![s(&body, "id").into(), s(&body, "accountId").into()],
            )?;
            let owner = first(
                sql,
                "SELECT account_id FROM passkey_index WHERE credential_id = ?",
                vec![s(&body, "id").into()],
            )?;
            if owner.is_some_and(|o| s(&o, "account_id") == s(&body, "accountId")) {
                ok()
            } else {
                Response::error("Taken", 409)
            }
        }
        "passkey/find" => {
            let row = first(
                sql,
                "SELECT account_id FROM passkey_index WHERE credential_id = ?",
                vec![s(&body, "id").into()],
            )?;
            match row {
                Some(r) => Response::from_json(&json!({ "accountId": s(&r, "account_id") })),
                None => Response::error("No passkey", 404),
            }
        }
        "passkey/remove" => {
            sql.exec(
                "DELETE FROM passkey_index WHERE credential_id = ? AND account_id = ?",
                vec![s(&body, "id").into(), s(&body, "accountId").into()],
            )?;
            ok()
        }
        "meta/get" => {
            let row = first(
                sql,
                "SELECT value FROM login_meta WHERE key = ?",
                vec![s(&body, "key").into()],
            )?;
            Response::from_json(&json!({ "value": row.map(|r| s(&r, "value")) }))
        }
        "meta/set" => {
            sql.exec(
                "INSERT INTO login_meta (key, value) VALUES (?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                vec![s(&body, "key").into(), s(&body, "value").into()],
            )?;
            ok()
        }
        _ => Response::error("Not found", 404),
    }
}
