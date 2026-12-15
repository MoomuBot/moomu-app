//! Chat assets indexed by service and account ID. Numeric IDs used by Kick
//! and Twitch can coincide. A link on one platform never supplies a different
//! platform's badges or local emotes.

mod youtube;

use futures_util::future::{join, join3};
use moomu_core::Platform;
use std::cell::RefCell;
use std::collections::HashMap;

use serde_json::{json, Map, Value};
use worker::*;

use crate::twitch_api::App;

const KEEP_MS: f64 = 3_600_000.0;
const MAX_CACHED: usize = 64;

thread_local! {
    static CACHE: RefCell<HashMap<String, (String, f64)>> = RefCell::new(HashMap::new());
}

/// Ids go into image links, so only plain ones are kept.
fn plain(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

async fn get_json(url: &str) -> Value {
    let Ok(mut res) = Fetch::Url(match Url::parse(url) {
        Ok(u) => u,
        Err(_) => return Value::Null,
    })
    .send()
    .await
    else {
        return Value::Null;
    };
    if res.status_code() != 200 {
        return Value::Null;
    }
    res.json().await.unwrap_or(Value::Null)
}

fn emote(
    out: &mut Map<String, Value>,
    code: Option<&str>,
    provider: &str,
    id: &str,
    urls: [String; 3],
) {
    let Some(code) = code else { return };
    if code.is_empty() || code.len() > 100 || !plain(id) {
        return;
    }
    out.insert(
        code.to_string(),
        json!({ "provider": provider, "id": id, "urls": { "1": urls[0], "2": urls[1], "4": urls[2] } }),
    );
}

fn bttv(out: &mut Map<String, Value>, list: &Value) {
    for e in list.as_array().into_iter().flatten() {
        let id = e["id"].as_str().unwrap_or_default();
        let u = |s: &str| format!("https://cdn.betterttv.net/emote/{id}/{s}.webp");
        emote(
            out,
            e["code"].as_str(),
            "bttv",
            id,
            [u("1x"), u("2x"), u("3x")],
        );
    }
}

fn ffz(out: &mut Map<String, Value>, list: &Value) {
    for e in list.as_array().into_iter().flatten() {
        let id = match &e["id"] {
            Value::Number(n) => n.to_string(),
            v => v.as_str().unwrap_or_default().to_string(),
        };
        let u = |s: &str| format!("https://cdn.frankerfacez.com/emote/{id}/{s}");
        emote(
            out,
            e["code"].as_str(),
            "ffz",
            &id,
            [u("1"), u("2"), u("4")],
        );
    }
}

fn seventv(out: &mut Map<String, Value>, list: &Value) {
    for e in list.as_array().into_iter().flatten() {
        let id = e["id"].as_str().unwrap_or_default();
        let u = |s: &str| format!("https://cdn.7tv.app/emote/{id}/{s}.webp");
        emote(
            out,
            e["name"].as_str(),
            "7tv",
            id,
            [u("1x"), u("2x"), u("4x")],
        );
    }
}

fn badges(out: &mut Map<String, Value>, v: &Value) {
    for set in v["data"].as_array().into_iter().flatten() {
        let set_id = set["set_id"].as_str().unwrap_or_default();
        for ver in set["versions"].as_array().into_iter().flatten() {
            let id = ver["id"].as_str().unwrap_or_default();
            let url = ver["image_url_4x"]
                .as_str()
                .or(ver["image_url_2x"].as_str())
                .or(ver["image_url_1x"].as_str());
            if let Some(url) = url.filter(|u| u.starts_with("https://")) {
                out.insert(format!("{set_id}/{id}"), Value::String(url.to_string()));
            }
        }
    }
}

async fn twitch_badges(env: &Env, channel: &str) -> Map<String, Value> {
    let mut out = Map::new();
    if let Ok(app) = App::new(env).await {
        let path = format!("/chat/badges?broadcaster_id={channel}");
        let (global, channel) = join(
            app.helix(Method::Get, "/chat/badges/global", None),
            app.helix(Method::Get, &path, None),
        )
        .await;
        for res in [global, channel] {
            if let Ok((200, data)) = res {
                badges(&mut out, &data);
            }
        }
    }
    out
}

pub(crate) fn youtube_image(id: &str) -> Option<String> {
    youtube::CODES
        .iter()
        .find(|(code, _)| code.trim_matches(':') == id)
        .map(|(_, key)| youtube::image(key, 48))
}

fn add_youtube(out: &mut Map<String, Value>) {
    for &(code, key) in youtube::CODES {
        emote(
            out,
            Some(code),
            "youtube",
            code.trim_matches(':'),
            [24, 48, 96].map(|size| youtube::image(key, size)),
        );
    }
}

async fn extensions(p: Platform, user_id: &str) -> Map<String, Value> {
    let mut e = Map::new();
    let base = "https://api.betterttv.net/3/cached";
    let better = format!("{base}/users/{}/{user_id}", p.as_str());
    let seven = format!("https://7tv.io/v3/users/{}/{user_id}", p.as_str());
    let global = format!("{base}/emotes/global");
    let ffz_user = format!("{base}/frankerfacez/users/twitch/{user_id}");
    let ffz_global = format!("{base}/frankerfacez/emotes/global");
    // Follow the same provider mapping as Moomu Chat. Independent
    // requests can overlap, but merge globals before channel overrides.
    let ((b_global, s_global), (b_user, s_user), (f_global, f_user)) = join3(
        join(
            get_json(&global),
            get_json("https://7tv.io/v3/emote-sets/global"),
        ),
        async {
            match p {
                Platform::Twitch => join(get_json(&better), get_json(&seven)).await,
                Platform::Kick => (Value::Null, get_json(&seven).await),
                Platform::Youtube => (get_json(&better).await, Value::Null),
                _ => (Value::Null, Value::Null),
            }
        },
        async {
            if p == Platform::Twitch {
                join(get_json(&ffz_global), get_json(&ffz_user)).await
            } else {
                (Value::Null, Value::Null)
            }
        },
    )
    .await;
    ffz(&mut e, &f_global);
    bttv(&mut e, &b_global);
    seventv(&mut e, &s_global["emotes"]);
    ffz(&mut e, &f_user);
    bttv(&mut e, &b_user["sharedEmotes"]);
    bttv(&mut e, &b_user["channelEmotes"]);
    seventv(&mut e, &s_user["emote_set"]["emotes"]);
    if p == Platform::Youtube {
        add_youtube(&mut e);
    }
    e
}

async fn assets(env: &Env, key: &str, p: Platform, user_id: &str) -> String {
    let now = Date::now().as_millis() as f64;
    if let Some(body) = CACHE.with(|c| {
        c.borrow()
            .get(key)
            .filter(|(_, at)| now - at < KEEP_MS)
            .map(|(b, _)| b.clone())
    }) {
        return body;
    }
    let (badges, emotes) = join(
        async {
            if p == Platform::Twitch {
                twitch_badges(env, user_id).await
            } else {
                Map::new()
            }
        },
        extensions(p, user_id),
    )
    .await;
    let body = json!({"badges":badges,"emotes":emotes}).to_string();
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() >= MAX_CACHED {
            c.retain(|_, (_, at)| now - *at < KEEP_MS);
            if c.len() >= MAX_CACHED {
                if let Some(oldest) = c
                    .iter()
                    .min_by(|(_, (_, a)), (_, (_, b))| a.total_cmp(b))
                    .map(|(k, _)| k.clone())
                {
                    c.remove(&oldest);
                }
            }
        }
        c.insert(key.to_owned(), (body.clone(), now));
    });
    body
}

