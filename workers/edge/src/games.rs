//! Loyalty games in chat, duels and raffles.

use moomu_core::bot::UserLevel;
use moomu_core::games::{
    bet, gamble, raffle_line, roulette, Challenge, Game, Pick, Raffle, MAX_BET,
};
use moomu_core::loyalty::{grouped, LoyaltySettings};
use moomu_core::{Actor, Platform};
use serde::{Deserialize, Serialize};
use worker::*;

use crate::builtins::Chatter;
use crate::channel::ChannelDo;
use crate::community::Ask;
use crate::giveaway::GameChat;
use crate::util::random_bytes;

/// `120` as "2 minutes", `45` as "45 seconds".
fn wait_words(secs: u32) -> String {
    match (secs / 60, secs % 60) {
        (0, s) => format!("{s} seconds"),
        (1, 0) => "a minute".into(),
        (m, 0) => format!("{m} minutes"),
        (m, s) => format!("{m} minutes {s} seconds"),
    }
}

/// A random number below `n`.
fn below(n: u32) -> Result<u32> {
    let b = random_bytes::<8>()?;
    Ok((u64::from_le_bytes(b) % u64::from(n.max(1))) as u32)
}

/// The stake was debited on deal. Retire the saved hand, return its stake and
/// record the credit in a single DELETE statement, even if startup is retried.
/// Do not revive removed accounts or count returned stakes as points earned.
pub(crate) fn refund_legacy_hands(sql: &SqlStorage, now: i64) -> Result<()> {
    if sql
        .exec("SELECT key FROM config WHERE key GLOB 'bj:*' LIMIT 1", None)?
        .raw()
        .next()
        .transpose()?
        .is_none()
    {
        return Ok(());
    }
    sql.exec(&format!(
        "CREATE TRIGGER IF NOT EXISTS settle_legacy_hand AFTER DELETE ON config
         WHEN old.key GLOB 'bj:*' AND EXISTS (SELECT 1 FROM points WHERE user_id = substr(old.key,4))
         AND CASE WHEN json_valid(old.value) THEN json_type(old.value,'$.bet')='integer'
             AND json_extract(old.value,'$.bet') BETWEEN 1 AND {MAX_BET} ELSE 0 END
         BEGIN
             UPDATE points SET balance = balance + json_extract(old.value,'$.bet'),
                updated_at = {now} WHERE user_id = substr(old.key,4);
             INSERT INTO points_ledger(user_id,delta,reason,at)
                VALUES(substr(old.key,4),json_extract(old.value,'$.bet'),'Blackjack stake returned',{now});
         END"
    ), None)?;
    let settled = sql.exec("DELETE FROM config WHERE key GLOB 'bj:*'", None);
    sql.exec("DROP TRIGGER settle_legacy_hand", None)?;
    settled?;
    Ok(())
}

#[derive(Deserialize)]
struct EntryRow {
    user_id: String,
    login: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
struct LiveRaffle {
    #[serde(flatten)]
    draw: Raffle,
    // Old games can still pay out, but have no verified chat to notify.
    origin: Option<GameChat>,
}

const STARTS: [&str; 3] = ["gamble", "roulette", "duel"];

impl ChannelDo {
    fn clear_config(&self, key: &str) -> Result<()> {
        self.sql
            .exec("DELETE FROM config WHERE key = ?", vec![key.into()])?;
        Ok(())
    }

    fn stored<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        Ok(self
            .config(key)?
            .and_then(|v| serde_json::from_str(&v).ok()))
    }

