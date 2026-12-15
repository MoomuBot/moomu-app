//! Tokens for the extra permissions a streamer gives one feature at a time
//! (`moomu_core::auth::GRANTS`), such as moderation. The channel finds its
//! owner's account, opens the sealed grant, refreshes it when it runs out and
//! saves the refreshed one back, sealed. Plain tokens live only in memory.

use moomu_core::auth::{can_moderate, has_grant, CLIP_SCOPE};
use serde::Serialize;
use worker::*;

use crate::account::{Grant, Lookup};
use crate::channel::ChannelDo;
use crate::twitch_api;

/// Whether Moomu has a feature's permission for this channel.
#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Moomu has the scopes and a working token.
    Ok,
    /// The streamer has not allowed moderation yet.
    Missing,
    /// They had, but Twitch no longer accepts the token. Allowing again fixes it.
    Expired,
    /// MoomuBot moderates, and it is not a moderator in this chat yet.
    NotMod,
    /// MoomuBot has not given Moomu its moderation permission yet.
    BotMissing,
}

/// Where MoomuBot's own permission is kept, sealed like a streamer's grant.
pub(crate) const BOT_ACCOUNT: &str = "moomu-bot";
pub(crate) const BOT_PURPOSE: &str = "bot";
/// The cache name for whichever token moderates this channel.
const MOD_CACHE: &str = "moderation";

/// Whether this Twitch id runs Moomu: one of the Worker var
/// `MOOMU_OPERATOR_IDS` (comma separated).
pub(crate) fn is_operator_id(env: &Env, twitch_id: &str) -> bool {
    !twitch_id.is_empty()
        && env
            .var("MOOMU_OPERATOR_IDS")
            .map(|v| v.to_string().split(',').any(|id| id.trim() == twitch_id))
            .unwrap_or(false)
}

pub(crate) enum Token {
    Ok(String),
    No(Permission),
}

impl ChannelDo {
    fn grant_key(&self, purpose: &str) -> Option<Grant> {
        Some(Grant {
            purpose: purpose.into(),
            platform: "twitch".into(),
            platform_user_id: self.broadcaster_id()?,
            scopes: Vec::new(),
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at: 0,
        })
    }

    async fn owner_account(&self) -> Result<Option<Stub>> {
        let Some(id) = self.broadcaster_id() else {
            return Ok(None);
        };
        let dir = self
            .env
            .durable_object("DIRECTORY")?
            .get_by_name("directory")?;
        let mut res = crate::auth::post(
            &dir,
            "/lookup",
            &Lookup {
                platform: "twitch".into(),
                platform_user_id: id,
            },
        )
        .await?;
        if res.status_code() != 200 {
            return Ok(None);
        }
        let v: serde_json::Value = res.json().await?;
        let Some(account) = v["accountId"].as_str() else {
            return Ok(None);
        };
        Ok(Some(crate::auth::account(&self.env, account)?))
    }

    /// The streamer's token for `purpose` (see `moomu_core::auth::GRANTS`),
    /// refreshed when needed.
    pub(crate) async fn user_token(&self, purpose: &str) -> Result<Token> {
        if let Some(t) = self.cached_token(purpose) {
            return Ok(Token::Ok(t));
        }
        let (Some(account), Some(key)) = (self.owner_account().await?, self.grant_key(purpose))
        else {
            return Ok(Token::No(Permission::Missing));
        };
        self.sealed_token(
            purpose,
            &account,
            key,
            |s| has_grant(purpose, s),
            Permission::Missing,
            false,
        )
        .await
    }

