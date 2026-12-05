//! TikTok, through Login Kit and the Display API.
//!
//! TikTok's official API has no access to LIVE: no chat, gifts, follows
//! during a live or live status (checked against developers.tiktok.com,
//! December 2026). Sylva does not scrape TikTok's site to get them. So a
//! linked TikTok account is a verified link on the streamer's pages, with
//! their picture, handle and follower count.

use serde_json::Value;

use crate::platforms::form;

pub const AUTH_URL: &str = "https://www.tiktok.com/v2/auth/authorize/";
pub const TOKEN_URL: &str = "https://open.tiktokapis.com/v2/oauth/token/";
pub const REVOKE_URL: &str = "https://open.tiktokapis.com/v2/oauth/revoke/";
pub const USER_URL: &str = "https://open.tiktokapis.com/v2/user/info/";
pub const SCOPES: &str = "user.info.basic,user.info.profile,user.info.stats";
pub const USER_FIELDS: &str =
    "open_id,avatar_url,display_name,username,profile_deep_link,follower_count,is_verified";

/// The TikTok page that asks the streamer to link their account.
pub fn authorize_url(client_key: &str, redirect_uri: &str, state: &str) -> String {
    format!(
        "{AUTH_URL}?{}",
        form(&[
            ("client_key", client_key),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("redirect_uri", redirect_uri),
            ("state", state),
        ])
    )
}

/// The profile in a `/v2/user/info/` answer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Profile {
    pub open_id: String,
    pub username: String,
    pub name: String,
    pub avatar: String,
    pub followers: Option<u64>,
}

pub fn profile(v: &Value) -> Option<Profile> {
    let u = &v["data"]["user"];
    let open_id = u["open_id"].as_str().filter(|s| !s.is_empty())?.to_string();
    let s = |k: &str| u[k].as_str().unwrap_or_default().to_string();
    Some(Profile {
        username: s("username"),
        name: if s("display_name").is_empty() {
            s("username")
        } else {
            s("display_name")
        },
        avatar: s("avatar_url"),
        followers: u["follower_count"].as_u64(),
        open_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_profile() {
        let v = json!({ "data": { "user": { "open_id": "o1", "username": "haruxee",
            "display_name": "Haru", "avatar_url": "https://p", "follower_count": 1200 } },
            "error": { "code": "ok" } });
        let p = profile(&v).unwrap();
        assert_eq!(p.open_id, "o1");
        assert_eq!(p.username, "haruxee");
        assert_eq!(p.followers, Some(1200));
        assert!(profile(&json!({ "data": {} })).is_none());
        let u = authorize_url("ck", "https://s/cb", "st");
        assert!(u.starts_with("https://www.tiktok.com/v2/auth/authorize/?client_key=ck"));
        assert!(u.contains("user.info.stats"));
    }
}
