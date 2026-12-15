//! `/v1/channels/{key}/team`: the owner adds people to help run the channel.
//!
//! The team lives in the directory (see `account`), keyed by platform and
//! immutable identity. The dashboard verifies an opaque ID shared by the
//! recipient. Old Twitch invites can predate a first sign-in. Each change is
//! copied into the teammate's own account at once when they have one, and
//! again at every sign in, so ordinary requests never ask the directory.

use serde::Deserialize;
use serde_json::{json, Value};
use worker::*;

use crate::account::{ChannelOnly, Membership, Person, TeamChange, TeamPut, TeamRemove, TeamRole};
use crate::auth;
use crate::twitch_api::App;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddRequest {
    #[serde(default)]
    login: String,
    team_id: Option<String>,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewRequest {
    team_id: String,
}

#[derive(Deserialize)]
struct RoleRequest {
    role: String,
}

fn directory(env: &Env) -> Result<Stub> {
    env.durable_object("DIRECTORY")?.get_by_name("directory")
}

fn person(v: &Value) -> Option<Person> {
    Some(Person {
        id: v["id"].as_str()?.to_string(),
        login: v["login"].as_str()?.to_string(),
        name: v["display_name"]
            .as_str()
            .or(v["login"].as_str())?
            .to_string(),
        avatar: v["profile_image_url"]
            .as_str()
            .filter(|s| s.starts_with("https://"))
            .unwrap_or_default()
            .to_string(),
    })
}

/// The team, as the owner's page shows it.
pub async fn list(env: &Env, key: &str) -> Result<Response> {
    auth::post(
        &directory(env)?,
        "/team/list",
        &ChannelOnly {
            channel: key.into(),
        },
    )
    .await
}

/// Tell the teammate's account, if they have one.
async fn apply(env: &Env, change: TeamChange, remove: bool) -> Result<()> {
    let Some(account_id) = change.account_id else {
        return Ok(());
    };
    let stub = auth::account(env, &account_id)?;
    let res = if remove {
        auth::post(
            &stub,
            "/memberships/remove",
            &ChannelOnly {
                channel: change.membership.channel,
            },
        )
        .await?
    } else {
        auth::post(&stub, "/memberships/put", &change.membership).await?
    };
    if res.status_code() >= 300 {
        return Err(Error::RustError(format!(
            "updating a teammate's account answered {}",
            res.status_code()
        )));
    }
    Ok(())
}

/// Look up only a channel's verified owner. Do not resolve by mutable
/// handles, linked channels, membership, or display name.
async fn profile(env: &Env, channel: &str) -> Result<Option<Person>> {
    if !crate::valid_key(channel) {
        return Ok(None);
    }
    let Some((platform, id)) = channel.split_once(':') else {
        return Ok(None);
    };
    let Some(account) = auth::lookup_account(env, platform, id).await? else {
        return Ok(None);
    };
    let mut result = auth::post(
        &auth::account(env, &account)?,
        "/team/profile",
        &ChannelOnly {
            channel: channel.into(),
        },
    )
    .await?;
    if result.status_code() != 200 {
        return Ok(None);
    }
    let person: Person = result.json().await?;
    Ok((person.id == id).then_some(person))
}

async fn resolve(env: &Env, code: &str) -> Result<Option<String>> {
    if !code
        .strip_prefix("team-")
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Ok(None);
    }
    let mut res = auth::post(&directory(env)?, "/team/resolve", &code).await?;
    res.json().await
}

pub async fn preview(mut req: Request, env: &Env, key: &str) -> Result<Response> {
    let Ok(body) = req.json::<PreviewRequest>().await else {
        return Response::error("Send a team ID", 400);
    };
    let code = body.team_id.trim();
    let Some(id) = resolve(env, code).await? else {
        return Response::error(
            "No account found. Ask them to copy their ID from Settings → Team.",
            404,
        );
    };
    if id == key {
        return Response::error("You own this channel already", 400);
    }
    let Some(member) = profile(env, &id).await? else {
        return Response::error(
            "No account found. Ask them to copy their ID from Settings → Team.",
            404,
        );
    };
    let mut res = Response::from_json(
        &json!({"teamId":code,"platform":id.split_once(':').map(|(p,_)|p),"login":member.login,"name":member.name,"avatar":member.avatar}),
    )?;
    res.headers_mut().set("Cache-Control", "no-store")?;
    Ok(res)
}

