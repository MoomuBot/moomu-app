//! Local observations only. Reading checks must never spend API quota,
//! rotate a grant, subscribe to events or send a test message.
use super::*;

pub(super) const KICK_EVENTS: &str = "connection:kick:events";
pub(super) const KICK_API: &str = "connection:kick:api";
const TWITCH_EXPIRED: &str = "connection:twitch:expired";

pub(super) fn renewal_key(p: Platform) -> String {
    format!("connection:{}:renewal", p.as_str())
}

struct Check {
    state: &'static str,
    detail: String,
    retry_at: Option<i64>,
    pause_scope: Option<&'static str>,
    action: Option<&'static str>,
}

impl Check {
    fn new(state: &'static str, detail: impl Into<String>, action: Option<&'static str>) -> Self {
        Self {
            state,
            detail: detail.into(),
            retry_at: None,
            pause_scope: None,
            action,
        }
    }

    fn paused(scope: &'static str, detail: &'static str, until: i64) -> Self {
        Self {
            retry_at: Some(until),
            pause_scope: Some(scope),
            ..Self::new("paused", detail, None)
        }
    }
}

impl ChannelDo {
    pub(crate) fn twitch_auth_available(&self) -> Result<()> {
        if self.retry_at(&renewal_key(Platform::Twitch))? > now() {
            return Err(Error::RustError(
                "Twitch sign-in is temporarily paused".into(),
            ));
        }
        Ok(())
    }

    pub(crate) fn twitch_auth_result<T>(
        &self,
        answer: Result<crate::twitch_api::AuthReply<T>>,
    ) -> Result<Option<T>> {
        use crate::twitch_api::AuthReply;
        let p = Platform::Twitch;
        let key = renewal_key(p);
        match answer {
            Ok(AuthReply::Accepted(value)) => {
                self.connection_recovered(p, &key)?;
                Ok(Some(value))
            }
            Ok(AuthReply::Refused) => Ok(None),
            failure => {
                let delay = if let Ok(AuthReply::Unavailable(retry)) = failure {
                    retry
                } else {
                    0
                };
                self.defer_connection(p, &key, delay)?;
                Err(Error::RustError(
                    "Twitch sign-in is temporarily unavailable".into(),
                ))
            }
        }
    }

    pub(super) fn retry_at(&self, key: &str) -> Result<i64> {
        Ok(self
            .config(key)?
            .and_then(|s| s.parse().ok())
            .unwrap_or_default())
    }

    // Leave the elapsed deadline in place until an actual success. This
    // distinguishes "retry allowed" from "recovered" and keeps a series of
    // failed attempts from flooding history.
    pub(super) fn defer_connection(&self, p: Platform, key: &str, delay: i64) -> Result<()> {
        let old = self.retry_at(key)?;
        let until = now().saturating_add(delay.max(30_000));
        if until > old {
            self.set_config(key, &until.to_string())?;
        }
        if old == 0 {
            let (label, detail) = match key {
                KICK_EVENTS => ("Kick events need a check", "Some events may be missing. Choose Check again in Connections when the pause ends."),
                KICK_API => ("Kick requests paused", "Kick asked Moomu to wait. New requests can resume after the pause."),
                _ => ("Sign-in refresh paused", "Moomu kept the connection and will try again when it is next needed after the pause."),
            };
            self.connection_diagnostic(p, false, label, detail);
        }
        Ok(())
    }

    pub(super) fn connection_recovered(&self, p: Platform, key: &str) -> Result<()> {
        if self.retry_at(key)? > 0 {
            self.set_config(key, "")?;
            let (label, detail) = match key {
                KICK_EVENTS => (
                    "Kick events restored",
                    "Kick confirmed the event subscriptions for this channel.",
                ),
                KICK_API => ("Kick requests resumed", "Kick accepted a new request."),
                _ => ("Sign-in refreshed", "Moomu renewed access to this account."),
            };
            self.connection_diagnostic(p, true, label, detail);
        }
        Ok(())
    }

    pub(super) fn same_link(&self, old: &LinkedAccount) -> Result<bool> {
        Ok(self
            .linked(old.platform)?
            .is_some_and(|a| a.id == old.id && a.linked_at == old.linked_at))
    }

