//! A login proves a chat identity. A separate, explicit authorization can
//! subsequently enable channel management for that same identity.
use super::*;
use crate::account::{Identity, Person};
use moomu_core::{auth::open, Platform};
use serde::{Deserialize, Serialize};

const COOKIE: &str = "moomu_viewer";
const HOME: &str = "/viewer";
const LIFETIME: i64 = 600;

#[derive(Serialize, Deserialize)]
struct Flow {
    state: String,
    platform: Platform,
    intent: String,
    verifier: String,
    next: String,
    browser: Option<String>,
    expires: i64,
}

// Paths are exact. Query values may contain an encoded in-site return link,
// but cannot change the path, origin or HTTP headers.
pub(super) fn destination(next: &str) -> bool {
    if next.len() > 600
        || !next
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/?=&-_.@%".contains(&b))
    {
        return false;
    }
    let (path, query) = next.split_once('?').unwrap_or((next, ""));
    if matches!(
        path,
        "/viewer" | "/viewer/security" | "/viewer/start" | "/marketplace"
    ) {
        return !query.contains('?');
    }
    if !query.is_empty() || path.contains('%') {
        return false;
    }
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    let mut parts = rest.split('/');
    let (name, tab) = match parts.next() {
        Some("s" | "c") => (parts.next().unwrap_or_default(), None),
        Some(n) => (n, parts.next()),
        _ => return false,
    };
    let name = name.strip_prefix('@').unwrap_or(name);
    !name.is_empty()
        && name.len() <= 40
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        && !matches!(name, "auth" | "v1" | "app" | "device" | "signin" | "viewer")
        && matches!(
            tab,
            None | Some("games" | "commands" | "leaderboard" | "songs")
        )
        && parts.next().is_none()
}

fn key(env: &Env) -> Result<[u8; 32]> {
    parse_key(&crate::util::secret(env, "MOOMU_TOKEN_KEY")?.to_string())
        .ok_or_else(|| Error::RustError("Missing viewer cookie key".into()))
}

fn binding(s: &Session) -> String {
    hash_secret(&format!("viewer/{}/{}", s.token.account_id, s.token.secret))
}

fn why(intent: &str, p: Platform, next: &str, reason: &str) -> String {
    if intent == "start" {
        return format!(
            "/signin?signin={reason}&from={}&next={}",
            p.as_str(),
            moomu_core::auth::encode(next)
        );
    }
    let sep = if next.contains('?') { '&' } else { '?' };
    format!("{next}{sep}why={reason}&platform={}", p.as_str())
}

fn go(intent: &str, url: &str, cookies: &[String]) -> Result<Response> {
    if intent == "start" {
        return redirect(url, cookies);
    }
    let mut res = Response::from_json(&json!({"url":url}))?;
    res.headers_mut().set("Cache-Control", "no-store")?;
    for c in cookies {
        res.headers_mut().append("Set-Cookie", c)?;
    }
    Ok(res)
}

/// The browser supplies only the profile it intends to remove and the
/// account it saw on screen. The proof of a *different* sign-in is stored
/// on the session, and is checked again inside the account object.
pub(crate) async fn unlink(mut req: Request, env: &Env, platform: &str) -> Result<Response> {
    if !same_origin(&req) {
        return Response::error("Forbidden", 403);
    }
    let Some(s) = session(&req, env).await? else {
        return Response::error("Sign in again", 401);
    };
    let body = req.json::<serde_json::Value>().await.unwrap_or_default();
    let id = body["id"].as_str().unwrap_or_default();
    let account = &s.me.account_id;
    if body["accountId"].as_str() != Some(account.as_str())
        || !crate::valid_key(&format!("{platform}:{id}"))
    {
        return Ok(Response::from_json(&json!({"why":"changed"}))?.with_status(409));
    }
    let res = call(
        &account_stub(env, account)?,
        "/viewer/unlink",
        &(account, platform, id, hash_secret(&s.token.secret)),
    )
    .await?;
    if res.status_code() == 200 {
        let label = match platform {
            "kick" => "Kick",
            "youtube" => "YouTube",
            _ => "Twitch",
        };
        crate::login::notify(
            env,
            account,
            &format!("A {label} sign-in was removed from your Moomu account"),
        )
        .await;
    }
    crate::no_store(res)
}

