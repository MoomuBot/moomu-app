//! Tips through each streamer's own Stripe account (Stripe Connect with
//! direct charges: each connected account receives its own tips).
//!
//! The rules (limits, holds, blocklist decisions) are in `moomu_core::tips`.
//! Here is everything that talks to Stripe, Workers AI and storage:
//! * Worker routes: the public tip page's data (`GET/POST /v1/public/{login}/tip`),
//!   a tip's status, Stripe's webhook (`POST /stripe/webhook`), the spoken
//!   message (`GET /tts/{key}/{id}`) and Apple Pay's domain file.
//! * In the channel object: the `tips` table, the streamer's settings,
//!   connecting Stripe, checking and charging a tip, holding or releasing it
//!   into the alert queue, Stripe refund status, blocklists and private dispute timelines.
//!
//! Secrets (set by whoever runs Moomu, never in the repository):
//! `STRIPE_SECRET_KEY` (the platform's secret key), `STRIPE_PUBLISHABLE_KEY`
//! and `STRIPE_WEBHOOK_SECRET` (the Connect webhook). Real charges also require
//! explicit `STRIPE_TIPS_LIVE` opt-in and publication by the channel owner.

use moomu_core::protocol::{Role, ServerFrame};
use moomu_core::tips::{self as rules, Form, HoldMode, TipSettings};
use moomu_core::{Actor, Event, EventKind, Platform};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use worker::*;

use crate::channel::ChannelDo;
use crate::util::random_hex;

mod finance;
mod leaderboard;
mod refunds;

const TIP_POLICY: &str = "final-v1";

// Stripe ranks the creator's eligible methods. Don't offer financing for tips.
// Customer balances and Canadian PAD need a different checkout integration.
const EXCLUDED_METHODS: &[&str] = &[
    "acss_debit",
    "customer_balance",
    "affirm",
    "afterpay_clearpay",
    "alma",
    "billie",
    "klarna",
    "scalapay",
    "sequra",
    "sunbit",
    "zip",
];
const DELAYED_METHODS: &[&str] = &[
    "us_bank_account",
    "sepa_debit",
    "bacs_debit",
    "au_becs_debit",
    "nz_bank_account",
    "boleto",
    "oxxo",
    "konbini",
    "multibanco",
];

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS tips (
    id            TEXT PRIMARY KEY,
    intent        TEXT,
    charge        TEXT,
    amount        INTEGER NOT NULL,
    currency      TEXT NOT NULL,
    base          REAL NOT NULL,
    name          TEXT NOT NULL,
    message       TEXT NOT NULL,
    email_hash    TEXT NOT NULL,
    email_hint    TEXT NOT NULL,
    ip            TEXT NOT NULL,
    ip_hash       TEXT NOT NULL,
    ip_country    TEXT,
    card_country  TEXT,
    card_hash     TEXT,
    method        TEXT,
    status        TEXT NOT NULL,
    verified      INTEGER NOT NULL DEFAULT 0,
    risk          TEXT,
    hold_reason   TEXT,
    needs_ok      INTEGER NOT NULL DEFAULT 0,
    release_at    INTEGER,
    created_at    INTEGER NOT NULL,
    agreed_at     INTEGER NOT NULL,
    policy        TEXT,
    leaderboard_usd REAL,
    paid_at       INTEGER,
    released_at   INTEGER,
    shown_at      INTEGER,
    live          INTEGER NOT NULL DEFAULT 0,
    event_seq     INTEGER,
    clip          TEXT,
    dispute       TEXT,
    dispute_status TEXT,
    dispute_reason TEXT,
    dispute_currency TEXT,
    dispute_amount INTEGER,
    dispute_due_at INTEGER,
    dispute_event_at INTEGER,
    warning_received_at INTEGER,
    warning_reviewed_at INTEGER,
    evidence_at   INTEGER,
    blocked       INTEGER NOT NULL DEFAULT 0,
    note          TEXT,
    livemode      INTEGER,
    stripe_account TEXT,
    stripe_checked_at INTEGER,
    stripe_state TEXT,
    refund_status TEXT,
    refunded_amount INTEGER NOT NULL DEFAULT 0,
    refund_revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tips_intent ON tips (intent);
CREATE INDEX IF NOT EXISTS tips_charge ON tips (charge);
CREATE INDEX IF NOT EXISTS tips_status ON tips (status, created_at);
CREATE INDEX IF NOT EXISTS tips_email ON tips (email_hash);
CREATE INDEX IF NOT EXISTS tips_ip ON tips (ip_hash, created_at);
CREATE TABLE IF NOT EXISTS tts (
    id         TEXT PRIMARY KEY,
    audio      TEXT NOT NULL,
    ms         INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
DROP TABLE IF EXISTS tip_voice";

/// Brings an older `tips` table up to date. `livemode` is Stripe's own word
/// on whether a tip was a test: 1 real money, 0 a test, NULL not known yet
/// (tips from before the column, checked with Stripe later, see
/// `check_tip_modes`). Tips with test ids were made on test keys.
pub(crate) fn migrate(sql: &SqlStorage) {
    // Earlier clips don't have a verified final script. Never replay them.
    let _ = sql.exec(
        "ALTER TABLE tts ADD COLUMN safety INTEGER NOT NULL DEFAULT 0",
        None,
    );
    // Fails harmlessly when the column is already there.
    let _ = sql.exec("ALTER TABLE tips ADD COLUMN livemode INTEGER", None);
    // What the tip asked to play on the media overlay, as JSON.
    let _ = sql.exec("ALTER TABLE tips ADD COLUMN media TEXT", None);
    // Old payments without a confirmed account can still be managed in Stripe.
    for column in [
        "stripe_account TEXT",
        "policy TEXT",
        "leaderboard_usd REAL",
        "stripe_checked_at INTEGER",
        "stripe_state TEXT",
        "refund_status TEXT",
        "refunded_amount INTEGER NOT NULL DEFAULT 0",
        "refund_revision INTEGER NOT NULL DEFAULT 0",
        "dispute_reason TEXT",
        "dispute_currency TEXT",
        "dispute_amount INTEGER",
        "dispute_due_at INTEGER",
        "dispute_event_at INTEGER",
        "warning_received_at INTEGER",
        "warning_reviewed_at INTEGER",
    ] {
        let _ = sql.exec(&format!("ALTER TABLE tips ADD COLUMN {column}"), None);
    }
    let _ = sql.exec(
        "CREATE INDEX IF NOT EXISTS tips_leaderboard ON tips (stripe_account, leaderboard_usd DESC, paid_at, id) WHERE leaderboard_usd IS NOT NULL AND status = 'shown'",
        None,
    );
    let _ = sql.exec(
        "UPDATE tips SET livemode = 0 WHERE livemode IS NULL AND id LIKE 'tip_test_%'",
        None,
    );
}

/// Tips paid with real money, for `WHERE` clauses. A tip Stripe has not
/// answered for yet goes by its id, like [`TipRow::is_test`].
const REAL_TIP: &str = "(livemode = 1 OR (livemode IS NULL AND id NOT LIKE 'tip_test_%'))";

fn now() -> i64 {
    Date::now().as_millis() as i64
}

/// Determine the Stripe environment from the secret key, never from a browser flag.
pub(crate) fn test_mode(env: &Env) -> bool {
    env.secret("STRIPE_SECRET_KEY").is_ok_and(|v| {
        let k = v.to_string();
        k.starts_with("sk_test_") || k.starts_with("rk_test_")
    })
}

pub(crate) fn platform_ready(env: &Env) -> bool {
    let (Ok(secret), Ok(public), Ok(webhook)) = (
        env.secret("STRIPE_SECRET_KEY"),
        env.secret("STRIPE_PUBLISHABLE_KEY"),
        env.secret("STRIPE_WEBHOOK_SECRET"),
    ) else {
        return false;
    };
    let key = secret.to_string();
    let public = public.to_string();
    webhook.to_string().starts_with("whsec_")
        && if test_mode(env) {
            public.starts_with("pk_test_")
        } else {
            (key.starts_with("sk_live_") || key.starts_with("rk_live_"))
                && public.starts_with("pk_live_")
                && env
                    .secret("STRIPE_TIPS_LIVE")
                    .is_ok_and(|v| v.to_string() == "true")
        }
}

/// One call to Stripe's API. `account` makes the call on a streamer's
/// connected account. Returns the status and the JSON body.
pub(crate) async fn stripe(
    env: &Env,
    method: Method,
    path: &str,
    account: Option<&str>,
    form: Option<&Form>,
    idempotency: Option<&str>,
) -> Result<(u16, Value)> {
    let key = env.secret("STRIPE_SECRET_KEY")?.to_string();
    let headers = Headers::new();
    headers.set("Authorization", &format!("Bearer {key}"))?;
    headers.set("Stripe-Version", rules::STRIPE_VERSION)?;
    if let Some(a) = account {
        headers.set("Stripe-Account", a)?;
    }
    if let Some(i) = idempotency {
        headers.set("Idempotency-Key", i)?;
    }
    let mut url = format!("https://api.stripe.com/v1{path}");
    let mut init = RequestInit::new();
    if let Some(f) = form {
        if method == Method::Get {
            url = format!("{url}?{}", f.encode());
        } else {
            headers.set("Content-Type", "application/x-www-form-urlencoded")?;
            init.with_body(Some(f.encode().into()));
        }
    }
    init.with_method(method).with_headers(headers);
    let mut res = Fetch::Request(Request::new_with_init(&url, &init)?)
        .send()
        .await?;
    let status = res.status_code();
    let body = res.json::<Value>().await.unwrap_or(Value::Null);
    Ok((status, body))
}

/// One call to Stripe's v2 API (JSON bodies), used for connected accounts.
async fn stripe_v2(
    env: &Env,
    path: &str,
    body: &Value,
    idempotency: Option<&str>,
) -> Result<(u16, Value)> {
    let key = env.secret("STRIPE_SECRET_KEY")?.to_string();
    let headers = Headers::new();
    headers.set("Authorization", &format!("Bearer {key}"))?;
    headers.set("Stripe-Version", rules::STRIPE_V2_VERSION)?;
    headers.set("Content-Type", "application/json")?;
    if let Some(key) = idempotency {
        headers.set("Idempotency-Key", key)?;
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(serde_json::to_string(body)?.into()));
    let url = format!("https://api.stripe.com/v2{path}");
    let mut res = Fetch::Request(Request::new_with_init(&url, &init)?)
        .send()
        .await?;
    let status = res.status_code();
    let body = res.json::<Value>().await.unwrap_or(Value::Null);
    Ok((status, body))
}

fn stripe_error(v: &Value) -> String {
    v["error"]["message"]
        .as_str()
        .unwrap_or("Stripe did not answer")
        .to_string()
}

fn header(req: &Request, name: &str) -> String {
    req.headers().get(name).ok().flatten().unwrap_or_default()
}

/* ---------------- Worker routes ---------------- */

/// A Moomu channel from its Twitch login, with the streamer's name and picture.
pub(crate) struct PublicChannel {
    pub key: String,
    pub login: String,
    pub name: String,
    pub avatar: String,
    /// The Twitch offline image, the closest thing Twitch's API has to a banner.
    pub banner: String,
    /// The Twitch bio.
    pub description: String,
}

impl PublicChannel {
    /// An owner-selected image controls presentation only. The attached
    /// streaming account keeps its own profile and authentication identity.
    pub(crate) fn avatar_url(&self, picture: &Value) -> String {
        match picture
            .as_str()
            .filter(|id| moomu_core::media::valid_id(id))
        {
            Some(id) => format!("/media/{}/{id}", self.key),
            None => self.avatar.clone(),
        }
    }
}

/// `GET /v1/public/{login}/tip`: what the tip page needs.
pub(crate) async fn public_config(req: &Request, env: &Env, ch: PublicChannel) -> Result<Response> {
    if req
        .url()?
        .query_pairs()
        .any(|(k, v)| k == "leaderboard" && v == "1")
    {
        return crate::stub(env, &ch.key)?
            .fetch_with_str("https://channel/public/tips/leaderboard")
            .await;
    }
    let country = req.cf().and_then(|cf| cf.country()).unwrap_or_default();
    let mut res = crate::stub(env, &ch.key)?
        .fetch_with_str(&format!(
            "https://channel/public/tips?country={}",
            moomu_core::auth::encode(&country)
        ))
        .await?;
    let mut v: Value = res.json().await?;
    v["login"] = json!(ch.login);
    v["name"] = json!(ch.name);
    v["avatar"] = json!(ch.avatar_url(&v["avatar"]));
    v["banner"] = json!(ch.banner);
    v["key"] = json!(ch.key);
    let ready = platform_ready(env);
    let open = ready && v["open"].as_bool().unwrap_or(false);
    // An active channel can briefly serve the previous revision during deployment.
    v["updating"] = json!(open && v["policy"] != TIP_POLICY);
    v["open"] = json!(open && v["policy"] == TIP_POLICY);
    v["testMode"] = json!(test_mode(env));
    if v["open"] == true {
        v["publishableKey"] = json!(env.secret("STRIPE_PUBLISHABLE_KEY")?.to_string());
    }
    let mut out = Response::from_json(&v)?;
    out.headers_mut().set("Cache-Control", "no-store")?;
    Ok(out)
}

/// `POST /v1/public/{login}/tip`: check and charge a tip.
pub(crate) async fn public_create(mut req: Request, env: &Env, key: &str) -> Result<Response> {
    if !platform_ready(env) {
        return Response::error("Tips are not open yet.", 503);
    }
    // Cloudflare sets this; a client cannot.
    let ip = header(&req, "CF-Connecting-IP");
    let country = req.cf().and_then(|cf| cf.country()).unwrap_or_default();
    let body = req.bytes().await?;
    if body.len() > 8192 {
        return Response::error("Too long", 413);
    }
    let Ok(tip) = serde_json::from_slice::<NewTip>(&body) else {
        return error(
            "Something in the form was not right. Refresh and try again.",
            400,
        );
    };
    if let Some((message, status)) = tip.terms_error() {
        return error(message, status);
    }
    let headers = Headers::new();
    headers.set("X-Moomu-Ip", &ip)?;
    headers.set("X-Moomu-Country", &country)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(js_sys::Uint8Array::from(body.as_slice()).into()));
    // An older channel cannot save this policy or opt-in. Use a versioned
    // internal route so that it never creates a payment without that record.
    let result = crate::stub(env, key)?
        .fetch_with_request(Request::new_with_init(
            &format!("https://channel/public/tips/{TIP_POLICY}"),
            &init,
        )?)
        .await?;
    if result.status_code() == 404 {
        return error(
            "Tip checkout is updating. Reload in a moment to review the current terms.",
            409,
        );
    }
    Ok(result)
}

/// `POST /stripe/webhook`: events from streamers' Stripe accounts.
pub(crate) async fn webhook(mut req: Request, env: &Env) -> Result<Response> {
    let Ok(secret) = env.secret("STRIPE_WEBHOOK_SECRET") else {
        return Response::error("Not set up", 503);
    };
    let signature = header(&req, "Stripe-Signature");
    let body = req.bytes().await?;
    let now_s = now() / 1000;
    if let Err(e) = rules::verify_stripe(&secret.to_string(), &signature, &body, now_s) {
        console_warn!("Rejected Stripe webhook: {e}");
        return Response::error("Bad signature", 400);
    }
    let event: Value = serde_json::from_slice(&body)?;
    // Connect can deliver test events to a live endpoint.
    let live = !test_mode(env);
    if event["livemode"].as_bool() != Some(live)
        || event["data"]["object"]["livemode"]
            .as_bool()
            .is_some_and(|v| v != live)
    {
        return Response::ok("ignored");
    }
    let Some(account) = event["account"].as_str() else {
        // An event on Moomu's own account: nothing to do.
        return Response::ok("ignored");
    };
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut found = crate::auth::post(
        &dir,
        "/stripe/channel",
        &crate::account::StripeLink {
            account: account.into(),
            channel: String::new(),
        },
    )
    .await?;
    if found.status_code() == 404 {
        return Response::ok("unknown account");
    }
    if found.status_code() != 200 {
        return Response::error("Account lookup failed", 503);
    }
    let v: Value = found.json().await?;
    let channel = v["channel"].as_str().unwrap_or_default().to_string();
    if !crate::valid_key(&channel) {
        return Response::error("Account lookup failed", 503);
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(serde_json::to_string(&event)?.into()));
    let res = crate::stub(env, &channel)?
        .fetch_with_request(Request::new_with_init(
            "https://channel/stripe-event",
            &init,
        )?)
        .await?;
    if res.status_code() >= 300 {
        // Stripe retries anything that is not 2xx.
        return Response::error("Could not handle the event", 500);
    }
    Response::ok("ok")
}

/// Apple Pay checks this file on the tip page's domain before it shows.
pub(crate) async fn apple_pay_file() -> Result<Response> {
    let mut res = Fetch::Url(Url::parse(
        "https://stripe.com/files/apple-pay/apple-developer-merchantid-domain-association",
    )?)
    .send()
    .await?;
    if res.status_code() != 200 {
        return Response::error("Not found", 404);
    }
    let bytes = res.bytes().await?;
    let mut out = Response::from_bytes(bytes)?;
    out.headers_mut().set("Content-Type", "text/plain")?;
    out.headers_mut()
        .set("Cache-Control", "public, max-age=86400")?;
    Ok(out)
}

/// Blocklist calls to the directory.
async fn directory_blocked(env: &Env, hashes: Vec<String>) -> Result<bool> {
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = crate::auth::post(
        &dir,
        "/tips/blocked",
        &crate::account::TipBlock {
            hashes,
            reason: String::new(),
        },
    )
    .await?;
    let v: Value = res.json().await?;
    v["blocked"]
        .as_bool()
        .ok_or_else(|| Error::RustError("Tip blocklist unavailable".into()))
}

async fn directory_block(env: &Env, hashes: Vec<String>, reason: &str) -> Result<()> {
    if hashes.is_empty() {
        return Ok(());
    }
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let response = crate::auth::post(
        &dir,
        "/tips/block",
        &crate::account::TipBlock {
            hashes,
            reason: reason.into(),
        },
    )
    .await?;
    if response.status_code() != 200 {
        return Err(Error::RustError("Could not update tip blocklist".into()));
    }
    Ok(())
}

/* ---------------- Rows and views ---------------- */

#[derive(Deserialize, Clone)]
#[allow(dead_code)]
pub(crate) struct TipRow {
    id: String,
    intent: Option<String>,
    charge: Option<String>,
    amount: f64,
    currency: String,
    base: f64,
    name: String,
    message: String,
    email_hash: String,
    email_hint: String,
    ip: String,
    ip_hash: String,
    ip_country: Option<String>,
    card_country: Option<String>,
    card_hash: Option<String>,
    method: Option<String>,
    status: String,
    verified: f64,
    risk: Option<String>,
    hold_reason: Option<String>,
    needs_ok: f64,
    release_at: Option<f64>,
    created_at: f64,
    agreed_at: f64,
    policy: Option<String>,
    leaderboard_usd: Option<f64>,
    paid_at: Option<f64>,
    released_at: Option<f64>,
    shown_at: Option<f64>,
    live: f64,
    clip: Option<String>,
    dispute: Option<String>,
    dispute_status: Option<String>,
    dispute_reason: Option<String>,
    dispute_currency: Option<String>,
    dispute_amount: Option<f64>,
    dispute_due_at: Option<f64>,
    dispute_event_at: Option<f64>,
    warning_received_at: Option<f64>,
    warning_reviewed_at: Option<f64>,
    evidence_at: Option<f64>,
    blocked: f64,
    note: Option<String>,
    livemode: Option<f64>,
    stripe_account: Option<String>,
    stripe_checked_at: Option<f64>,
    stripe_state: Option<String>,
    refund_status: Option<String>,
    refunded_amount: f64,
    refund_revision: f64,
    event_seq: Option<f64>,
    #[serde(default)]
    media: Option<String>,
}

/// A tip as the dashboard and Moomu Control see it. No IP address or email.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TipView {
    id: String,
    name: String,
    message: String,
    amount: f64,
    currency: String,
    base: f64,
    email: String,
    method: Option<String>,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    payment_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    payment_intent: Option<String>,
    connected_payment: bool,
    refund_status: Option<String>,
    refunded_amount: f64,
    can_refund: bool,
    verified: bool,
    risk: Option<String>,
    hold_reason: Option<String>,
    needs_approval: bool,
    release_at: Option<i64>,
    created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    agreed_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    policy: Option<String>,
    listed: bool,
    paid_at: Option<i64>,
    shown_at: Option<i64>,
    country: Option<String>,
    card_country: Option<String>,
    clip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning_received_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning_reviewed_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispute_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispute_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispute_currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispute_amount: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dispute_due_at: Option<i64>,
    dispute_status: Option<String>,
    // Kept for older dashboards. This records a historical draft only.
    evidence_sent: bool,
    blocked: bool,
    note: Option<String>,
    /// A Stripe test payment: no real money moved.
    test: bool,
}

