//! Games on a channel's Moomu page, played with the
//! channel's loyalty points.
//!
//! The browser only asks and shows. Who is playing comes from the Moomu
//! session (the platform accounts signed in), never from the request body.
//! The Durable Object draws each outcome using the runtime's secure random
//! source, then changes the balance before yielding. An active board and the
//! stop of a flight stay private until the round ends.
//!
//! The points are free loyalty points with no cash value: nothing here
//! touches tips or Stripe.

use moomu_core::games::arcade::{
    boards, multiplier, payout, plinko, plinko_payouts, Board, Flight, MAX_MULTIPLIER, MIN_TARGET,
    ROLLS,
};
use moomu_core::games::{check_page_bet, GameSettings, PAGE_MIN_ACTION_MS};
use moomu_core::{Actor, Platform};
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

use crate::channel::ChannelDo;
use crate::loyalty::Viewer;
use crate::util::{random_bytes, random_hex};
use crate::viewer_points::Membership;

mod rounds;

/// The platforms a viewer can hold points under.
const SEAT_PLATFORMS: [&str; 3] = ["twitch", "kick", "youtube"];
const MAX_BALLS: u8 = 10;
// Rapid Plinko permits 32 immediate drops per wallet, then refills one
// drop every 60 ms. Each drop can be a full volley.
const PLINKO_BURST: i64 = 32;
const PLINKO_REFILL_MS: i64 = 60;

/// One of the signed in person's platform accounts, as the points table
/// names viewers.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Seat {
    platform: String,
    id: String,
}

/// What the Worker passes to the Durable Object. `seats` comes from the
/// session; the rest is what the page asked for.
#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct PlayAsk {
    #[serde(default)]
    seats: Vec<Seat>,
    #[serde(default)]
    membership: Option<Membership>,
    #[serde(default)]
    poll_wallet: Option<String>,
    #[serde(default)]
    game: Option<String>,
    #[serde(flatten)]
    body: PlayBody,
}

impl PlayAsk {
    fn polling(&self) -> bool {
        self.game.as_deref() == Some("crash") && self.body.action.as_deref() == Some("check")
    }

    pub(crate) async fn verify_links(&self, channel: &ChannelDo) -> Result<bool> {
        if let Some(group) = &self.membership {
            return group.apply(channel);
        }
        // Each poll has a fresh session. Skip the directory round trip while
        // its exact members still match the active round's cached members.
        if let (Some(wallet), Some(first)) = (&self.poll_wallet, self.seats.first()) {
            let matches = |members: &[String]| -> Result<bool> {
                Ok(self.seats.iter().all(|s| members.contains(&s.id))
                    && (members.len() == 1 || channel.wallet_key(&first.id)? == *wallet))
            };
            let members = channel.point_ids(&first.id)?;
            if members.len() == self.seats.len() && matches(&members)? {
                return Ok(true);
            }
            // A concurrent unlink may have moved an active round to a
            // different wallet. A stale poll may not read its new balance.
            let ids: Vec<_> = self.seats.iter().map(|s| s.id.clone()).collect();
            channel.sync_wallets(&ids).await?;
            return matches(&channel.point_ids(&first.id)?);
        }
        // Requests from the previous Worker version during a rolling deploy.
        let ids: Vec<_> = self.seats.iter().map(|s| s.id.clone()).collect();
        channel.sync_wallets(&ids).await?;
        Ok(true)
    }

    pub fn starts_flight(&self) -> bool {
        self.game.as_deref() == Some("crash") && self.body.action.as_deref() == Some("start")
    }
}

/// The page's own part of a play request.
#[derive(Debug, Default, Serialize, Deserialize)]
struct PlayBody {
    platform: Option<String>,
    action: Option<String>,
    bet: Option<i64>,
    rows: Option<u8>,
    balls: Option<u8>,
    target: Option<u32>,
    mines: Option<u8>,
    round: Option<String>,
    tile: Option<u8>,
}

fn seats_of(s: &crate::auth::Session) -> Vec<Seat> {
    s.me.identities
        .iter()
        .filter(|i| SEAT_PLATFORMS.contains(&i.platform.as_str()) && !i.id.is_empty())
        .filter_map(|i| {
            let p = Platform::parse(&i.platform)?;
            Some(Seat {
                platform: i.platform.clone(),
                id: p.user_id(&i.id),
            })
        })
        .collect()
}