/// Verify again when granting access. The browser supplies no profile data.
pub async fn add(mut req: Request, env: &Env, key: &str, own: Option<Person>) -> Result<Response> {
    let Ok(body) = req.json::<AddRequest>().await else {
        return Response::error("Send a team ID and a role", 400);
    };
    if let Some(team_id) = body.team_id.as_deref() {
        let code = team_id.trim();
        let Some(id) = resolve(env, code).await? else {
            return Response::error("No team ID found", 404);
        };
        if id == key {
            return Response::error("You own this channel already", 400);
        }
        let Some(member) = profile(env, &id).await? else {
            return Response::error("No team ID found", 404);
        };
        let owner = match own {
            Some(owner) => owner,
            None => match profile(env, key).await? {
                Some(owner) => owner,
                None => return Response::error("No channel found", 404),
            },
        };
        let Some((platform, _)) = id.split_once(':') else {
            return Response::error("No team ID found", 404);
        };
        return put(
            env,
            TeamPut {
                channel: key.into(),
                platform: platform.into(),
                team_id: Some(code.into()),
                owner,
                member,
                role: body.role,
            },
        )
        .await;
    }
    // Compatibility for clients that invite a Twitch login before it has a Moomu account.
    let Some(login) =
        moomu_core::loyalty::login_arg(&body.login).filter(|l| l.len() <= 25 && l.is_ascii())
    else {
        return Response::error("Type their Twitch name", 400);
    };
    let owner_id = key.strip_prefix("twitch:").unwrap_or_default();
    let app = App::new(env).await?;
    let query = if owner_id.is_empty() {
        format!("/users?login={login}")
    } else {
        format!("/users?id={owner_id}&login={login}")
    };
    let (status, v) = app.helix(Method::Get, &query, None).await?;
    if status != 200 {
        return Response::error("Twitch did not answer. Try again in a minute.", 502);
    }
    let people: Vec<Person> = v["data"]
        .as_array()
        .map(|a| a.iter().filter_map(person).collect())
        .unwrap_or_default();
    let Some(owner) = own.or_else(|| people.iter().find(|p| p.id == owner_id).cloned()) else {
        return Response::error("Twitch did not answer. Try again in a minute.", 502);
    };
    let Some(member) = people.iter().find(|p| p.login == login).cloned() else {
        return Response::error(format!("No Twitch account is called {login}"), 404);
    };
    if member.id == owner_id {
        return Response::error("You own this channel already", 400);
    }
    put(
        env,
        TeamPut {
            channel: key.into(),
            platform: "twitch".into(),
            team_id: None,
            owner,
            member,
            role: body.role,
        },
    )
    .await
}

async fn put(env: &Env, t: TeamPut) -> Result<Response> {
    let mut res = auth::post(&directory(env)?, "/team/put", &t).await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    apply(env, res.json().await?, false).await?;
    list(env, &t.channel).await
}

fn target(key: &str, id: &str) -> Option<TeamRemove> {
    // Legacy membership URLs use a bare Twitch user ID.
    let (platform, id) = id.split_once(':').unwrap_or(("twitch", id));
    if !crate::valid_key(&format!("{platform}:{id}")) {
        return None;
    }
    Some(TeamRemove {
        channel: key.into(),
        platform: platform.into(),
        id: id.into(),
    })
}

pub async fn role(mut req: Request, env: &Env, key: &str, id: &str) -> Result<Response> {
    let Some(member) = target(key, id) else {
        return Response::error("No such member", 404);
    };
    let Ok(body) = req.json::<RoleRequest>().await else {
        return Response::error("Pick a role", 400);
    };
    let mut res = auth::post(
        &directory(env)?,
        "/team/role",
        &TeamRole {
            member,
            role: body.role,
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    apply(env, res.json().await?, false).await?;
    list(env, key).await
}

pub async fn remove(env: &Env, key: &str, id: &str) -> Result<Response> {
    let Some(member) = target(key, id) else {
        return Response::error("No such member", 404);
    };
    let mut res = auth::post(&directory(env)?, "/team/remove", &member).await?;
    if res.status_code() != 200 {
        return Ok(res);
    }
    apply(env, res.json().await?, true).await?;
    list(env, key).await
}

/// At sign in: copy the channels this person helps run into their account.
pub async fn sync(env: &Env, account_id: &str, person: Person, platform: &str) -> Result<()> {
    let mut res = auth::post(
        &directory(env)?,
        "/team/sign-in",
        &crate::account::TeamSignIn {
            person,
            platform: platform.into(),
            account_id: account_id.into(),
        },
    )
    .await?;
    if res.status_code() != 200 {
        return Err(Error::RustError(format!(
            "listing teams answered {}",
            res.status_code()
        )));
    }
    let list: Vec<Membership> = res.json().await?;
    let res = auth::post(&auth::account(env, account_id)?, "/memberships/sync", &list).await?;
    if res.status_code() >= 300 {
        return Err(Error::RustError(format!(
            "saving teams answered {}",
            res.status_code()
        )));
    }
    Ok(())
}