impl TipRow {
    fn currency(&self) -> &'static rules::Currency {
        rules::currency(&self.currency).unwrap_or(&rules::CURRENCIES[0])
    }
    fn paid_amount(&self) -> f64 {
        rules::from_minor(self.amount as i64, self.currency())
    }
    /// Historical payments can belong to an account the creator replaced.
    /// Never present them as accessible through the current Stripe session.
    fn belongs_to(&self, account: &AccountState) -> bool {
        account.stripe_status != "disconnected"
            && self.stripe_account.as_ref() == Some(&account.id)
            && self.livemode.is_some()
            && account.test_mode == Some(self.is_test())
    }
    // The moderation feed only shows what reviewers need. Keep payment
    // references and personal details out of moderator responses.
    fn view(&self, private: bool, account: Option<&AccountState>) -> TipView {
        TipView {
            id: self.id.clone(),
            name: self.name.clone(),
            message: self.message.clone(),
            amount: self.paid_amount(),
            currency: self.currency.clone(),
            base: self.base,
            email: if private {
                self.email_hint.clone()
            } else {
                String::new()
            },
            method: self.method.clone().filter(|_| private),
            status: self.status.clone(),
            payment_state: self
                .stripe_state
                .clone()
                .filter(|_| private && self.status == "pending"),
            payment_intent: self.intent.clone().filter(|_| private),
            connected_payment: private && account.is_some_and(|a| self.belongs_to(a)),
            refund_status: self.refund_status.clone(),
            refunded_amount: if self.refund_status.is_none()
                && matches!(self.status.as_str(), "rejected" | "refunded")
            {
                self.paid_amount()
            } else {
                rules::from_minor(self.refunded_amount as i64, self.currency())
            },
            // Older clients use this field to decide which actions to show.
            can_refund: false,
            verified: self.verified > 0.0,
            risk: self.risk.clone(),
            hold_reason: self.hold_reason.clone(),
            needs_approval: self.needs_ok > 0.0 || self.release_at.is_none(),
            release_at: self.release_at.map(|t| t as i64),
            created_at: self.created_at as i64,
            agreed_at: private.then_some(self.agreed_at as i64),
            policy: self.policy.clone().filter(|_| private),
            listed: private && self.leaderboard_usd.is_some(),
            paid_at: self.paid_at.map(|t| t as i64),
            shown_at: self.shown_at.map(|t| t as i64),
            country: self.ip_country.clone().filter(|_| private),
            card_country: self.card_country.clone().filter(|_| private),
            clip: self.clip.clone().filter(|_| private),
            warning_received_at: self
                .warning_received_at
                .filter(|_| private)
                .map(|t| t as i64),
            warning_reviewed_at: self
                .warning_reviewed_at
                .filter(|_| private)
                .map(|t| t as i64),
            dispute_id: self.dispute.clone().filter(|_| private),
            dispute_reason: self.dispute_reason.clone().filter(|_| private),
            dispute_currency: self.dispute_currency.clone().filter(|_| private),
            dispute_amount: self
                .dispute_currency
                .as_deref()
                .filter(|_| private)
                .and_then(rules::currency)
                .zip(self.dispute_amount)
                .map(|(c, minor)| rules::from_minor(minor as i64, c)),
            dispute_due_at: self.dispute_due_at.filter(|_| private).map(|t| t as i64),
            dispute_status: self.dispute_status.clone().filter(|_| private),
            evidence_sent: private && self.evidence_at.is_some(),
            blocked: self.blocked > 0.0,
            note: self.note.clone().filter(|_| private),
            test: self.is_test(),
        }
    }
    /// A Stripe test payment, by Stripe's own `livemode` once it is known,
    /// else by the id it got from the platform's keys.
    pub(crate) fn is_test(&self) -> bool {
        match self.livemode {
            Some(m) => m == 0.0,
            None => self.id.starts_with("tip_test_"),
        }
    }
    fn matches_amount(&self, obj: &Value) -> bool {
        obj["amount"].as_i64() == Some(self.amount as i64)
            && obj["currency"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&self.currency))
    }

    /// A webhook is a snapshot. A late delivery must not roll back a
    /// response or decision. Stripe timestamps have one-second resolution.
    fn stale_dispute(&self, id: &str, status: &str, kind: &str, at: i64) -> bool {
        if self.dispute_event_at.is_some_and(|last| (at as f64) < last) {
            return true;
        }
        if self.dispute.as_deref() != Some(id) {
            return false;
        }
        if kind == "charge.dispute.created" {
            return true;
        }
        let prior = self.dispute_status.as_deref().unwrap_or_default();
        if matches!(prior, "won" | "lost" | "warning_closed" | "prevented") {
            return prior != status && !(prior == "lost" && status.starts_with("appeal_"));
        }
        self.dispute_event_at == Some(at as f64)
            && matches!(
                (prior, status),
                ("under_review", "needs_response")
                    | ("warning_under_review", "warning_needs_response")
                    | ("appeal_under_review", "appeal_needs_response")
            )
    }
}