    pub(super) async fn kick_request(
        &self,
        method: Method,
        url: &str,
        token: &str,
        body: Option<&Value>,
    ) -> Result<Option<ApiReply>> {
        let deadline = self.retry_at(KICK_API)?;
        let at = now();
        if deadline > at {
            return Ok(Some(ApiReply {
                status: 429,
                body: Value::Null,
                retry_after_ms: deadline - at,
            }));
        }
        let reply = call_with_headers(method, url, token, body).await;
        if let Some(r) = &reply {
            if r.status == 429 || (r.status == 503 && r.retry_after_ms > 0) {
                self.defer_connection(Platform::Kick, KICK_API, r.retry_after_ms)?;
            } else if (200..300).contains(&r.status)
                && deadline > 0
                && self.retry_at(KICK_API)? == deadline
            {
                self.connection_recovered(Platform::Kick, KICK_API)?;
            }
        }
        Ok(reply)
    }

    pub(super) fn accept_link(&self, a: &LinkedAccount, tokens: &Tokens) -> Result<()> {
        let p = a.platform;
        let previous = self.linked(p)?;
        self.save_tokens(p, tokens)?;
        self.save_link(a)?;
        if previous.as_ref().is_some_and(|old| old.id == a.id) {
            self.connection_recovered(p, &renewal_key(p))?;
            if previous.is_some_and(|old| old.needs_relink) {
                self.connection_diagnostic(
                    p,
                    true,
                    "Account reconnected",
                    "The owner granted access again.",
                );
            }
        } else {
            self.set_config(&renewal_key(p), "")?;
            if p == Platform::Kick {
                self.set_config(KICK_EVENTS, "")?;
            }
        }
        Ok(())
    }

