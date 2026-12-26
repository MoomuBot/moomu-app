//! Signing in to Moomu with Kick, Twitch or YouTube, and web sessions.
//!
//! Viewer sign-in and linking live in `viewer`. They establish an identity
//! without creating a channel. The creator endpoints below also request
//! streaming permissions for new channels and grant renewals.
//!
//! * `GET /auth/kick/start` and `GET /auth/youtube/start` work like Twitch
//!   below, with PKCE. Their callbacks are the same addresses that linking
//!   uses; a `state` starting with `signin.` tells the two apart.
//! * Twitch linked to a channel made with another platform comes back to the
//!   Twitch callback with a link cookie (see [`TWITCH_LINK_COOKIE`]).
//!
//! * `GET /auth/twitch/start` sends the browser to Twitch with a fresh `state`
//!   kept in a short lived cookie.
//! * `GET /auth/twitch/callback` checks `state`, trades the code for tokens on
//!   the server (the client secret never reaches the browser), finds or makes
//!   the Moomu account, subscribes the channel's events, starts a session and
//!   sends the browser to the dashboard.
//! * `POST /auth/sign-out` ends the session.
//!
//! Problems send the browser back to `/?signin=<reason>&from=<platform>`,
//! where the sign in page says what happened in plain words.
//!
//! `start?next=/device?code=...` returns to that page after signing in, for
//! approving an app. Only Moomu's own `/app` and `/device` pages are allowed.
//!
//! `start?scopes=moderation` (or `loyalty`, or both with a comma) also asks
//! for that feature's scopes (`moomu_core::auth::GRANTS`). Those tokens are
//! kept as a separate grant (see `account::Grant`), so a later plain sign in
//! does not take the feature away.
//!
//! Apps such as Moomu Control authenticate with an API token instead of the cookie
//! (`Authorization: Bearer moomu_...`, see `moomu_core::apps`).

pub(crate) mod viewer;

use moomu_core::auth::{
    cookie, hash_secret, missing_scopes, parse_key, seal, set_cookie, twitch_authorize_url,
    SessionToken, SESSION_COOKIE, STATE_COOKIE,
};
use serde_json::json;
use worker::*;

use crate::account::{
    IdentityRecord, LinkRequest, Me, ResolveRequest, ResolveResult, SessionRequest,
};
use crate::twitch_api::{self, subscribe_channel, App};
use crate::util::{random_bytes, random_hex};

/// A signed in request.
pub struct Session {
    pub token: SessionToken,
    pub me: Me,
    /// The browser signed in as a creator, independently of the selected channel.
    pub creator_browser: bool,
    /// True when the request used an API token rather than the browser cookie.
    pub via_token: bool,
    /// Public app id returned by the account after verification, never from a request header.
    pub app_id: Option<String>,
}

const NEXT_COOKIE: &str = "moomu_next";
/// A sign in with Kick or YouTube under way: `<state>.<PKCE verifier>`.
const SIGNIN_COOKIE: &str = "moomu_signin";
/// Linking Twitch to a channel made with another platform: the channel key,
/// in hex. Set by `POST /v1/channels/{key}/platforms/twitch/link`.
pub const TWITCH_LINK_COOKIE: &str = "moomu_twlink";

/// Where a sign in may return to: Moomu's own dashboard or device page, or
/// a channel's Games page (`/{name}/games`).
pub(crate) fn safe_next(next: &str) -> Option<&str> {
    if viewer::destination(next) {
        return Some(next);
    }
    let games_page = next
        .strip_prefix('/')
        .and_then(|r| r.strip_suffix("/games"))
        .map(|n| n.strip_prefix('@').unwrap_or(n))
        .is_some_and(|n| {
            !n.is_empty()
                && n.len() <= 30
                && !n.starts_with('.')
                && n.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        });
    if games_page {
        return Some(next);
    }
    let ok_path = next == "/app"
        || next.starts_with("/app/")
        || next.starts_with("/app?")
        || next == "/device"
        || next.starts_with("/device?");
    // Desktop apps carry an exact, provider-qualified key in the query.
    // Accept the separator in its raw and URL-encoded forms only.
    let path = next.replace("%3A", ":").replace("%3a", ":");
    let ok_chars = path
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"/?=&-_:".contains(&b));
    (ok_path && ok_chars && !path.split('?').next()?.contains(':')).then_some(next)
}

pub(crate) fn is_https(req: &Request) -> bool {
    req.url().map(|u| u.scheme() == "https").unwrap_or(false)
}

pub fn origin(req: &Request) -> Result<String> {
    Ok(req.url()?.origin().ascii_serialization())
}