#[derive(Deserialize)]
struct CountRow {
    n: f64,
}

#[derive(Deserialize)]
struct NumRow {
    value: Option<f64>,
}

#[derive(Deserialize)]
struct TtsRow {
    audio: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewTip {
    amount: f64,
    currency: String,
    name: String,
    // Bind the reviewed amount to the same recipient and environment after a deploy or reconnect.
    test_mode: bool,
    account: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    agreed: bool,
    #[serde(default)]
    policy: Option<String>,
    #[serde(default)]
    leaderboard: bool,
    confirmation_token: String,
    /// A video or clip to play on the media overlay.
    #[serde(default)]
    media: moomu_core::viewer_media::TipMedia,
}

impl NewTip {
    fn terms_error(&self) -> Option<(&'static str, u16)> {
        if self.policy.as_deref() != Some(TIP_POLICY) {
            Some((
                "Tip terms have changed. Reload the page to read and accept the current terms.",
                409,
            ))
        } else if !self.agreed {
            Some(("Confirm the tip before sending it.", 400))
        } else {
            None
        }
    }
}

/// Owner-only dry run. No payment, storage, overlay event or speech request.
#[derive(Deserialize)]
pub(crate) struct SpeechCheck {
    settings: TipSettings,
    name: String,
    message: String,
}

impl SpeechCheck {
    pub(crate) fn check(self) -> std::result::Result<Value, String> {
        let name = rules::clean_name(&self.name)?;
        let message = rules::clean_message(&self.message)?;
        let s = self.settings.validate().map_err(|e| e.0)?;
        let amount = rules::spoken_amount(s.tts_min.max(s.min), &s.currency);
        let script = s.speech(&name, &amount, &message);
        Ok(
            json!({"script":script,"nameHidden":s.unsafe_tip_text(&name),"messageHidden":s.unsafe_tip_text(&message)}),
        )
    }
}

/// Bind publishing to the account the owner reviewed.
#[derive(Deserialize)]
pub(crate) struct TipChanges {
    #[serde(flatten)]
    settings: TipSettings,
    #[serde(rename = "reviewedAccount")]
    reviewed_account: Option<String>,
}

#[derive(Deserialize, Default)]
struct ConnectBody {
    #[serde(default)]
    country: String,
}

/// The streamer's Stripe account, as Moomu last saw it.
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct AccountState {
    id: String,
    country: String,
    pub(crate) charges_enabled: bool,
    payouts_enabled: bool,
    verified_at: i64,
    test_mode: Option<bool>,
    details_submitted: bool,
    /// Things Stripe still needs before payouts or payments work.
    due: u32,
    domain: String,
    /// Stripe's own card payments status (active, pending, restricted...).
    stripe_status: String,
    /// Stripe's reason codes when card payments are not active yet.
    reasons: Vec<String>,
    /// What Stripe still wants, in its own words (requirement names).
    needs: Vec<String>,
}

impl AccountState {
    fn matches_mode(&self, env: &Env) -> bool {
        self.test_mode == Some(test_mode(env))
    }

    pub(crate) fn ready(&self, env: &Env) -> bool {
        self.matches_mode(env) && self.charges_enabled && self.payouts_enabled
    }
}

// Use identical bounds on both sides of checkout. Never round outside the owner's limits.
fn tip_limits(s: &TipSettings, base: &rules::Currency, c: &rules::Currency) -> Option<(f64, f64)> {
    let scale = 10f64.powi(c.decimals as i32);
    let ratio = base.usd / c.usd;
    let low = (s.min * ratio * scale - 1e-7).ceil() / scale;
    let high = ((s.max * ratio * scale + 1e-7).floor() / scale).min(rules::stripe_max(c));
    (low <= high).then_some((low, high))
}

fn error(message: &str, status: u16) -> Result<Response> {
    Response::error(message, status)
}

/// Old Control clients used "reject" to request a refund. Never reinterpret
/// that command as a decision to hide or show an alert.
pub(crate) fn refunds_closed() -> Result<Response> {
    error(
        "Tips are final. Moomu can’t issue refunds. The payment and alert are unchanged.",
        409,
    )
}

/* ---------------- The channel's side ---------------- */

impl ChannelDo {
    pub(crate) fn stored_tip_settings(&self) -> Result<TipSettings> {
        Ok(self
            .config("tip_settings")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default())
    }

    pub(crate) fn tip_settings(&self) -> Result<TipSettings> {
        let mut s = self.stored_tip_settings()?;
        if let Some(value) = self.config("speech_guard")? {
            s.tts_guard = value != "off";
        }
        // Never publish the tip page on a different Stripe account.
        let account = self.stripe_account()?.filter(|a| a.matches_mode(&self.env));
        let active_id = account.as_ref().map(|a| &a.id);
        s.enabled = s.enabled
            && active_id.is_some()
            && self.config("tip_enabled_account")?.as_ref() == active_id;
        Ok(s)
    }

    pub(crate) fn stripe_account(&self) -> Result<Option<AccountState>> {
        Ok(self
            .config("stripe_account")?
            .and_then(|s| serde_json::from_str::<AccountState>(&s).ok())
            .filter(|a| !a.id.is_empty()))
    }

    fn save_account(&self, a: &AccountState) -> Result<()> {
        self.set_config("stripe_account", &serde_json::to_string(a)?)
    }

    fn pepper(&self) -> Result<String> {
        Ok(crate::util::secret(&self.env, "MOOMU_TOKEN_KEY")?.to_string())
    }

    fn tip(&self, id: &str) -> Result<Option<TipRow>> {
        Ok(self
            .sql
            .exec("SELECT * FROM tips WHERE id = ?", vec![id.into()])?
            .to_array::<TipRow>()?
            .into_iter()
            .next())
    }

    fn tip_by(&self, column: &str, value: &str) -> Result<Option<TipRow>> {
        let col = match column {
            "intent" => "intent",
            _ => "charge",
        };
        Ok(self
            .sql
            .exec(
                &format!("SELECT * FROM tips WHERE {col} = ? LIMIT 1"),
                vec![value.into()],
            )?
            .to_array::<TipRow>()?
            .into_iter()
            .next())
    }

    fn set_tip(&self, id: &str, sets: &str, values: Vec<SqlStorageValue>) -> Result<()> {
        let mut v = values;
        v.push(id.into());
        self.sql
            .exec(&format!("UPDATE tips SET {sets} WHERE id = ?"), v)?;
        Ok(())
    }

    fn tip_count(&self, query: &str, values: Vec<SqlStorageValue>) -> Result<u32> {
        Ok(self
            .sql
            .exec(query, values)?
            .to_array::<CountRow>()?
            .first()
            .map_or(0, |r| r.n as u32))
    }

    /// An optional receipt email is unverified. Trust only a previously
    /// approved payment on the same card in this environment.
    fn known_tipper(&self, card_hash: Option<&str>) -> Result<bool> {
        let Some(card) = card_hash else {
            return Ok(false);
        };
        Ok(self.tip_count(
            "SELECT COUNT(*) AS n FROM tips WHERE status = 'shown' AND blocked = 0
               AND livemode = ? AND card_hash = ?",
            vec![
                (if test_mode(&self.env) { 0.0 } else { 1.0 }).into(),
                card.into(),
            ],
        )? > 0)
    }