    /// A working Twitch token for Moomu Chat and Moomu Control, from the
    /// streamer's `apps` grant, and when Moomu stops using it (Unix ms).
    /// Moomu renews it with its own client secret, one renewal at a time, so
    /// the apps never hold a Twitch refresh token and never sign in to Twitch.
    /// `fresh` says the app's copy was refused: Moomu asks Twitch whether its
    /// own copy still works and renews it only when it does not.
    pub(crate) async fn app_token(
        &self,
        fresh: bool,
    ) -> Result<std::result::Result<(String, i64), Permission>> {
        const PURPOSE: &str = "apps";
        let expiry = |this: &Self| {
            this.tokens
                .borrow()
                .get(PURPOSE)
                .map(|(_, e)| *e)
                .unwrap_or(0)
        };
        if fresh {
            self.forget_token(PURPOSE);
        }
        let (Some(account), Some(key)) = (self.owner_account().await?, self.grant_key(PURPOSE))
        else {
            return Ok(Err(Permission::Missing));
        };
        let enough = |s: &[String]| has_grant(PURPOSE, s);
        let token = match self
            .sealed_token(
                PURPOSE,
                &account,
                key.clone(),
                enough,
                Permission::Missing,
                false,
            )
            .await?
        {
            Token::Ok(t) => t,
            Token::No(p) => return Ok(Err(p)),
        };
        if !fresh {
            return Ok(Ok((token, expiry(self))));
        }
        self.twitch_auth_available()?;
        if let Some(validated) =
            self.twitch_auth_result(twitch_api::check_token(&self.env, &token).await)?
        {
            if validated.user_id != key.platform_user_id
                || self.broadcaster_id().as_deref() != Some(&validated.user_id)
                || validated.client_id != self.var("TWITCH_CLIENT_ID").unwrap_or_default()
                || !enough(&validated.scopes)
            {
                self.forget_token(PURPOSE);
                return Ok(Err(Permission::Missing));
            }
            return Ok(Ok((token, expiry(self))));
        }
        self.forget_token(PURPOSE);
        Ok(
            match self
                .sealed_token(PURPOSE, &account, key, enough, Permission::Missing, true)
                .await?
            {
                Token::Ok(t) => Ok((t, expiry(self))),
                Token::No(p) => Err(p),
            },
        )
    }

    /// Who moderates this chat: MoomuBot, or the streamer only when Moomu
    /// has no shared bot account at all.
    pub(crate) fn moderator_id(&self) -> String {
        let broadcaster = self.broadcaster_id().unwrap_or_default();
        crate::bot::sender(&self.env, &broadcaster).id
    }

    /// Whether this channel belongs to whoever runs Moomu: the Twitch ids in
    /// the Worker var `MOOMU_OPERATOR_IDS` (comma separated).
    pub(crate) fn is_operator(&self) -> bool {
        self.broadcaster_id()
            .is_some_and(|me| is_operator_id(&self.env, &me))
    }

    /// The Twitch login of the shared bot, for "/mod <login>" hints: the
    /// connected bot's, else the Worker var MOOMU_BOT_LOGIN, else MoomuBot's.
    pub(crate) fn bot_login(&self) -> String {
        let broadcaster = self.broadcaster_id().unwrap_or_default();
        crate::bot::sender(&self.env, &broadcaster)
            .login
            .unwrap_or_else(|| "moomubot".into())
    }

    fn bot_moderates(&self) -> Option<String> {
        let broadcaster = self.broadcaster_id()?;
        let s = crate::bot::sender(&self.env, &broadcaster);
        (s.kind == "moomu").then_some(s.id)
    }

    /// The token moderation acts with: MoomuBot's own, so deletes, timeouts
    /// and bans show as the bot and never as the streamer.
    pub(crate) async fn mod_token(&self) -> Result<Token> {
        let Some(bot) = self.bot_moderates() else {
            return self.user_token(MOD_CACHE).await;
        };
        // Cached per bot account, so switching the bot never acts with the
        // old one's token.
        let cache = format!("{MOD_CACHE}:{bot}");
        if let Some(t) = self.cached_token(&cache) {
            return Ok(Token::Ok(t));
        }
        let account = crate::auth::account(&self.env, BOT_ACCOUNT)?;
        let key = Grant {
            purpose: BOT_PURPOSE.into(),
            platform: "twitch".into(),
            platform_user_id: bot,
            scopes: Vec::new(),
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at: 0,
        };
        self.sealed_token(
            &cache,
            &account,
            key,
            can_moderate,
            Permission::BotMissing,
            false,
        )
        .await
    }

