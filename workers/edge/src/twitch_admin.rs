//! Setup routes for the app's Twitch connection. All need the admin token.
//!
//! * `POST /admin/twitch/conduit` gets an app access token, creates the
//!   app's conduit if it has none (or reuses the first one), and points shard 0
//!   at this Worker's `/twitch/eventsub` as a webhook. Twitch then sends a
//!   verification challenge, which the webhook route answers.
//! * `POST /admin/twitch/subscribe` with `{"login": "somechannel"}` subscribes
//!   that channel to the events that need no permission from the broadcaster
//!   (raids, stream online and offline, channel updates). Follows, subs,
//!   cheers and chat are subscribed when the broadcaster signs in to Moomu.
//! * `GET /admin/twitch/status` lists the conduit, its shards and subscriptions.
//!
//! The client secret is read from the `TWITCH_CLIENT_SECRET` Worker secret and
//! never leaves Cloudflare.

use serde_json::{json, Value};
use worker::*;

use crate::twitch_api::{subscribe_channel, App};

pub async fn setup_conduit(req: &Request, env: &Env) -> Result<Response> {
    let app = App::new(env).await?;
    let id = match app.conduit_id().await? {
        Some(id) => id,
        None => {
            let (status, v) = app
                .helix(
                    Method::Post,
                    "/eventsub/conduits",
                    Some(json!({"shard_count": 1})),
                )
                .await?;
            if status >= 300 {
                return Response::from_json(&json!({"step": "create conduit", "twitch": v}))
                    .map(|r| r.with_status(502));
            }
            v["data"][0]["id"].as_str().unwrap_or_default().to_string()
        }
    };
    let mut callback = req.url()?;
    callback.set_path("/twitch/eventsub");
    callback.set_query(None);
    let secret = env.secret("TWITCH_EVENTSUB_SECRET")?.to_string();
    let (status, v) = app
        .helix(
            Method::Patch,
            "/eventsub/conduits/shards",
            Some(json!({
                "conduit_id": id,
                "shards": [{"id": "0", "transport": {
                    "method": "webhook", "callback": callback.as_str(), "secret": secret
                }}]
            })),
        )
        .await?;
    Response::from_json(&json!({"conduitId": id, "callback": callback.as_str(), "twitch": v}))
        .map(|r| r.with_status(if status < 300 { 200 } else { 502 }))
}

pub async fn subscribe(mut req: Request, env: &Env) -> Result<Response> {
    let body: Value = req.json().await?;
    let login = body["login"].as_str().unwrap_or_default().to_lowercase();
    if login.is_empty()
        || !login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Response::error("Send {\"login\": \"channel_name\"}", 400);
    }
    let app = App::new(env).await?;
    let (_, users) = app
        .helix(Method::Get, &format!("/users?login={login}"), None)
        .await?;
    let Some(user_id) = users["data"][0]["id"].as_str().map(String::from) else {
        return Response::error("No Twitch channel with that name", 404);
    };
    let results = match subscribe_channel(&app, &user_id, false).await {
        Ok(r) => r,
        Err(e) => return Response::error(e.to_string(), 409),
    };
    Response::from_json(&json!({
        "channel": format!("twitch:{user_id}"),
        "subscriptions": results
    }))
}

pub async fn status(env: &Env) -> Result<Response> {
    let app = App::new(env).await?;
    let Some(conduit) = app.conduit_id().await? else {
        return Response::from_json(&json!({"conduit": null}));
    };
    let (_, shards) = app
        .helix(
            Method::Get,
            &format!("/eventsub/conduits/shards?conduit_id={conduit}"),
            None,
        )
        .await?;
    let (_, subs) = app
        .helix(Method::Get, "/eventsub/subscriptions", None)
        .await?;
    Response::from_json(&json!({"conduit": conduit, "shards": shards, "subscriptions": subs}))
}

thread_local! {
    /// What [`keep_conduit`] last found, and when, so the public check below
    /// asks Twitch at most once every few minutes.
    static LAST_CHECK: std::cell::RefCell<Option<(f64, String)>> = const { std::cell::RefCell::new(None) };
}