pub(crate) async fn start(
    mut req: Request,
    env: &Env,
    p: Platform,
    intent: &str,
) -> Result<Response> {
    let secure = is_https(&req);
    let (next, browser) = if intent == "start" {
        let next = req
            .url()?
            .query_pairs()
            .find(|(k, _)| k == "next")
            .map(|(_, v)| v.into_owned())
            .filter(|n| safe_next(n).is_some())
            .unwrap_or_else(|| HOME.into());
        (next, None)
    } else {
        if !same_origin(&req) {
            return Response::error("Forbidden", 403);
        }
        let Some(s) = session(&req, env).await? else {
            return Response::error("Please sign in again.", 401);
        };
        let body = req.json::<serde_json::Value>().await.unwrap_or_default();
        let next = body["next"]
            .as_str()
            .filter(|n| {
                destination(n)
                    && matches!(
                        n.split('?').next(),
                        Some("/viewer" | "/viewer/start" | "/viewer/security")
                    )
            })
            .unwrap_or(if intent == "create" {
                "/viewer/start"
            } else {
                HOME
            })
            .to_owned();
        let fail = |reason: &str| go(intent, &why(intent, p, &next, reason), &[]);
        if !crate::login::recent(env, &s).await? {
            return fail("recent");
        }
        let linked = s.me.identities.iter().any(|i| i.platform == p.as_str());
        if intent == "link" && linked {
            return fail("connected");
        }
        if intent == "create" && (!linked || s.me.channels.iter().any(|c| c.role == "owner")) {
            return fail("different");
        }
        (next, Some(binding(&s)))
    };
    let flow = Flow {
        platform: p,
        next,
        browser,
        intent: intent.into(),
        state: format!("viewer.{}", random_hex(24)?),
        verifier: random_hex(32)?,
        expires: Date::now().as_millis() as i64 + LIFETIME * 1000,
    };
    let callback = format!("{}/auth/{}/callback", origin(&req)?, p.as_str());
    let url = match (intent, p) {
        ("create", Platform::Twitch) => Some(twitch_authorize_url(
            &twitch_api::auth_base(env)?,
            &env.var("TWITCH_CLIENT_ID")?.to_string(),
            &callback,
            &flow.state,
            &[],
        )),
        ("create", _) => {
            crate::platforms::signin_url(env, p, &callback, &flow.state, &flow.verifier)
        }
        _ => crate::platforms::viewer_url(env, p, &callback, &flow.state, &flow.verifier),
    };
    let Some(url) = url else {
        return go(intent, &why(intent, p, &flow.next, "off"), &[]);
    };
    let value = seal(&key(env)?, random_bytes()?, &serde_json::to_string(&flow)?);
    go(
        intent,
        &url,
        &[set_cookie(COOKIE, &value, "/auth", LIFETIME, secure)],
    )
}

pub(crate) async fn callback(req: &Request, env: &Env, p: Platform) -> Result<Response> {
    let clear = set_cookie(COOKIE, "", "/auth", 0, is_https(req));
    let url = req.url()?;
    let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
    let header = req.headers().get("Cookie")?.unwrap_or_default();
    let secret = key(env)?;
    let flow = cookie(&header, COOKIE)
        .and_then(|c| open(&secret, c))
        .and_then(|v| serde_json::from_str::<Flow>(&v).ok());
    let Some(flow) = flow.filter(|f| {
        f.platform == p
            && f.expires > Date::now().as_millis() as i64
            && q.get("state")
                .is_some_and(|s| crate::constant_time_eq(s.as_bytes(), f.state.as_bytes()))
    }) else {
        // A late callback must not cancel a newer authorization in this browser.
        return redirect(&why("start", p, HOME, "expired"), &[]);
    };
    let fail = |r: &str| {
        redirect(
            &why(&flow.intent, p, &flow.next, r),
            std::slice::from_ref(&clear),
        )
    };
    if q.contains_key("error") {
        return fail("denied");
    }
    let Some(code) = q.get("code").filter(|s| !s.is_empty()) else {
        return fail("expired");
    };
    let session = if let Some(expected) = &flow.browser {
        let Some(s) = session(req, env).await?.filter(|s| binding(s) == *expected) else {
            return fail("expired");
        };
        Some(s)
    } else {
        None
    };
    let callback = format!("{}/auth/{}/callback", origin(req)?, p.as_str());
    if flow.intent == "create" {
        let Some(s) = session else {
            return fail("expired");
        };
        return match activate(req, env, p, &s, code, &callback, &flow.verifier).await {
            Ok(Ok(())) => redirect("/app", &[clear]),
            Ok(Err("reconnect")) => redirect(
                &format!(
                    "/app/platforms?link=error&why=reconnect&platform={}",
                    p.as_str()
                ),
                &[clear],
            ),
            Ok(Err(reason)) => fail(reason),
            Err(_) => fail("failed"),
        };
    }
    let identity =
        match crate::platforms::viewer_exchange(env, p, code, &callback, &flow.verifier).await {
            Ok(Ok(i)) if i.platform == p.as_str() => i,
            Ok(Err(reason)) => return fail(reason),
            _ => return fail("failed"),
        };
    let proof = crate::account::ViewerProof {
        platform: identity.platform.clone(),
        id: identity.id.clone(),
    };
    let account = match remember(env, identity, session.as_ref()).await {
        Ok(Ok(a)) => a,
        Ok(Err(reason)) => return fail(reason),
        Err(_) => return fail("failed"),
    };
    if flow.intent == "link" {
        let sep = if flow.next.contains('?') { '&' } else { '?' };
        return redirect(
            &format!("{}{sep}linked={}", flow.next, p.as_str()),
            &[clear],
        );
    }
    // Reuse the standard two-factor gate and session expiry, including when
    // a creator signs back in through one of their linked viewer profiles.
    let mut res =
        crate::login::begin_session(req, env, &account, p.as_str(), &flow.next, Some(proof))
            .await?;
    res.headers_mut().append("Set-Cookie", &clear)?;
    Ok(res)
}

