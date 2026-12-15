//! A viewer proves ownership of the same ID the chat provider uses. The
//! short-lived token stays in this call. No creator link, grant or event
//! subscription is created, even for a viewer who also streams.
use super::{call, client, env_var, kick_api, kick_auth, token_answer_env, youtube_api, Answer};
use crate::{account::Identity, twitch_api};
use moomu_core::{platforms::form, songs::pkce_challenge, youtube, Platform};
use serde_json::Value;
use worker::*;

const KICK_READ: &str = "user:read";
const YOUTUBE_READ: &str = "https://www.googleapis.com/auth/youtube.readonly";
type Profile = std::result::Result<Identity, &'static str>;

pub(crate) fn viewer_url(
    env: &Env,
    p: Platform,
    redirect: &str,
    state: &str,
    verifier: &str,
) -> Option<String> {
    let (endpoint, id) = match p {
        Platform::Twitch => {
            env_var(env, "TWITCH_API_URL")?;
            env.secret("TWITCH_CLIENT_SECRET")
                .ok()
                .filter(|s| !s.to_string().is_empty())?;
            (
                format!("{}/authorize", env_var(env, "TWITCH_AUTH_URL")?),
                env_var(env, "TWITCH_CLIENT_ID")?,
            )
        }
        Platform::Kick => (
            format!("{}/oauth/authorize", kick_auth(env)),
            client(env, p)?.id,
        ),
        Platform::Youtube => (youtube::AUTH_URL.into(), client(env, p)?.id),
        _ => return None,
    };
    let query = authorize_query(p, &id, redirect, state, verifier)?;
    Some(format!("{endpoint}?{query}"))
}

fn authorize_query(
    p: Platform,
    id: &str,
    redirect: &str,
    state: &str,
    verifier: &str,
) -> Option<String> {
    let mut params = vec![
        ("response_type", "code"),
        ("client_id", id),
        ("redirect_uri", redirect),
        ("state", state),
    ];
    match p {
        // Use the server-side code flow, never a browser-provided ID token.
        Platform::Twitch => params.extend([("scope", "openid"), ("force_verify", "true")]),
        Platform::Kick => params.push(("scope", KICK_READ)),
        // A Google subject or email isn't the YouTube ID used in live chat.
        // Request online access to read channels.list(mine=true) once.
        Platform::Youtube => params.extend([
            ("scope", YOUTUBE_READ),
            ("access_type", "online"),
            ("prompt", "select_account"),
            ("include_granted_scopes", "false"),
        ]),
        _ => return None,
    }
    let challenge;
    if p != Platform::Twitch {
        challenge = pkce_challenge(verifier);
        params.extend([
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ]);
    }
    Some(form(&params))
}

pub(crate) async fn viewer_exchange(
    env: &Env,
    p: Platform,
    code: &str,
    redirect: &str,
    verifier: &str,
) -> Result<Profile> {
    if p == Platform::Twitch {
        // Do not pass through provider errors containing a raw OAuth response.
        return Ok(twitch_profile(env, code, redirect)
            .await
            .unwrap_or(Err("failed")));
    }
    if !matches!(p, Platform::Kick | Platform::Youtube) {
        return Ok(Err("off"));
    }
    let Some(client) = client(env, p) else {
        return Ok(Err("off"));
    };
    let body = form(&[
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", &client.id),
        ("client_secret", &client.secret),
        ("redirect_uri", redirect),
        ("code_verifier", verifier),
    ]);
    let tokens = match token_answer_env(env, p, body, None).await? {
        Answer::Tokens(t) => t,
        Answer::Limited(limit, _) => return Ok(Err(limit.code())),
        _ => return Ok(Err("failed")),
    };
    let granted = tokens.scope.trim();
    let url = if p == Platform::Kick {
        if !granted.is_empty() && !granted.split_whitespace().any(|s| s == KICK_READ) {
            return Ok(Err("scopes"));
        }
        // The creator helper also calls /channels, which needs channel:read.
        format!("{}/users", kick_api(env))
    } else {
        if !youtube::scope_granted(granted)
            && !granted.split_whitespace().any(|s| s == YOUTUBE_READ)
        {
            return Ok(Err("scopes"));
        }
        format!("{}/channels?part=snippet&mine=true", youtube_api(env))
    };
    let Some((status, body)) = call(Method::Get, &url, &tokens.access, None).await else {
        return Ok(Err("failed"));
    };
    Ok(match p {
        Platform::Kick => kick_profile(status, &body),
        Platform::Youtube => youtube_profile(status, &body),
        _ => Err("off"),
    })
}

async fn twitch_profile(env: &Env, code: &str, redirect: &str) -> Result<Profile> {
    let tokens = twitch_api::exchange_code(env, code, redirect).await?;
    let who = twitch_api::validate(env, &tokens.access_token).await?;
    let app = twitch_api::App::user(env, &tokens.access_token)?;
    if who.client_id != app.client_id || who.login.trim().is_empty() {
        return Ok(Err("failed"));
    }
    // The validated token already identifies the user. A temporary profile
    // outage need not block access to the viewer's account.
    let user = match app.helix(Method::Get, "/users", None).await {
        Ok((200, users)) => {
            let user = &users["data"][0];
            if user["id"].as_str().is_some_and(|id| id != who.user_id) {
                return Ok(Err("failed"));
            }
            user.clone()
        }
        Ok((401 | 403, _)) => return Ok(Err("failed")),
        _ => Value::Null,
    };
    Ok(identity(
        Platform::Twitch,
        &who.user_id,
        &who.login,
        user["display_name"].as_str().unwrap_or(&who.login),
        &user["profile_image_url"],
    ))
}