/// How long a conduit check is reused.
const CHECK_MS: f64 = 5.0 * 60_000.0;

/// Keeps Twitch delivering events to this Worker. Twitch sends every
/// EventSub event (chat lines, follows, subs, cheers, raids) to the webhook
/// shard of the app's conduit. That shard was pointed at the Worker's old
/// workers.dev address, which stopped answering when the Worker was renamed,
/// so chat commands and Twitch alerts went quiet. This points shard 0 at
/// `{MOOMU_SITE}/twitch/eventsub` whenever it points anywhere else or Twitch
/// has switched it off, and makes the conduit if Twitch removed it. Runs from
/// the Worker's cron and needs no admin token. Returns the shard's status.
pub async fn keep_conduit(env: &Env) -> Result<String> {
    let Some(site) = crate::site::public(env) else {
        return Ok("no site".into());
    };
    let callback = format!("{site}/twitch/eventsub");
    let app = App::new(env).await?;
    let id = match app.conduit_id().await? {
        Some(id) => id,
        None => {
            let (status, v) = app
                .helix(
                    Method::Post,
                    "/eventsub/conduits",
                    Some(json!({"shard_count": 1})),
                )
                .await?;
            let Some(id) = v["data"][0]["id"].as_str().filter(|_| status < 300) else {
                return Err(Error::RustError(format!(
                    "Twitch did not make a conduit ({status}): {v}"
                )));
            };
            console_warn!("Twitch had no conduit; made {id}");
            id.to_string()
        }
    };
    let (_, shards) = app
        .helix(
            Method::Get,
            &format!("/eventsub/conduits/shards?conduit_id={id}"),
            None,
        )
        .await?;
    let shard = shards["data"]
        .as_array()
        .and_then(|a| a.iter().find(|s| s["id"] == "0"))
        .cloned()
        .unwrap_or(Value::Null);
    let status = shard["status"].as_str().unwrap_or("missing").to_string();
    let points_here = shard["transport"]["callback"].as_str() == Some(callback.as_str());
    let fine = matches!(
        status.as_str(),
        "enabled" | "webhook_callback_verification_pending"
    );
    if points_here && fine {
        return Ok(status);
    }
    console_warn!(
        "Twitch's conduit shard is {status} at {}; pointing it at {callback}",
        shard["transport"]["callback"]
    );
    let secret = env.secret("TWITCH_EVENTSUB_SECRET")?.to_string();
    let (code, v) = app
        .helix(
            Method::Patch,
            "/eventsub/conduits/shards",
            Some(json!({
                "conduit_id": id,
                "shards": [{"id": "0", "transport": {
                    "method": "webhook", "callback": callback, "secret": secret
                }}]
            })),
        )
        .await?;
    let now = v["data"][0]["status"].as_str().map(String::from);
    match now {
        Some(s) if code < 300 => Ok(s),
        _ => Err(Error::RustError(format!(
            "Twitch did not move the conduit shard ({code}): {}",
            v["errors"]
        ))),
    }
}

/// `GET /v1/status/twitch`: whether Twitch is delivering events, as
/// `{"twitchEvents": "enabled"}`. Public and read only; it checks (and, when
/// needed, repairs) at most once every five minutes per Worker instance, so it
/// can't be used to hammer Twitch. The deploy's live check reads it.
pub async fn public_status(env: &Env) -> Result<Response> {
    let now = Date::now().as_millis() as f64;
    let cached = LAST_CHECK.with(|c| c.borrow().clone());
    let status = match cached {
        Some((at, s)) if now - at < CHECK_MS && s == "enabled" => s,
        Some((at, s)) if now - at < 60_000.0 => s,
        _ => {
            let s = keep_conduit(env).await.unwrap_or_else(|e| {
                console_error!("Twitch conduit check failed: {e}");
                "unknown".into()
            });
            LAST_CHECK.with(|c| *c.borrow_mut() = Some((now, s.clone())));
            s
        }
    };
    let mut res = Response::from_json(&json!({ "twitchEvents": status }))?;
    res.headers_mut().set("Cache-Control", "no-store")?;
    Ok(res)
}
