//! Signing in to Moomu without a streaming platform, and Settings >
//! Sign-in & security.
//!
//! Every account starts from a streaming platform (Twitch today). Once
//! signed in, a person can add:
//!
//! * an email address, proved with a six digit code, which then signs in
//!   with a link or a code sent to it (`/v1/login/email`);
//! * a password for that address, hashed with Argon2id and checked against
//!   Have I Been Pwned's range API (only five characters of its SHA-1 leave);
//! * passkeys (WebAuthn), which sign in without two-factor because they are
//!   already two factors;
//! * two-factor codes from an authenticator app (TOTP), with ten recovery
//!   codes.
//!
//! Every sign-in path ends in [`begin_session`], which asks for the
//! two-factor code when the account has it on.
//!
//! Safety rules kept throughout:
//! * Answers never say whether an address has an account. Email sign-in
//!   always says "check your email"; the email itself says when there is no
//!   account. Password sign-in gives one error for every failure and spends
//!   the same work on unknown addresses.
//! * Links and codes are single use, expire in 15 minutes and are kept only
//!   as hashes. A code allows five tries.
//! * Every route is rate limited per address, per network address and per
//!   account (`login_store` `rate`).
//! * Changes in Settings need a recent confirmation (a password, an
//!   authenticator code, a passkey, or signing in again in the last ten
//!   minutes), and Moomu never lets the last way in be removed.
//! * Every state-changing request must come from Moomu's own pages
//!   (`auth::same_origin`), and the session routes accept only the browser
//!   cookie, never an app's API token.
//! * Each change to sign-in emails the account's address.

use moomu_core::auth::{
    cookie, hash_secret, set_cookie, SessionToken, SESSION_COOKIE, SESSION_DAYS,
};
use moomu_core::login as core;
use serde_json::{json, Value};
use worker::js_sys::{self, Array, Function, Object, Reflect, Uint8Array};
use worker::wasm_bindgen::{JsCast, JsValue};
use worker::wasm_bindgen_futures::JsFuture;
use worker::*;

use crate::account::{SessionRequest, ViewerProof};
use crate::auth::{is_https, origin, same_origin, Session};
use crate::util::{random_bytes, random_hex, SealKeys};

/// The pending email sign-in's request id (so a typed code finds it).
const LOGIN_COOKIE: &str = "moomu_login";
/// The pending two-factor step: request id and secret.
const MFA_COOKIE: &str = "moomu_mfa";
/// The pending passkey sign-in's challenge.
const PASSKEY_COOKIE: &str = "moomu_passkey";
const COOKIE_PATH: &str = "/v1/login";

const MINUTE: i64 = 60_000;
/// How long an email link or code works.
const EMAIL_TTL: i64 = 15 * MINUTE;
/// How long the two-factor step may take.
const MFA_TTL: i64 = 10 * MINUTE;
/// How long a passkey prompt may take.
const PASSKEY_TTL: i64 = 5 * MINUTE;
/// How long a confirmation (or a fresh sign-in) counts as recent.
pub(crate) const RECENT: i64 = 10 * MINUTE;
const MAX_PASSKEYS: usize = 10;

/// Platforms the sign-in page offers a button for: each has a GET
/// `/auth/<platform>/start?next=` that signs in (or makes an account),
/// in alphabetical order so none of them reads as the main one.
const SIGN_IN_STARTS: &[&str] = &["kick", "twitch", "youtube"];
/// Linked platforms that count as a way to sign in.
const SIGN_IN_PLATFORMS: &[&str] = &["kick", "twitch", "youtube"];

const TOO_MANY: &str = "Too many tries. Wait a few minutes and try again.";

fn now_ms() -> i64 {
    Date::now().as_millis() as i64
}

/* ------------------------------------------------------------ plumbing */

async fn call(stub: &Stub, url: &str, body: &Value) -> Result<Response> {
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(body.to_string().into()));
    stub.fetch_with_request(Request::new_with_init(url, &init)?)
        .await
}

async fn dir(env: &Env, op: &str, body: Value) -> Result<Response> {
    let stub = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    call(&stub, &format!("https://directory/login/{op}"), &body).await
}

async fn acct(env: &Env, account_id: &str, op: &str, body: Value) -> Result<Response> {
    call(
        &crate::auth::account(env, account_id)?,
        &format!("https://account/login/{op}"),
        &body,
    )
    .await
}

/// The JSON of a 2xx answer, or `None`.
async fn ok_json(mut res: Response) -> Result<Option<Value>> {
    if res.status_code() >= 300 {
        return Ok(None);
    }
    Ok(Some(res.json().await?))
}

fn ok(res: &Response) -> bool {
    res.status_code() < 300
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_string()
}

fn reply(v: Value, status: u16, cookies: &[String]) -> Result<Response> {
    let mut res = Response::from_json(&v)?.with_status(status);
    let h = res.headers_mut();
    h.set("Cache-Control", "no-store")?;
    for c in cookies {
        h.append("Set-Cookie", c)?;
    }
    Ok(res)
}

fn fail(status: u16, message: &str) -> Result<Response> {
    reply(json!({ "error": message }), status, &[])
}

async fn body(req: &mut Request) -> Value {
    req.json().await.unwrap_or(Value::Null)
}

fn cookie_value(req: &Request, name: &str) -> Option<String> {
    let header = req.headers().get("Cookie").ok().flatten()?;
    cookie(&header, name).map(str::to_string)
}

fn clear(req: &Request, name: &str) -> String {
    set_cookie(name, "", COOKIE_PATH, 0, is_https(req))
}

/// The caller's network address, hashed, for rate limits.
fn client(req: &Request) -> String {
    let ip = req
        .headers()
        .get("CF-Connecting-IP")
        .ok()
        .flatten()
        .unwrap_or_else(|| "local".into());
    hash_secret(&ip)[..24].to_string()
}

/// True while `key` has uses left: `limit` per `window` milliseconds.
async fn allow(env: &Env, key: &str, limit: i64, window: i64) -> Result<bool> {
    let res = dir(
        env,
        "rate",
        json!({ "key": key, "limit": limit, "windowMs": window }),
    )
    .await?;
    Ok(ok(&res))
}

fn rp_id(req: &Request) -> Result<String> {
    Ok(req.url()?.host_str().unwrap_or_default().to_string())
}

/// Where to go after signing in: Moomu's own pages only.
fn next_of(v: &Value) -> String {
    let n = s(v, "next");
    crate::auth::safe_next(&n).unwrap_or("/app").to_string()
}

/* --------------------------------------------------------------- email */

/// The address mail comes from.
fn mail_from(env: &Env) -> String {
    env.var("MOOMU_EMAIL_FROM")
        .map(|v| v.to_string())
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "noreply@moomu.live".into())
}

/// Set in tests: mail is posted there as JSON instead of sent.
fn outbox(env: &Env) -> Option<String> {
    env.var("MOOMU_EMAIL_OUTBOX_URL")
        .map(|v| v.to_string())
        .ok()
        .filter(|v| !v.is_empty())
}

/// Whether Moomu can send email: moomu.live is set up in Cloudflare Email
/// Service and a send has worked. Email sign-in stays hidden until then.
pub async fn email_ready(env: &Env) -> Result<bool> {
    if outbox(env).is_some() {
        return Ok(true);
    }
    let v = ok_json(dir(env, "meta/get", json!({ "key": "email_ready" })).await?).await?;
    Ok(v.is_some_and(|v| s(&v, "value") == "1"))
}

async fn set_email_ready(env: &Env, ready: bool) -> Result<()> {
    dir(
        env,
        "meta/set",
        json!({ "key": "email_ready", "value": if ready { "1" } else { "0" } }),
    )
    .await?;
    Ok(())
}