/// True when a browser request comes from Moomu's own pages. Every request
/// that changes something with a session cookie must pass this, which stops
/// other sites from making a signed in browser act (on top of SameSite=Lax).
pub fn same_origin(req: &Request) -> bool {
    let Ok(own) = origin(req) else { return false };
    req.headers()
        .get("Origin")
        .ok()
        .flatten()
        .is_some_and(|o| o == own)
}

fn account_stub(env: &Env, account_id: &str) -> Result<Stub> {
    env.durable_object("ACCOUNT")?
        .get_by_name(&format!("account:{account_id}"))
}

async fn call<T: serde::Serialize>(stub: &Stub, path: &str, body: &T) -> Result<Response> {
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(serde_json::to_string(body)?.into()));
    stub.fetch_with_request(Request::new_with_init(
        &format!("https://account{path}"),
        &init,
    )?)
    .await
}

fn redirect(location: &str, cookies: &[String]) -> Result<Response> {
    let mut res = Response::empty()?.with_status(302);
    let h = res.headers_mut();
    h.set("Location", location)?;
    h.set("Cache-Control", "no-store")?;
    for c in cookies {
        h.append("Set-Cookie", c)?;
    }
    Ok(res)
}

/// The session behind this request's cookie, if it is valid.
pub async fn session(req: &Request, env: &Env) -> Result<Option<Session>> {
    let header = req.headers().get("Cookie")?.unwrap_or_default();
    let Some(token) = cookie(&header, SESSION_COOKIE).and_then(SessionToken::parse) else {
        return Ok(None);
    };
    let stub = account_stub(env, &token.account_id)?;
    let mut res = call(
        &stub,
        "/sessions/check",
        &SessionRequest {
            viewer: None,
            hash: hash_secret(&token.secret),
            expires_at: 0,
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Ok(None);
    }
    let checked: crate::account::CheckedSession = res.json().await?;
    Ok(Some(Session {
        token,
        me: checked.me,
        creator_browser: checked.creator_browser,
        via_token: false,
        app_id: None,
    }))
}

/// The account behind this request: an app's API token, or else the cookie.
pub async fn caller(req: &Request, env: &Env) -> Result<Option<Session>> {
    let header = req.headers().get("Authorization")?.unwrap_or_default();
    let Some(token) = moomu_core::apps::parse_api_token(&header) else {
        return session(req, env).await;
    };
    let build = if req.method() == Method::Get && req.path().trim_end_matches('/') == "/v1/me" {
        let header = |name| req.headers().get(name).ok().flatten().unwrap_or_default();
        moomu_core::apps::AppBuild::parse(
            &header("X-Moomu-Client"),
            &header("X-Moomu-Version"),
            &header("X-Moomu-OS"),
        )
    } else {
        None
    };
    let mut res = call(
        &account_stub(env, &token.account_id)?,
        "/tokens/check",
        &crate::account::TokenCheck {
            hash: hash_secret(&token.secret),
            build,
        },
    )
    .await?;
    if res.status_code() == 401 {
        return Ok(None);
    }
    if res.status_code() != 200 {
        return Err(Error::RustError("Moomu could not check app access".into()));
    }
    let (app_id, me): (String, Me) = res.json().await?;
    Ok(Some(Session {
        token,
        me,
        creator_browser: false,
        via_token: true,
        app_id: Some(app_id),
    }))
}

pub(crate) fn account(env: &Env, account_id: &str) -> Result<Stub> {
    account_stub(env, account_id)
}

pub(crate) async fn post<T: serde::Serialize>(
    stub: &Stub,
    path: &str,
    body: &T,
) -> Result<Response> {
    call(stub, path, body).await
}

/// Set while the shared bot account approves Moomu, so the callback knows
/// this is not a sign in.
const BOT_COOKIE: &str = "moomu_bot";

/// `GET /auth/twitch/bot`: the shared bot account approves Moomu to chat as
/// it. Opened again by the current bot, it renews that approval. Opened by
/// the account the Worker var `MOOMU_BOT_NEXT_LOGIN` names, that account
/// becomes the bot in every channel, once; every other account is refused.
pub async fn bot_start(req: &Request, env: &Env) -> Result<Response> {
    let state = random_hex(16)?;
    let url = moomu_core::auth::twitch_bot_authorize_url(
        &twitch_api::auth_base(env)?,
        &env.var("TWITCH_CLIENT_ID")?.to_string(),
        &format!("{}/auth/twitch/callback", origin(req)?),
        &state,
    );
    let secure = is_https(req);
    redirect(
        &url,
        &[
            set_cookie(STATE_COOKIE, &state, "/auth", 600, secure),
            set_cookie(BOT_COOKIE, "1", "/auth", 600, secure),
        ],
    )
}

/// The end of [`bot_start`]: keep the bot's own token, sealed, so it can
/// moderate every channel that makes it a moderator, and remember which
/// account is the bot when the one the deploy chose connects.
async fn bot_finish(req: &Request, env: &Env, code: &str) -> Result<Response> {
    let redirect_uri = format!("{}/auth/twitch/callback", origin(req)?);
    let tokens = twitch_api::exchange_code(env, code, &redirect_uri).await?;
    let who = twitch_api::validate(env, &tokens.access_token).await?;
    if who.client_id != env.var("TWITCH_CLIENT_ID")?.to_string() {
        return Err(Error::RustError("token was issued to another app".into()));
    }
    let ok = moomu_core::auth::BOT_SCOPES
        .iter()
        .all(|need| who.scopes.iter().any(|s| s == need));
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    // Read fresh, not from the per-minute cache: who may switch the bot
    // depends on it, and a failed read refuses rather than guesses.
    let stored = crate::bot::read_bot(env).await?;
    crate::bot::remember_bot(stored.clone());
    let current = crate::bot::bot_account(env).map(|(id, _)| id);
    // The bot renews its own approval: same Twitch user id, any login.
    let is_current = current.as_deref() == Some(who.user_id.as_str());
    // Never the operator's own account: that is the one they stream from.
    let own_account = !is_current && crate::grants::is_operator_id(env, &who.user_id);
    // The bot changes only through the deploy: the Worker var
    // MOOMU_BOT_NEXT_LOGIN names the account to become it, and signing in as
    // that account switches it once. After that the bot is pinned to its
    // Twitch user id until the var names a different account.
    let next = env
        .var("MOOMU_BOT_NEXT_LOGIN")
        .map(|v| v.to_string().trim().to_ascii_lowercase())
        .unwrap_or_default();
    let by_operator = !is_current
        && !own_account
        && !next.is_empty()
        && next == who.login.to_ascii_lowercase()
        && stored.as_ref().and_then(|b| b.chosen.as_deref()) != Some(next.as_str());
    let mut saved = false;
    if ok && (is_current || by_operator) {
        let key = parse_key(&crate::util::secret(env, "MOOMU_TOKEN_KEY")?.to_string())
            .ok_or_else(|| Error::RustError("MOOMU_TOKEN_KEY must be 64 hex characters".into()))?;
        let now = Date::now().as_millis() as i64;
        let bot = account(env, crate::grants::BOT_ACCOUNT)?;
        let res = post(
            &bot,
            "/grant/save",
            &crate::account::Grant {
                purpose: crate::grants::BOT_PURPOSE.into(),
                platform: "twitch".into(),
                platform_user_id: who.user_id.clone(),
                scopes: who.scopes.clone(),
                access_token: seal(&key, random_bytes()?, &tokens.access_token),
                refresh_token: seal(&key, random_bytes()?, &tokens.refresh_token),
                expires_at: now + tokens.expires_in * 1000,
            },
        )
        .await?;
        saved = (200..300).contains(&res.status_code());
        if saved {
            // Also keeps the login right after the bot is renamed on Twitch.
            let identity = crate::account::BotIdentity {
                id: who.user_id.clone(),
                login: who.login.clone(),
                chosen: if by_operator {
                    Some(next.clone())
                } else {
                    stored.and_then(|b| b.chosen)
                },
            };
            let res = post(&bot, "/bot", &identity).await?;
            saved = (200..300).contains(&res.status_code());
            if saved {
                crate::bot::remember_bot(Some(identity));
            }
        }
    }
    let login = esc(&who.login);
    let body = if !ok {
        "<h1>Twitch did not grant chat access</h1><p>Try again and choose Authorize.</p>"
            .to_string()
    } else if saved && by_operator {
        format!(
            "<h1>{login} is Moomu's bot now</h1><p>It takes over chat replies and moderation in every channel within a minute. \
             Each streamer makes it a moderator with <code>/mod {login}</code> in their chat.</p>"
        )
    } else if saved {
        format!(
            "<h1>{login} is ready</h1><p>It chats and moderates for Moomu. Each streamer makes it a moderator with <code>/mod {login}</code> in their chat.</p>"
        )
    } else if own_account {
        format!(
            "<h1>{login} is your own account</h1><p>Twitch approved this as {login}. \
             Sign out of Twitch, sign in as the bot account, then open this page again.</p>"
        )
    } else if is_current || by_operator {
        "<h1>Moomu could not save the bot's approval</h1><p>Try again in a minute.</p>".to_string()
    } else {
        format!(
            "<h1>{login} is not Moomu's bot</h1><p>Moomu's bot can only be changed in Moomu's settings, not from this page. \
             If you are setting up the bot, sign in to Twitch as the bot account and try again.</p>"
        )
    };
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>Moomu bot account</title><style>body{{font:15px/1.5 system-ui,sans-serif;background:#0e0e10;color:#ededef;max-width:560px;margin:64px auto;padding:0 16px}}\
         h1{{font-size:22px}}pre{{background:#161618;border:1px solid #2c2c31;border-radius:8px;padding:12px;overflow:auto}}</style></head><body>{body}</body></html>"
    );
    let mut res = Response::from_html(html)?;
    let secure = is_https(req);
    let h = res.headers_mut();
    h.set("Cache-Control", "no-store")?;
    h.append(
        "Set-Cookie",
        &set_cookie(STATE_COOKIE, "", "/auth", 0, secure),
    )?;
    h.append(
        "Set-Cookie",
        &set_cookie(BOT_COOKIE, "", "/auth", 0, secure),
    )?;
    Ok(res)
}

pub async fn start(req: &Request, env: &Env) -> Result<Response> {
    let state = random_hex(16)?;
    let asked: Vec<String> = req
        .url()?
        .query_pairs()
        .filter(|(k, _)| k == "scopes")
        .flat_map(|(_, v)| v.split(',').map(str::to_string).collect::<Vec<_>>())
        .collect();
    let extra: Vec<&str> = moomu_core::auth::GRANTS
        .iter()
        .map(|(p, _)| *p)
        .filter(|p| asked.iter().any(|a| a == p))
        .collect();
    let url = twitch_authorize_url(
        &twitch_api::auth_base(env)?,
        &env.var("TWITCH_CLIENT_ID")?.to_string(),
        &format!("{}/auth/twitch/callback", origin(req)?),
        &state,
        &extra,
    );
    let next = req
        .url()?
        .query_pairs()
        .find(|(k, _)| k == "next")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let linking = req
        .url()?
        .query_pairs()
        .any(|(k, v)| k == "link" && v == "1");
    let mut cookies = vec![
        set_cookie(STATE_COOKIE, &state, "/auth", 600, is_https(req)),
        // A bot approval that was left unfinished must not catch this sign in.
        set_cookie(BOT_COOKIE, "", "/auth", 0, is_https(req)),
    ];
    if !linking {
        // Nor may an unfinished Twitch link.
        cookies.push(set_cookie(
            TWITCH_LINK_COOKIE,
            "",
            "/auth",
            0,
            is_https(req),
        ));
    }
    // Cookie values cannot hold every character, so the path goes in as hex.
    if let Some(next) = safe_next(&next) {
        cookies.push(set_cookie(
            NEXT_COOKIE,
            &moomu_core::hex::encode(next),
            "/auth",
            600,
            is_https(req),
        ));
    }
    redirect(&url, &cookies)
}

pub async fn callback(req: &Request, env: &Env) -> Result<Response> {
    let secure = is_https(req);
    let clear_state = set_cookie(STATE_COOKIE, "", "/auth", 0, secure);
    let clear_next = set_cookie(NEXT_COOKIE, "", "/auth", 0, secure);
    let clear_bot = set_cookie(BOT_COOKIE, "", "/auth", 0, secure);
    let fail = |reason: &str| {
        redirect(
            &format!("/?signin={reason}&from=twitch"),
            &[clear_state.clone(), clear_next.clone(), clear_bot.clone()],
        )
    };

    let url = req.url()?;
    let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
    if q.contains_key("error") {
        // The streamer pressed Cancel on Twitch.
        return fail("denied");
    }
    let header = req.headers().get("Cookie")?.unwrap_or_default();
    let next = cookie(&header, NEXT_COOKIE)
        .and_then(|h| moomu_core::hex::decode(h).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .filter(|n| safe_next(n).is_some())
        .unwrap_or_else(|| "/app".into());
    let expected = cookie(&header, STATE_COOKIE).unwrap_or_default();
    let got = q.get("state").map(String::as_str).unwrap_or_default();
    if expected.is_empty() || !crate::constant_time_eq(expected.as_bytes(), got.as_bytes()) {
        return fail("expired");
    }
    let Some(code) = q.get("code") else {
        return fail("expired");
    };

    if let Some(key) = cookie(&header, TWITCH_LINK_COOKIE)
        .and_then(|h| moomu_core::hex::decode(h).ok())
        .and_then(|b| String::from_utf8(b).ok())
    {
        let clear_link = set_cookie(TWITCH_LINK_COOKIE, "", "/auth", 0, secure);
        let to = match twitch_link_finish(req, env, code, &key).await {
            Ok(Ok(())) => "/app/platforms?link=done&platform=twitch".to_string(),
            Ok(Err(why)) => format!("/app/platforms?link=failed&platform=twitch&why={why}"),
            Err(e) => {
                console_error!("Linking Twitch failed: {e}");
                "/app/platforms?link=failed&platform=twitch".into()
            }
        };
        return redirect(&to, &[clear_state, clear_next, clear_link]);
    }

    if cookie(&header, BOT_COOKIE).is_some() {
        return match bot_finish(req, env, code).await {
            Ok(res) => Ok(res),
            Err(e) => {
                console_error!("Bot approval failed: {e}");
                fail("failed")
            }
        };
    }

    match finish_sign_in(req, env, code, None).await {
        // Two-factor, when the account has it on, comes before the session.
        Ok(SignIn::Done(account_id)) => {
            let mut res =
                crate::login::begin_session(req, env, &account_id, "twitch", &next, None).await?;
            res.headers_mut().append("Set-Cookie", &clear_state)?;
            res.headers_mut().append("Set-Cookie", &clear_next)?;
            Ok(res)
        }
        Ok(SignIn::MissingScopes) => fail("scopes"),
        Ok(SignIn::Different) => fail("different"),
        Err(e) => {
            console_error!("Sign in failed: {e}");
            fail("failed")
        }
    }
}

enum SignIn {
    /// The account the Twitch user signed in to.
    Done(String),
    MissingScopes,
    Different,
}

async fn finish_sign_in(
    req: &Request,
    env: &Env,
    code: &str,
    activation: Option<&Session>,
) -> Result<SignIn> {
    let key = parse_key(&crate::util::secret(env, "MOOMU_TOKEN_KEY")?.to_string())
        .ok_or_else(|| Error::RustError("MOOMU_TOKEN_KEY must be 64 hex characters".into()))?;
    let redirect_uri = format!("{}/auth/twitch/callback", origin(req)?);
    let tokens = twitch_api::exchange_code(env, code, &redirect_uri).await?;
    let who = twitch_api::validate(env, &tokens.access_token).await?;
    if who.client_id != env.var("TWITCH_CLIENT_ID")?.to_string() {
        return Err(Error::RustError("token was issued to another app".into()));
    }
    if !missing_scopes(&who.scopes).is_empty() {
        return Ok(SignIn::MissingScopes);
    }

    let user = App::user(env, &tokens.access_token)?;
    let (_, users) = user.helix(Method::Get, "/users", None).await?;
    let u = &users["data"][0];
    let display_name = u["display_name"].as_str().unwrap_or(&who.login).to_string();
    let avatar = u["profile_image_url"]
        .as_str()
        .filter(|s| s.starts_with("https://"))
        .unwrap_or_default()
        .to_string();

    if let Some(session) = activation {
        if !viewer::can_activate(env, session, moomu_core::Platform::Twitch, &who.user_id).await? {
            return Ok(SignIn::Different);
        }
    }
    // Find the account for this Twitch user, or make one.
    let mut res = call(
        &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
        "/resolve",
        &ResolveRequest {
            platform: "twitch".into(),
            platform_user_id: who.user_id.clone(),
            new_account_id: random_hex(16)?,
        },
    )
    .await?;
    let resolved: ResolveResult = res.json().await?;
    if activation.is_some_and(|s| s.me.account_id != resolved.account_id) {
        return Ok(SignIn::Different);
    }
    let account = account_stub(env, &resolved.account_id)?;

    let now = Date::now().as_millis() as i64;
    // Twitch linked to a channel made with Kick or YouTube signs in to that
    // channel; otherwise the channel is this Twitch account's own.
    let own = moomu_core::twitch::channel_key(&who.user_id);
    let channel = crate::platform_channel(env, moomu_core::Platform::Twitch, &who.user_id)
        .await?
        .unwrap_or(own);
    let res = call(
        &account,
        if activation.is_some() {
            "/viewer/activate"
        } else {
            "/link"
        },
        &LinkRequest {
            account_id: resolved.account_id.clone(),
            channel: channel.clone(),
            identity: IdentityRecord {
                platform: "twitch".into(),
                platform_user_id: who.user_id.clone(),
                login: who.login.clone(),
                display_name: display_name.clone(),
                avatar: avatar.clone(),
                scopes: who.scopes.clone(),
                access_token: seal(&key, random_bytes()?, &tokens.access_token),
                refresh_token: seal(&key, random_bytes()?, &tokens.refresh_token),
                expires_at: now + tokens.expires_in * 1000,
            },
        },
    )
    .await?;
    if activation.is_none() && res.status_code() == 204 {
        return Ok(SignIn::Done(resolved.account_id));
    }
    if res.status_code() != 200 {
        return Err(Error::RustError(format!(
            "could not save the account ({})",
            res.status_code()
        )));
    }

    // The channel keeps this Twitch account's name and picture.
    let twitch = twitch_account(&who.user_id, &who.login, &display_name, &avatar);
    if let Err(e) = crate::channel_post(env, &channel, "twitch-link", &twitch).await {
        console_error!("Could not note Twitch on {channel}: {e}");
    }

    // The channels this person helps run. A failure keeps what the account
    // already had, and the next sign in tries again.
    let person = crate::account::Person {
        id: who.user_id.clone(),
        login: who.login.clone(),
        name: display_name,
        avatar,
    };
    if let Err(e) = crate::team::sync(env, &resolved.account_id, person, "twitch").await {
        console_error!("Could not list teams for {channel}: {e}");
    }

    // Turn on follows, subs, cheers, chat and the public events. A failure here
    // does not block signing in: the dashboard shows which events are off and
    // has a button to try again.
    match App::new(env).await {
        Ok(app) => {
            if let Err(e) = subscribe_channel(&app, &who.user_id, true).await {
                console_error!("Could not subscribe {channel}: {e}");
            }
        }
        Err(e) => console_error!("No app token for {channel}: {e}"),
    }

    Ok(SignIn::Done(resolved.account_id))
}

fn twitch_account(
    id: &str,
    login: &str,
    name: &str,
    avatar: &str,
) -> moomu_core::platforms::LinkedAccount {
    moomu_core::platforms::LinkedAccount {
        platform: moomu_core::Platform::Twitch,
        id: id.into(),
        login: login.into(),
        name: name.into(),
        avatar: avatar.into(),
        url: moomu_core::platforms::profile_url(moomu_core::Platform::Twitch, id, login),
        linked_at: 0,
        live: false,
        followers: None,
        needs_relink: false,
    }
}

/// The account that holds a platform identity, if any.
pub(crate) async fn lookup_account(env: &Env, platform: &str, id: &str) -> Result<Option<String>> {
    let mut res = call(
        &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
        "/lookup",
        &crate::account::Lookup {
            platform: platform.into(),
            platform_user_id: id.into(),
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Ok(None);
    }
    let v: serde_json::Value = res.json().await?;
    Ok(v["accountId"].as_str().map(String::from))
}

async fn resolve(env: &Env, platform: &str, id: &str, new_account_id: String) -> Result<String> {
    let mut res = call(
        &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
        "/resolve",
        &ResolveRequest {
            platform: platform.into(),
            platform_user_id: id.into(),
            new_account_id,
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Err(Error::RustError(format!(
            "the directory answered {}",
            res.status_code()
        )));
    }
    let r: ResolveResult = res.json().await?;
    Ok(r.account_id)
}

/// Save an identity on an account. `channel` is the channel it owns, or
/// empty when it joins an account that has its channel already.
async fn save_identity(
    env: &Env,
    account_id: &str,
    channel: &str,
    identity: IdentityRecord,
) -> Result<()> {
    let platform = identity.platform.clone();
    let person = crate::account::Person {
        id: identity.platform_user_id.clone(),
        login: identity.login.clone(),
        name: identity.display_name.clone(),
        avatar: identity.avatar.clone(),
    };
    let res = call(
        &account_stub(env, account_id)?,
        "/link",
        &LinkRequest {
            account_id: account_id.into(),
            channel: channel.into(),
            identity,
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Err(Error::RustError(format!(
            "could not save the account ({})",
            res.status_code()
        )));
    }
    if let Err(e) = crate::team::sync(env, account_id, person, &platform).await {
        console_error!("Could not refresh team memberships: {e}");
    }
    Ok(())
}

/// `GET /auth/{kick|youtube}/start`: sign in with Kick or YouTube.
pub async fn platform_start(req: &Request, env: &Env, p: moomu_core::Platform) -> Result<Response> {
    let secure = is_https(req);
    let random = random_hex(16)?;
    let verifier = random_hex(32)?;
    let redirect_uri = format!("{}/auth/{}/callback", origin(req)?, p.as_str());
    let Some(url) = crate::platforms::signin_url(
        env,
        p,
        &redirect_uri,
        &format!("signin.{random}"),
        &verifier,
    ) else {
        return redirect(&format!("/?signin=off&from={}", p.as_str()), &[]);
    };
    let next = req
        .url()?
        .query_pairs()
        .find(|(k, _)| k == "next")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let mut cookies = vec![
        set_cookie(
            SIGNIN_COOKIE,
            &format!("{random}.{verifier}"),
            "/auth",
            600,
            secure,
        ),
        set_cookie(BOT_COOKIE, "", "/auth", 0, secure),
        set_cookie(TWITCH_LINK_COOKIE, "", "/auth", 0, secure),
    ];
    if let Some(next) = safe_next(&next) {
        cookies.push(set_cookie(
            NEXT_COOKIE,
            &moomu_core::hex::encode(next),
            "/auth",
            600,
            secure,
        ));
    }
    redirect(&url, &cookies)
}

/// The end of [`platform_start`]: Kick or YouTube sent the browser back
/// with a `state` starting `signin.`.
pub async fn platform_signin(
    req: &Request,
    env: &Env,
    p: moomu_core::Platform,
) -> Result<Response> {
    let secure = is_https(req);
    let clear = [
        set_cookie(SIGNIN_COOKIE, "", "/auth", 0, secure),
        set_cookie(NEXT_COOKIE, "", "/auth", 0, secure),
    ];
    let fail = |reason: &str| redirect(&format!("/?signin={reason}&from={}", p.as_str()), &clear);
    let q: std::collections::HashMap<String, String> =
        req.url()?.query_pairs().into_owned().collect();
    if q.contains_key("error") {
        return fail("denied");
    }
    let header = req.headers().get("Cookie")?.unwrap_or_default();
    let next = cookie(&header, NEXT_COOKIE)
        .and_then(|h| moomu_core::hex::decode(h).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .filter(|n| safe_next(n).is_some())
        .unwrap_or_else(|| "/app".into());
    let (random, verifier) = cookie(&header, SIGNIN_COOKIE)
        .and_then(|c| c.split_once('.'))
        .unwrap_or_default();
    let got = q.get("state").map(String::as_str).unwrap_or_default();
    let expected = format!("signin.{random}");
    if random.is_empty() || !crate::constant_time_eq(expected.as_bytes(), got.as_bytes()) {
        return fail("expired");
    }
    let Some(code) = q.get("code") else {
        return fail("expired");
    };
    let redirect_uri = format!("{}/auth/{}/callback", origin(req)?, p.as_str());
    let account_id = match finish_platform_signin(env, p, code, &redirect_uri, verifier).await {
        Ok(Ok(a)) => a,
        Ok(Err(why)) => return fail(why),
        Err(e) => {
            console_error!("{} sign in failed: {e}", p.label());
            return fail("failed");
        }
    };
    // Two-factor, when the account has it on, comes before the session.
    let mut res =
        crate::login::begin_session(req, env, &account_id, p.as_str(), &next, None).await?;
    for c in &clear {
        res.headers_mut().append("Set-Cookie", c)?;
    }
    Ok(res)
}

async fn finish_platform_signin(
    env: &Env,
    p: moomu_core::Platform,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<std::result::Result<String, &'static str>> {
    let adopt =
        match crate::platforms::signin_exchange(env, p, code, redirect_uri, verifier).await? {
            Ok(a) => a,
            Err(why) => return Ok(Err(why)),
        };
    let a = adopt.account.clone();
    let platform = p.as_str();
    let identity = || IdentityRecord {
        platform: platform.into(),
        platform_user_id: a.id.clone(),
        login: a.login.clone(),
        display_name: a.name.clone(),
        avatar: a.avatar.clone(),
        // The tokens stay with the channel's link: Kick's renew only once.
        scopes: Vec::new(),
        access_token: String::new(),
        refresh_token: String::new(),
        expires_at: 0,
    };

    // 1. This account has signed in before.
    if let Some(account_id) = lookup_account(env, platform, &a.id).await? {
        save_identity(env, &account_id, "", identity()).await?;
        return Ok(Ok(account_id));
    }

    // 2. It is linked to a channel: sign in to that channel's owner.
    if let Some(channel) = crate::platform_channel(env, p, &a.id).await? {
        let owner = match channel.split_once(':') {
            Some((home, id)) => lookup_account(env, home, id).await?,
            None => None,
        };
        if let Some(owner) = owner {
            let account_id = resolve(env, platform, &a.id, owner.clone()).await?;
            if account_id != owner {
                return Ok(Err("failed"));
            }
            save_identity(env, &account_id, "", identity()).await?;
            return Ok(Ok(account_id));
        }
    }

    // 3. New to Moomu: a channel of its own, fed by this account.
    let account_id = resolve(env, platform, &a.id, random_hex(16)?).await?;
    let channel = format!("{platform}:{}", a.id);
    if !crate::valid_key(&channel) {
        return Ok(Err("failed"));
    }
    save_identity(env, &account_id, &channel, identity()).await?;
    adopt_channel(env, channel, adopt).await?;
    Ok(Ok(account_id))
}

async fn adopt_channel(env: &Env, channel: String, adopt: crate::platforms::Adopt) -> Result<()> {
    let a = &adopt.account;
    let res = crate::channel_post(env, &channel, "adopt-link", &adopt).await?;
    if res.status_code() >= 300 {
        return Err(Error::RustError(format!(
            "the channel did not keep the link ({})",
            res.status_code()
        )));
    }
    if let Some(handle) = crate::public_login(&a.login) {
        let _ = call(
            &env.durable_object("DIRECTORY")?.get_by_name("directory")?,
            "/handle/put",
            &crate::account::Handle {
                login: handle,
                channel,
                name: a.name.clone(),
                avatar: a.avatar.clone(),
                url: a.url.clone(),
            },
        )
        .await;
    }
    Ok(())
}

/// The end of linking Twitch to a channel made with another platform.
/// `Err` holds a short reason for the Platforms page.
async fn twitch_link_finish(
    req: &Request,
    env: &Env,
    code: &str,
    key: &str,
) -> Result<std::result::Result<(), &'static str>> {
    let Some(s) = session(req, env).await? else {
        return Ok(Err("signin"));
    };
    if key.starts_with("twitch:") || s.me.role(key) != Some(moomu_core::team::Role::Owner) {
        return Ok(Err("channel"));
    }
    let tokens_key = parse_key(&crate::util::secret(env, "MOOMU_TOKEN_KEY")?.to_string())
        .ok_or_else(|| Error::RustError("MOOMU_TOKEN_KEY must be 64 hex characters".into()))?;
    let redirect_uri = format!("{}/auth/twitch/callback", origin(req)?);
    let tokens = twitch_api::exchange_code(env, code, &redirect_uri).await?;
    let who = twitch_api::validate(env, &tokens.access_token).await?;
    if who.client_id != env.var("TWITCH_CLIENT_ID")?.to_string() {
        return Err(Error::RustError("token was issued to another app".into()));
    }
    if !missing_scopes(&who.scopes).is_empty() {
        return Ok(Err("scopes"));
    }
    let account_id = s.token.account_id.clone();
    // A Twitch account that already has a Moomu account of its own stays there.
    if resolve(env, "twitch", &who.user_id, account_id.clone()).await? != account_id {
        return Ok(Err("taken"));
    }
    let user = App::user(env, &tokens.access_token)?;
    let (_, users) = user.helix(Method::Get, "/users", None).await?;
    let u = &users["data"][0];
    let display_name = u["display_name"].as_str().unwrap_or(&who.login).to_string();
    let avatar = u["profile_image_url"]
        .as_str()
        .filter(|s| s.starts_with("https://"))
        .unwrap_or_default()
        .to_string();
    let now = Date::now().as_millis() as i64;
    save_identity(
        env,
        &account_id,
        "",
        IdentityRecord {
            platform: "twitch".into(),
            platform_user_id: who.user_id.clone(),
            login: who.login.clone(),
            display_name: display_name.clone(),
            avatar: avatar.clone(),
            scopes: who.scopes.clone(),
            access_token: seal(&tokens_key, random_bytes()?, &tokens.access_token),
            refresh_token: seal(&tokens_key, random_bytes()?, &tokens.refresh_token),
            expires_at: now + tokens.expires_in * 1000,
        },
    )
    .await?;
    let twitch = twitch_account(&who.user_id, &who.login, &display_name, &avatar);
    let res = crate::channel_post(env, key, "twitch-link", &twitch).await?;
    if res.status_code() >= 300 {
        return Err(Error::RustError(format!(
            "the channel did not keep Twitch ({})",
            res.status_code()
        )));
    }
    match App::new(env).await {
        Ok(app) => {
            if let Err(e) = subscribe_channel(&app, &who.user_id, true).await {
                console_error!("Could not subscribe Twitch for {key}: {e}");
            }
        }
        Err(e) => console_error!("No app token for {key}: {e}"),
    }
    Ok(Ok(()))
}

pub async fn sign_out(req: &Request, env: &Env) -> Result<Response> {
    if !same_origin(req) {
        return Response::error("Forbidden", 403);
    }
    if let Some(s) = session(req, env).await? {
        call(
            &account_stub(env, &s.token.account_id)?,
            "/sessions/delete",
            &SessionRequest {
                viewer: None,
                hash: hash_secret(&s.token.secret),
                expires_at: 0,
            },
        )
        .await?;
    }
    let mut res = Response::from_json(&json!({"signedOut": true}))?;
    res.headers_mut().append(
        "Set-Cookie",
        &set_cookie(SESSION_COOKIE, "", "/", 0, is_https(req)),
    )?;
    Ok(res)
}