fn kick_profile(status: u16, body: &Value) -> Profile {
    if status == 403 {
        return Err("scopes");
    }
    if status != 200 {
        return Err("failed");
    }
    let user = &body["data"][0];
    let id = match &user["user_id"] {
        Value::String(id) => id.clone(),
        n => n.as_u64().ok_or("failed")?.to_string(),
    };
    let name = user["name"].as_str().ok_or("failed")?;
    identity(
        Platform::Kick,
        &id,
        &name.to_lowercase(),
        name,
        &user["profile_picture"],
    )
}

fn youtube_profile(status: u16, body: &Value) -> Profile {
    let item = &body["items"][0];
    let id = item["id"].as_str().unwrap_or_default();
    if status != 200 || id.is_empty() {
        return Err(match youtube::profile_problem(status, body) {
            "yt_no_channel" => "nochannel",
            "yt_scope" => "scopes",
            code @ ("yt_rate" | "yt_quota") => code,
            _ => "failed",
        });
    }
    let snippet = &item["snippet"];
    let login = snippet["customUrl"]
        .as_str()
        .unwrap_or_default()
        .trim_start_matches('@');
    let name = snippet["title"].as_str().unwrap_or(login);
    identity(
        Platform::Youtube,
        id,
        if login.is_empty() { id } else { login },
        name,
        &snippet["thumbnails"]["default"]["url"],
    )
}

fn identity(p: Platform, id: &str, login: &str, display_name: &str, avatar: &Value) -> Profile {
    if !crate::valid_key(&format!("{}:{id}", p.as_str())) || login.trim().is_empty() {
        return Err("failed");
    }
    Ok(Identity {
        platform: p.as_str().into(),
        id: id.into(),
        login: login.into(),
        display_name: if display_name.trim().is_empty() {
            login
        } else {
            display_name
        }
        .into(),
        avatar: avatar
            .as_str()
            .filter(|url| url.starts_with("https://"))
            .unwrap_or_default()
            .into(),
        scopes: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn viewer_scopes_are_read_only_without_offline_access() {
        let verifier = "a".repeat(64);
        for (p, scope) in [
            (Platform::Kick, "user:read"),
            (Platform::Twitch, "openid"),
            (
                Platform::Youtube,
                "https://www.googleapis.com/auth/youtube.readonly",
            ),
        ] {
            let callback = format!("https://moomu.test/auth/{}/callback", p.as_str());
            let q = authorize_query(p, "app", &callback, "test+state", &verifier).unwrap();
            let url = Url::parse(&format!("https://example.test/?{q}")).unwrap();
            let params: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
            assert_eq!(params["scope"], scope);
            assert_eq!(params["redirect_uri"], callback);
            assert_eq!(params["state"], "test+state");
            assert_eq!(params["response_type"], "code");
            assert!(!q.contains(&verifier));
            if p != Platform::Twitch {
                assert_eq!(params["code_challenge"], pkce_challenge(&verifier));
                assert_eq!(params["code_challenge_method"], "S256");
            }
            if p == Platform::Youtube {
                assert_eq!(params["access_type"], "online");
                assert_eq!(params["include_granted_scopes"], "false");
            }
        }
        assert!(authorize_query(Platform::Tiktok, "app", "", "", "").is_none());
    }

    #[test]
    fn kick_identity_uses_the_verified_user_id_and_omits_private_fields() {
        let data = json!({"data":[{"user_id": 231, "name":"Leaf", "email":"private",
            "profile_picture":"http://insecure.example/avatar"}]});
        let who = kick_profile(200, &data).unwrap();
        assert_eq!(who.id, "231");
        assert_eq!(who.login, "leaf");
        assert!(who.avatar.is_empty() && who.scopes.is_empty());
        assert!(!serde_json::to_string(&who).unwrap().contains("private"));
        let bad = json!({"data":[{"user_id":"kick:231","name":"Leaf"}]});
        assert!(kick_profile(200, &bad).is_err());
        assert!(kick_profile(403, &data).is_err());
    }

    #[test]
    fn youtube_uses_the_chat_identity_and_distinguishes_missing_channels() {
        let data = json!({"items":[{"id":"UC_all_users","snippet":{"title":"Berry 🍓","customUrl":"@berry"}}]});
        let who = youtube_profile(200, &data).unwrap();
        assert_eq!(who.id, "UC_all_users");
        assert_eq!(who.login, "berry");
        assert_eq!(who.display_name, "Berry 🍓");
        assert!(who.scopes.is_empty());
        assert!(matches!(
            youtube_profile(200, &json!({"items":[]})),
            Err("nochannel")
        ));
        assert!(matches!(youtube_profile(429, &Value::Null), Err("yt_rate")));
    }
}