struct Mail {
    to: String,
    subject: String,
    /// Paragraphs of plain text. A paragraph that is a link becomes a button.
    lines: Vec<String>,
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn mail_html(lines: &[String]) -> String {
    let mut body = String::new();
    for line in lines {
        if line.starts_with("https://") || line.starts_with("http://") {
            body.push_str(&format!(
                "<p style=\"margin:24px 0\"><a href=\"{0}\" style=\"display:inline-block;background:#2f56d6;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:4px;font-weight:600\">Sign in to Moomu</a></p>",
                escape(line)
            ));
        } else if line.len() == 6 && line.chars().all(|c| c.is_ascii_digit()) {
            body.push_str(&format!(
                "<p style=\"font-size:28px;letter-spacing:6px;font-weight:600;margin:16px 0\">{}</p>",
                escape(line)
            ));
        } else {
            body.push_str(&format!(
                "<p style=\"margin:0 0 16px\">{}</p>",
                escape(line)
            ));
        }
    }
    format!(
        "<!doctype html><html><body style=\"margin:0;padding:32px 16px;background:#f4f4f5\"><div style=\"max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#18181b\"><p style=\"font-weight:700;font-size:18px;margin:0 0 24px\">Moomu</p>{body}</div></body></html>"
    )
}

/// Error codes from Email Service that mean moomu.live is not set up.
const NOT_SET_UP: &[&str] = &[
    "E_NO_BINDING",
    "E_SENDER_DOMAIN_NOT_AVAILABLE",
    "E_SENDER_DOMAIN_NOT_CONFIGURED",
    "E_EMAIL_SENDING_NOT_READY",
    "E_SENDER_NOT_VERIFIED",
];

/// Sends `mail`, or answers the Email Service error code. Counts toward a
/// daily cap (Worker var `MOOMU_EMAIL_DAILY_LIMIT`, 500 by default) so a
/// flood cannot run up the bill.
async fn send_mail(env: &Env, mail: Mail) -> Result<std::result::Result<(), String>> {
    let cap = env
        .var("MOOMU_EMAIL_DAILY_LIMIT")
        .ok()
        .and_then(|v| v.to_string().parse::<i64>().ok())
        .unwrap_or(500);
    if !allow(env, "mail:day", cap, 24 * 60 * MINUTE).await? {
        console_error!("Daily email limit reached");
        return Ok(Err("E_DAILY_CAP".into()));
    }
    let text = mail.lines.join("\n\n");
    let html = mail_html(&mail.lines);
    let from = mail_from(env);
    if let Some(url) = outbox(env) {
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_body(Some(
            json!({ "to": mail.to, "from": from, "subject": mail.subject, "text": text, "html": html })
                .to_string()
                .into(),
        ));
        let headers = Headers::new();
        headers.set("Content-Type", "application/json")?;
        init.with_headers(headers);
        let res = Fetch::Request(Request::new_with_init(&url, &init)?)
            .send()
            .await?;
        return Ok(if ok(&res) {
            Ok(())
        } else {
            Err("E_OUTBOX".into())
        });
    }
    let binding = Reflect::get(env, &"EMAIL".into()).unwrap_or(JsValue::UNDEFINED);
    let send = Reflect::get(&binding, &"send".into())
        .ok()
        .and_then(|f| f.dyn_into::<Function>().ok());
    let Some(send) = send else {
        set_email_ready(env, false).await?;
        return Ok(Err("E_NO_BINDING".into()));
    };
    let msg = Object::new();
    let sender = Object::new();
    Reflect::set(&sender, &"email".into(), &from.as_str().into())?;
    Reflect::set(&sender, &"name".into(), &"Moomu".into())?;
    Reflect::set(&msg, &"from".into(), &sender)?;
    Reflect::set(&msg, &"to".into(), &mail.to.as_str().into())?;
    Reflect::set(&msg, &"subject".into(), &mail.subject.as_str().into())?;
    Reflect::set(&msg, &"text".into(), &text.as_str().into())?;
    Reflect::set(&msg, &"html".into(), &html.as_str().into())?;
    let sent = match send.call1(&binding, &msg) {
        Ok(p) => match p.dyn_into::<js_sys::Promise>() {
            Ok(p) => JsFuture::from(p).await,
            Err(v) => Err(v),
        },
        Err(e) => Err(e),
    };
    match sent {
        Ok(_) => {
            if !email_ready(env).await? {
                set_email_ready(env, true).await?;
            }
            Ok(Ok(()))
        }
        Err(e) => {
            let code = Reflect::get(&e, &"code".into())
                .ok()
                .and_then(|c| c.as_string())
                .unwrap_or_else(|| "E_UNKNOWN".into());
            let message = Reflect::get(&e, &"message".into())
                .ok()
                .and_then(|c| c.as_string())
                .unwrap_or_default();
            console_error!(
                "Email to {} failed: {code} {message}",
                core::mask_email(&mail.to)
            );
            if NOT_SET_UP.contains(&code.as_str()) {
                set_email_ready(env, false).await?;
            }
            Ok(Err(code))
        }
    }
}

/// Tells the account's address about a change to how it signs in. Best
/// effort: a failure never blocks the change.
pub(crate) async fn notify(env: &Env, account_id: &str, what: &str) {
    let Ok(Some(state)) = state(env, account_id).await else {
        return;
    };
    let Some(to) = state["email"].as_str().map(str::to_string) else {
        return;
    };
    notify_address(env, &to, what).await;
}

async fn notify_address(env: &Env, to: &str, what: &str) {
    if !email_ready(env).await.unwrap_or(false) {
        return;
    }
    let mail = Mail {
        to: to.into(),
        subject: "A change to how you sign in to Moomu".into(),
        lines: vec![
            format!("{what}."),
            "If this was you, there's nothing to do.".into(),
            "If it wasn't, sign in to Moomu, open Settings > Sign-in & security, and choose Sign out everywhere else. Then change anything you don't recognise.".into(),
        ],
    };
    if let Err(e) = send_mail(env, mail).await {
        console_error!("Notice failed: {e}");
    }
}

/* ------------------------------------------------------------ sessions */

async fn state(env: &Env, account_id: &str) -> Result<Option<Value>> {
    ok_json(acct(env, account_id, "state", json!({})).await?).await
}

/// How many ways into the account there are: each linked platform that can
/// sign in, the email address (link and code) and each passkey. A password
/// needs the address, so it adds none. Platform unlinking refuses when this
/// would reach zero.
pub async fn sign_in_method_count(env: &Env, account_id: &str) -> Result<usize> {
    Ok(state(env, account_id)
        .await?
        .map(|v| method_count(&v))
        .unwrap_or(0))
}

fn method_count(v: &Value) -> usize {
    let platforms = v["platforms"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|p| p.as_str().is_some_and(|p| SIGN_IN_PLATFORMS.contains(&p)))
                .count()
        })
        .unwrap_or(0);
    let email = usize::from(v["email"].is_string());
    // A password counts when there is a name to type with it.
    let password = usize::from(
        v["password"].as_bool() == Some(true)
            && (v["email"].is_string() || v["username"].is_string()),
    );
    let passkeys = v["passkeys"].as_array().map(Vec::len).unwrap_or(0);
    platforms + email + password + passkeys
}

async fn new_session(
    env: &Env,
    account_id: &str,
    viewer: Option<ViewerProof>,
) -> Result<SessionToken> {
    let token = SessionToken {
        account_id: account_id.to_string(),
        secret: random_hex(32)?,
    };
    let res = call(
        &crate::auth::account(env, account_id)?,
        "https://account/sessions",
        &serde_json::to_value(SessionRequest {
            viewer,
            hash: hash_secret(&token.secret),
            expires_at: now_ms() + SESSION_DAYS * 86_400_000,
        })?,
    )
    .await?;
    if !ok(&res) {
        return Err(Error::RustError("could not start the session".into()));
    }
    Ok(token)
}

fn session_cookie(req: &Request, token: &SessionToken) -> String {
    set_cookie(
        SESSION_COOKIE,
        &token.to_cookie_value(),
        "/",
        SESSION_DAYS * 86_400,
        is_https(req),
    )
}

enum Begun {
    /// Signed in: where to go, and the session cookie.
    Session(String, String),
    /// Two-factor is on: the cookie that holds the pending step.
    TwoFactor(String),
}

async fn begin(
    req: &Request,
    env: &Env,
    account_id: &str,
    method: &str,
    next: &str,
    viewer: Option<ViewerProof>,
) -> Result<Begun> {
    if method != "passkey" {
        let totp = ok_json(acct(env, account_id, "totp/get", json!({})).await?).await?;
        if totp.is_some_and(|t| t["enabled"].as_bool() == Some(true)) {
            let id = random_hex(16)?;
            let secret = random_hex(32)?;
            let put = dir(
                env,
                "request/put",
                json!({
                    "id": id,
                    "kind": "mfa",
                    "data": { "accountId": account_id, "next": next, "method": method, "viewer":viewer },
                    "tokenHash": hash_secret(&secret),
                    "codeHash": "",
                    "expiresAt": now_ms() + MFA_TTL,
                }),
            )
            .await?;
            if !ok(&put) {
                return Err(Error::RustError("could not start two-factor".into()));
            }
            return Ok(Begun::TwoFactor(set_cookie(
                MFA_COOKIE,
                &format!("{id}.{secret}"),
                COOKIE_PATH,
                MFA_TTL / 1000,
                is_https(req),
            )));
        }
    }
    let token = new_session(env, account_id, viewer).await?;
    Ok(Begun::Session(
        next.to_string(),
        session_cookie(req, &token),
    ))
}