async fn remember(
    env: &Env,
    identity: Identity,
    target: Option<&Session>,
) -> Result<std::result::Result<String, &'static str>> {
    let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let current = target.map(|s| s.me.account_id.as_str());
    let mut res = call(
        &dir,
        "/viewer/claim",
        &(&identity.platform, &identity.id, current, random_hex(16)?),
    )
    .await?;
    if res.status_code() != 200 {
        return Ok(Err(match res.text().await?.as_str() {
            "claimed" => "claimed",
            "connected" => "connected",
            "expired" => "expired",
            _ => "failed",
        }));
    }
    let id = res.json::<ResolveResult>().await?.account_id;
    if current.is_some_and(|t| t != id) {
        return Ok(Err("claimed"));
    }
    let account = account_stub(env, &id)?;
    let kept = call(&account, "/viewer/identity", &(&id, &identity)).await?;
    if kept.status_code() != 200 {
        return Ok(Err("failed"));
    }
    let who = Person {
        id: identity.id,
        login: identity.login,
        name: identity.display_name,
        avatar: identity.avatar,
    };
    if let Err(e) = crate::team::sync(env, &id, who, &identity.platform).await {
        console_error!("Could not refresh the viewer's team invitations: {e}");
    }
    Ok(Ok(id))
}

pub(super) async fn can_activate(
    env: &Env,
    session: &Session,
    p: Platform,
    id: &str,
) -> Result<bool> {
    if session.me.channels.iter().any(|c| c.role == "owner")
        || !session
            .me
            .identities
            .iter()
            .any(|i| i.platform == p.as_str() && i.id == id)
        || lookup_account(env, p.as_str(), id).await?.as_deref()
            != Some(session.me.account_id.as_str())
    {
        return Ok(false);
    }
    let channel = format!("{}:{id}", p.as_str());
    Ok(crate::valid_key(&channel)
        && crate::platform_channel(env, p, id)
            .await?
            .is_none_or(|v| v == channel))
}

async fn activate(
    req: &Request,
    env: &Env,
    p: Platform,
    s: &Session,
    code: &str,
    callback: &str,
    verifier: &str,
) -> Result<std::result::Result<(), &'static str>> {
    if p == Platform::Twitch {
        return Ok(match finish_sign_in(req, env, code, Some(s)).await? {
            SignIn::Done(_) => Ok(()),
            SignIn::MissingScopes => Err("scopes"),
            SignIn::Different => Err("different"),
        });
    }
    let adopt = match crate::platforms::signin_exchange(env, p, code, callback, verifier).await? {
        Ok(a) => a,
        Err(why) => return Ok(Err(why)),
    };
    let a = &adopt.account;
    if !can_activate(env, s, p, &a.id).await? {
        return Ok(Err("different"));
    }
    let channel = format!("{}:{}", p.as_str(), a.id);
    let link = LinkRequest {
        account_id: s.me.account_id.clone(),
        channel: channel.clone(),
        identity: IdentityRecord {
            platform: p.as_str().into(),
            platform_user_id: a.id.clone(),
            login: a.login.clone(),
            display_name: a.name.clone(),
            avatar: a.avatar.clone(),
            scopes: vec![],
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at: 0,
        },
    };
    let account = account_stub(env, &s.me.account_id)?;
    let response = call(&account, "/viewer/activate", &link).await?;
    if response.status_code() != 200 {
        return Ok(Err("different"));
    }
    // The owner role is already durable. Resume with the normal creator
    // reconnect flow if the channel could not store the first grant.
    if adopt_channel(env, channel, adopt).await.is_err() {
        return Ok(Err("reconnect"));
    }
    Ok(Ok(()))
}

#[cfg(test)]
mod tests {
    use super::destination;
    #[test]
    fn return_only_to_moomu_viewer_paths() {
        for valid in [
            "/viewer",
            "/viewer/security",
            "/marketplace?item=northern-lights",
            "/viewer/start",
            "/viewer?channel=%40maple&back=%2F%40maple%2Fgames",
            "/@maple/games",
            "/s/@maple",
            "/@maple/leaderboard",
            "/maple",
        ] {
            assert!(destination(valid), "{valid}");
        }
        for invalid in [
            "//other",
            "https://example.org",
            "/viewer/../auth/sign-out",
            "/viewer\\other",
            "/viewer\n",
            "/viewer%2fother",
            "/s//other",
            "/../games",
            "/auth/twitch/start",
        ] {
            assert!(!destination(invalid), "{invalid}");
        }
    }
}