async fn ask_channel(
    env: &Env,
    key: &str,
    account: Option<String>,
    mut ask: PlayAsk,
) -> Result<Response> {
    // Resolve before dispatch, without sending the account ID to the channel.
    // Refuse stale seats instead of spending from the first seat's new group.
    if let Some(account) = account.filter(|_| !ask.seats.is_empty()) {
        if ask.polling() {
            ask.poll_wallet = Some(crate::wallets::group_key(&account));
        } else {
            let ids = ask.seats.iter().map(|s| s.id.clone()).collect();
            let Some(group) = Membership::for_game(env, account, ids).await? else {
                return changed_links();
            };
            ask.membership = Some(group);
        }
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(serde_json::to_string(&ask)?.into()));
    let req = Request::new_with_init("https://channel/play", &init)?;
    let mut res = crate::stub(env, key)?.fetch_with_request(req).await?;
    let status = res.status_code();
    let body = res.text().await?;
    let mut out = Response::ok(body)?.with_status(status);
    out.headers_mut().set("Content-Type", "application/json")?;
    out.headers_mut().set("Cache-Control", "no-store")?;
    Ok(out)
}

/// `GET /v1/public/{login}/games`: what the page offers, and, for someone
/// signed in, their points and any rounds they are playing.
pub(crate) async fn view(req: &Request, env: &Env, key: &str) -> Result<Response> {
    let session = crate::auth::session(req, env).await?;
    let seats = session.as_ref().map(seats_of).unwrap_or_default();
    let platform = req
        .url()?
        .query_pairs()
        .find(|(k, _)| k == "as")
        .map(|(_, v)| v.chars().take(10).collect());
    let ask = PlayAsk {
        seats,
        body: PlayBody {
            platform,
            ..Default::default()
        },
        ..PlayAsk::default()
    };
    ask_channel(env, key, session.map(|s| s.me.account_id), ask).await
}

/// `POST /v1/games/{key}/{game}`: a new round or a move in an existing one.
pub(crate) async fn play(mut req: Request, env: &Env, key: &str, game: &str) -> Result<Response> {
    if !matches!(game, "crash" | "mines" | "plinko" | "slide") {
        return Response::error("Not found", 404);
    }
    // A cookie alone must never place a bet: only Moomu's own pages may.
    if !crate::auth::same_origin(&req) {
        return Response::error("Forbidden", 403);
    }
    let Some(session) = crate::auth::session(&req, env).await? else {
        return Response::error("Sign in to play", 401);
    };
    let seats = seats_of(&session);
    if seats.is_empty() {
        return Response::error(
            "Sign in with Twitch, Kick or YouTube to play with your points",
            403,
        );
    }
    let Ok(body) = req.json::<PlayBody>().await else {
        return Response::error("That play could not be read", 400);
    };
    if body.round.as_ref().is_some_and(|s| s.len() > 64)
        || body.platform.as_ref().is_some_and(|s| s.len() > 10)
        || body.action.as_ref().is_some_and(|s| s.len() > 10)
    {
        return Response::error("That play could not be read", 400);
    }
    let ask = PlayAsk {
        seats,
        membership: None,
        poll_wallet: None,
        game: Some(game.into()),
        body,
    };
    ask_channel(env, key, Some(session.me.account_id), ask).await
}

/// A random number below `n` from the secure source.
fn below(n: u32) -> Result<u32> {
    // Discard the short final interval to avoid modulo bias.
    let n = u64::from(n);
    let limit = u64::MAX - (u64::MAX % n);
    loop {
        let r = u64::from_le_bytes(random_bytes::<8>()?);
        if r < limit {
            return Ok((r % n) as u32);
        }
    }
}

fn refuse(status: u16, message: &str, view: serde_json::Value) -> Result<Response> {
    Ok(Response::from_json(&json!({ "error": message, "view": view }))?.with_status(status))
}

pub(crate) fn changed_links() -> Result<Response> {
    crate::no_store(
        Response::from_json(&json!({
            "error": "Your linked accounts changed. Refresh your balance."
        }))?
        .with_status(409),
    )
}

fn limits(g: &GameSettings, game: &str) -> (bool, u32, u32) {
    let a = g.arcade();
    let on = match game {
        "crash" => a.crash,
        "slide" => a.slide,
        "plinko" => a.plinko,
        "mines" => a.mines,
        _ => false,
    };
    (g.page && on, a.min_bet, a.max_bet)
}

fn page_gap_ms(g: &GameSettings, game: &str) -> i64 {
    let seconds = if game == "plinko" {
        g.plinko_cooldown()
    } else {
        g.page_cooldown
    };
    i64::from(seconds) * 1000
}