/// Every sign-in ends here once it knows the account: asks for the
/// two-factor code when the account has it on (`/signin?step=2fa`),
/// otherwise starts the session and goes to `next`. `method` is "twitch",
/// "kick", "youtube", "email", "password" or "passkey"; passkeys skip
/// two-factor. Answers a redirect, for platform callbacks.
pub async fn begin_session(
    req: &Request,
    env: &Env,
    account_id: &str,
    method: &str,
    next: &str,
    viewer: Option<ViewerProof>,
) -> Result<Response> {
    let (location, cookie) = match begin(req, env, account_id, method, next, viewer).await? {
        Begun::Session(next, cookie) => (next, cookie),
        Begun::TwoFactor(cookie) => ("/signin?step=2fa".to_string(), cookie),
    };
    let mut res = Response::empty()?.with_status(302);
    let h = res.headers_mut();
    h.set("Location", &location)?;
    h.set("Cache-Control", "no-store")?;
    h.append("Set-Cookie", &cookie)?;
    Ok(res)
}

/// The same, answered as JSON for the sign-in page's own requests.
async fn begin_json(
    req: &Request,
    env: &Env,
    account_id: &str,
    method: &str,
    next: &str,
    mut cookies: Vec<String>,
) -> Result<Response> {
    match begin(req, env, account_id, method, next, None).await? {
        Begun::Session(next, cookie) => {
            cookies.push(cookie);
            reply(json!({ "next": next }), 200, &cookies)
        }
        Begun::TwoFactor(cookie) => {
            cookies.push(cookie);
            reply(json!({ "twoFactor": true }), 200, &cookies)
        }
    }
}

/* ------------------------------------------------------------- passkeys */

fn subtle() -> Result<JsValue> {
    let crypto = Reflect::get(&js_sys::global(), &"crypto".into())?;
    Ok(Reflect::get(&crypto, &"subtle".into())?)
}

async fn js_await(v: JsValue) -> Result<JsValue> {
    let p: js_sys::Promise = v
        .dyn_into()
        .map_err(|_| Error::RustError("expected a promise".into()))?;
    JsFuture::from(p)
        .await
        .map_err(|e| Error::RustError(format!("{e:?}")))
}

fn obj(pairs: &[(&str, JsValue)]) -> Result<Object> {
    let o = Object::new();
    for (k, v) in pairs {
        Reflect::set(&o, &(*k).into(), v)?;
    }
    Ok(o)
}

fn algorithms(alg: i64) -> Option<(Object, Object)> {
    let (import, verify) = match alg {
        -7 => (
            obj(&[("name", "ECDSA".into()), ("namedCurve", "P-256".into())]),
            obj(&[("name", "ECDSA".into()), ("hash", "SHA-256".into())]),
        ),
        -8 => (
            obj(&[("name", "Ed25519".into())]),
            obj(&[("name", "Ed25519".into())]),
        ),
        -257 => (
            obj(&[
                ("name", "RSASSA-PKCS1-v1_5".into()),
                ("hash", "SHA-256".into()),
            ]),
            obj(&[("name", "RSASSA-PKCS1-v1_5".into())]),
        ),
        _ => return None,
    };
    Some((import.ok()?, verify.ok()?))
}

async fn import_key(jwk: &str, alg: i64) -> Result<Option<JsValue>> {
    let Some((import, _)) = algorithms(alg) else {
        return Ok(None);
    };
    let subtle = subtle()?;
    let f: Function = Reflect::get(&subtle, &"importKey".into())?.dyn_into()?;
    let jwk = js_sys::JSON::parse(jwk)?;
    let usages = Array::of1(&"verify".into());
    let args = Array::of5(&"jwk".into(), &jwk, &import, &false.into(), &usages);
    match f.apply(&subtle, &args) {
        Ok(p) => Ok(js_await(p).await.ok()),
        Err(_) => Ok(None),
    }
}

/// Checks a passkey signature with WebCrypto.
async fn verify_signature(jwk: &str, alg: i64, signature: &[u8], data: &[u8]) -> Result<bool> {
    let Some(key) = import_key(jwk, alg).await? else {
        return Ok(false);
    };
    let Some((_, params)) = algorithms(alg) else {
        return Ok(false);
    };
    let sig = if alg == -7 {
        match core::der_to_raw(signature, 32) {
            Some(raw) => raw,
            None => return Ok(false),
        }
    } else {
        signature.to_vec()
    };
    let subtle = subtle()?;
    let f: Function = Reflect::get(&subtle, &"verify".into())?.dyn_into()?;
    let args = Array::of4(
        &params,
        &key,
        &Uint8Array::from(sig.as_slice()),
        &Uint8Array::from(data),
    );
    match f.apply(&subtle, &args) {
        Ok(p) => Ok(js_await(p).await.ok().and_then(|v| v.as_bool()) == Some(true)),
        Err(_) => Ok(false),
    }
}

fn b64(v: &Value, k: &str) -> Option<Vec<u8>> {
    v[k].as_str().and_then(core::b64url_decode)
}

/// Checks a passkey answer (`navigator.credentials.get`) against the
/// account's stored passkey and `challenge`, and records the use.
async fn check_assertion(
    req: &Request,
    env: &Env,
    account_id: &str,
    body: &Value,
    challenge: &[u8],
) -> Result<bool> {
    let (Some(client_json), Some(auth_bytes), Some(signature)) = (
        b64(body, "clientDataJSON"),
        b64(body, "authenticatorData"),
        b64(body, "signature"),
    ) else {
        return Ok(false);
    };
    let id = s(body, "id");
    let (Some(client), Some(auth)) = (
        core::parse_client_data(&client_json),
        core::parse_auth_data(&auth_bytes),
    ) else {
        return Ok(false);
    };
    if let Some(problem) = core::passkey_problem(
        &client,
        &auth,
        "webauthn.get",
        challenge,
        &origin(req)?,
        &rp_id(req)?,
    ) {
        console_log!("Passkey refused: {problem}");
        return Ok(false);
    }
    if !auth.user_verified() {
        return Ok(false);
    }
    let Some(stored) =
        ok_json(acct(env, account_id, "passkey/get", json!({ "id": id })).await?).await?
    else {
        return Ok(false);
    };
    let jwk = s(&stored, "jwk");
    let alg = stored["alg"].as_i64().unwrap_or(0);
    let signed = core::signed_bytes(&auth_bytes, &client_json);
    if !verify_signature(&jwk, alg, &signature, &signed).await? {
        return Ok(false);
    }
    // A counter that goes backwards means a copied authenticator. Synced
    // passkeys report zero, which says nothing.
    let stored_count = stored["signCount"].as_i64().unwrap_or(0);
    let count = i64::from(auth.sign_count);
    if stored_count > 0 && count > 0 && count <= stored_count {
        console_error!("Passkey counter went backwards");
        return Ok(false);
    }
    acct(
        env,
        account_id,
        "passkey/used",
        json!({ "id": id, "count": count }),
    )
    .await?;
    Ok(true)
}

/* --------------------------------------------------------- two-factor */