    /// Whether this channel blocked this person or they disputed a tip here.
    fn locally_blocked(&self, hashes: &[&str]) -> Result<bool> {
        for h in hashes {
            let n = self.tip_count(
                "SELECT COUNT(*) AS n FROM tips WHERE livemode = ?2
                   AND ((blocked = 1 AND (email_hash = ?1 OR card_hash = ?1 OR ip_hash = ?1))
                       OR (status = 'disputed' AND card_hash = ?1
                           AND COALESCE(dispute_status, '') NOT IN ('won', 'warning_closed', 'prevented')))",
                vec![(*h).into(), (if test_mode(&self.env) { 0.0 } else { 1.0 }).into()],
            )?;
            if n > 0 {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn tip_mode_filter(&self) -> &'static str {
        if test_mode(&self.env) {
            "(livemode = 0 OR (livemode IS NULL AND id LIKE 'tip_test_%'))"
        } else {
            REAL_TIP
        }
    }

    fn held_count(&self) -> Result<u32> {
        self.tip_count(
            &format!(
                "SELECT COUNT(*) AS n FROM tips WHERE status = 'held' AND {}",
                self.tip_mode_filter()
            ),
            vec![],
        )
    }

    /// Tell the dashboard and Moomu Control the held tips changed.
    fn tips_changed(&self) -> Result<()> {
        let text = serde_json::to_string(&ServerFrame::Tips {
            held: self.held_count()?,
        })?;
        for ws in self.sockets(Role::Feed) {
            let _ = ws.send_with_str(&text);
        }
        Ok(())
    }

    /// The tip page's data: limits and suggestions in each currency.
    pub(crate) async fn tips_public(&self, country: &str) -> Result<Value> {
        let s = self.tip_settings()?;
        let account = self.stripe_account()?;
        let open = self.tips_open()?;
        let base = rules::currency(&s.currency).unwrap_or(&rules::CURRENCIES[0]);
        let media = self.media_settings()?;
        let clips: Vec<&moomu_core::viewer_media::Clip> = media.tip_clips().collect();
        let mut currencies = Vec::new();
        for c in rules::CURRENCIES {
            let Some((min, max)) = tip_limits(&s, base, c) else {
                continue;
            };
            let pick = |x: f64, up: bool| {
                if c.code == base.code {
                    x
                } else {
                    rules::nice(x * base.usd / c.usd, c, up)
                }
            };
            let mut suggested = Vec::new();
            for amount in &s.suggested {
                let n = if c.decimals == 0 {
                    pick(*amount, false).round()
                } else {
                    pick(*amount, false)
                }
                .clamp(min, max);
                if !suggested.contains(&n) {
                    suggested.push(n);
                }
            }
            currencies.push(json!({
                "code":c.code,"decimals":c.decimals,"min":min,"max":max,"suggested":suggested,
                "minorFactor":rules::minor_factor(c),"countries":c.countries,
                "video": media.video_tip().map(|x| pick(x,true)),
                "clips": clips.iter().map(|c|pick(c.tip,true)).collect::<Vec<_>>(),
            }));
        }
        let guess = rules::currency_for_country(country)
            .filter(|code| currencies.iter().any(|v| v["code"] == *code))
            .unwrap_or(base.code);
        Ok(json!({
            "open": open,
            "policy": TIP_POLICY,
            "leaderboard": self.tip_leaderboard(&s, account.as_ref().filter(|_| open))?,
            "account": account.filter(|_| open).map(|a| a.id),
            "currency": guess,
            "baseCurrency": base.code,
            "avatar": self.channel_picture()?,
            "excludedPaymentMethodTypes": EXCLUDED_METHODS,
            "delayedPaymentMethodTypes": DELAYED_METHODS,
            "currencies": currencies,
            "supportEmail": s.support_email,
            "tts": s.tts,
            "messageMax": rules::MESSAGE_MAX,
            "nameMax": rules::NAME_MAX,
            "note": s.note,
            "clips": clips.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            "look": {
                "avatar": s.avatar,
                "banner": s.banner,
                "background": s.background,
                "bgColor": s.bg_color,
                "bgTile": s.bg_tile,
                "tileSize": s.tile_size,
            },
        }))
    }

    /// A viewer's tip: check it, then charge it on the streamer's account.
    pub(crate) async fn tips_create(&self, mut req: Request) -> Result<Response> {
        let ip = header(&req, "X-Moomu-Ip");
        let ip_country = header(&req, "X-Moomu-Country");
        let t: NewTip = match req.json().await {
            Ok(t) => t,
            Err(_) => {
                return error(
                    "Something in the form was not right. Refresh and try again.",
                    400,
                );
            }
        };
        let s = self.tip_settings()?;
        let Some(account) = self
            .stripe_account()?
            .filter(|a| a.ready(&self.env) && s.enabled && platform_ready(&self.env))
        else {
            return error("This streamer is not taking tips right now.", 400);
        };
        let testing = test_mode(&self.env);
        if t.test_mode != testing || t.account != account.id {
            return error(
                "Checkout has changed. Reload to check the recipient and payment mode.",
                409,
            );
        }
        if let Some((message, status)) = t.terms_error() {
            return error(message, status);
        }
        let name = match rules::clean_name(&t.name) {
            Ok(n) => n,
            Err(m) => return error(&m, 400),
        };
        let message = match rules::clean_message(&t.message) {
            Ok(m) => m,
            Err(m) => return error(&m, 400),
        };
        // Hash the normalized address for rate limiting, send the original to Stripe for delivery.
        let email = if t.email.trim().is_empty() {
            None
        } else {
            match rules::normalize_email(&t.email) {
                Some(e) => Some(e),
                None => return error("That email address does not look right.", 400),
            }
        };
        let Some(cur) = rules::currency(&t.currency) else {
            return error("Pick one of the listed currencies.", 400);
        };
        let Some(minor) = rules::to_minor(t.amount, cur) else {
            return error("Enter an amount like 5 or 5.50.", 400);
        };
        let Some(base_currency) = rules::currency(&s.currency) else {
            return error("The creator needs to update their tip currency.", 409);
        };
        if !tip_limits(&s, base_currency, cur).is_some_and(|(lo, hi)| (lo..=hi).contains(&t.amount))
        {
            return error("Choose an amount inside the displayed range.", 400);
        }
        let token = t.confirmation_token.trim();
        if !token.starts_with("ctoken_")
            || token.len() > 120
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return error("The payment details were not ready. Try again.", 400);
        }

        // One Stripe ConfirmationToken represents exactly one attempt. Its digest
        // doubles as a private status reference if the browser loses the response.
        use sha2::{Digest, Sha256};
        let digest = moomu_core::hex::encode(&Sha256::digest(token.as_bytes())[..12]);
        let id = format!("tip_{}{digest}", if testing { "test_" } else { "" });
        if self.tip(&id)?.is_some() {
            return error("This payment was already submitted. Check its status.", 409);
        }

        // What will pay: card country and fingerprint, wallet, method.
        let (status, ct) = stripe(
            &self.env,
            Method::Get,
            &format!("/confirmation_tokens/{token}"),
            Some(&account.id),
            None,
            None,
        )
        .await?;
        if status != 200 {
            console_warn!("Confirmation token lookup failed: {}", stripe_error(&ct));
            return error("The payment details expired. Try again.", 400);
        }
        let preview = &ct["payment_method_preview"];
        // Trust only the token retrieved from Stripe on this connected account.
        // Eligibility (including country, currency and amount) is checked again
        // by Stripe at confirmation, even for a client that bypasses Elements.
        let kind = preview["type"].as_str().unwrap_or("");
        if ct["id"] != token
            || ct["livemode"].as_bool() != Some(!testing)
            || kind.is_empty()
            || EXCLUDED_METHODS.contains(&kind)
        {
            return error("That payment method can't be used for tips here.", 400);
        }
        let card = &preview["card"];
        let is_card = kind == "card";
        let card_country = card["country"].as_str().map(str::to_string);
        let pepper = self.pepper()?;
        let card_hash = card["fingerprint"]
            .as_str()
            .map(|f| rules::ident_hash(pepper.as_bytes(), "card", f));
        // Without an email the tipper is known by card and IP address; the
        // column gets a value that matches nothing else.
        let email_hash = match &email {
            Some(e) => rules::ident_hash(pepper.as_bytes(), "email", e),
            None => format!("none:{}", random_hex(12)?),
        };
        let ip_hash = rules::ident_hash(pepper.as_bytes(), "ip", &ip);

        let now = now();
        let mut ids = vec![email_hash.as_str(), ip_hash.as_str()];
        if let Some(c) = &card_hash {
            ids.push(c);
        }
        let mut global = vec![email_hash.clone()];
        if let Some(c) = &card_hash {
            global.push(c.clone());
        }
        let blocked = self.locally_blocked(&ids)?
            || (!testing && directory_blocked(&self.env, global).await?);
        // Test mode is for the streamer trying things: no attempt limits.
        let recent_attempts = if testing {
            0
        } else {
            self.tip_count(
            "SELECT COUNT(*) AS n FROM tips WHERE livemode = 1 AND created_at > ? AND (ip_hash = ? OR email_hash = ?)",
            vec![((now - 10 * 60_000) as f64).into(), ip_hash.as_str().into(), email_hash.as_str().into()],
        )?
        };
        // Only real declines count, not payments Moomu or Stripe could not start.
        let recent_failures = if testing {
            0
        } else {
            self.tip_count(
                "SELECT COUNT(*) AS n FROM tips WHERE livemode = 1 AND status = 'failed' AND created_at > ?
               AND (note IS NULL OR note NOT LIKE 'Not started:%')
               AND (ip_hash = ? OR email_hash = ? OR (card_hash IS NOT NULL AND card_hash = ?))",
                vec![
                    ((now - 60 * 60_000) as f64).into(),
                    ip_hash.as_str().into(),
                    email_hash.as_str().into(),
                    card_hash.as_deref().unwrap_or("-").into(),
                ],
            )?
        };
        let base = rules::convert(t.amount, cur.code, &s.currency);
        let attempt = rules::Attempt {
            base,
            ip_country: Some(ip_country.clone())
                .filter(|c| !c.is_empty() && c != "XX" && c != "T1"),
            card_country: card_country.clone(),
            card: is_card,
            blocked,
            recent_attempts,
            recent_failures,
        };
        if let Err(m) = rules::precheck(&s, &attempt) {
            return error(&m, if blocked { 403 } else { 400 });
        }
        // Prices on the tip page are rounded up in other currencies: allow
        // a little either way of the streamer's own price.
        let media = if t.media.is_empty() {
            None
        } else {
            let settings = self.media_settings()?;
            match moomu_core::viewer_media::tip_media(&settings, &t.media, base * 1.02) {
                Ok(m) => Some(serde_json::to_string(&m)?),
                Err(m) => return error(&m, 400),
            }
        };

        // Bank debits and vouchers can settle days after checkout. Keep their
        // references so a late signed charge can still be reconciled.
        self.sql.exec(
            "DELETE FROM tips WHERE status IN ('pending', 'failed') AND created_at < ?
             AND (status = 'failed' OR method = 'card' OR created_at < ?)",
            vec![
                ((now - 3 * 86_400_000) as f64).into(),
                ((now - 45 * 86_400_000) as f64).into(),
            ],
        )?;
        // Another request may have completed while we checked Stripe or the blocklist.
        if self.tip(&id)?.is_some() {
            return error("This payment was already submitted. Check its status.", 409);
        }
        if !self.tips_open()? || !self.stripe_account()?.is_some_and(|a| a.id == account.id) {
            return error("This checkout is no longer available.", 409);
        }
        // Freeze the ranking value at checkout. Older tips remain unlisted.
        let leaderboard_usd =
            (t.leaderboard && !testing).then(|| rules::convert(t.amount, cur.code, "USD"));
        self.sql.exec(
            "INSERT INTO tips (id, amount, currency, base, name, message, email_hash, email_hint,
                ip, ip_hash, ip_country, card_country, card_hash, method, status, created_at, agreed_at, livemode, stripe_account, policy, leaderboard_usd)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)",
            vec![
                id.as_str().into(),
                (minor as f64).into(),
                cur.code.into(),
                base.into(),
                name.as_str().into(),
                message.as_str().into(),
                email_hash.as_str().into(),
                email.as_deref().map(rules::email_hint).unwrap_or_default().into(),
                ip.as_str().into(),
                ip_hash.as_str().into(),
                attempt.ip_country.clone().into(),
                card_country.into(),
                card_hash.into(),
                kind.into(),
                (now as f64).into(),
                (now as f64).into(),
                (if testing { 0.0 } else { 1.0 }).into(),
                account.id.as_str().into(),
                TIP_POLICY.into(),
                leaderboard_usd.into(),
            ],
        )?;

        if let Some(m) = &media {
            self.set_tip(&id, "media = ?", vec![m.as_str().into()])?;
        }
        let channel = self.channel_name()?;
        let mut form = Form::new()
            .add("amount", minor)
            .add("currency", cur.code.to_ascii_lowercase())
            .add("confirm", "true")
            .add("confirmation_token", token)
            .add("automatic_payment_methods[enabled]", "true")
            .add("use_stripe_sdk", "true")
            .add("description", format!("Tip to {channel}"))
            .add("metadata[moomu_tip]", &id)
            .add("metadata[moomu_channel]", self.key().unwrap_or_default());
        if is_card {
            form.push(
                "payment_method_options[card][request_three_d_secure]",
                "any",
            );
        }
        // The server controls the destination. Never forward a viewer-supplied URL.
        if let (Some(site), Some(login)) = (crate::site::public(&self.env), self.page_address()?) {
            form.push("return_url", format!("{site}/tip/{login}?tip={id}"));
        } else {
            form.push("automatic_payment_methods[allow_redirects]", "never");
        }
        if email.is_some() {
            form.push("receipt_email", t.email.trim());
        }
        let result = stripe(
            &self.env,
            Method::Post,
            "/payment_intents",
            Some(&account.id),
            Some(&form),
            Some(&id),
        )
        .await;
        // Let the webhook or a subsequent authenticated lookup resolve uncertainty.
        let pending = || Response::from_json(&json!({"id":id,"status":"processing"}));
        let Ok((status, pi)) = result else {
            return pending();
        };
        if status >= 500
            || status == 409
            || (200..300).contains(&status) && pi["id"].as_str().is_none()
        {
            return pending();
        }
        if !(200..300).contains(&status) {
            let card_error = pi["error"]["type"].as_str() == Some("card_error");
            // Only a card decline counts toward the tipper's decline limit.
            let note = if card_error {
                stripe_error(&pi)
            } else {
                format!("Not started: {}", stripe_error(&pi))
            };
            if !self.tip(&id)?.is_some_and(|t| t.status == "pending") {
                return pending();
            }
            self.set_tip(&id, "status = 'failed', note = ?", vec![note.into()])?;
            return if card_error {
                error(&stripe_error(&pi), 402)
            } else {
                console_error!("Creating a tip payment failed: {}", stripe_error(&pi));
                error(
                    "The payment could not be started. Try again in a minute.",
                    502,
                )
            };
        }
        let intent = pi["id"].as_str().unwrap_or_default().to_string();
        let pi_status = pi["status"].as_str().unwrap_or_default().to_string();
        // The webhook may have come first and found nothing: only fill blanks.
        self.set_tip(
            &id,
            "intent = COALESCE(intent, ?)",
            vec![intent.as_str().into()],
        )?;
        if let Some(live) = pi["livemode"].as_bool() {
            self.set_tip(&id, "livemode = ?", vec![(live as i64 as f64).into()])?;
        }
        if pi_status == "requires_payment_method" || pi_status == "canceled" {
            if !self.tip(&id)?.is_some_and(|t| t.status == "pending") {
                return pending();
            }
            self.set_tip(&id, "status = 'failed'", vec![])?;
            return error("The payment was declined. Try another way to pay.", 402);
        }
        let mut out = json!({ "id": id, "status": pi_status });
        if pi_status == "requires_action" {
            out["clientSecret"] = pi["client_secret"].clone();
        }
        Response::from_json(&out)
    }