fn tagged(game: &str, view: impl Serialize) -> serde_json::Value {
    let mut value = json!(view);
    value["game"] = json!(game);
    value
}

impl ChannelDo {
    /// Milliseconds before `key` may be used again.
    fn page_wait(&self, key: &str, wait_ms: i64, now: i64) -> Result<i64> {
        if wait_ms == 0 {
            return Ok(0);
        }
        Ok(self
            .last_used(key)?
            .map_or(0, |at| (at + wait_ms - now).max(0)))
    }

    /// A platform hint cannot pick a second balance or bypass a cooldown.
    /// Keep native IDs for refunds and ledgers. Open rounds take precedence
    /// over the most recently used identity, even after linking mid-game.
    fn seat(&self, ask: &PlayAsk, now: i64) -> Result<Option<(Seat, Option<Viewer>)>> {
        let Some(first) = ask.seats.first() else {
            return Ok(None);
        };
        if ask
            .body
            .platform
            .as_ref()
            .is_some_and(|p| !ask.seats.iter().any(|s| s.platform == *p))
        {
            return Ok(None);
        }
        let ids = self.point_ids(&first.id)?;
        let mut chosen = first.id.as_str();
        let mut rank = None;
        for id in &ids {
            let open = self.flight(id, now)?.is_some_and(|f| f.outcome.is_none());
            let board = self.mine_board(id)?.is_some();
            let last = self.count(
                "SELECT updated_at AS n FROM points WHERE user_id=?",
                vec![id.as_str().into()],
            )?;
            let priority = (open, board, last);
            if Some(priority) > rank {
                chosen = id;
                rank = Some(priority);
            }
        }
        let seat = Seat {
            platform: Platform::of_user_id(chosen).as_str().into(),
            id: chosen.into(),
        };
        Ok(Some((seat, self.viewer(chosen)?)))
    }

    /// Everything the page shows. `seat` is who is playing, if anyone.
    fn page_view(
        &self,
        seat: Option<&(Seat, Option<Viewer>)>,
        now: i64,
    ) -> Result<serde_json::Value> {
        let s = self.loyalty_settings()?;
        let g = &s.games;
        let game = |k: &str| {
            let (on, min_bet, max_bet) = limits(g, k);
            json!({
                "on": s.enabled && on,
                "minBet": min_bet,
                "maxBet": max_bet,
            })
        };
        let mut drop = game("plinko");
        drop["maxBalls"] = json!(MAX_BALLS);
        drop["cooldown"] = json!(g.plinko_cooldown());
        drop["payouts"] =
            json!({"8":plinko_payouts(8),"12":plinko_payouts(12),"16":plinko_payouts(16)});
        let me = match seat {
            Some((st, v)) => {
                let ids = self.point_ids(&st.id)?;
                let platforms: std::collections::BTreeSet<_> = ids
                    .iter()
                    .map(|id| Platform::of_user_id(id).as_str())
                    .collect();
                let wallet = self.wallet_key(&st.id)?;
                let wait =
                    |k: &str| self.page_wait(&format!("pg:{k}:{wallet}"), page_gap_ms(g, k), now);
                json!({
                    "platforms": platforms,
                    "balance": v.as_ref().map_or(0, |v| v.balance),
                    "mines":self.mine_board(&st.id)?.map(|board|tagged("mines",board.active())),
                    "crash":self.flight(&st.id,now)?.filter(|f|f.outcome.is_none()).map(|f|tagged("crash",f)),
                    "wait": {
                        "plinko": wait("plinko")?,
                        "crash": wait("crash")?,
                        "slide": wait("slide")?,
                        "mines": wait("mines")?,
                        "action":self.page_wait(&format!("pg:act:{wallet}"),PAGE_MIN_ACTION_MS,now)?,
                    },
                })
            }
            None => serde_json::Value::Null,
        };
        Ok(json!({
            "on": s.enabled && g.any_page_game(),
            "pointsName": s.name,
            "cooldown": g.page_cooldown,
            "crash":game("crash"),
            "slide":game("slide"),
            "mines":game("mines"),
            "plinko":drop,
            "me": me,
        }))
    }

    /// Whether the channel page shows its Games tab.
    pub(crate) fn page_games_on(&self) -> Result<bool> {
        let s = self.loyalty_settings()?;
        Ok(s.enabled && s.games.any_page_game())
    }