/// Checks an authenticator code, or a recovery code, for the account.
/// Each code works once.
async fn check_second_factor(env: &Env, account_id: &str, body: &Value) -> Result<bool> {
    let code: String = s(body, "code")
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if code.len() == 6 && code.chars().all(|c| c.is_ascii_digit()) {
        let Some(t) = ok_json(acct(env, account_id, "totp/get", json!({})).await?).await? else {
            return Ok(false);
        };
        if t["enabled"].as_bool() != Some(true) {
            return Ok(false);
        }
        let Some(secret) = SealKeys::from_env(env)?
            .open(&s(&t, "sealed"))
            .and_then(|b32| core::base32_decode(&b32))
        else {
            return Ok(false);
        };
        let last = t["lastStep"].as_i64().unwrap_or(0);
        let Some(step) = core::totp_check(&secret, &code, now_ms() / 1000, last) else {
            return Ok(false);
        };
        return Ok(ok(&acct(
            env,
            account_id,
            "totp/use",
            json!({ "step": step }),
        )
        .await?));
    }
    let recovery = core::normalize_recovery(&s(body, "code"));
    if recovery.len() < 10 {
        return Ok(false);
    }
    let used = ok(&acct(
        env,
        account_id,
        "recovery/use",
        json!({ "hash": hash_secret(&recovery) }),
    )
    .await?);
    if used {
        notify(env, account_id, "A recovery code was used to sign in").await;
    }
    Ok(used)
}

fn new_recovery_codes() -> Result<(Vec<String>, Vec<String>)> {
    let mut codes = Vec::new();
    let mut hashes = Vec::new();
    for _ in 0..core::RECOVERY_CODES {
        let code = core::recovery_code(random_bytes::<7>()?);
        hashes.push(hash_secret(&core::normalize_recovery(&code)));
        codes.push(code);
    }
    Ok((codes, hashes))
}

/* -------------------------------------------------------- public routes */

/// `/v1/login/...`: signing in. Needs no session.
pub async fn public(mut req: Request, env: &Env, rest: &[&str]) -> Result<Response> {
    let method = req.method();
    if method == Method::Get {
        return match rest {
            ["options"] => reply(
                json!({ "email": email_ready(env).await?, "password": true, "platforms": SIGN_IN_STARTS }),
                200,
                &[],
            ),
            _ => fail(404, "Not found"),
        };
    }
    if method != Method::Post || !same_origin(&req) {
        return fail(403, "Forbidden");
    }
    let v = body(&mut req).await;
    match rest {
        ["email"] => email_start(&req, env, &v).await,
        ["email", "verify"] => email_verify(&req, env, &v).await,
        ["password"] => password_sign_in(&req, env, &v).await,
        ["passkey", "options"] => passkey_sign_in_options(&req, env).await,
        ["passkey"] => passkey_sign_in(&req, env, &v).await,
        ["2fa"] => two_factor(&req, env, &v).await,
        _ => fail(404, "Not found"),
    }
}

async fn email_start(req: &Request, env: &Env, v: &Value) -> Result<Response> {
    if !email_ready(env).await? {
        return fail(404, "Email sign-in isn't available yet.");
    }
    let Some(email) = core::normalize_email(&s(v, "email")) else {
        return fail(400, "That doesn't look like an email address.");
    };
    if !allow(env, &format!("email-ip:{}", client(req)), 10, 60 * MINUTE).await?
        || !allow(
            env,
            &format!("email-to:{}", hash_secret(&email)),
            3,
            15 * MINUTE,
        )
        .await?
    {
        return fail(429, TOO_MANY);
    }
    let account = ok_json(
        call(
            &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
            "https://directory/lookup",
            &json!({ "platform": "email", "platformUserId": email }),
        )
        .await?,
    )
    .await?
    .map(|a| s(&a, "accountId"));
    let id = random_hex(16)?;
    let token = random_hex(32)?;
    let code = core::email_code(random_bytes::<4>()?);
    let put = dir(
        env,
        "request/put",
        json!({
            "id": id,
            "kind": "email",
            "data": { "accountId": account, "email": email, "next": next_of(v) },
            "tokenHash": hash_secret(&token),
            "codeHash": core::code_hash(&id, &code),
            "expiresAt": now_ms() + EMAIL_TTL,
        }),
    )
    .await?;
    if !ok(&put) {
        return fail(500, "Something went wrong. Try again.");
    }
    let mail = if account.is_some() {
        let link = format!("{}/signin?token={token}", origin(req)?);
        Mail {
            to: email.clone(),
            subject: format!("Your Moomu sign-in code is {code}"),
            lines: vec![
                "Here's your link to sign in to Moomu. It works once, for 15 minutes.".into(),
                link,
                "Or type this code on the sign-in page:".into(),
                code,
                "If you didn't ask to sign in, you can ignore this email. Nobody can sign in without this link or code.".into(),
            ],
        }
    } else {
        Mail {
            to: email.clone(),
            subject: "Signing in to Moomu".into(),
            lines: vec![
                "Someone asked to sign in to Moomu with this address, but it isn't on a Moomu account.".into(),
                "To sign in by email, first sign in with your streaming account, then add this address in Settings > Sign-in & security.".into(),
                "If this wasn't you, you can ignore this email.".into(),
            ],
        }
    };
    match send_mail(env, mail).await? {
        Ok(()) => {}
        Err(code) if code == "E_DAILY_CAP" || code == "E_RATE_LIMIT_EXCEEDED" => {
            return fail(429, "Moomu is sending a lot of email right now. Try again later, or use another way to sign in.");
        }
        // Suppressed or bouncing addresses look like any other send, so the
        // answer says nothing about the address.
        Err(code) if code == "E_RECIPIENT_SUPPRESSED" || code == "E_VALIDATION_ERROR" => {}
        Err(_) => {
            return fail(
                503,
                "Moomu couldn't send email just now. Try another way to sign in.",
            )
        }
    }
    let cookie = set_cookie(
        LOGIN_COOKIE,
        &id,
        COOKIE_PATH,
        EMAIL_TTL / 1000,
        is_https(req),
    );
    reply(json!({ "sent": true }), 200, &[cookie])
}

async fn email_verify(req: &Request, env: &Env, v: &Value) -> Result<Response> {
    if !allow(env, &format!("verify-ip:{}", client(req)), 30, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let token = s(v, "token");
    let found = if !token.is_empty() {
        if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
            None
        } else {
            ok_json(
                dir(
                    env,
                    "request/token",
                    json!({ "kind": "email", "tokenHash": hash_secret(&token) }),
                )
                .await?,
            )
            .await?
        }
    } else {
        let Some(id) = cookie_value(req, LOGIN_COOKIE) else {
            return fail(400, "That code has expired. Ask for a new one.");
        };
        let code: String = s(v, "code").chars().filter(char::is_ascii_digit).collect();
        let res = dir(
            env,
            "request/code",
            json!({ "id": id, "kind": "email", "codeHash": core::code_hash(&id, &code) }),
        )
        .await?;
        match res.status_code() {
            429 | 404 => {
                return reply(
                    json!({ "error": "That code has expired. Ask for a new one." }),
                    400,
                    &[clear(req, LOGIN_COOKIE)],
                )
            }
            403 => return fail(400, "That code isn't right. Check the email and try again."),
            _ => ok_json(res).await?,
        }
    };
    let Some(found) = found else {
        return fail(
            400,
            "This link has expired or was already used. Ask for a new one.",
        );
    };
    let data = &found["data"];
    let account_id = s(data, "accountId");
    let email = s(data, "email");
    // The address must still belong to the account it was sent for.
    let owner = ok_json(
        call(
            &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
            "https://directory/lookup",
            &json!({ "platform": "email", "platformUserId": email }),
        )
        .await?,
    )
    .await?
    .map(|a| s(&a, "accountId"));
    if account_id.is_empty() || owner.as_deref() != Some(account_id.as_str()) {
        return reply(
            json!({ "error": "This address isn't on a Moomu account. Sign in with your streaming account, then add it in Settings." }),
            400,
            &[clear(req, LOGIN_COOKIE)],
        );
    }
    begin_json(
        req,
        env,
        &account_id,
        "email",
        &next_of(data),
        vec![clear(req, LOGIN_COOKIE)],
    )
    .await
}

/// The account a typed username or email address names, if any. `None`
/// when it can be neither.
fn sign_in_name(raw: &str) -> Option<(&'static str, String)> {
    if raw.contains('@') {
        core::normalize_email(raw).map(|e| ("email", e))
    } else {
        core::normalize_username(raw).map(|u| ("username", u))
    }
}

