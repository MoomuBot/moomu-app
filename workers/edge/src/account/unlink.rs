//! Remove a viewer login without touching any creator integration or native
//! points ledger. The account serializes changes to its own credentials while
//! the directory verifies and releases ownership of this one provider ID.

use super::*;
use serde_json::json;

#[derive(Serialize, Deserialize)]
struct Removal {
    account: String,
    platform: String,
    id: String,
    keep: String,
    session_hash: String,
}

fn refused(why: &str) -> Result<Response> {
    Ok(
        Response::from_json(&json!({"why":why}))?.with_status(if why == "recent" {
            403
        } else {
            409
        }),
    )
}

impl AccountDo {
    /// A delayed sign-in can reach the account after the directory has already
    /// released this profile. Recheck new additions following a split.
    pub(super) async fn accepts_identity(
        &self,
        account: &str,
        platform: &str,
        id: &str,
    ) -> Result<bool> {
        if self
            .sql
            .exec(
                "SELECT 1 FROM meta WHERE key='viewer_changed' AND NOT EXISTS
            (SELECT 1 FROM identities WHERE platform=? AND platform_user_id=?)",
                vec![platform.into(), id.into()],
            )?
            .raw()
            .next()
            .transpose()?
            .is_none()
        {
            return Ok(true);
        }
        Ok(crate::auth::lookup_account(&self.env, platform, id)
            .await?
            .as_deref()
            == Some(account))
    }

    pub(super) async fn unlink_viewer(
        &self,
        (account, platform, id, session_hash): (String, String, String, String),
    ) -> Result<Response> {
        let me = self.me()?;
        let key = format!("{platform}:{id}");
        if me.account_id != account
            || !crate::valid_key(&key)
            || !me
                .identities
                .iter()
                .any(|i| i.platform == platform && i.id == id)
        {
            return refused("changed");
        }
        if me.role(&key) == Some(Role::Owner) {
            return refused("owner");
        }
        if !me.identities.iter().any(|i| {
            matches!(i.platform.as_str(), "kick" | "twitch" | "youtube")
                && (i.platform != platform || i.id != id)
        }) {
            return refused("last");
        }
        // The session must have been established with a profile that will
        // still work afterwards. A password recheck does not prove that.
        let now = now_ms();
        let Some(keep) = self
            .sql
            .exec(
                "SELECT s.viewer AS value FROM sessions s JOIN identities i
             ON s.viewer=i.platform||':'||i.platform_user_id
             WHERE s.hash=? AND s.expires_at>? AND s.created_at>? AND s.viewer!=?",
                vec![
                    session_hash.as_str().into(),
                    now.into(),
                    (now - crate::login::RECENT).into(),
                    key.into(),
                ],
            )?
            .to_array::<TextRow>()?
            .into_iter()
            .next()
        else {
            return refused("recent");
        };
        if !crate::valid_key(&keep.value) {
            return refused("recent");
        }

        let op = Removal {
            account,
            platform,
            id,
            keep: keep.value,
            session_hash,
        };
        let dir = self
            .env
            .durable_object("DIRECTORY")?
            .get_by_name("directory")?;
        let sql = self.sql.clone();
        let res = self
            .state
            .block_concurrency_while(async move {
                // If the directory commits and its reply is lost, reconcile the
                // local credentials before this object serves another session.
                sql.exec(
                    "INSERT INTO meta(key,value) VALUES ('pending_unlink',?)",
                    vec![serde_json::to_string(&op)?.into()],
                )?;
                Self::finish_unlink(&sql, &dir, &op, false).await
            })
            .await?;
        if res.status_code() == 200 {
            let channels = me.channels.into_iter().map(|c| c.key).collect();
            if self
                .disconnect(&me.account_id, None, channels)
                .await
                .is_err()
            {
                console_error!("Could not close every live feed after removing a sign-in");
            }
        }
        Ok(res)
    }

