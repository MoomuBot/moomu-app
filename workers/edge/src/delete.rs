//! `POST /v1/account/delete`: delete a Moomu account and everything in it.
//!
//! Only the browser session may do this (an app cannot), and the body must
//! name one of the account's logins (Kick, Twitch or YouTube), so a stray
//! request cannot delete anyone.
//!
//! Order matters. Twitch comes first: if Twitch does not confirm that it
//! stopped sending the channel's events, nothing is deleted and the streamer
//! can try again. Then the account, its channels, its directory entries and
//! its teams are erased (teammates lose the channel at once), the Twitch
//! tokens are revoked and the cookie is cleared.

use moomu_core::auth::{set_cookie, SESSION_COOKIE};
use serde::Deserialize;
use serde_json::json;
use worker::*;

use crate::account::{ChannelOnly, Erased, Forget, Forgotten};
use crate::auth::{self, Session};
use crate::channel::ACCESS_HEADER;
use crate::twitch_api::{self, App};

#[derive(Deserialize)]
struct Confirm {
    confirm: String,
}

pub async fn delete_account(mut req: Request, env: &Env, session: Session) -> Result<Response> {
    let confirmed = req.json::<Confirm>().await.is_ok_and(|c| {
        let name = c.confirm.trim().to_lowercase();
        !name.is_empty()
            && session
                .me
                .identities
                .iter()
                .any(|i| i.login.trim().to_lowercase() == name)
    });
    if !confirmed {
        return Response::error("Type one of your account names to confirm.", 400);
    }

    // 1. A viewer login is not permission to manage a broadcaster's events.
    // Only stop Twitch for a channel this account owns, including channels
    // created with Kick or YouTube that subsequently connected a broadcaster.
    let owned: Vec<String> = session
        .me
        .channels
        .iter()
        .filter(|c| c.role == "owner")
        .map(|c| c.key.clone())
        .collect();
    let mut twitch_ids = Vec::new();
    if session.me.identities.iter().any(|i| i.platform == "twitch") {
        for key in &owned {
            if let Some(id) = crate::channel_twitch_id(env, key).await? {
                if !id.is_empty()
                    && session
                        .me
                        .identities
                        .iter()
                        .any(|i| i.platform == "twitch" && i.id == id)
                    && !twitch_ids.contains(&id)
                {
                    twitch_ids.push(id);
                }
            }
        }
    }
    if !twitch_ids.is_empty() {
        let app = App::new(env).await?;
        for id in &twitch_ids {
            if let Err(e) = twitch_api::unsubscribe_user(&app, id).await {
                console_error!("Deleting an account stopped at Twitch: {e}");
                return Response::error(
                    "Twitch did not answer, so nothing was deleted. Try again in a minute.",
                    502,
                );
            }
        }
    }

    // 2. The account itself, which hands back its sealed Twitch tokens.
    let account_id = session.token.account_id.clone();
    let mut res = auth::post(&auth::account(env, &account_id)?, "/erase", &json!({})).await?;
    if res.status_code() != 200 {
        return Response::error("Could not delete the account. Try again.", 500);
    }
    let erased: Erased = res.json().await?;

    // 3. Every channel it owned: events, alerts, settings and overlay links.
    for key in &owned {
        let headers = Headers::new();
        headers.set(ACCESS_HEADER, "owner")?;
        let mut init = RequestInit::new();
        init.with_method(Method::Post).with_headers(headers);
        let res = env
            .durable_object("CHANNEL")?
            .get_by_name(key)?
            .fetch_with_request(Request::new_with_init("https://channel/erase", &init)?)
            .await?;
        if res.status_code() >= 300 {
            console_error!("Erasing {} answered {}", key, res.status_code());
        }
    }

    // 4. The directory, so the same viewer or creator starts fresh next time,
    //    leaves every team, and its own channels' teams lose access.
    let directory = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
    let mut res = auth::post(
        &directory,
        "/forget",
        &Forget {
            account_id,
            channels: owned,
        },
    )
    .await?;
    if res.status_code() == 200 {
        let forgotten: Forgotten = res.json().await?;
        for d in forgotten.dropped {
            let res = auth::post(
                &auth::account(env, &d.account_id)?,
                "/memberships/remove",
                &ChannelOnly { channel: d.channel },
            )
            .await?;
            if res.status_code() >= 300 {
                console_error!("A teammate kept a deleted channel ({})", res.status_code());
            }
        }
    }

    // 5. Twitch forgets Moomu's tokens (best effort: they may have expired).
    if !twitch_ids.is_empty() {
        if let Ok(keys) = crate::util::SealKeys::from_env(env) {
            for sealed in erased.sealed_tokens.iter().filter(|s| !s.is_empty()) {
                if let Some(token) = keys.open(sealed).filter(|t| !t.is_empty()) {
                    let _ = twitch_api::revoke_token(env, &token).await;
                }
            }
        }
    }

    let mut res = Response::from_json(&json!({ "deleted": true }))?;
    res.headers_mut().set("Cache-Control", "no-store")?;
    res.headers_mut().append(
        "Set-Cookie",
        &set_cookie(SESSION_COOKIE, "", "/", 0, auth::is_https(&req)),
    )?;
    Ok(res)
}