async fn password_sign_in(req: &Request, env: &Env, v: &Value) -> Result<Response> {
    let password = s(v, "password");
    // `login` takes a username or an email address; `email` is the older name.
    let typed = match s(v, "login") {
        l if l.is_empty() => s(v, "email"),
        l => l,
    };
    const WRONG: &str = "That username or email and password don't match.";
    if !allow(env, &format!("pw-ip:{}", client(req)), 20, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let Some((kind, name)) = sign_in_name(&typed) else {
        return fail(401, WRONG);
    };
    if password.is_empty() || password.len() > core::PASSWORD_MAX {
        return fail(401, WRONG);
    }
    if !allow(
        env,
        &format!("pw-to:{}", hash_secret(&name)),
        10,
        15 * MINUTE,
    )
    .await?
    {
        return fail(429, TOO_MANY);
    }
    let account = ok_json(
        call(
            &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
            "https://directory/lookup",
            &json!({ "platform": kind, "platformUserId": name }),
        )
        .await?,
    )
    .await?
    .map(|a| s(&a, "accountId"));
    let phc = match &account {
        Some(a) => ok_json(acct(env, a, "password/get", json!({})).await?)
            .await?
            .and_then(|p| p["phc"].as_str().map(str::to_string)),
        None => None,
    };
    let (Some(account), Some(phc)) = (account, phc) else {
        // The same work as a real check, so timing says nothing.
        let _ = core::hash_password(&password, &[0u8; 16]);
        return fail(401, WRONG);
    };
    if !core::verify_password(&password, &phc) {
        return fail(401, WRONG);
    }
    if core::password_needs_rehash(&phc) {
        let phc = core::hash_password(&password, &random_bytes::<16>()?);
        acct(env, &account, "password/set", json!({ "phc": phc })).await?;
    }
    begin_json(req, env, &account, "password", &next_of(v), vec![]).await
}

fn passkey_request_options(challenge: &[u8], rp_id: &str, allow: &[String]) -> Value {
    json!({
        "challenge": core::b64url_encode(challenge),
        "rpId": rp_id,
        "timeout": PASSKEY_TTL,
        "userVerification": "required",
        "allowCredentials": allow
            .iter()
            .map(|id| json!({ "type": "public-key", "id": id }))
            .collect::<Vec<_>>(),
    })
}

async fn passkey_sign_in_options(req: &Request, env: &Env) -> Result<Response> {
    if !allow(env, &format!("pk-ip:{}", client(req)), 30, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let id = random_hex(16)?;
    let challenge = random_bytes::<32>()?;
    let put = dir(
        env,
        "request/put",
        json!({
            "id": id,
            "kind": "passkey",
            "data": {},
            "tokenHash": "",
            "codeHash": core::code_hash(&id, &core::b64url_encode(&challenge)),
            "expiresAt": now_ms() + PASSKEY_TTL,
        }),
    )
    .await?;
    if !ok(&put) {
        return fail(500, "Something went wrong. Try again.");
    }
    let cookie = set_cookie(
        PASSKEY_COOKIE,
        &id,
        COOKIE_PATH,
        PASSKEY_TTL / 1000,
        is_https(req),
    );
    reply(
        passkey_request_options(&challenge, &rp_id(req)?, &[]),
        200,
        &[cookie],
    )
}

async fn passkey_sign_in(req: &Request, env: &Env, v: &Value) -> Result<Response> {
    const NO: &str = "That passkey didn't work. Try again, or use another way to sign in.";
    if !allow(env, &format!("pk-ip:{}", client(req)), 30, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let Some(request_id) = cookie_value(req, PASSKEY_COOKIE) else {
        return fail(400, NO);
    };
    let Some(client_data) = b64(v, "clientDataJSON").and_then(|c| core::parse_client_data(&c))
    else {
        return fail(400, NO);
    };
    // Using the challenge up: the request matches only the one Moomu gave.
    let taken = dir(
        env,
        "request/code",
        json!({
            "id": request_id,
            "kind": "passkey",
            "codeHash": core::code_hash(&request_id, &client_data.challenge),
        }),
    )
    .await?;
    if !ok(&taken) {
        return fail(400, NO);
    }
    let Some(challenge) = core::b64url_decode(&client_data.challenge) else {
        return fail(400, NO);
    };
    let Some(owner) = ok_json(dir(env, "passkey/find", json!({ "id": s(v, "id") })).await?).await?
    else {
        return fail(400, "Moomu doesn't know that passkey. It may have been removed. Use another way to sign in.");
    };
    let account_id = s(&owner, "accountId");
    // The account the passkey says it belongs to must match.
    if let Some(handle) = b64(v, "userHandle").filter(|h| !h.is_empty()) {
        if handle != account_id.as_bytes() {
            return fail(400, NO);
        }
    }
    if !check_assertion(req, env, &account_id, v, &challenge).await? {
        return fail(400, NO);
    }
    begin_json(
        req,
        env,
        &account_id,
        "passkey",
        &next_of(v),
        vec![clear(req, PASSKEY_COOKIE)],
    )
    .await
}

async fn two_factor(req: &Request, env: &Env, v: &Value) -> Result<Response> {
    const EXPIRED: &str = "This sign-in has expired. Start again.";
    let Some((id, secret)) = cookie_value(req, MFA_COOKIE).and_then(|c| {
        c.split_once('.')
            .map(|(a, b)| (a.to_string(), b.to_string()))
    }) else {
        return fail(400, EXPIRED);
    };
    let res = dir(
        env,
        "request/attempt",
        json!({ "id": id, "kind": "mfa", "tokenHash": hash_secret(&secret) }),
    )
    .await?;
    let Some(found) = ok_json(res).await? else {
        return reply(json!({ "error": EXPIRED }), 400, &[clear(req, MFA_COOKIE)]);
    };
    let data = &found["data"];
    let account_id = s(data, "accountId");
    if !allow(env, &format!("mfa:{account_id}"), 10, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    if !check_second_factor(env, &account_id, v).await? {
        return fail(
            400,
            "That code isn't right. Check your authenticator app and try again.",
        );
    }
    dir(env, "request/delete", json!({ "id": id })).await?;
    let viewer = serde_json::from_value::<Option<ViewerProof>>(data["viewer"].clone())?;
    let token = new_session(env, &account_id, viewer).await?;
    reply(
        json!({ "next": next_of(data) }),
        200,
        &[clear(req, MFA_COOKIE), session_cookie(req, &token)],
    )
}

/* ------------------------------------------------------ settings routes */

/// `/v1/account/sign-in/...`: Settings > Sign-in & security. The browser
/// session only.
pub async fn settings(mut req: Request, env: &Env, rest: &[&str]) -> Result<Response> {
    let Some(session) = crate::auth::session(&req, env).await? else {
        return fail(401, "Sign in to Moomu first");
    };
    let method = req.method();
    if method == Method::Get {
        return match rest {
            [] => overview(&req, env, &session).await,
            _ => fail(404, "Not found"),
        };
    }
    if method != Method::Post || !same_origin(&req) {
        return fail(403, "Forbidden");
    }
    let v = body(&mut req).await;
    let account = session.token.account_id.clone();
    // Routes that change nothing important, or protect the account.
    match rest {
        ["confirm", "passkey"] => return confirm_passkey_options(&req, env, &account).await,
        ["confirm"] => return confirm(&req, env, &session, &v).await,
        ["passkeys", "rename"] => return passkey_rename(env, &account, &v).await,
        ["sessions", "others", "remove"] => {
            acct(
                env,
                &account,
                "session/others",
                json!({ "keep": hash_secret(&session.token.secret) }),
            )
            .await?;
            notify(
                env,
                &account,
                "Every other browser was signed out of your Moomu account",
            )
            .await;
            return overview(&req, env, &session).await;
        }
        ["email", "verify"] => return email_add_verify(&req, env, &session, &v).await,
        ["totp", "enable"] => return totp_enable(&req, env, &session, &v).await,
        ["email-check"] => return email_check(env, &session).await,
        _ => {}
    }
    if !recent(env, &session).await? {
        return reply(
            json!({ "error": "Confirm it's you first.", "confirm": true }),
            403,
            &[],
        );
    }
    match rest {
        ["email"] => email_add_start(env, &session, &v).await,
        ["email", "remove"] => email_remove(&req, env, &session).await,
        ["password"] => password_set(&req, env, &session, &v).await,
        ["password", "remove"] => {
            if !keeps_a_way_in(env, &account, 1).await? {
                return fail(
                    400,
                    "This is your only way to sign in. Add another before removing it.",
                );
            }
            acct(env, &account, "password/remove", json!({})).await?;
            notify(env, &account, "Your Moomu password was removed").await;
            overview(&req, env, &session).await
        }
        ["username"] => {
            if let Err(why) = set_username(env, &account, &s(&v, "username")).await? {
                return fail(400, why);
            }
            overview(&req, env, &session).await
        }
        ["totp", "setup"] => totp_setup(&req, env, &session).await,
        ["totp", "remove"] => {
            acct(env, &account, "totp/remove", json!({})).await?;
            notify(env, &account, "Two-factor sign-in was turned off").await;
            overview(&req, env, &session).await
        }
        ["recovery"] => recovery_regenerate(env, &account).await,
        ["passkeys", "options"] => passkey_register_options(&req, env, &session).await,
        ["passkeys"] => passkey_register(&req, env, &session, &v).await,
        ["passkeys", "remove"] => passkey_remove(&req, env, &session, &v).await,
        _ => fail(404, "Not found"),
    }
}

pub(crate) fn can_view_stats(env: &Env, session: &Session) -> bool {
    session.creator_browser && is_operator(env, session)
}

fn is_operator(env: &Env, session: &Session) -> bool {
    session
        .me
        .identities
        .iter()
        .any(|i| i.platform == "twitch" && crate::grants::is_operator_id(env, &i.id))
}

async fn session_age(env: &Env, session: &Session) -> Result<Value> {
    Ok(ok_json(
        acct(
            env,
            &session.token.account_id,
            "session/age",
            json!({ "hash": hash_secret(&session.token.secret) }),
        )
        .await?,
    )
    .await?
    .unwrap_or(Value::Null))
}

/// True when this browser signed in or confirmed it's them in the last ten
/// minutes.
pub(crate) async fn recent(env: &Env, session: &Session) -> Result<bool> {
    let age = session_age(env, session).await?;
    let latest = age["createdAt"]
        .as_i64()
        .max(age["reauthAt"].as_i64())
        .unwrap_or(0);
    Ok(latest > now_ms() - RECENT)
}

async fn overview(req: &Request, env: &Env, session: &Session) -> Result<Response> {
    let account = &session.token.account_id;
    let Some(mut st) = state(env, account).await? else {
        return fail(500, "Something went wrong. Try again.");
    };
    let age = session_age(env, session).await?;
    let latest = age["createdAt"]
        .as_i64()
        .max(age["reauthAt"].as_i64())
        .unwrap_or(0);
    let sessions = ok_json(acct(env, account, "session/count", json!({})).await?)
        .await?
        .and_then(|v| v["count"].as_i64())
        .unwrap_or(1);
    st["emailReady"] = email_ready(env).await?.into();
    st["recentUntil"] = if latest > now_ms() - RECENT {
        (latest + RECENT).into()
    } else {
        Value::Null
    };
    st["methods"] = method_count(&st).into();
    st["sessions"] = sessions.into();
    st["operator"] = is_operator(env, session).into();
    st["rpId"] = rp_id(req)?.into();
    st["platforms"] = session
        .me
        .identities
        .iter()
        .map(|i| json!({ "platform": i.platform, "login": i.login, "displayName": i.display_name }))
        .collect::<Vec<_>>()
        .into();
    reply(st, 200, &[])
}

async fn mark_recent(env: &Env, session: &Session) -> Result<()> {
    acct(
        env,
        &session.token.account_id,
        "session/reauth",
        json!({ "hash": hash_secret(&session.token.secret) }),
    )
    .await?;
    Ok(())
}

async fn confirm_passkey_options(req: &Request, env: &Env, account: &str) -> Result<Response> {
    let ids: Vec<String> = ok_json(acct(env, account, "passkey/list", json!({})).await?)
        .await?
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    if ids.is_empty() {
        return fail(400, "This account has no passkeys.");
    }
    let challenge = random_bytes::<32>()?;
    acct(
        env,
        account,
        "challenge/put",
        json!({
            "kind": "confirm",
            "challenge": core::b64url_encode(&challenge),
            "expiresAt": now_ms() + PASSKEY_TTL,
        }),
    )
    .await?;
    reply(
        passkey_request_options(&challenge, &rp_id(req)?, &ids),
        200,
        &[],
    )
}

async fn confirm(req: &Request, env: &Env, session: &Session, v: &Value) -> Result<Response> {
    let account = &session.token.account_id;
    if !allow(env, &format!("confirm:{account}"), 10, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let passed = match s(v, "method").as_str() {
        "password" => {
            let phc = ok_json(acct(env, account, "password/get", json!({})).await?)
                .await?
                .and_then(|p| p["phc"].as_str().map(str::to_string));
            phc.is_some_and(|phc| core::verify_password(&s(v, "password"), &phc))
        }
        "code" => check_second_factor(env, account, v).await?,
        "passkey" => {
            let taken =
                ok_json(acct(env, account, "challenge/take", json!({ "kind": "confirm" })).await?)
                    .await?;
            match taken.and_then(|t| core::b64url_decode(&s(&t, "challenge"))) {
                Some(challenge) => check_assertion(req, env, account, v, &challenge).await?,
                None => false,
            }
        }
        _ => false,
    };
    if !passed {
        let message = match s(v, "method").as_str() {
            "password" => "That password isn't right.",
            "code" => "That code isn't right.",
            _ => "That passkey didn't work. Try again.",
        };
        return fail(400, message);
    }
    mark_recent(env, session).await?;
    overview(req, env, session).await
}

async fn email_add_start(env: &Env, session: &Session, v: &Value) -> Result<Response> {
    if !email_ready(env).await? {
        return fail(400, "Moomu can't send email yet.");
    }
    let account = &session.token.account_id;
    let Some(email) = core::normalize_email(&s(v, "email")) else {
        return fail(400, "That doesn't look like an email address.");
    };
    if !allow(env, &format!("add-email:{account}"), 5, 60 * MINUTE).await?
        || !allow(
            env,
            &format!("email-to:{}", hash_secret(&email)),
            3,
            15 * MINUTE,
        )
        .await?
    {
        return fail(429, TOO_MANY);
    }
    let id = random_hex(16)?;
    let code = core::email_code(random_bytes::<4>()?);
    dir(
        env,
        "request/put",
        json!({
            "id": id,
            "kind": "add-email",
            "data": { "accountId": account, "email": email },
            "tokenHash": "",
            "codeHash": core::code_hash(&id, &code),
            "expiresAt": now_ms() + EMAIL_TTL,
        }),
    )
    .await?;
    let mail = Mail {
        to: email.clone(),
        subject: format!("{code} is your Moomu code"),
        lines: vec![
            "Type this code in Moomu to add this address to your account. It works for 15 minutes."
                .into(),
            code,
            "If you didn't ask for this, you can ignore this email.".into(),
        ],
    };
    match send_mail(env, mail).await? {
        Ok(()) => reply(json!({ "requestId": id, "email": email }), 200, &[]),
        Err(code) if code == "E_DAILY_CAP" || code == "E_RATE_LIMIT_EXCEEDED" => fail(
            429,
            "Moomu is sending a lot of email right now. Try again later.",
        ),
        Err(_) => fail(
            503,
            "Moomu couldn't send the code. Check the address and try again.",
        ),
    }
}

async fn email_add_verify(
    req: &Request,
    env: &Env,
    session: &Session,
    v: &Value,
) -> Result<Response> {
    let account = &session.token.account_id;
    let id = s(v, "requestId");
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return fail(400, "That code has expired. Ask for a new one.");
    }
    let code: String = s(v, "code").chars().filter(char::is_ascii_digit).collect();
    let res = dir(
        env,
        "request/code",
        json!({ "id": id, "kind": "add-email", "codeHash": core::code_hash(&id, &code) }),
    )
    .await?;
    let found = match res.status_code() {
        403 => return fail(400, "That code isn't right. Check the email and try again."),
        s if s >= 300 => return fail(400, "That code has expired. Ask for a new one."),
        _ => ok_json(res).await?.unwrap_or(Value::Null),
    };
    let data = &found["data"];
    if s(data, "accountId") != *account {
        return fail(400, "That code has expired. Ask for a new one.");
    }
    let email = s(data, "email");
    let put = dir(
        env,
        "identity/put",
        json!({ "platform": "email", "id": email, "accountId": account }),
    )
    .await?;
    if !ok(&put) {
        return fail(
            409,
            "That address is on another Moomu account. Remove it there first.",
        );
    }
    let old = state(env, account)
        .await?
        .and_then(|st| st["email"].as_str().map(str::to_string))
        .filter(|old| *old != email);
    if let Some(old) = &old {
        dir(
            env,
            "identity/remove",
            json!({ "platform": "email", "id": old, "accountId": account }),
        )
        .await?;
    }
    acct(env, account, "email/set", json!({ "email": email })).await?;
    match old {
        Some(old) => {
            notify_address(
                env,
                &old,
                &format!(
                    "The email on your Moomu account was changed from this address to {}",
                    core::mask_email(&email)
                ),
            )
            .await
        }
        None => {
            notify(
                env,
                account,
                "This address was added to your Moomu account for signing in",
            )
            .await
        }
    }
    overview(req, env, session).await
}

/// Refuses a change that would leave no way in.
async fn keeps_a_way_in(env: &Env, account: &str, losing: usize) -> Result<bool> {
    Ok(sign_in_method_count(env, account).await? > losing)
}

async fn email_remove(req: &Request, env: &Env, session: &Session) -> Result<Response> {
    let account = &session.token.account_id;
    let Some(email) = state(env, account)
        .await?
        .and_then(|st| st["email"].as_str().map(str::to_string))
    else {
        return overview(req, env, session).await;
    };
    let st = state(env, account).await?.unwrap_or(Value::Null);
    // Without a username, the password has nothing left to be typed with.
    let password_goes = st["password"].as_bool() == Some(true) && !st["username"].is_string();
    if !keeps_a_way_in(env, account, 1 + usize::from(password_goes)).await? {
        return fail(
            400,
            "This is your only way to sign in. Add another before removing it.",
        );
    }
    dir(
        env,
        "identity/remove",
        json!({ "platform": "email", "id": email, "accountId": account }),
    )
    .await?;
    acct(env, account, "email/remove", json!({})).await?;
    if password_goes {
        acct(env, account, "password/remove", json!({})).await?;
    }
    notify_address(
        env,
        &email,
        if password_goes {
            "This address was removed from your Moomu account, along with its password"
        } else {
            "This address was removed from your Moomu account"
        },
    )
    .await;
    overview(req, env, session).await
}

/// True when Have I Been Pwned lists the password. Any failure counts as
/// not listed: the check helps, it never blocks.
async fn pwned(env: &Env, password: &str) -> bool {
    let base = env
        .var("MOOMU_PWNED_URL")
        .map(|v| v.to_string())
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "https://api.pwnedpasswords.com".into());
    let (prefix, suffix) = core::pwned_prefix(password);
    let run = async {
        let headers = Headers::new();
        headers.set("Add-Padding", "true")?;
        headers.set("User-Agent", "Moomu")?;
        let mut init = RequestInit::new();
        init.with_headers(headers);
        let signal = AbortSignal::from(web_sys::AbortSignal::timeout_with_u32(3_000));
        let mut res = Fetch::Request(Request::new_with_init(
            &format!("{base}/range/{prefix}"),
            &init,
        )?)
        .send_with_signal(&signal)
        .await?;
        if res.status_code() != 200 {
            return Ok::<bool, Error>(false);
        }
        Ok(core::pwned_in_range(&res.text().await?, &suffix))
    };
    run.await.unwrap_or_else(|e| {
        console_error!("Password check skipped: {e}");
        false
    })
}

/// Claims a username for this account and lets go of its old one. `Err`
/// says why it can't be used.
async fn set_username(
    env: &Env,
    account: &str,
    raw: &str,
) -> Result<std::result::Result<String, &'static str>> {
    let Some(name) = core::normalize_username(raw) else {
        return Ok(Err(
            "Use 3 to 30 letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.",
        ));
    };
    let old = state(env, account)
        .await?
        .and_then(|st| st["username"].as_str().map(str::to_string));
    if old.as_deref() == Some(name.as_str()) {
        return Ok(Ok(name));
    }
    // Each try says whether a name is taken, so keep tries few.
    if !allow(env, &format!("username:{account}"), 10, 60 * MINUTE).await? {
        return Ok(Err(TOO_MANY));
    }
    let put = dir(
        env,
        "identity/put",
        json!({ "platform": "username", "id": name, "accountId": account }),
    )
    .await?;
    if !ok(&put) {
        return Ok(Err("That username is taken. Try another."));
    }
    acct(env, account, "username/set", json!({ "username": name })).await?;
    if let Some(old) = old {
        dir(
            env,
            "identity/remove",
            json!({ "platform": "username", "id": old, "accountId": account }),
        )
        .await?;
    }
    Ok(Ok(name))
}

async fn password_set(req: &Request, env: &Env, session: &Session, v: &Value) -> Result<Response> {
    let account = &session.token.account_id;
    let st = state(env, account).await?.unwrap_or(Value::Null);
    let email = st["email"].as_str().map(str::to_string);
    let password = s(v, "password");
    // The name it signs in with: a username sent along (new or changed),
    // the one already set, or the email address.
    let wanted = s(v, "username");
    let name = if !wanted.is_empty() {
        match core::normalize_username(&wanted) {
            Some(n) => Some(n),
            None => {
                return fail(
                    400,
                    "Use 3 to 30 letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.",
                )
            }
        }
    } else {
        st["username"].as_str().map(str::to_string)
    };
    let Some(sign_in_name) = name.clone().or(email) else {
        return fail(
            400,
            "Choose a username: you'll sign in with it and this password.",
        );
    };
    if let Some(problem) = core::password_problem(&password, Some(&sign_in_name)) {
        return fail(400, problem);
    }
    if pwned(env, &password).await {
        return fail(
            400,
            "That password has shown up in a data breach, so it's easy to guess. Pick another.",
        );
    }
    if let Some(name) = name.filter(|_| !wanted.is_empty()) {
        if let Err(why) = set_username(env, account, &name).await? {
            return fail(400, why);
        }
    }
    let had = ok_json(acct(env, account, "password/get", json!({})).await?)
        .await?
        .is_some_and(|p| p["phc"].is_string());
    let phc = core::hash_password(&password, &random_bytes::<16>()?);
    acct(env, account, "password/set", json!({ "phc": phc })).await?;
    if v["signOutOthers"].as_bool() == Some(true) {
        acct(
            env,
            account,
            "session/others",
            json!({ "keep": hash_secret(&session.token.secret) }),
        )
        .await?;
    }
    notify(
        env,
        account,
        if had {
            "Your Moomu password was changed"
        } else {
            "A password was added to your Moomu account"
        },
    )
    .await;
    overview(req, env, session).await
}

async fn totp_setup(req: &Request, env: &Env, session: &Session) -> Result<Response> {
    let account = &session.token.account_id;
    let current = ok_json(acct(env, account, "totp/get", json!({})).await?).await?;
    if current.is_some_and(|t| t["enabled"].as_bool() == Some(true)) {
        return fail(409, "Two-factor is already on.");
    }
    let secret = core::base32_encode(&random_bytes::<20>()?);
    let sealed = SealKeys::from_env(env)?.seal(&secret)?;
    acct(env, account, "totp/pending", json!({ "sealed": sealed })).await?;
    let label = state(env, account)
        .await?
        .and_then(|st| st["email"].as_str().map(str::to_string))
        .or_else(|| session.me.identities.first().map(|i| i.login.clone()))
        .unwrap_or_else(|| "account".into());
    let host = rp_id(req)?;
    let label = if host == "moomu.live" {
        label
    } else {
        format!("{label} ({host})")
    };
    reply(
        json!({ "secret": secret, "uri": core::otpauth_uri(&secret, &label) }),
        200,
        &[],
    )
}

async fn totp_enable(req: &Request, env: &Env, session: &Session, v: &Value) -> Result<Response> {
    let account = &session.token.account_id;
    if !allow(env, &format!("totp:{account}"), 10, 15 * MINUTE).await? {
        return fail(429, TOO_MANY);
    }
    let Some(t) = ok_json(acct(env, account, "totp/get", json!({})).await?).await? else {
        return fail(400, "Start again: the setup has expired.");
    };
    if t["enabled"].as_bool() == Some(true) || !t["sealed"].is_string() {
        return fail(400, "Start again: the setup has expired.");
    }
    let Some(secret) = SealKeys::from_env(env)?
        .open(&s(&t, "sealed"))
        .and_then(|b32| core::base32_decode(&b32))
    else {
        return fail(400, "Start again: the setup has expired.");
    };
    let code: String = s(v, "code").chars().filter(char::is_ascii_digit).collect();
    let Some(step) = core::totp_check(&secret, &code, now_ms() / 1000, 0) else {
        return fail(
            400,
            "That code isn't right. Check the time on your phone and try the newest code.",
        );
    };
    let (codes, hashes) = new_recovery_codes()?;
    acct(
        env,
        account,
        "totp/enable",
        json!({ "step": step, "recovery": hashes }),
    )
    .await?;
    // Turning it on proves the person has the account in hand.
    mark_recent(env, session).await?;
    notify(env, account, "Two-factor sign-in was turned on").await;
    let mut res = overview(req, env, session).await?;
    let mut v: Value = res.json().await?;
    v["recoveryCodes"] = codes.into();
    reply(v, 200, &[])
}

async fn recovery_regenerate(env: &Env, account: &str) -> Result<Response> {
    let t = ok_json(acct(env, account, "totp/get", json!({})).await?).await?;
    if !t.is_some_and(|t| t["enabled"].as_bool() == Some(true)) {
        return fail(400, "Turn on two-factor first.");
    }
    let (codes, hashes) = new_recovery_codes()?;
    acct(env, account, "recovery/set", json!({ "recovery": hashes })).await?;
    notify(
        env,
        account,
        "New recovery codes were made, and the old ones stopped working",
    )
    .await;
    reply(json!({ "recoveryCodes": codes }), 200, &[])
}

async fn passkey_register_options(req: &Request, env: &Env, session: &Session) -> Result<Response> {
    let account = &session.token.account_id;
    let ids: Vec<String> = ok_json(acct(env, account, "passkey/list", json!({})).await?)
        .await?
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    if ids.len() >= MAX_PASSKEYS {
        return fail(
            400,
            "You have 10 passkeys, the most Moomu keeps. Remove one first.",
        );
    }
    let challenge = random_bytes::<32>()?;
    acct(
        env,
        account,
        "challenge/put",
        json!({
            "kind": "register",
            "challenge": core::b64url_encode(&challenge),
            "expiresAt": now_ms() + PASSKEY_TTL,
        }),
    )
    .await?;
    let email = state(env, account)
        .await?
        .and_then(|st| st["email"].as_str().map(str::to_string));
    let first = session.me.identities.first();
    let name = email
        .clone()
        .or_else(|| first.map(|i| i.login.clone()))
        .unwrap_or_else(|| "Moomu account".into());
    let display = first
        .map(|i| i.display_name.clone())
        .unwrap_or_else(|| name.clone());
    reply(
        json!({
            "challenge": core::b64url_encode(&challenge),
            "rp": { "id": rp_id(req)?, "name": "Moomu" },
            "user": { "id": core::b64url_encode(account.as_bytes()), "name": name, "displayName": display },
            "pubKeyCredParams": core::PASSKEY_ALGS
                .iter()
                .map(|alg| json!({ "type": "public-key", "alg": alg }))
                .collect::<Vec<_>>(),
            "timeout": PASSKEY_TTL,
            "attestation": "none",
            "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
            "excludeCredentials": ids
                .iter()
                .map(|id| json!({ "type": "public-key", "id": id }))
                .collect::<Vec<_>>(),
        }),
        200,
        &[],
    )
}

async fn passkey_register(
    req: &Request,
    env: &Env,
    session: &Session,
    v: &Value,
) -> Result<Response> {
    const NO: &str = "Moomu couldn't add that passkey. Try again.";
    let account = &session.token.account_id;
    let Some(taken) = ok_json(
        acct(
            env,
            account,
            "challenge/take",
            json!({ "kind": "register" }),
        )
        .await?,
    )
    .await?
    else {
        return fail(400, "That took too long. Try again.");
    };
    let Some(challenge) = core::b64url_decode(&s(&taken, "challenge")) else {
        return fail(400, NO);
    };
    let (Some(client_json), Some(att)) = (b64(v, "clientDataJSON"), b64(v, "attestationObject"))
    else {
        return fail(400, NO);
    };
    let (Some(client), Some(auth)) = (
        core::parse_client_data(&client_json),
        core::parse_attestation(&att),
    ) else {
        return fail(400, NO);
    };
    if let Some(problem) = core::passkey_problem(
        &client,
        &auth,
        "webauthn.create",
        &challenge,
        &origin(req)?,
        &rp_id(req)?,
    ) {
        console_log!("Passkey registration refused: {problem}");
        return fail(400, NO);
    }
    if !auth.user_verified() {
        return fail(400, "Your device didn't check it's you (with a PIN, fingerprint or face). Try again, or use another device.");
    }
    let Some((id, key)) = auth.credential.clone() else {
        return fail(400, NO);
    };
    let Some((jwk, alg)) = core::cose_to_jwk(&key) else {
        return fail(
            400,
            "That device uses a kind of passkey Moomu doesn't support yet.",
        );
    };
    let jwk = jwk.to_string();
    if import_key(&jwk, alg).await?.is_none() {
        return fail(
            400,
            "That device uses a kind of passkey Moomu doesn't support yet.",
        );
    }
    let id = core::b64url_encode(&id);
    let put = dir(
        env,
        "passkey/put",
        json!({ "id": id, "accountId": account }),
    )
    .await?;
    if !ok(&put) {
        return fail(409, "That passkey is already on a Moomu account.");
    }
    let ua = req.headers().get("User-Agent")?.unwrap_or_default();
    let name = core::passkey_name(&ua, auth.backup_eligible());
    let added = acct(
        env,
        account,
        "passkey/add",
        json!({
            "credentialId": id,
            "name": name,
            "jwk": jwk,
            "alg": alg,
            "signCount": i64::from(auth.sign_count),
            "synced": auth.backup_eligible(),
        }),
    )
    .await?;
    if !ok(&added) {
        dir(
            env,
            "passkey/remove",
            json!({ "id": id, "accountId": account }),
        )
        .await?;
        return fail(400, NO);
    }
    notify(
        env,
        account,
        &format!("A passkey ({name}) was added to your Moomu account"),
    )
    .await;
    overview(req, env, session).await
}

async fn passkey_rename(env: &Env, account: &str, v: &Value) -> Result<Response> {
    let name: String = s(v, "name").trim().chars().take(60).collect();
    if name.is_empty() {
        return fail(400, "Give it a name.");
    }
    acct(
        env,
        account,
        "passkey/rename",
        json!({ "id": s(v, "id"), "name": name }),
    )
    .await?;
    reply(json!({ "renamed": true }), 200, &[])
}

async fn passkey_remove(
    req: &Request,
    env: &Env,
    session: &Session,
    v: &Value,
) -> Result<Response> {
    let account = &session.token.account_id;
    let id = s(v, "id");
    let Some(stored) =
        ok_json(acct(env, account, "passkey/get", json!({ "id": id })).await?).await?
    else {
        return overview(req, env, session).await;
    };
    if !keeps_a_way_in(env, account, 1).await? {
        return fail(
            400,
            "This is your only way to sign in. Add another before removing it.",
        );
    }
    acct(env, account, "passkey/remove", json!({ "id": id })).await?;
    dir(
        env,
        "passkey/remove",
        json!({ "id": id, "accountId": account }),
    )
    .await?;
    notify(
        env,
        account,
        &format!(
            "A passkey ({}) was removed from your Moomu account",
            s(&stored, "name")
        ),
    )
    .await;
    overview(req, env, session).await
}

/// Operators: sends a test email to Moomu's contact address, which also
/// turns email sign-in on once moomu.live is set up in Email Service.
async fn email_check(env: &Env, session: &Session) -> Result<Response> {
    if !is_operator(env, session) {
        return fail(403, "Forbidden");
    }
    let to = env
        .var("MOOMU_EMAIL_CHECK_TO")
        .map(|v| v.to_string())
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "contact@moomu.live".into());
    let result = send_mail(
        env,
        Mail {
            to: to.clone(),
            subject: "Moomu can send email".into(),
            lines: vec![
                "This is the test from Settings > Sign-in & security. Email sign-in is now on for everyone.".into(),
            ],
        },
    )
    .await?;
    match result {
        Ok(()) => reply(json!({ "sent": true, "to": to, "ready": true }), 200, &[]),
        Err(code) => reply(
            json!({ "sent": false, "to": to, "code": code, "ready": email_ready(env).await? }),
            200,
            &[],
        ),
    }
}