    /// MoomuBot's token for making clips, when the bot approved `clips:edit`.
    /// `None` without a shared bot or that approval: the streamer's own
    /// permission makes the clip then.
    pub(crate) async fn bot_clip_token(&self) -> Result<Option<String>> {
        let Some(bot) = self.bot_moderates() else {
            return Ok(None);
        };
        let cache = format!("clips:{bot}");
        if let Some(t) = self.cached_token(&cache) {
            return Ok(Some(t));
        }
        let account = crate::auth::account(&self.env, BOT_ACCOUNT)?;
        let key = Grant {
            purpose: BOT_PURPOSE.into(),
            platform: "twitch".into(),
            platform_user_id: bot,
            scopes: Vec::new(),
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at: 0,
        };
        let token = self
            .sealed_token(
                &cache,
                &account,
                key,
                |s| s.iter().any(|x| x == CLIP_SCOPE),
                Permission::BotMissing,
                false,
            )
            .await?;
        Ok(match token {
            Token::Ok(t) => Some(t),
            Token::No(_) => None,
        })
    }

    /// Whether moderation works here, for the dashboard. With MoomuBot that
    /// also means the bot is one of the channel's moderators.
    pub(crate) async fn mod_permission(&self) -> Result<Permission> {
        let token = match self.mod_token().await? {
            Token::Ok(t) => t,
            Token::No(p) => return Ok(p),
        };
        let (Some(bot), Some(broadcaster)) = (self.bot_moderates(), self.broadcaster_id()) else {
            return Ok(Permission::Ok);
        };
        // Reading the chatter list needs the bot to be a moderator here.
        let (status, _) = twitch_api::App::user(&self.env, &token)?
            .helix(
                Method::Get,
                &format!("/chat/chatters?broadcaster_id={broadcaster}&moderator_id={bot}&first=1"),
                None,
            )
            .await?;
        Ok(match status {
            403 => Permission::NotMod,
            401 => {
                self.forget_token(MOD_CACHE);
                Permission::BotMissing
            }
            _ => Permission::Ok,
        })
    }

    fn cached_token(&self, cache: &str) -> Option<String> {
        let now = Date::now().as_millis() as i64;
        self.tokens
            .borrow()
            .get(cache)
            .filter(|(_, expires)| *expires > now)
            .map(|(t, _)| t.clone())
    }

    /// Open a sealed grant from `account`, refreshing it with Twitch and
    /// saving it back when it ran out, or right away with `force`. One
    /// refresh of a grant runs at a time: a request that comes in meanwhile
    /// waits for it and uses the new token.
    async fn sealed_token(
        &self,
        cache: &str,
        account: &Stub,
        key: Grant,
        enough: impl Fn(&[String]) -> bool,
        missing: Permission,
        force: bool,
    ) -> Result<Token> {
        let owner = (missing != Permission::BotMissing).then(|| key.platform_user_id.clone());
        let result = self
            .read_grant(cache, account, key, enough, missing, force)
            .await?;
        if let Some(id) = owner {
            if self.broadcaster_id().as_deref() != Some(&id) {
                self.forget_token(cache);
                return Ok(Token::No(Permission::Missing));
            }
            if matches!(result, Token::Ok(_)) {
                self.observe_twitch_grant(cache, None)?;
            }
        }
        Ok(result)
    }