    /// Webhooks are primary. A missed event must not strand the receipt.
    /// Only read an existing intent on the original connected account. Never
    /// confirm, capture or create another payment while checking a receipt.
    async fn check_pending_tip(&self, t: &TipRow, event: bool) -> Result<()> {
        if t.status != "pending" || t.is_test() != test_mode(&self.env) {
            return Ok(());
        }
        let Some(a) = self.stripe_account()?.filter(|a| {
            a.matches_mode(&self.env)
                && t.stripe_account.as_ref() == Some(&a.id)
                && a.stripe_status != "disconnected"
        }) else {
            return Ok(());
        };
        let now = now();
        let age = now - t.created_at as i64;
        let interval = if age < 120_000 { 15_000 } else { 60_000 };
        if !event
            && (age < 8_000
                || t.stripe_checked_at
                    .is_some_and(|at| now - (at as i64) < interval))
        {
            return Ok(());
        }
        if t.intent.is_none() && age < 60_000 {
            return Ok(());
        }
        // Claim the check before awaiting Stripe, including when multiple tabs poll.
        self.set_tip(&t.id, "stripe_checked_at = ?", vec![(now as f64).into()])?;
        let id = if let Some(id) = &t.intent {
            id.clone()
        } else {
            // A timeout during creation can leave us without an intent ID.
            // Search only for a candidate, then retrieve its current state.
            let q = Form::new()
                .add("query", format!("metadata['moomu_tip']:'{}'", t.id))
                .add("limit", 2);
            let (code, found) = stripe(
                &self.env,
                Method::Get,
                "/payment_intents/search",
                Some(&a.id),
                Some(&q),
                None,
            )
            .await?;
            if code != 200
                || found["has_more"] != false
                || found["data"].as_array().map(Vec::len) != Some(1)
            {
                return Ok(());
            }
            found["data"][0]["id"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        };
        if !id.starts_with("pi_") || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Ok(());
        }
        let expand = Form::new().add("expand[]", "latest_charge");
        let (code, pi) = stripe(
            &self.env,
            Method::Get,
            &format!("/payment_intents/{id}"),
            Some(&a.id),
            Some(&expand),
            None,
        )
        .await?;
        if code != 200 {
            return Err(Error::RustError(format!(
                "Stripe payment lookup returned {code}"
            )));
        }
        // A webhook, refund, or account change may have won the race.
        let Some(mut current) = self.tip(&t.id)? else {
            return Ok(());
        };
        if current.status != "pending"
            || current.stripe_account.as_ref() != Some(&a.id)
            || current.intent.as_ref().is_some_and(|v| v != &id)
            || !self.stripe_account()?.is_some_and(|latest| {
                latest.id == a.id
                    && latest.matches_mode(&self.env)
                    && latest.stripe_status != "disconnected"
            })
        {
            return Ok(());
        }
        if pi["id"] != id
            || pi["object"] != "payment_intent"
            || pi["metadata"]["moomu_tip"] != t.id
            || pi["metadata"]["moomu_channel"].as_str() != self.key().as_deref()
            || pi["livemode"].as_bool() != Some(!current.is_test())
            || !current.matches_amount(&pi)
        {
            console_warn!("Tip lookup did not match the original payment");
            return Ok(());
        }
        let state = pi["status"].as_str().unwrap_or_default();
        self.set_tip(
            &t.id,
            "intent = ?, stripe_state = ?",
            vec![id.as_str().into(), state.into()],
        )?;
        current.intent = Some(id);
        match state {
            "succeeded" => {
                let ch = &pi["latest_charge"];
                let Some(charge) = ch["id"]
                    .as_str()
                    .filter(|v| v.starts_with("ch_") || v.starts_with("py_"))
                else {
                    return Ok(());
                };
                if ch["object"] != "charge"
                    || ch["livemode"] != pi["livemode"]
                    || ch["payment_intent"] != pi["id"]
                    || !current.matches_amount(ch)
                    || pi["amount_received"].as_i64() != Some(current.amount as i64)
                    || current.charge.as_deref().is_some_and(|c| c != charge)
                {
                    return Ok(());
                }
                if ch["disputed"] == true {
                    self.set_tip(
                        &t.id,
                        "status = 'disputed', charge = ?",
                        vec![charge.into()],
                    )?;
                    self.tips_changed()?;
                } else if ch["refunded"] == true
                    || ch["amount_refunded"].as_i64().is_some_and(|v| v > 0)
                {
                    self.reconcile_refunds(&current, &a, charge).await?;
                } else {
                    self.charge_succeeded(&current, ch).await?;
                }
            }
            "canceled" | "requires_payment_method" => {
                self.set_tip(
                    &t.id,
                    "status = 'failed', note = ?",
                    vec!["Payment not completed".into()],
                )?;
                self.tips_changed()?;
            }
            _ => {}
        }
        Ok(())
    }

    /// A tip's state for the viewer who sent it.
    pub(crate) async fn tips_status(&self, id: &str) -> Result<Response> {
        let Some(mut t) = self.tip(id)? else {
            return error("No such tip", 404);
        };
        if t.status == "pending" {
            if let Err(e) = self.check_pending_tip(&t, false).await {
                console_warn!("Could not verify a pending tip: {e}");
            }
            if let Some(latest) = self.tip(id)? {
                t = latest;
            }
        }
        let status = match t.status.as_str() {
            "held" | "shown" | "hidden" => "paid",
            "rejected" => "refunded",
            "failed" | "refunded" | "refund_pending" | "refund_failed" | "partially_refunded"
            | "disputed" => &t.status,
            _ => "pending",
        };
        Response::from_json(&json!({
            "status": status, "currency": t.currency, "amount": t.paid_amount(), "testMode":t.is_test(),
            "submittedAt": t.created_at as i64,
            "policy": t.policy,
            "actionRequired": status == "pending" && t.stripe_state.as_deref() == Some("requires_action"),
            "processing": status == "pending" && t.stripe_state.as_deref() == Some("processing"),
            "delayed": status == "pending" && t.method.as_deref().is_some_and(|m| DELAYED_METHODS.contains(&m))
        }))
    }

    /// Connected-account events. Authenticate at the edge, then check again
    /// against the channel's current account before applying any change.
    pub(crate) async fn stripe_event(&self, ev: Value) -> Result<()> {
        let Some(mut a) = self.stripe_account()? else {
            return Ok(());
        };
        if !a.matches_mode(&self.env) || ev["account"].as_str() != Some(&a.id) {
            return Ok(());
        }
        let obj = &ev["data"]["object"];
        let kind = ev["type"].as_str().unwrap_or_default();
        let (intent, charge) = match kind {
            "account.application.deauthorized" => {
                a.charges_enabled = false;
                a.payouts_enabled = false;
                a.stripe_status = "disconnected".into();
                a.reasons = vec!["Reconnect your Stripe account".into()];
                self.set_config("tip_enabled_account", "")?;
                self.save_account(&a)?;
                return Ok(());
            }
            "account.updated" => {
                if obj["id"].as_str() == Some(a.id.as_str()) {
                    self.refresh_account(&mut a).await?;
                }
                return Ok(());
            }
            "payment_intent.succeeded"
            | "payment_intent.payment_failed"
            | "payment_intent.canceled" => (obj["id"].as_str(), None),
            "charge.succeeded" | "charge.refunded" => {
                (obj["payment_intent"].as_str(), obj["id"].as_str())
            }
            "refund.created"
            | "refund.updated"
            | "refund.failed"
            | "charge.refund.updated"
            | "charge.dispute.created"
            | "charge.dispute.closed"
            | "charge.dispute.updated"
            | "radar.early_fraud_warning.created" => {
                (obj["payment_intent"].as_str(), obj["charge"].as_str())
            }
            _ => return Ok(()),
        };
        let Some(t) = self.find_tip(&a, intent, charge).await? else {
            return Ok(());
        };
        match kind {
            "charge.succeeded" => self.charge_succeeded(&t, obj).await?,
            "payment_intent.succeeded" => self.check_pending_tip(&t, true).await?,
            "payment_intent.payment_failed" | "payment_intent.canceled" => {
                if t.status == "pending" {
                    let why = obj["last_payment_error"]["message"]
                        .as_str()
                        .unwrap_or("Declined");
                    self.set_tip(&t.id, "status = 'failed', note = ?", vec![why.into()])?;
                }
            }
            "charge.refunded"
            | "refund.created"
            | "refund.updated"
            | "refund.failed"
            | "charge.refund.updated" => {
                if let Some(c) = charge.or(t.charge.as_deref()) {
                    self.reconcile_refunds(&t, &a, c).await?;
                }
            }
            "charge.dispute.created" | "charge.dispute.closed" | "charge.dispute.updated" => {
                let (Some(dispute), Some(status)) = (obj["id"].as_str(), obj["status"].as_str())
                else {
                    return Ok(());
                };
                let event_at = ev["created"].as_i64().unwrap_or(0);
                if t.stale_dispute(dispute, status, kind, event_at) {
                    return Ok(());
                }
                self.record_dispute(&t, obj, event_at)?;
                self.tips_changed()?;
                // A warning or an open claim isn't proof of fraud. Never add
                // unverified emails or shared IP addresses to a global block.
                if status == "lost" && obj["reason"] == "fraudulent" && !t.is_test() {
                    if let Some(card) = t.card_hash {
                        directory_block(&self.env, vec![card], "fraudulent dispute lost").await?;
                    }
                }
            }
            "radar.early_fraud_warning.created" => {
                self.flag_warning(&t, charge)?;
            }
            _ => {}
        }
        Ok(())
    }

    /// Store only the case facts needed by the owner. The amount may differ
    /// from the original tip, including when a cardholder contests part of it.
    fn record_dispute(&self, t: &TipRow, obj: &Value, event_at: i64) -> Result<()> {
        let (Some(id), Some(status)) = (obj["id"].as_str(), obj["status"].as_str()) else {
            return Ok(());
        };
        let currency = obj["currency"].as_str().map(str::to_ascii_uppercase);
        let due = obj["evidence_details"]["due_by"]
            .as_i64()
            .filter(|&ts| ts > 0)
            .and_then(|ts| ts.checked_mul(1000));
        self.set_tip(
            &t.id,
            "status = 'disputed', dispute = ?, dispute_status = ?, release_at = NULL,
             charge = COALESCE(charge, ?), dispute_reason = ?, dispute_currency = ?,
             dispute_amount = ?, dispute_due_at = ?, dispute_event_at = ?,
             evidence_at = CASE WHEN dispute = ? THEN evidence_at END",
            vec![
                id.into(),
                status.into(),
                obj["charge"].as_str().into(),
                obj["reason"].as_str().into(),
                currency.into(),
                obj["amount"].as_i64().into(),
                due.into(),
                event_at.into(),
                id.into(),
            ],
        )
    }

    /// Older rows and a missed dispute webhook can leave a case without its
    /// deadline. Recover one on demand from the original account. A webhook
    /// received while Stripe is answering always takes precedence.
    async fn recover_dispute(&self, account: &AccountState) -> Result<()> {
        let cutoff = now() - 120_000;
        let Some(t) = self
            .sql
            .exec(
                "SELECT * FROM tips WHERE stripe_account = ? AND livemode = ?
             AND status = 'disputed' AND dispute_event_at IS NULL AND charge IS NOT NULL
             AND COALESCE(dispute_status,'') NOT IN ('won','lost','warning_closed','prevented')
             AND COALESCE(stripe_checked_at,0) <= ?
             ORDER BY COALESCE(stripe_checked_at,0) LIMIT 1",
                vec![
                    account.id.as_str().into(),
                    i32::from(!test_mode(&self.env)).into(),
                    cutoff.into(),
                ],
            )?
            .to_array::<TipRow>()?
            .into_iter()
            .next()
        else {
            return Ok(());
        };
        let Some(charge) = t.charge.as_deref() else {
            return Ok(());
        };
        self.set_tip(&t.id, "stripe_checked_at = ?", vec![now().into()])?;
        let query = Form::new().add("charge", charge);
        let (code, page) = stripe(
            &self.env,
            Method::Get,
            "/disputes",
            Some(&account.id),
            Some(&query),
            None,
        )
        .await?;
        if code != 200 {
            return Err(Error::RustError(format!("Dispute lookup returned {code}")));
        }
        let Some(obj) = page["data"].as_array().and_then(|rows| {
            rows.iter().find(|v| {
                v["object"] == "dispute"
                    && v["charge"] == charge
                    && v["livemode"].as_bool() == Some(!t.is_test())
                    && t.dispute.as_deref().is_none_or(|id| v["id"] == id)
            })
        }) else {
            return Ok(());
        };
        if self
            .stripe_account()?
            .is_some_and(|a| a.id == account.id && a.matches_mode(&self.env))
            && self
                .tip(&t.id)?
                .is_some_and(|row| row.status == "disputed" && row.dispute_event_at.is_none())
        {
            self.record_dispute(&t, obj, 0)?;
        }
        Ok(())
    }