    /// `POST /play` from the Worker: the page's view, or one play. Nothing
    /// here waits on anything, so each request runs start to end alone.
    pub(crate) fn play_page(&self, ask: PlayAsk, now: i64) -> Result<Response> {
        let mut seat = self.seat(&ask, now)?;
        let s = self.loyalty_settings()?;
        let g = &s.games;
        let name = s.name.as_str();
        let mut flight = None;
        if let Some((st, Some(v))) = &mut seat {
            // A closing browser or a late alarm cannot strand a Crash payout.
            flight = self.flight(&st.id, now)?;
            if !s.enabled || !limits(g, "mines").0 {
                if let Some(board) = self.mine_board(&st.id)? {
                    // A disabled board pays its last safe pick, or returns an unplayed stake.
                    self.end_board(v, board.bet, board.active().back, now)?;
                }
            }
            // Settlement may have changed the balance used to validate a new bet.
            if let Some(current) = self.viewer(&st.id)? {
                v.balance = current.balance;
            }
        }
        let view = || self.page_view(seat.as_ref(), now);
        let Some(game) = ask.game.as_deref() else {
            return Response::from_json(&view()?);
        };
        let error = |status, message: &str| refuse(status, message, view()?);
        let (enabled, min, max) = limits(g, game);
        if !s.enabled || !enabled {
            return error(409, "This game is off on this channel.");
        }
        let Some((st, v)) = &seat else {
            return error(403, "Sign in with that account to play.");
        };
        let Some(v) = v else {
            return error(409, &format!("You have no {name} on this channel yet."));
        };
        let who = actor(v);
        let body = &ask.body;
        let action = body.action.as_deref().unwrap_or("play");
        let balls = body.balls.unwrap_or(1);
        if body.balls.is_some() && game != "plinko" {
            return error(400, "Only Plinko uses a ball count.");
        }
        if !(1..=MAX_BALLS).contains(&balls) || (action == "volley" && balls < 2) {
            return error(400, "Choose 1 to 10 balls, or at least 2 for a volley.");
        }
        let starts = match (game, action) {
            ("mines", "pick" | "collect") | ("crash", "collect" | "check") => false,
            ("crash", "start" | "play")
            | ("mines", "start")
            | ("slide", "play" | "spin" | "slide")
            | ("plinko", "play" | "drop" | "volley") => true,
            _ => return error(400, "That move is not available in this game."),
        };
        if starts {
            match game {
                "mines" if self.mine_board(&st.id)?.is_some() => {
                    return error(409, "Finish your current board first.")
                }
                "crash" if flight.as_ref().is_some_and(|f| f.outcome.is_none()) => {
                    return error(409, "Finish your current flight first.")
                }
                _ => {}
            }
        }
        // A poll or time-sensitive collection may not be delayed by a move
        // in a different game. A round can still settle just once.
        let mut limit = if !starts && game == "crash" {
            None
        } else if game == "plinko" && g.plinko_cooldown() == 0 {
            // Store the time at which the burst allowance will be full again.
            // Separate from the creator's cooldown so switching modes is safe.
            let key = format!("pg:rapid:{}", self.wallet_key(&st.id)?);
            let refill = self.last_used(&key)?.unwrap_or(now).max(now) + PLINKO_REFILL_MS;
            if refill > now + PLINKO_BURST * PLINKO_REFILL_MS {
                return error(429, "Too many drops at once. Try again in a moment.");
            }
            Some((key, refill))
        } else {
            let wallet = self.wallet_key(&st.id)?;
            let (key, ms) = if starts {
                (format!("pg:{game}:{wallet}"), page_gap_ms(g, game))
            } else {
                (format!("pg:act:{wallet}"), PAGE_MIN_ACTION_MS)
            };
            let left = self.page_wait(&key, ms, now)?;
            if left > 0 {
                let secs = (left + 999) / 1000;
                return error(
                    429,
                    &format!(
                        "Wait {secs} second{} before playing again.",
                        if secs == 1 { "" } else { "s" }
                    ),
                );
            }
            Some((key, now))
        };
        let bet = body.bet.unwrap_or(0);
        if starts {
            if let Err(m) = check_page_bet(min, max, bet, v.balance, name) {
                return error(400, &m);
            }
        }
        let result = match (game, action) {
            ("plinko", _) => {
                let rows = body.rows.unwrap_or_default();
                // The checked bet is per ball. Also bound the full round by
                // the channel limit, hard cap and pre-drop balance.
                let total = bet * i64::from(balls);
                if balls > 1 {
                    if let Err(m) = check_page_bet(min, max, total, v.balance, name) {
                        return error(400, &m);
                    }
                }
                // One independent 16-bit draw per ball. Round each return
                // before summing, then post one net change per drop.
                let draws = random_bytes::<{ MAX_BALLS as usize * 2 }>()?;
                let mut drops = Vec::with_capacity(usize::from(balls));
                let mut returned = 0;
                for bytes in draws.as_chunks::<2>().0.iter().take(usize::from(balls)) {
                    let draw = u16::from_le_bytes([bytes[0], bytes[1]]);
                    let Some((path, slot, multiplier)) = plinko(rows, draw) else {
                        return error(400, "Choose 8, 12 or 16 rows.");
                    };
                    let back = payout(bet, multiplier);
                    returned += back;
                    drops.push(json!({"game":game,"bet":bet,"rows":rows,"path":path,"slot":slot,"multiplier":multiplier,"back":back}));
                }
                self.credit(&who, returned - total, "Plinko", now)?;
                if balls == 1 {
                    drops.remove(0)
                } else {
                    json!({"game":game,"bet":total,"back":returned,"rows":rows,"balls":drops})
                }
            }
            ("crash", "check" | "collect") => {
                let Some(mut f) = flight.filter(|f| Some(&f.round) == body.round.as_ref()) else {
                    return error(409, "That flight is no longer available.");
                };
                if action == "collect" {
                    if f.elapsed < 0 {
                        return error(400, "Wait for takeoff to collect.");
                    }
                    self.collect_flight(&st.id, &mut f, now)?;
                }
                tagged(game, f)
            }
            ("crash" | "slide", _) => {
                let Some(target) = body
                    .target
                    .filter(|t| (MIN_TARGET..=MAX_MULTIPLIER).contains(t))
                else {
                    return error(400, "Choose a target from 1.10× to 100×.");
                };
                let stop = multiplier(below(ROLLS)?);
                if ask.starts_flight() {
                    let flight = Flight::new(random_hex(16)?, bet, target, now, stop);
                    self.start_flight(&st.id, &flight)?;
                    self.credit(&who, -bet, "Crash bet", now)?;
                    tagged(game, flight.view(now))
                } else {
                    let back = if stop >= target {
                        payout(bet, target)
                    } else {
                        0
                    };
                    self.credit(
                        &who,
                        back - bet,
                        if game == "crash" { "Crash" } else { "Slide" },
                        now,
                    )?;
                    json!({"game":game,"bet":bet,"target":target,"multiplier":stop,"back":back})
                }
            }
            ("mines", "start") => {
                let count = body.mines.unwrap_or_default();
                let Some(total) = boards(count) else {
                    return error(400, "Choose between 1 and 10 mines.");
                };
                let Some(board) = Board::new(random_hex(16)?, bet, count, below(total)?) else {
                    return error(400, "Choose between 1 and 10 mines.");
                };
                self.keep_board(&st.id, &board)?;
                self.credit(&who, -bet, "Mines bet", now)?;
                tagged(game, board.active())
            }
            ("mines", _) => {
                let Some(mut board) = self
                    .mine_board(&st.id)?
                    .filter(|b| Some(&b.round) == body.round.as_ref())
                else {
                    return error(409, "That board is no longer active.");
                };
                let move_result = if action == "collect" {
                    let Some(result) = board.collect() else {
                        return error(400, "Find a gem before collecting.");
                    };
                    result
                } else {
                    let Some(tile) = body.tile.filter(|t| *t < 25) else {
                        return error(400, "Choose a tile on this board.");
                    };
                    let Some(result) = board.pick(tile) else {
                        return error(409, "You already picked that tile.");
                    };
                    result
                };
                if move_result.outcome.is_some() {
                    // A second collection must see the closed board, not a
                    // temporary cooldown that suggests it can try again.
                    limit = None;
                    self.end_board(v, move_result.bet, move_result.back, now)?;
                    tagged(game, move_result)
                } else {
                    let response = tagged(game, move_result);
                    self.keep_board(&st.id, &board)?;
                    response
                }
            }
            _ => return error(400, "Unknown game."),
        };
        if let Some((key, at)) = limit {
            self.mark_used(&key, at)?;
        }
        let seat = (st.clone(), self.viewer(&st.id)?);
        Response::from_json(&json!({ "result": result, "view": self.page_view(Some(&seat),now)? }))
    }
}

fn actor(v: &Viewer) -> Actor {
    Actor {
        id: v.id.clone(),
        login: v.login.clone(),
        display_name: v.name.clone(),
    }
}