    async fn read_grant(
        &self,
        cache: &str,
        account: &Stub,
        key: Grant,
        enough: impl Fn(&[String]) -> bool,
        missing: Permission,
        force: bool,
    ) -> Result<Token> {
        let waited = crate::util::wait_turn(&self.refreshing, cache).await;
        if self.refreshing.borrow().contains(cache) {
            return Err(Error::RustError(
                "Twitch sign-in refresh is still in progress".into(),
            ));
        }
        if waited && !force {
            if let Some(t) = self.cached_token(cache) {
                return Ok(Token::Ok(t));
            }
        }
        let _turn = crate::util::Turn::take(&self.refreshing, cache);
        let now = Date::now().as_millis() as i64;
        let mut res = crate::auth::post(account, "/grant", &key).await?;
        if res.status_code() == 404 {
            return Ok(Token::No(missing));
        }
        if res.status_code() != 200 {
            return Err(Error::RustError(
                "Could not check Twitch permissions".into(),
            ));
        }
        let grant: Grant = res.json().await?;
        if !enough(&grant.scopes) {
            return Ok(Token::No(missing));
        }
        // Twitch can revoke a grant before its stated expiry. Remember only a
        // fingerprint of that sealed grant, so subsequent calls cannot serve
        // the rejected token or repeatedly attempt to rotate it. A new grant
        // is immediately eligible without another API probe.
        let fingerprint = moomu_core::auth::hash_secret(&grant.refresh_token);
        if missing != Permission::BotMissing && self.rejected_grant(cache, &fingerprint)? {
            return Ok(Token::No(Permission::Expired));
        }
        let keys = crate::util::SealKeys::from_env(&self.env)?;
        // A minute of margin, so a call never starts with a token about to lapse.
        if grant.expires_at > now + 60_000 && !(force && !waited) {
            if let Some(token) = keys.open(&grant.access_token) {
                self.tokens.borrow_mut().insert(
                    cache.to_string(),
                    (token.clone(), grant.expires_at - 60_000),
                );
                return Ok(Token::Ok(token));
            }
        }
        let expired = if missing == Permission::BotMissing {
            Permission::BotMissing
        } else {
            Permission::Expired
        };
        let refused = || -> Result<Token> {
            if expired == Permission::Expired
                && self.broadcaster_id().as_deref() == Some(&key.platform_user_id)
            {
                self.observe_twitch_grant(cache, Some(fingerprint))?;
            }
            Ok(Token::No(expired))
        };
        let Some(refresh) = keys.open(&grant.refresh_token) else {
            if grant.refresh_token.is_empty() {
                return refused();
            }
            return Err(Error::RustError(
                "Could not read the saved Twitch grant".into(),
            ));
        };
        let answer = if missing == Permission::BotMissing {
            match twitch_api::refresh(&self.env, &refresh).await? {
                twitch_api::AuthReply::Accepted(tokens) => Some(tokens),
                twitch_api::AuthReply::Refused => None,
                twitch_api::AuthReply::Unavailable(_) => {
                    return Err(Error::RustError(
                        "Twitch bot sign-in is temporarily unavailable".into(),
                    ))
                }
            }
        } else {
            self.twitch_auth_available()?;
            self.twitch_auth_result(twitch_api::refresh(&self.env, &refresh).await)?
        };
        let Some(fresh) = answer else {
            // Twitch refused. A request running at the same time may have just
            // swapped in a new pair, so look again before calling it revoked.
            if let Ok(mut again) = crate::auth::post(account, "/grant", &key).await {
                if again.status_code() == 200 {
                    if let Ok(g) = again.json::<Grant>().await {
                        if g.refresh_token != grant.refresh_token
                            && enough(&g.scopes)
                            && g.expires_at > now + 60_000
                        {
                            if let Some(token) = keys.open(&g.access_token) {
                                self.tokens.borrow_mut().insert(
                                    cache.to_string(),
                                    (token.clone(), g.expires_at - 60_000),
                                );
                                return Ok(Token::Ok(token));
                            }
                        }
                    }
                }
            }
            return refused();
        };
        let expires_at = now + fresh.expires_in * 1000;
        let refresh_token = if fresh.refresh_token.is_empty() {
            refresh
        } else {
            fresh.refresh_token
        };
        let saved = crate::auth::post(
            account,
            "/grant/save",
            &Grant {
                access_token: keys.seal(&fresh.access_token)?,
                refresh_token: keys.seal(&refresh_token)?,
                expires_at,
                scopes: grant.scopes,
                ..key
            },
        )
        .await?;
        if !(200..300).contains(&saved.status_code()) {
            return Err(Error::RustError(
                "Could not save the refreshed Twitch permission".into(),
            ));
        }
        self.tokens.borrow_mut().insert(
            cache.to_string(),
            (fresh.access_token.clone(), expires_at - 60_000),
        );
        Ok(Token::Ok(fresh.access_token))
    }