    /// A warning only pauses unreleased alerts for review. The payment stays
    /// intact, and retries must not undo a moderator's or owner's decision.
    fn flag_warning(&self, t: &TipRow, charge: Option<&str>) -> Result<()> {
        if t.risk.as_deref() == Some("warning")
            || !matches!(
                t.status.as_str(),
                "held" | "pending" | "failed" | "shown" | "hidden"
            )
        {
            return Ok(());
        }
        // release() claims an item before awaiting synthesis. If a warning
        // arrives in that window, return it to the held queue. Never requeue
        // an event already sent to the channel.
        let preparing = t.status == "shown" && t.event_seq.is_none() && t.released_at.is_some()
            && self.tip_count(
                "SELECT COUNT(*) AS n FROM events WHERE event_id IN ('stripe:' || ?1, 'moomu:test:stripe:' || ?1)",
                vec![t.id.as_str().into()],
            )? == 0;
        let status = if preparing { "held" } else { &t.status };
        self.set_tip(
            &t.id,
            "risk = 'warning', warning_received_at = ?, charge = COALESCE(charge, ?),
             release_at = NULL, needs_ok = 1, status = ?,
             hold_reason = CASE WHEN ? = 'held' THEN 'Bank fraud warning' ELSE hold_reason END",
            vec![now().into(), charge.into(), status.into(), status.into()],
        )?;
        self.tips_changed()
    }

    /// A webhook can arrive before the payment creation response. Recover
    /// the intent via Stripe only if its identity, channel and amount match.
    async fn find_tip(
        &self,
        a: &AccountState,
        intent: Option<&str>,
        charge: Option<&str>,
    ) -> Result<Option<TipRow>> {
        let mut tip = match intent {
            Some(i) => self.tip_by("intent", i)?,
            None => None,
        };
        if let (None, Some(c)) = (&tip, charge) {
            tip = self.tip_by("charge", c)?;
        }
        if let (None, Some(i)) = (&tip, intent) {
            let (status, pi) = stripe(
                &self.env,
                Method::Get,
                &format!("/payment_intents/{i}"),
                Some(&a.id),
                None,
                None,
            )
            .await?;
            if status == 404 {
                return Ok(None);
            }
            if status != 200 || pi.is_null() {
                return Err(Error::RustError("Could not verify Stripe payment".into()));
            }
            let Some(id) = pi["metadata"]["moomu_tip"].as_str() else {
                return Ok(None);
            };
            let Some(t) = self.tip(id)? else {
                return Ok(None);
            };
            if pi["id"] != i
                || pi["metadata"]["moomu_channel"].as_str() != self.key().as_deref()
                || pi["livemode"].as_bool() != Some(!t.is_test())
                || !t.matches_amount(&pi)
                || self.stripe_account()?.as_ref().map(|v| &v.id) != Some(&a.id)
            {
                return Ok(None);
            }
            tip = Some(t);
        }
        let Some(mut t) = tip else { return Ok(None) };
        if t.is_test() != test_mode(&self.env)
            || t.stripe_account.as_ref().is_some_and(|id| id != &a.id)
            || intent.zip(t.intent.as_deref()).is_some_and(|(x, y)| x != y)
            || charge.zip(t.charge.as_deref()).is_some_and(|(x, y)| x != y)
        {
            return Ok(None);
        }
        if let (None, Some(i)) = (&t.intent, intent) {
            self.set_tip(&t.id, "intent = ?", vec![i.into()])?;
            t.intent = Some(i.to_owned());
        }
        Ok(Some(t))
    }

    async fn charge_succeeded(&self, t: &TipRow, ch: &Value) -> Result<()> {
        if !matches!(t.status.as_str(), "pending" | "failed")
            || !t.matches_amount(ch)
            || ch["id"].as_str().is_none_or(str::is_empty)
            || ch["payment_intent"].as_str() != t.intent.as_deref()
            || ch["status"] != "succeeded"
            || ch["paid"] != true
            || ch["captured"] != true
            || ch["amount_captured"].as_i64() != Some(t.amount as i64)
        {
            return Ok(());
        }
        let details = &ch["payment_method_details"];
        let kind = details["type"].as_str().unwrap_or("").to_string();
        let card = &details["card"];
        let wallet = card["wallet"]["type"].as_str().map(str::to_string);
        let three_d = card["three_d_secure"]["result"].as_str().unwrap_or("");
        let is_card = kind == "card";
        let verified = three_d == "authenticated"
            || matches!(wallet.as_deref(), Some("apple_pay" | "google_pay"));
        let risk = if t.risk.as_deref() == Some("warning") {
            "warning"
        } else {
            ch["outcome"]["risk_level"].as_str().unwrap_or("normal")
        }
        .to_string();
        let method = wallet.clone().unwrap_or(kind.clone());
        let card_country = card["country"]
            .as_str()
            .map(str::to_string)
            .or(t.card_country.clone());
        let pepper = self.pepper()?;
        let card_hash = card["fingerprint"]
            .as_str()
            .map(|f| rules::ident_hash(pepper.as_bytes(), "card", f))
            .or(t.card_hash.clone());
        let live = self.uptime_ms()?.is_some();
        let now = now();
        let s = self.tip_settings()?;
        let known = self.known_tipper(card_hash.as_deref())?;
        let paid = rules::Paid {
            base: t.base,
            card: is_card,
            verified,
            risk: risk.clone(),
            known,
            ip_country: t.ip_country.clone(),
            card_country: card_country.clone(),
        };
        self.set_tip(
            &t.id,
            "charge = ?, method = ?, card_country = ?, card_hash = ?, verified = ?, risk = ?, paid_at = ?, live = ?,
             livemode = COALESCE(?, livemode)",
            vec![
                ch["id"].as_str().unwrap_or_default().into(),
                method.as_str().into(),
                card_country.into(),
                card_hash.into(),
                (verified as i64 as f64).into(),
                risk.as_str().into(),
                (now as f64).into(),
                (live as i64 as f64).into(),
                // Stripe's word on real money or a test, on the charge itself.
                ch["livemode"].as_bool().map(|l| l as i64 as f64).into(),
            ],
        )?;
        let hold = if risk == "warning" {
            Some(("Bank fraud warning", true))
        } else {
            rules::hold_reason(&s, &paid)
        };
        match hold {
            Some((reason, must_approve)) => {
                let needs_ok = must_approve || s.hold == HoldMode::Approve;
                let release_at = if needs_ok {
                    None
                } else {
                    Some((now + s.delay_seconds as i64 * 1000) as f64)
                };
                self.set_tip(
                    &t.id,
                    "status = 'held', hold_reason = ?, needs_ok = ?, release_at = ?",
                    vec![
                        reason.into(),
                        (needs_ok as i64 as f64).into(),
                        release_at.into(),
                    ],
                )?;
                self.tips_changed()?;
                if release_at.is_some() {
                    self.schedule().await?;
                }
            }
            None => {
                if let Some(t) = self.tip(&t.id)? {
                    self.release(&t).await?;
                }
            }
        }
        Ok(())
    }

    /// Put a paid tip in the alert queue, with its spoken message.
    async fn release(&self, t: &TipRow) -> Result<()> {
        let s = self.tip_settings()?;
        let now = now();
        // Claim it first, so a second release (approve twice, alarm and
        // approve at once) cannot alert twice.
        self.set_tip(
            &t.id,
            "status = 'shown', released_at = ?, release_at = NULL",
            vec![(now as f64).into()],
        )?;
        // Only send a message to a speech provider once approved.
        if let Some(text) = self.spoken(&s, t) {
            if self.speech_duration(&t.id).is_none() {
                self.make_speech(t, &text).await;
            }
        }
        if !self.tip(&t.id)?.is_some_and(|row| row.status == "shown") {
            return Ok(());
        }
        let s = self.tip_settings()?;
        // Keep the private payment row intact. Sanitize the copy that feeds
        // overlays, activity replays and downstream widgets.
        let display = if s.unsafe_tip_text(&t.name) {
            moomu_core::blocklist::SOMEONE
        } else {
            t.name.as_str()
        };
        let login: String = display
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_')
            .collect::<String>()
            .to_lowercase();
        let event = Event {
            // Test tips use the test event id, so they stay out of stats.
            id: if t.is_test() {
                format!("moomu:test:stripe:{}", t.id)
            } else {
                format!("stripe:{}", t.id)
            },
            channel: self.key().unwrap_or_default(),
            platform: Platform::Stripe,
            kind: EventKind::Tip,
            raw_type: "moomu.tip".into(),
            created_at: js_sys::Date::new(&(t.paid_at.unwrap_or(now as f64)).into())
                .to_iso_string()
                .into(),
            actor: Some(Actor {
                id: {
                    let who = if t.email_hash.starts_with("none:") {
                        t.card_hash.as_deref().unwrap_or(&t.email_hash)
                    } else {
                        &t.email_hash
                    };
                    format!("tip:{}", &who[..12.min(who.len())])
                },
                login,
                display_name: display.into(),
            }),
            amount: Some(t.paid_amount()),
            currency: Some(t.currency.clone()),
            message: Some(t.message.clone()).filter(|m| !m.is_empty() && !s.unsafe_tip_text(m)),
            tier: None,
            gifted: false,
            sender: None,
            redemption: None,
            chat: None,
            raw: json!({
                "tip": t.id,
                "baseAmount": t.base,
                "baseCurrency": s.currency,
                "method": t.method,
            }),
        };
        let result = self.ingest(event).await?;
        self.set_tip(&t.id, "event_seq = ?", vec![(result.seq as f64).into()])?;
        if let Some(m) = t.media.as_deref() {
            if self
                .tip(&t.id)?
                .is_some_and(|r| r.status == "shown" && r.blocked == 0.0)
            {
                let amount = format!("{} {}", t.paid_amount(), t.currency);
                if let Err(e) = self.media_from_tip(m, &t.name, &amount).await {
                    console_error!("A tip's video or clip could not be queued: {e}");
                }
            }
        }
        if t.status == "held" {
            self.tips_changed()?;
        }
        Ok(())
    }

    async fn make_speech(&self, t: &TipRow, text: &str) {
        match crate::polly::render(&self.env, text).await {
            Ok(audio) => {
                if let Err(e) = self.keep_speech(&t.id, text, &audio) {
                    console_error!("Could not store tip speech: {e}");
                }
            }
            Err(e) => console_error!("Could not generate tip speech: {e}"),
        }
    }

    /// What is read aloud for a tip, when it is read at all.
    fn spoken(&self, s: &TipSettings, t: &TipRow) -> Option<String> {
        if !s.tts || t.base + 0.005 < s.tts_min {
            return None;
        }
        s.speech(
            &t.name,
            &rules::spoken_amount(t.paid_amount(), &t.currency),
            &t.message,
        )
    }

    /// Level 1 passed explicit checks. Level 2 also passed disguised-spelling
    /// checks. Record the result without keeping a copy of the tip script.
    pub(crate) fn required_speech_safety(&self) -> Result<i32> {
        Ok(if self.speech_guard()? { 2 } else { 1 })
    }