pub(crate) async fn build_for(env: &Env, platform: Platform, user_id: &str) -> Value {
    let key = format!("{}:{user_id}", platform.as_str());
    if !crate::valid_key(&key) {
        return Value::Null;
    }
    serde_json::from_str(&assets(env, &key, platform, user_id).await).unwrap_or_default()
}

/// `GET /v1/chat-assets/{key}`.
pub async fn chat_assets(env: &Env, key: &str) -> Result<Response> {
    let Some((p, user_id)) = key
        .split_once(':')
        .and_then(|(s, id)| Platform::parse(s).map(|p| (p, id)))
    else {
        return Response::error("Unknown channel", 404);
    };
    let mut res = Response::ok(assets(env, key, p, user_id).await)?;
    let h = res.headers_mut();
    h.set("Content-Type", "application/json")?;
    h.set("Cache-Control", "public, max-age=3600")?;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn youtube_shortcuts_use_known_native_images_and_override_extensions() {
        let mut map = Map::new();
        map.insert(":yt:".into(), json!({"provider":"bttv"}));
        add_youtube(&mut map);
        assert_eq!(map.len(), youtube::CODES.len());
        for (name, v) in map {
            assert_eq!(v["provider"], "youtube");
            let id = v["id"].as_str().unwrap();
            assert_eq!(name, format!(":{id}:"));
            assert_eq!(youtube_image(id).as_deref(), v["urls"]["2"].as_str());
        }
        assert!(youtube_image("not_an_emote").is_none());
    }
}