    pub(super) fn recover_unlink(&self) {
        let sql = self.sql.clone();
        let env = self.env.clone();
        let _init = self.state.block_concurrency_while(async move {
            if let Some(row) = sql
                .exec("SELECT value FROM meta WHERE key='pending_unlink'", None)?
                .to_array::<TextRow>()?
                .into_iter()
                .next()
            {
                let dir = env.durable_object("DIRECTORY")?.get_by_name("directory")?;
                let op: Removal = serde_json::from_str(&row.value)?;
                Self::finish_unlink(&sql, &dir, &op, true).await?;
            }
            Ok(())
        });
    }

    async fn finish_unlink(
        sql: &SqlStorage,
        dir: &Stub,
        op: &Removal,
        recover: bool,
    ) -> Result<Response> {
        let mut reply = crate::auth::post(
            dir,
            "/viewer/release",
            &(&op.account, &op.platform, &op.id, &op.keep, recover),
        )
        .await?;
        if reply.status_code() != 200 {
            // A refused change (including a directory still on the previous
            // deployment) leaves all local credentials intact.
            if matches!(reply.status_code(), 404 | 409) {
                sql.exec("DELETE FROM meta WHERE key='pending_unlink'", None)?;
                return Ok(reply);
            }
            return Err(Error::RustError(
                "Could not confirm release of viewer login".into(),
            ));
        }
        let memberships: Vec<Membership> = reply.json().await?;
        for table in ["identities", "grants"] {
            sql.exec(
                &format!("DELETE FROM {table} WHERE platform=? AND platform_user_id=?"),
                vec![op.platform.as_str().into(), op.id.as_str().into()],
            )?;
        }
        sql.exec(
            "DELETE FROM sessions WHERE hash!=?",
            vec![op.session_hash.as_str().into()],
        )?;
        for table in [
            "login_reauth",
            "api_tokens",
            "memberships",
            "login_challenge",
        ] {
            sql.exec(&format!("DELETE FROM {table}"), None)?;
        }
        for m in &memberships {
            Self::put_membership(sql, m)?;
        }
        sql.exec("DELETE FROM meta WHERE key='pending_unlink'", None)?;
        sql.exec(
            "INSERT OR IGNORE INTO meta(key,value) VALUES ('viewer_changed','1')",
            None,
        )?;
        Response::from_json(&json!({"unlinked":true}))
    }
}

impl DirectoryDo {
    pub(super) fn release_viewer(
        &self,
        (account, platform, id, keep, recover): (String, String, String, String, bool),
    ) -> Result<Response> {
        let owner = self.account_of(&platform, &id)?;
        if recover {
            // Read only. Never repeat a removal after a restart or detach
            // another account that has since claimed this identity.
            return if owner.as_deref() == Some(&account) {
                refused("changed")
            } else {
                self.memberships_for(&account)
            };
        }
        let Some((provider, subject)) = keep.split_once(':') else {
            return refused("changed");
        };
        if owner.as_deref() != Some(&account)
            || !crate::valid_key(&keep)
            || self.account_of(provider, subject)?.as_deref() != Some(&account)
            || (platform == provider && id == subject)
        {
            return refused("changed");
        }
        if self
            .sql
            .exec(
                "SELECT 1 FROM platform_links WHERE platform=? AND platform_user_id=?",
                vec![platform.as_str().into(), id.as_str().into()],
            )?
            .raw()
            .next()
            .transpose()?
            .is_some()
        {
            return refused("creator");
        }
        self.sql.exec(
            "DELETE FROM identities WHERE platform=? AND platform_user_id=? AND account_id=?",
            vec![platform.into(), id.into(), account.as_str().into()],
        )?;
        self.sql.exec(
            "DELETE FROM devices WHERE account_id=?",
            vec![account.as_str().into()],
        )?;
        self.sql.exec(
            "DELETE FROM login_requests WHERE kind='mfa' AND json_extract(data,'$.accountId')=?",
            vec![account.as_str().into()],
        )?;
        // Team invitations follow the platform identity. Rebuild privileges
        // only from the profiles still belonging to this account.
        self.memberships_for(&account)
    }
}