    /// The answer to a points game, if `trigger` is one that is on. `who`
    /// is the viewer playing (`None` in the test chat, which saves nothing).
    pub(crate) async fn game_reply(
        &self,
        trigger: &str,
        args: &[String],
        ask: &Ask<'_>,
        chatter: &Chatter<'_>,
    ) -> Result<Option<String>> {
        let s = self.loyalty_settings()?;
        if trigger == "raffle" || trigger == "join" {
            return self.raffle_reply(trigger, args, &s, ask, chatter).await;
        }
        let (who, user) = (chatter.actor, chatter.name);
        let Some(game) = Game::of(trigger) else {
            return Ok(None);
        };
        if !s.enabled || !s.games.on(game) {
            return Ok(None);
        }
        let Ask {
            now, dry, level, ..
        } = *ask;
        if !dry && who.is_none() {
            return Ok(None);
        }
        let starts = STARTS.contains(&trigger);
        let limits = s.games.limits(game);
        if starts && level < limits.level {
            return Ok(None);
        }
        if let (true, false, Some(w)) = (starts, dry, who) {
            let all = format!("g:{}", game.key());
            let cooling = |key: &str, seconds: u32| -> Result<bool> {
                Ok(seconds > 0
                    && self
                        .last_used(key)?
                        .is_some_and(|last| now - last < i64::from(seconds) * 1000))
            };
            if cooling(&all, limits.global_cooldown)? {
                return Ok(None);
            }
            let wallet = self.wallet_key(&w.id)?;
            let mine = format!("{all}:{wallet}");
            if cooling(&mine, limits.cooldown)? {
                return Ok(None);
            }
            // A link or unlink must not erase the wait for an existing play.
            if wallet != w.id && limits.cooldown > 0 {
                for id in self.point_ids(&w.id)? {
                    if cooling(&format!("{all}:{id}"), limits.cooldown)? {
                        return Ok(None);
                    }
                }
                self.mark_used(&format!("{all}:{}", w.id), now)?;
            }
            self.mark_used(&mine, now)?;
            self.mark_used(&all, now)?;
        }
        let balance = match who {
            Some(w) => self.viewer(&w.id)?.map_or(0, |v| v.balance),
            // The test chat plays with what the streamer has, or 1,000.
            None => self
                .viewer_by_login(&user.to_lowercase(), None)?
                .map_or(0, |v| v.balance)
                .max(1000),
        };
        let name = s.name.as_str();
        let usage = |how: &str| Ok(Some(format!("{user}, try {how}.")));
        match trigger {
            "gamble" => {
                let Some(b) = args.first().and_then(|a| bet(a, balance)) else {
                    return usage("!gamble 100 or !gamble all");
                };
                if let Err(line) = s.games.check(game, b, balance, user, name) {
                    return Ok(Some(line));
                }
                let (net, line) = gamble(1 + below(100)?, b, &s.games.odds, user, name);
                if let (false, Some(w)) = (dry, who) {
                    self.credit(w, net, "Gamble", now)?;
                }
                Ok(Some(line))
            }
            "roulette" => {
                let (amount, pick) = match args {
                    [] => return usage("!roulette 100 red, or black, even, odd, green or 0 to 36"),
                    [a] => (a, Some(Pick::Red)),
                    [a, b, ..] => match Pick::parse(a) {
                        Some(p) if a.parse::<u32>().is_err() => (b, Some(p)),
                        _ => (a, Pick::parse(b)),
                    },
                };
                let (Some(b), Some(pick)) = (bet(amount, balance), pick) else {
                    return usage("!roulette 100 red, or black, even, odd, green or 0 to 36");
                };
                if let Err(line) = s.games.check(game, b, balance, user, name) {
                    return Ok(Some(line));
                }
                let (net, line) = roulette(below(37)?, pick, b, &s.games.odds, user, name);
                if let (false, Some(w)) = (dry, who) {
                    self.credit(w, net, "Roulette", now)?;
                }
                Ok(Some(line))
            }
            "duel" | "accept" | "deny" => {
                self.duel(trigger, args, &s, who, user, balance, now, dry)
                    .await
            }
            _ => Ok(None),
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn duel(
        &self,
        trigger: &str,
        args: &[String],
        s: &LoyaltySettings,
        who: Option<&Actor>,
        user: &str,
        balance: i64,
        now: i64,
        dry: bool,
    ) -> Result<Option<String>> {
        let name = s.name.as_str();
        let wait_ms = i64::from(s.games.odds.duel_wait) * 1000;
        let me = who.map_or_else(|| user.to_lowercase(), |w| w.login.to_lowercase());
        if trigger == "duel" {
            let target = args.first().and_then(|a| moomu_core::loyalty::login_arg(a));
            let amount = args.get(1).and_then(|a| bet(a, balance));
            let (Some(target), Some(b)) = (target, amount) else {
                return Ok(Some(format!("{user}, try !duel @name 100.")));
            };
            if target == me {
                return Ok(None);
            }
            if let Err(line) = s.games.check(Game::Duel, b, balance, user, name) {
                return Ok(Some(line));
            }
            let line = format!(
                "{user} challenges {target} to a duel for {} {name}. {target}, type !accept or !deny within {}.",
                grouped(b),
                wait_words(s.games.odds.duel_wait)
            );
            let (false, Some(w)) = (dry, who) else {
                return Ok(Some(line));
            };
            // Logins only identify a target within the chat that received
            // the challenge. Linked profiles still use their own names.
            let platform = Platform::of_user_id(&w.id);
            if let Some(other) = self.viewer_by_login(&target, Some(platform))? {
                if Platform::of_user_id(&other.id) == platform
                    && self.wallet_key(&other.id)? == self.wallet_key(&w.id)?
                {
                    return Ok(None);
                }
            }
            let key = format!("duel:{}:{target}", platform.as_str());
            if let Some(c) = self.stored::<Challenge>(&key)? {
                if now - c.at <= wait_ms {
                    return Ok(Some(format!("{target} already has a duel waiting.")));
                }
            }
            let c = Challenge {
                from_id: w.id.clone(),
                from_login: w.login.clone(),
                from_name: w.display_name.clone(),
                bet: b,
                at: now,
            };
            self.set_config(&key, &serde_json::to_string(&c)?)?;
            return Ok(Some(line));
        }
        let (false, Some(w)) = (dry, who) else {
            return Ok(None);
        };
        let platform = Platform::of_user_id(&w.id);
        let key = format!("duel:{}:{me}", platform.as_str());
        let Some(c) = self.stored::<Challenge>(&key)? else {
            return Ok(None);
        };
        if now - c.at > wait_ms || Platform::of_user_id(&c.from_id) != platform {
            self.clear_config(&key)?;
            return Ok(None);
        }
        if trigger == "deny" {
            self.clear_config(&key)?;
            return Ok(Some(format!(
                "{user} turned down the duel with {}.",
                c.from_name
            )));
        }
        // The challenger may have linked accounts or spent points since
        // posting. Check the challenge again after yielding to Directory.
        self.sync_wallets(std::slice::from_ref(&c.from_id)).await?;
        if self.stored::<Challenge>(&key)?.as_ref() != Some(&c) {
            return Ok(None);
        }
        self.clear_config(&key)?;
        if self.wallet_key(&w.id)? == self.wallet_key(&c.from_id)? {
            return Ok(None);
        }
        let balance = self.viewer(&w.id)?.map_or(0, |v| v.balance);
        let theirs = self.viewer(&c.from_id)?.map_or(0, |v| v.balance);
        if balance < c.bet {
            return Ok(Some(format!(
                "{user}, you need {} {name} for this duel.",
                grouped(c.bet)
            )));
        }
        if theirs < c.bet {
            return Ok(Some(format!(
                "{} no longer has {} {name}, so the duel is off.",
                c.from_name,
                grouped(c.bet)
            )));
        }
        let them = Actor {
            id: c.from_id,
            login: c.from_login,
            display_name: c.from_name,
        };
        let (winner, loser) = if below(2)? == 0 {
            (w, &them)
        } else {
            (&them, w)
        };
        self.credit(
            loser,
            -c.bet,
            &format!("Lost a duel to {}", winner.display_name),
            now,
        )?;
        self.credit(
            winner,
            c.bet,
            &format!("Won a duel against {}", loser.display_name),
            now,
        )?;
        Ok(Some(format!(
            "{} wins the duel against {} and takes {} {name}!",
            winner.display_name,
            loser.display_name,
            grouped(c.bet)
        )))
    }

    /// `!raffle [amount]` (moderators) and `!join` (viewers, answered with
    /// nothing so chat stays quiet).
    async fn raffle_reply(
        &self,
        trigger: &str,
        args: &[String],
        s: &LoyaltySettings,
        ask: &Ask<'_>,
        chatter: &Chatter<'_>,
    ) -> Result<Option<String>> {
        let r = &s.raffle;
        if !s.enabled || !r.enabled {
            return Ok(None);
        }
        let Ask {
            level, now, dry, ..
        } = *ask;
        let user = chatter.name;
        let open = self.stored::<LiveRaffle>("raffle")?;
        let name = s.name.as_str();
        if trigger == "join" {
            let (false, Some(w), Some(active)) = (dry, chatter.actor, open) else {
                return Ok(None);
            };
            if active.draw.ends_at <= now
                || active.origin.is_none()
                || self.game_chat(chatter.platform, now)? != active.origin
            {
                return Ok(None);
            }
            if self.earns(&w.id) {
                let ids = self.point_ids(&w.id)?;
                self.sql.exec(
                    "INSERT OR IGNORE INTO raffle_entries (user_id, login, name)
                     SELECT ?, ?, ? WHERE NOT EXISTS (
                         SELECT 1 FROM raffle_entries WHERE user_id IN (SELECT value FROM json_each(?))
                     )",
                    vec![
                        w.id.as_str().into(),
                        w.login.as_str().into(),
                        w.display_name.as_str().into(),
                        serde_json::to_string(&ids)?.into(),
                    ],
                )?;
            }
            return Ok(None);
        }
        if level < UserLevel::Moderator {
            return Ok(None);
        }
        if open.is_some() {
            return Ok(Some(format!("{user}, a raffle is already running.")));
        }
        let max = i64::from(r.max_amount);
        let amount = match args.first() {
            None => max,
            Some(a) => match a.replace(',', "").parse::<i64>() {
                Ok(n) if n > 0 => n,
                _ => return Ok(Some(format!("{user}, try !raffle 1000."))),
            },
        };
        if amount > max {
            return Ok(Some(format!(
                "{user}, a raffle can give up to {} {name}.",
                grouped(max)
            )));
        }
        let secs = i64::from(r.duration);
        if !dry {
            let Some(origin) = self.game_chat(chatter.platform, now)? else {
                return Ok(None);
            };
            self.sql.exec("DELETE FROM raffle_entries", None)?;
            let raffle = LiveRaffle {
                origin: Some(origin),
                draw: Raffle {
                    amount,
                    started_at: now,
                    ends_at: now + secs * 1000,
                    reminded: false,
                },
            };
            self.set_config("raffle", &serde_json::to_string(&raffle)?)?;
            self.schedule().await?;
        }
        Ok(Some(raffle_line(&r.start, amount, name, secs, "")))
    }

    pub(crate) fn next_raffle_at(&self) -> Result<Option<i64>> {
        Ok(self.stored::<Raffle>("raffle")?.map(|r| r.next_at()))
    }

    /// Post the running message halfway, then draw the winner at the end.
    pub(crate) async fn run_raffle(&self, now: i64) -> Result<()> {
        let Some(mut raffle) = self.stored::<LiveRaffle>("raffle")? else {
            return Ok(());
        };
        let r = &mut raffle.draw;
        if r.next_at() > now {
            return Ok(());
        }
        let s = self.loyalty_settings()?;
        let name = s.name.as_str();
        let line = if now < r.ends_at {
            r.reminded = true;
            let secs = (r.ends_at - now + 999) / 1000;
            let reminder = raffle_line(&s.raffle.running, r.amount, name, secs, "");
            self.set_config("raffle", &serde_json::to_string(&raffle)?)?;
            reminder
        } else {
            self.clear_config("raffle")?;
            // If two profiles linked after entering, draw once for their
            // shared wallet and announce the first profile that entered.
            let entries = self.count(
                "SELECT COUNT(DISTINCT COALESCE(l.wallet, e.user_id)) AS n
                 FROM raffle_entries e LEFT JOIN points_links l ON l.user_id = e.user_id",
                vec![],
            )?;
            let line = if entries == 0 {
                "The raffle has ended, and nobody joined.".to_string()
            } else {
                let pick = i64::from(below(entries.min(u32::MAX as i64) as u32)?);
                let rows = self
                    .sql
                    .exec(
                        "SELECT user_id, login, name FROM raffle_entries WHERE rowid IN (
                            SELECT MIN(e.rowid) FROM raffle_entries e
                            LEFT JOIN points_links l ON l.user_id = e.user_id
                            GROUP BY COALESCE(l.wallet, e.user_id)
                         ) ORDER BY rowid LIMIT 1 OFFSET ?",
                        vec![pick.into()],
                    )?
                    .to_array::<EntryRow>()?;
                match rows.into_iter().next() {
                    Some(e) => {
                        let winner = Actor {
                            id: e.user_id,
                            login: e.login,
                            display_name: e.name,
                        };
                        self.credit(&winner, r.amount, "Won the raffle", now)?;
                        raffle_line(&s.raffle.end, r.amount, name, 0, &winner.display_name)
                    }
                    None => "The raffle has ended, and nobody joined.".to_string(),
                }
            };
            self.sql.exec("DELETE FROM raffle_entries", None)?;
            line
        };
        if let Some(origin) = raffle.origin.filter(|_| s.enabled && s.raffle.enabled) {
            self.post_game_line(&origin, &line).await?;
        }
        Ok(())
    }
}