    /// Drop a cached token, such as after Twitch refused it.
    pub(crate) fn forget_token(&self, purpose: &str) {
        let bot_cache = format!("{purpose}:");
        self.tokens
            .borrow_mut()
            .retain(|k, _| k != purpose && !k.starts_with(&bot_cache));
    }
}

/// Why moderation cannot act, in words for chat and the dashboard.
pub(crate) fn mod_words(p: Permission, login: &str) -> String {
    match p {
        Permission::Expired => "Twitch needs the streamer to allow Moomu to moderate again. The button is at the top of Moomu's dashboard.",
        Permission::BotMissing => "MoomuBot is not set up to moderate yet.",
        Permission::NotMod => return format!("MoomuBot is not a moderator here. Type /mod {login} in chat."),
        _ => "Moomu is not allowed to moderate yet. Allow moderation on the Moderation page.",
    }
    .into()
}

impl ChannelDo {
    /// Why moderation cannot act, with the one-tap link when Moomu knows its
    /// own address.
    pub(crate) fn mod_words(&self, p: Permission) -> String {
        let link = self.site().ok().flatten();
        match (p, link) {
            (Permission::Expired, Some(site)) => format!(
                "Twitch needs the streamer to allow Moomu to moderate again. One tap fixes it: {}",
                reconnect_url(&site, "moderation")
            ),
            (Permission::Missing, Some(site)) => format!(
                "Moomu is not allowed to moderate yet. Allow moderation in one tap: {}",
                reconnect_url(&site, "moderation")
            ),
            (p, _) => mod_words(p, &self.bot_login()),
        }
    }

    /// Every extra permission's state, for the notice at the top of the
    /// dashboard and for `/app/reconnect`. Moderation reports only the token,
    /// with no call to Twitch, so this stays cheap enough for every page.
    pub(crate) async fn grant_states(&self) -> Result<serde_json::Value> {
        let state = |t: Token| match t {
            Token::Ok(_) => Permission::Ok,
            Token::No(p) => p,
        };
        Ok(serde_json::json!({
            "commands": state(self.user_token("commands").await?),
            "moderation": state(self.mod_token().await?),
            "loyalty": state(self.user_token("loyalty").await?),
            "alerts": state(self.user_token("alerts").await?),
            "apps": state(self.user_token("apps").await?),
            "redeems": state(self.user_token("redeems").await?),
        }))
    }
}

/// The page that sends the streamer to Twitch for `purpose` and back, the
/// link chat replies give.
pub(crate) fn reconnect_url(site: &str, purpose: &str) -> String {
    format!("{site}/app/reconnect?for={purpose}")
}

/// Twitch's refusal of a moderation call, in words. A 403 means the bot is
/// not one of the channel's moderators.
pub(crate) fn mod_refusal(status: u16, v: &serde_json::Value, login: &str) -> String {
    if status == 403 {
        return mod_words(Permission::NotMod, login);
    }
    format!(
        "Twitch said no: {}",
        v["message"].as_str().unwrap_or("no reason given")
    )
}