    fn expired_grants(&self) -> Result<std::collections::BTreeMap<String, String>> {
        Ok(self
            .config(TWITCH_EXPIRED)?
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(super) fn clear_twitch_grants(&self) -> Result<()> {
        self.tokens.borrow_mut().clear();
        self.set_config(&renewal_key(Platform::Twitch), "")?;
        self.set_config(TWITCH_EXPIRED, "")
    }

    /// Twitch grants belong to separate features. A missing optional grant
    /// isn't a failure and the shared bot's grants aren't the owner's.
    pub(crate) fn rejected_grant(&self, purpose: &str, fingerprint: &str) -> Result<bool> {
        Ok(self
            .expired_grants()?
            .get(purpose)
            .is_some_and(|v| v == fingerprint))
    }

    pub(crate) fn observe_twitch_grant(
        &self,
        purpose: &str,
        rejected: Option<String>,
    ) -> Result<()> {
        let mut grants = self.expired_grants()?;
        if grants.get(purpose) == rejected.as_ref() {
            return Ok(());
        }
        let was_healthy = grants.is_empty();
        if let Some(fingerprint) = rejected {
            grants.insert(purpose.into(), fingerprint);
        } else {
            grants.remove(purpose);
        }
        self.set_config(TWITCH_EXPIRED, &serde_json::to_string(&grants)?)?;
        if was_healthy {
            self.connection_diagnostic(
                Platform::Twitch,
                false,
                "Twitch permission expired",
                "Renew the affected permission in the dashboard.",
            );
        } else if grants.is_empty() {
            self.connection_diagnostic(
                Platform::Twitch,
                true,
                "Twitch permission restored",
                "Twitch accepted the renewed permission.",
            );
        }
        Ok(())
    }

    pub(crate) fn connection_checks(&self) -> Result<Vec<Value>> {
        let mut checks = Vec::new();
        let at = now();
        for p in SHOWN {
            let Some(a) = self.linked(p)? else { continue };
            let enabled = self.platform_on(p)?;
            let check = self.connection_check(&a, enabled, at)?;
            checks.push(json!({
                "platform": p.as_str(), "name": a.name, "login": a.login,
                "id": a.id, "linkedAt": a.linked_at,
                "enabled": enabled, "live": enabled && self.link_live(&a)?,
                "state": check.state, "detail": check.detail,
                "retryAt": check.retry_at, "action": check.action, "pauseScope": check.pause_scope,
            }));
        }
        Ok(checks)
    }

    fn connection_check(&self, a: &LinkedAccount, enabled: bool, at: i64) -> Result<Check> {
        let p = a.platform;
        if !enabled {
            return Ok(Check::new(
                "off",
                "Switched off in Connections. Turn it on there to resume.",
                None,
            ));
        }
        if a.needs_relink {
            return Ok(Check::new(
                "relink",
                "Access expired. Reconnect this account in Connections.",
                Some("relink"),
            ));
        }
        if p == Platform::Twitch {
            let grants = self.expired_grants()?;
            let renewal = self.retry_at(&renewal_key(p))?;
            return Ok(if !grants.is_empty() {
                Check::new(
                    "attention",
                    format!(
                        "Renew Twitch access for {}.",
                        grants.into_keys().collect::<Vec<_>>().join(", ")
                    ),
                    Some("relink"),
                )
            } else if renewal > at {
                Check::paused("provider", "Twitch sign-in is temporarily paused. Moomu will retry on the next request after the pause.", renewal)
            } else {
                Check::new(
                    "connected",
                    "Account linked. Open Connections to check Twitch event delivery.",
                    None,
                )
            });
        }
        if self.platform_client(p).is_none() {
            return Ok(Check::new(
                "unavailable",
                "Moomu’s platform integration is unavailable. Try again later.",
                None,
            ));
        }
        let t = match self.tokens(p) {
            Ok(Some(t)) => t,
            Ok(None) => {
                return Ok(Check::new(
                    "relink",
                    "The saved sign-in is unavailable. Reconnect this account in Connections.",
                    Some("relink"),
                ))
            }
            Err(_) => {
                return Ok(Check::new(
                    "unavailable",
                    "Moomu couldn’t check the saved sign-in. Try again later.",
                    None,
                ))
            }
        };
        if t.refresh.is_empty() && (t.exp <= at || t.access.is_empty()) {
            return Ok(Check::new(
                "relink",
                "The sign-in expired and cannot renew. Reconnect in Connections.",
                Some("relink"),
            ));
        }
        let renewal = self.retry_at(&renewal_key(p))?;
        if renewal > at {
            return Ok(Check::paused("provider", "Sign-in refresh is temporarily paused. Moomu will retry on the next request after the pause.", renewal));
        }
        if p == Platform::Youtube {
            let s = self.youtube_state()?;
            if s.limited_until > at {
                return Ok(Check::paused(
                    "provider",
                    if s.daily {
                        "YouTube’s daily quota is used up. Moomu will check again after the reset."
                    } else {
                        "YouTube requests are paused. Moomu will retry automatically."
                    },
                    s.limited_until,
                ));
            }
            if !youtube::scope_granted(&t.scope) {
                return Ok(Check::new(
                    "relink",
                    "Reconnect and allow YouTube access on Google’s permission screen.",
                    Some("relink"),
                ));
            }
            if s.retry_chat_at > at && a.live && s.live_chat_id.is_empty() {
                return Ok(Check::paused("chat", "Live chat is unavailable. Check that chat is enabled on YouTube. Moomu will check again.", s.retry_chat_at));
            }
        }
        if p == Platform::Kick {
            let events = self.retry_at(KICK_EVENTS)?;
            let api = self.retry_at(KICK_API)?;
            // A webhook failure must not suppress working broadcast controls.
            // When both are paused, recheck at the provider's own deadline.
            if api > at {
                return Ok(Check::paused(
                    "provider",
                    "Kick asked Moomu to wait. New requests can resume after the pause.",
                    api,
                ));
            }
            if events > at {
                return Ok(Check::paused(
                    "events",
                    "Kick event delivery is unconfirmed. Choose Check again in Connections after the pause.",
                    events,
                ));
            }
            if !t.scope.is_empty()
                && !["events:subscribe", "chat:write"]
                    .iter()
                    .all(|required| t.scope.split_whitespace().any(|s| s == *required))
            {
                return Ok(Check::new(
                    "relink",
                    "Reconnect Kick and allow both events and chat replies.",
                    Some("relink"),
                ));
            }
            if events > 0 {
                return Ok(Check::new("attention", "Kick event delivery is unconfirmed. Choose Check again in Connections to repair missing subscriptions.", Some("refresh")));
            }
        }
        if t.refresh.is_empty() {
            return Ok(Check::new(
                "attention",
                "This sign-in cannot renew automatically. Reconnect now to avoid an interruption.",
                Some("relink"),
            ));
        }
        if renewal > 0 {
            return Ok(Check::new(
                "attention",
                "The last sign-in refresh failed. Choose Check again in Connections to retry.",
                Some("refresh"),
            ));
        }
        Ok(Check::new(
            "connected",
            if t.exp <= at {
                "Account linked. Moomu will renew access on the next request."
            } else {
                "Account linked and switched on."
            },
            None,
        ))
    }
}