    pub(crate) fn keep_speech(&self, id: &str, text: &str, audio: &[u8]) -> Result<()> {
        let safety = if !moomu_core::blocklist::speech_blocked(text, true) {
            2
        } else if !moomu_core::blocklist::speech_blocked(text, false) {
            1
        } else {
            0
        };
        if safety < self.required_speech_safety()? {
            return Err(Error::RustError("TTS blocked by current filters".into()));
        }
        let ms = moomu_core::speech::mp3_ms(audio)
            .unwrap_or(text.chars().count() as u32 * 65 + 800)
            .min(60_000) as i64;
        let audio = moomu_core::media::b64_encode(audio);
        let now = now();
        self.sql.exec(
            "DELETE FROM tts WHERE created_at < ?",
            vec![((now - 2 * 86_400_000) as f64).into()],
        )?;
        self.sql.exec(
            "INSERT OR REPLACE INTO tts (id, audio, ms, created_at, safety) VALUES (?, ?, ?, ?, ?)",
            vec![
                id.into(),
                audio.into(),
                (ms as f64).into(),
                (now as f64).into(),
                safety.into(),
            ],
        )?;
        Ok(())
    }

    /// The spoken message for a tip alert, and how long it takes.
    pub(crate) fn tip_speech(&self, event: &Event) -> Option<(String, u32)> {
        if event.platform != Platform::Stripe || event.kind != EventKind::Tip {
            return None;
        }
        let id = event
            .id
            .strip_prefix("moomu:test:stripe:")
            .or_else(|| event.id.strip_prefix("stripe:"))?;
        Some((id.to_string(), self.speech_duration(id)?))
    }

    fn speech_duration(&self, id: &str) -> Option<u32> {
        self.sql
            .exec(
                "SELECT ms AS value FROM tts WHERE id = ? AND safety >= ? AND created_at >= ?",
                vec![
                    id.into(),
                    self.required_speech_safety().ok()?.into(),
                    ((now() - 2 * 86_400_000) as f64).into(),
                ],
            )
            .ok()?
            .to_array::<NumRow>()
            .ok()?
            .first()?
            .value
            .map(|ms| ms as u32)
    }

    pub(crate) fn tts_file(&self, id: &str) -> Result<Response> {
        if !(id.starts_with("tip_") || id.starts_with("rdm_")) || id.len() > 40 {
            return error("Not found", 404);
        }
        let rows = self
            .sql
            .exec(
                "SELECT audio FROM tts WHERE id = ? AND safety >= ? AND created_at >= ?",
                vec![
                    id.into(),
                    self.required_speech_safety()?.into(),
                    ((now() - 2 * 86_400_000) as f64).into(),
                ],
            )?
            .to_array::<TtsRow>()?;
        let Some(row) = rows.first() else {
            return error("Not found", 404);
        };
        let bytes = moomu_core::media::b64_decode(&row.audio).unwrap_or_default();
        let mut res = Response::from_bytes(bytes)?;
        let h = res.headers_mut();
        h.set("Content-Type", "audio/mpeg")?;
        h.set("Cache-Control", "private, no-store")?;
        h.set("X-Content-Type-Options", "nosniff")?;
        h.set("Access-Control-Allow-Origin", "*")?;
        Ok(res)
    }

    /// When an alert finishes on screen, note when a tip was shown.
    pub(crate) fn tip_alert_done(&self, alert_id: u64) -> Result<()> {
        self.sql.exec(
            "UPDATE tips SET shown_at = ? WHERE shown_at IS NULL
               AND event_seq = (SELECT event_seq FROM alerts WHERE id = ?)",
            vec![(now() as f64).into(), (alert_id as f64).into()],
        )?;
        Ok(())
    }

    /// The earliest delayed tip still to release.
    pub(crate) fn next_tip_at(&self) -> Result<Option<i64>> {
        Ok(self
            .sql
            .exec(
                &format!("SELECT MIN(release_at) AS value FROM tips WHERE status = 'held' AND release_at IS NOT NULL AND {}", self.tip_mode_filter()),
                None,
            )?
            .to_array::<NumRow>()?
            .first()
            .and_then(|r| r.value)
            .map(|v| v as i64))
    }

    pub(crate) async fn run_tip_releases(&self, now: i64) -> Result<()> {
        let due = self
            .sql
            .exec(
                &format!("SELECT * FROM tips WHERE status = 'held' AND release_at IS NOT NULL AND release_at <= ? AND {}", self.tip_mode_filter()),
                vec![(now as f64).into()],
            )?
            .to_array::<TipRow>()?;
        for t in due {
            // A previous release can yield to a refund, hide, or manual approval.
            if let Some(current) = self.tip(&t.id)? {
                if current.status == "held" && current.release_at.is_some_and(|ts| ts <= now as f64)
                {
                    self.release(&current).await?;
                }
            }
        }
        Ok(())
    }

    /// Refresh the creator's ability to accept payments and receive payouts.
    async fn refresh_account(&self, a: &mut AccountState) -> Result<()> {
        // Stripe supports retrieving v2 accounts through v1. This response
        // includes both payout readiness and card processing capability.
        let (status, v) = stripe(
            &self.env,
            Method::Get,
            &format!("/accounts/{}", a.id),
            None,
            None,
            None,
        )
        .await?;
        if !self
            .stripe_account()?
            .is_some_and(|latest| latest.id == a.id)
        {
            return Ok(());
        }
        if status != 200 || v["id"] != a.id {
            if matches!(status, 403 | 404) {
                a.charges_enabled = false;
                a.payouts_enabled = false;
                a.stripe_status = "restricted".into();
                a.reasons = vec!["account_unavailable".into()];
                self.save_account(a)?;
            } else {
                return Err(Error::RustError(
                    "Stripe could not verify this account. Try again.".into(),
                ));
            }
            return Ok(());
        }
        let capability = v["capabilities"]["card_payments"].as_str();
        a.charges_enabled =
            v["charges_enabled"] == true && capability.is_none_or(|c| c == "active");
        a.payouts_enabled = v["payouts_enabled"] == true;
        a.details_submitted = v["details_submitted"] == true;
        a.test_mode = Some(test_mode(&self.env));
        a.verified_at = now();
        a.stripe_status = capability.unwrap_or_default().into();
        let req = &v["requirements"];
        a.needs = ["past_due", "currently_due"]
            .iter()
            .flat_map(|k| req[*k].as_array().into_iter().flatten())
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
        a.needs.sort();
        a.needs.dedup();
        a.due = a.needs.len() as u32;
        a.reasons = req["disabled_reason"]
            .as_str()
            .map(|r| vec![r.to_string()])
            .unwrap_or_default();
        if let Some(c) = v["country"].as_str() {
            a.country = c.to_ascii_uppercase();
        }
        self.save_account(a)
    }

    /// Apple Pay and Google Pay show only on domains registered on the account.
    async fn register_domain(&self, a: &mut AccountState, host: &str) -> Result<()> {
        if !a.charges_enabled
            || a.domain == host
            || host.is_empty()
            || host.starts_with("localhost")
        {
            return Ok(());
        }
        let form = Form::new().add("domain_name", host).add("enabled", "true");
        let (status, v) = stripe(
            &self.env,
            Method::Post,
            "/payment_method_domains",
            Some(&a.id),
            Some(&form),
            None,
        )
        .await?;
        if (200..300).contains(&status)
            || v["error"]["code"].as_str() == Some("resource_already_exists")
        {
            // Account state may have changed during the wallet registration request.
            if let Some(mut latest) = self.stripe_account()?.filter(|latest| latest.id == a.id) {
                latest.domain = host.into();
                self.save_account(&latest)?;
                *a = latest;
            }
        } else {
            console_warn!(
                "Registering {host} for wallets failed: {}",
                stripe_error(&v)
            );
        }
        Ok(())
    }

    /// The dashboard and moderation queue only show the active Stripe environment.
    pub(crate) async fn tips_view(&self, origin: &str, host: &str) -> Result<Value> {
        let ready = platform_ready(&self.env);
        let tts_ready = crate::polly::ready(&self.env).await;
        let mut account = self.stripe_account()?;
        if let (true, Some(a)) = (ready, account.as_mut()) {
            if a.test_mode.is_none() || a.matches_mode(&self.env) {
                // The dashboard polls payments frequently. Reuse healthy accounts
                // between account.updated webhooks, but recheck incomplete setup.
                if !a.ready(&self.env) || a.due > 0 || now() - a.verified_at >= 120_000 {
                    self.refresh_account(a).await?;
                }
                if a.ready(&self.env) {
                    self.register_domain(a, host).await?;
                }
            }
        }
        self.check_tip_modes().await;
        let mode = self.tip_mode_filter();
        let day_ago = (now() - 86_400_000) as f64;
        let eligible = account
            .as_ref()
            .filter(|a| ready && a.matches_mode(&self.env));
        // The viewer may have closed checkout. Check at most one stale payment
        // per dashboard refresh, sharing the receipt's lookup throttle.
        if let Some(a) = eligible {
            let cutoff = (now() - 60_000) as f64;
            let candidate = self
                .sql
                .exec(
                    &format!(
                        "SELECT * FROM tips WHERE status = 'pending' AND {mode}
                    AND stripe_account = ? AND created_at BETWEEN ? AND ?
                    AND COALESCE(stripe_checked_at,0) <= ?
                    ORDER BY COALESCE(stripe_checked_at,0), created_at DESC LIMIT 1"
                    ),
                    vec![
                        a.id.as_str().into(),
                        day_ago.into(),
                        cutoff.into(),
                        cutoff.into(),
                    ],
                )?
                .to_array::<TipRow>()?
                .into_iter()
                .next();
            if let Some(t) = candidate {
                if let Err(e) = self.check_pending_tip(&t, false).await {
                    console_warn!("Could not check a pending payment: {e}");
                }
            }
            if a.stripe_status != "disconnected" {
                if let Err(e) = self.recover_dispute(a).await {
                    console_warn!("Could not refresh an older dispute: {e}");
                }
            }
        }
        // Keep every open case available even if 200 newer tips have arrived.
        // Select IDs first so SQLite does not sort or deduplicate full records.
        let ranked = leaderboard::RANKED;
        let ranking_account = eligible
            .filter(|_| !test_mode(&self.env))
            .map(|a| a.id.as_str());
        let tips: Vec<TipView> = self
            .sql
            .exec(
                &format!(
                    "WITH recent AS (
                         SELECT id FROM tips WHERE {mode}
                           AND (status NOT IN ('pending','failed') OR created_at >= ?
                                OR (status='pending' AND stripe_state='processing'))
                         ORDER BY created_at DESC LIMIT 200
                     ), leaders AS (SELECT id {ranked}), monthly AS (SELECT id {ranked})
                     SELECT * FROM tips WHERE id IN (
                         SELECT id FROM recent
                         UNION ALL SELECT id FROM leaders
                         UNION ALL SELECT id FROM monthly
                         UNION ALL
                         SELECT id FROM tips WHERE {mode} AND (
                             status = 'held'
                             OR (status = 'disputed' AND COALESCE(dispute_status, '') NOT IN
                                 ('won','lost','warning_closed','prevented'))
                             OR (status IN ('pending','shown','hidden') AND risk = 'warning'
                                 AND warning_reviewed_at IS NULL)
                         )
                     ) ORDER BY (status = 'held') DESC, created_at DESC"
                ),
                vec![
                    day_ago.into(),
                    ranking_account.into(),
                    0.into(),
                    ranking_account.into(),
                    (now() - 30 * 86_400_000).into(),
                ],
            )?
            .to_array::<TipRow>()?
            .iter()
            .map(|t| t.view(true, eligible))
            .collect();
        let login = self.page_address()?.unwrap_or_default();
        Ok(json!({
            "platformReady": ready,
            "testMode": test_mode(&self.env),
            "account": account,
            "settings": self.tip_settings()?,
            "tips": tips,
            "pageUrl": if login.is_empty() { Value::Null } else { json!(format!("{origin}/tip/{login}")) },
            "currencies": rules::CURRENCIES.iter().map(|c| c.code).collect::<Vec<_>>(),
            "currencyRules": rules::CURRENCIES.iter().map(|c| (c.code, json!({
                "min":rules::nice(1.0 / c.usd,c,true),
                "perUsd":1.0 / c.usd,
                "max":(10_000.0 / c.usd).floor().min(rules::stripe_max(c)),
                "decimals":c.decimals,
            }))).collect::<std::collections::BTreeMap<_,_>>(),
            "countries": rules::STRIPE_COUNTRIES,
            "ttsReady": tts_ready,
        }))
    }

    /// Asks Stripe whether each tip saved before Moomu kept `livemode` was
    /// real money or a test. Stripe answers with the payment itself, or, when
    /// the platform's key is for the other mode, with an error that names the
    /// mode the payment lives in. With no answer, the tip goes by the keys
    /// Moomu runs on now. A test tip's event takes the test id, so stats and
    /// stream summaries stop counting it. Runs a few at a time and only while
    /// such tips are left; a failed call is tried again next time.
    pub(crate) async fn check_tip_modes(&self) {
        #[derive(Deserialize)]
        struct Unknown {
            id: String,
            intent: Option<String>,
        }
        let Ok(rows) = self
            .sql
            .exec(
                "SELECT id, intent FROM tips WHERE livemode IS NULL LIMIT 25",
                None,
            )
            .and_then(|c| c.to_array::<Unknown>())
        else {
            return;
        };
        if rows.is_empty() {
            return;
        }
        let account = self.stripe_account().ok().flatten();
        let keys_live = !test_mode(&self.env);
        let mut retagged = false;
        for r in rows {
            let from_stripe = match (&r.intent, &account) {
                (Some(i), Some(a)) => {
                    let path = format!("/payment_intents/{i}");
                    match stripe(&self.env, Method::Get, &path, Some(&a.id), None, None).await {
                        Ok((200, pi)) => pi["livemode"].as_bool(),
                        // Busy or down: try again later.
                        Ok((429, _)) => continue,
                        Ok((s, _)) if s >= 500 => continue,
                        Ok((_, e)) => {
                            let m = stripe_error(&e);
                            if m.contains("exists in live mode") {
                                Some(true)
                            } else if m.contains("exists in test mode") {
                                Some(false)
                            } else {
                                None
                            }
                        }
                        // Stripe could not be reached: try again later.
                        Err(_) => continue,
                    }
                }
                _ => None,
            };
            let live = from_stripe.unwrap_or(keys_live);
            if self
                .set_tip(&r.id, "livemode = ?", vec![(live as i64 as f64).into()])
                .is_err()
            {
                continue;
            }
            if !live {
                match self.retag_test_tip(&r.id) {
                    Ok(true) => retagged = true,
                    Ok(false) => {}
                    Err(e) => console_error!("Could not mark the event of {} as a test: {e}", r.id),
                }
            }
        }
        if retagged {
            if let Err(e) = self.redo_recaps() {
                console_error!("Stream summaries could not be redone without test tips: {e}");
            }
        }
    }

    /// Give a test tip's event the test id it should have had. Returns
    /// whether an event changed.
    fn retag_test_tip(&self, id: &str) -> Result<bool> {
        let Some(seq) = self.tip(id)?.and_then(|t| t.event_seq) else {
            return Ok(false);
        };
        let real = format!("stripe:{id}");
        let test = format!("moomu:test:stripe:{id}");
        let n = self.tip_count(
            "SELECT COUNT(*) AS n FROM events WHERE seq = ? AND event_id = ?",
            vec![seq.into(), real.as_str().into()],
        )?;
        if n == 0 {
            return Ok(false);
        }
        self.sql.exec(
            "UPDATE events SET event_id = ?, body = json_set(body, '$.id', ?) WHERE seq = ? AND event_id = ?",
            vec![
                test.as_str().into(),
                test.as_str().into(),
                seq.into(),
                real.as_str().into(),
            ],
        )?;
        Ok(true)
    }

    pub(crate) fn tips_held(&self) -> Result<Vec<TipView>> {
        Ok(self
            .sql
            .exec(
                &format!(
                    "SELECT * FROM tips WHERE status = 'held' AND {} ORDER BY paid_at",
                    self.tip_mode_filter()
                ),
                None,
            )?
            .to_array::<TipRow>()?
            .iter()
            .map(|t| t.view(false, None))
            .collect())
    }

    pub(crate) fn tips_save_settings(
        &self,
        changes: TipChanges,
    ) -> std::result::Result<TipSettings, String> {
        let mut s = changes.settings.validate().map_err(|e| e.0)?;
        s.tts_guard = self.speech_guard().map_err(|e| e.to_string())?;
        for id in s.images() {
            if !self.media_exists(id).map_err(|e| e.to_string())? {
                return Err("That image is no longer in your files. Pick another one.".into());
            }
        }
        let account = self
            .stripe_account()
            .map_err(|e| e.to_string())?
            .filter(|a| a.matches_mode(&self.env));
        if s.enabled
            && (account.is_none()
                || account.as_ref().map(|a| &a.id) != changes.reviewed_account.as_ref())
        {
            return Err(
                "Your Stripe account changed. Refresh the page and review your settings.".into(),
            );
        }
        let enabled_for = if s.enabled {
            account
                .as_ref()
                .filter(|a| platform_ready(&self.env) && a.ready(&self.env))
                .ok_or("Finish Stripe setup for payments and payouts before enabling tips.")?
                .id
                .as_str()
        } else {
            ""
        };
        self.set_config("tip_enabled_account", enabled_for)
            .map_err(|e| e.to_string())?;
        self.set_config(
            "tip_settings",
            &serde_json::to_string(&s).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        Ok(s)
    }

    /// `POST tips/connect`: make the streamer's Stripe account if needed,
    /// and give the link to Stripe's own setup pages.
    pub(crate) async fn tips_connect(&self, mut req: Request, origin: &str) -> Result<Response> {
        if !platform_ready(&self.env) {
            return error("Moomu's Stripe setup is not finished yet.", 503);
        }
        let body: ConnectBody = req.json().await.unwrap_or_default();
        let current = self.stripe_account()?;
        if current.as_ref().is_some_and(|a| a.test_mode.is_none()) {
            return error(
                "Verify this account in Stripe before connecting again.",
                409,
            );
        }
        let testing = test_mode(&self.env);
        let key = self.key().unwrap_or_default();
        let account = match current.as_ref().filter(|a| a.matches_mode(&self.env)) {
            Some(a) => a.clone(),
            None => {
                let country = body.country.to_ascii_uppercase();
                if !rules::STRIPE_COUNTRIES.contains(&country.as_str()) {
                    return error("Pick the country you live in.", 400);
                }
                if testing && current.is_some() {
                    return error(
                        "Restore live mode before managing a live Stripe connection.",
                        409,
                    );
                }
                let name = self.channel_name()?;
                let body = json!({
                    "display_name": name,
                    "dashboard": "full",
                    "identity": { "country": country.to_ascii_lowercase() },
                    "configuration": {
                        "merchant": { "capabilities": { "card_payments": { "requested": true } } }
                    },
                    "defaults": {
                        "responsibilities": { "fees_collector": "stripe", "losses_collector": "stripe" }
                    },
                    "metadata": { "moomu_channel": self.key().unwrap_or_default() },
                    "include": ["configuration.merchant", "identity"],
                });
                let attempt = match self.config("tip_connect_attempt")? {
                    Some(s) if !s.is_empty() => s,
                    _ => {
                        let id = random_hex(16)?;
                        self.set_config("tip_connect_attempt", &id)?;
                        id
                    }
                };
                let (status, v) = stripe_v2(
                    &self.env,
                    "/core/accounts",
                    &body,
                    Some(&format!("connect-{attempt}-{country}")),
                )
                .await?;
                if !(200..300).contains(&status) {
                    console_error!("Making a Stripe account failed: {}", stripe_error(&v));
                    return error(&format!("Stripe said: {}", stripe_error(&v)), 502);
                }
                if !v["id"].as_str().is_some_and(|id| id.starts_with("acct_"))
                    || v["livemode"].as_bool().is_some_and(|live| live == testing)
                {
                    return error("Stripe could not confirm this account.", 502);
                }
                if self.stripe_account()?.as_ref().map(|a| &a.id) != current.as_ref().map(|a| &a.id)
                    || self.config("tip_connect_attempt")?.as_ref() != Some(&attempt)
                {
                    return error("Your Stripe connection changed. Refresh this page.", 409);
                }
                let a = AccountState {
                    id: v["id"].as_str().unwrap_or_default().into(),
                    test_mode: Some(testing),
                    country,
                    ..AccountState::default()
                };
                self.set_config("tip_enabled_account", "")?;
                self.save_account(&a)?;
                self.set_config("tip_connect_attempt", "")?;
                a
            }
        };
        // Repeating the link on retry repairs a failed directory write.
        let dir = self
            .env
            .durable_object("DIRECTORY")?
            .get_by_name("directory")?;
        let link = crate::auth::post(
            &dir,
            "/stripe/link",
            &crate::account::StripeLink {
                account: account.id.clone(),
                channel: key.clone(),
            },
        )
        .await?;
        if link.status_code() != 200 {
            return error("Could not link the Stripe account. Retry setup.", 503);
        }
        let channel = moomu_core::auth::encode(&key);
        let body = json!({
            "account": account.id,
            "use_case": {
                "type": "account_onboarding",
                "account_onboarding": {
                    "refresh_url": format!("{origin}/app/tips?tab=payouts&stripe=again&channel={channel}"),
                    "return_url": format!("{origin}/app/tips?tab=payouts&stripe=back&channel={channel}"),
                    // Collect everything Stripe will ever ask for in one pass.
                    "collection_options": { "fields": "eventually_due", "future_requirements": "include" },
                }
            }
        });
        let (status, v) = stripe_v2(&self.env, "/core/account_links", &body, None).await?;
        if !(200..300).contains(&status) {
            return error(&format!("Stripe said: {}", stripe_error(&v)), 502);
        }
        Response::from_json(&json!({ "url": v["url"] }))
    }

    /// `POST tips/disconnect`: stop using the Stripe account. The account
    /// itself, its money and its history stay with the streamer on Stripe.
    pub(crate) async fn tips_disconnect(&self) -> Result<Response> {
        if let Some(a) = self.stripe_account()? {
            let dir = self
                .env
                .durable_object("DIRECTORY")?
                .get_by_name("directory")?;
            crate::auth::post(
                &dir,
                "/stripe/unlink",
                &crate::account::StripeLink {
                    account: a.id,
                    channel: self.key().unwrap_or_default(),
                },
            )
            .await?;
        }
        self.sql.exec("DELETE FROM config WHERE key IN ('stripe_account','tip_enabled_account','tip_connect_attempt')", None)?;
        Response::ok("ok")
    }

    /// Moderate a paid alert, acknowledge a warning or block future payments.
    pub(crate) async fn tips_action(&self, id: &str, action: &str) -> Result<Response> {
        let Some(t) = self
            .tip(id)?
            .filter(|t| t.is_test() == test_mode(&self.env))
        else {
            return error("No such tip", 404);
        };
        match action {
            "approve" => {
                if t.status != "held" {
                    return error("This tip is not waiting any more.", 409);
                }
                self.release(&t).await?;
            }
            "hide" => {
                if t.status != "held" {
                    return error("This tip is no longer waiting for review.", 409);
                }
                self.set_tip(&t.id, "status = 'hidden', release_at = NULL", vec![])?;
                self.tips_changed()?;
            }
            "remove-ranking" => {
                self.set_tip(&t.id, "leaderboard_usd = NULL", vec![])?;
                self.tips_changed()?;
            }
            "review-warning" => {
                if t.risk.as_deref() != Some("warning")
                    || !matches!(t.status.as_str(), "pending" | "held" | "shown" | "hidden")
                {
                    return error("This warning is no longer awaiting review.", 409);
                }
                // Local acknowledgement only. Neither the payment nor the
                // alert state changes when the owner reviews a warning.
                self.set_tip(
                    &t.id,
                    "warning_reviewed_at = COALESCE(warning_reviewed_at, ?)",
                    vec![now().into()],
                )?;
                self.tips_changed()?;
            }
            "reject" | "refund" => return refunds_closed(),
            "block" => self.set_tip(&t.id, "blocked = 1", vec![])?,
            "unblock" => self.set_tip(&t.id, "blocked = 0", vec![])?,
            _ => return error("Not found", 404),
        }
        let private = matches!(action, "remove-ranking" | "review-warning");
        let account = self
            .stripe_account()?
            .filter(|a| private && platform_ready(&self.env) && a.matches_mode(&self.env));
        Response::from_json(&self.tip(id)?.map(|t| t.view(private, account.as_ref())))
    }
}
