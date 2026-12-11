//! Slots and blackjack on a channel's Moomu page, played with the
//! channel's loyalty points.
//!
//! The browser only asks and shows. Who is playing comes from the Moomu
//! session (the platform accounts signed in), never from the request body.
//! The Durable Object draws every reel and card with the platform's secure
//! random source, checks the bet and changes the balance in one step with no
//! wait in between, so two quick clicks cannot spend the same points twice
//! and a balance never goes below zero. A blackjack hand lives only in the
//! Durable Object, and the dealer's second card never leaves it until the
//! hand is over.
//!
//! The points are free loyalty points with no cash value: nothing here
//! touches tips or Stripe.

use moomu_core::games::{
    deal, hit, slots_back, slots_payback, stand, Game, Hand, HandView, Play, ANSWER_MS, MAX_BET,
    PAGE_MIN_ACTION_MS, SYMBOLS,
};
use moomu_core::{Actor, Platform};
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::*;

use crate::channel::ChannelDo;
use crate::loyalty::Viewer;
use crate::util::random_bytes;

/// The platforms a viewer can hold points under.
const SEAT_PLATFORMS: [&str; 3] = ["twitch", "kick", "youtube"];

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
    platform: Option<String>,
    #[serde(default)]
    game: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    bet: Option<i64>,
}

/// The page's own part of a play request.
#[derive(Deserialize)]
struct PlayBody {
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    bet: Option<i64>,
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

async fn ask_channel(env: &Env, key: &str, ask: &PlayAsk) -> Result<Response> {
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(serde_json::to_string(ask)?.into()));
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
/// signed in, their points and any hand they are playing.
pub(crate) async fn view(req: &Request, env: &Env, key: &str) -> Result<Response> {
    let seats = crate::auth::session(req, env)
        .await?
        .map(|s| seats_of(&s))
        .unwrap_or_default();
    let platform = req
        .url()?
        .query_pairs()
        .find(|(k, _)| k == "as")
        .map(|(_, v)| v.chars().take(10).collect());
    let ask = PlayAsk {
        seats,
        platform,
        ..PlayAsk::default()
    };
    ask_channel(env, key, &ask).await
}

/// `POST /v1/games/{key}/{slots|blackjack}`: one spin, deal, hit or stand.
pub(crate) async fn play(mut req: Request, env: &Env, key: &str, game: &str) -> Result<Response> {
    if !matches!(game, "slots" | "blackjack") {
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
    let ask = PlayAsk {
        seats,
        platform: body.platform.map(|p| p.chars().take(10).collect()),
        game: Some(game.into()),
        action: body.action.map(|a| a.chars().take(10).collect()),
        bet: body.bet,
    };
    ask_channel(env, key, &ask).await
}

/// A random number below `n` from the secure source.
fn below(n: u32) -> Result<u32> {
    let b = random_bytes::<8>()?;
    Ok((u64::from_le_bytes(b) % u64::from(n.max(1))) as u32)
}

/// Fresh random cards for one hit or stand. Nothing about the next card is
/// stored anywhere before it is drawn.
fn drawer() -> Result<impl FnMut() -> u8> {
    let cards: Vec<u8> = (0..24)
        .map(|_| Ok(1 + below(13)? as u8))
        .collect::<Result<_>>()?;
    let mut i = 0;
    Ok(move || {
        let c = cards[i % cards.len()];
        i += 1;
        c
    })
}

fn refuse(status: u16, message: &str, view: serde_json::Value) -> Result<Response> {
    Ok(Response::from_json(&json!({ "error": message, "view": view }))?.with_status(status))
}

impl ChannelDo {
    fn hand_key(id: &str) -> String {
        // The same key chat's !blackjack uses, so a viewer has one hand.
        format!("bj:{id}")
    }

    fn open_hand(&self, id: &str) -> Result<Option<Hand>> {
        Ok(self
            .config(&Self::hand_key(id))?
            .and_then(|v| serde_json::from_str(&v).ok()))
    }

    fn drop_hand(&self, id: &str) -> Result<()> {
        self.sql.exec(
            "DELETE FROM config WHERE key = ?",
            vec![Self::hand_key(id).into()],
        )?;
        Ok(())
    }

    /// End a played hand: drop it and pay what it pays.
    fn end_hand(&self, who: &Actor, back: i64, now: i64) -> Result<()> {
        self.drop_hand(&who.id)?;
        if back > 0 {
            self.credit(who, back, "Blackjack", now)?;
        }
        Ok(())
    }

    /// Milliseconds before `key` may be used again.
    fn page_wait(&self, key: &str, wait_ms: i64, now: i64) -> Result<i64> {
        Ok(self
            .last_used(key)?
            .map_or(0, |at| (at + wait_ms - now).max(0)))
    }

    /// Which of the person's accounts plays: the one asked for, or the one
    /// with the most points here.
    fn seat(&self, ask: &PlayAsk) -> Result<Option<(Seat, Option<Viewer>)>> {
        let mut found: Vec<(Seat, Option<Viewer>)> = Vec::new();
        for s in &ask.seats {
            found.push((s.clone(), self.viewer(&s.id)?));
        }
        if let Some(p) = &ask.platform {
            return Ok(found.into_iter().find(|(s, _)| &s.platform == p));
        }
        found.sort_by_key(|(_, v)| std::cmp::Reverse(v.as_ref().map_or(-1, |v| v.balance)));
        Ok(found.into_iter().next())
    }

    /// Everything the page shows. `seat` is who is playing, if anyone.
    fn page_view(
        &self,
        ask: &PlayAsk,
        seat: Option<&(Seat, Option<Viewer>)>,
        now: i64,
    ) -> Result<serde_json::Value> {
        let s = self.loyalty_settings()?;
        let g = &s.games;
        let game = |k: Game| {
            let l = g.limits(k);
            json!({
                "on": s.enabled && g.on_page(k),
                "minBet": l.min_bet,
                "maxBet": l.max_bet,
            })
        };
        let mut seats = Vec::new();
        for st in &ask.seats {
            let v = self.viewer(&st.id)?;
            seats.push(json!({
                "platform": st.platform,
                "name": v.as_ref().map(|v| v.name.clone()),
                "balance": v.map_or(0, |v| v.balance),
            }));
        }
        let me = match seat {
            Some((st, v)) => {
                let hand = self.open_hand(&st.id)?;
                let wait = |k: Game| {
                    self.page_wait(
                        &format!("pg:{}:{}", k.key(), st.id),
                        i64::from(g.page_cooldown) * 1000,
                        now,
                    )
                };
                json!({
                    "platform": st.platform,
                    "name": v.as_ref().map(|v| v.name.clone()),
                    "balance": v.as_ref().map_or(0, |v| v.balance),
                    "hand": hand.as_ref().map(HandView::going),
                    "wait": {
                        "slots": wait(Game::Slots)?,
                        "blackjack": wait(Game::Blackjack)?,
                    },
                })
            }
            None => serde_json::Value::Null,
        };
        Ok(json!({
            "on": s.enabled && (g.on_page(Game::Slots) || g.on_page(Game::Blackjack)),
            "pointsName": s.name,
            "cooldown": g.page_cooldown,
            "slots": game(Game::Slots),
            "blackjack": game(Game::Blackjack),
            "odds": {
                "slotsPair": g.odds.slots_pair,
                "slotsTriple": g.odds.slots_triple,
                "slotsJackpot": g.odds.slots_jackpot,
                "slotsPayback": (slots_payback(&g.odds) * 10.0).round() / 10.0,
                "blackjackNatural": g.odds.blackjack_natural,
            },
            "symbols": SYMBOLS.len(),
            "seats": seats,
            "me": me,
        }))
    }

    /// Whether the channel page shows its Games tab.
    pub(crate) fn page_games_on(&self) -> Result<bool> {
        let s = self.loyalty_settings()?;
        Ok(s.enabled && (s.games.on_page(Game::Slots) || s.games.on_page(Game::Blackjack)))
    }

    /// `POST /play` from the Worker: the page's view, or one play. Nothing
    /// here waits on anything, so each request runs start to end alone.
    pub(crate) fn play_page(&self, ask: PlayAsk, now: i64) -> Result<Response> {
        let seat = self.seat(&ask)?;
        if let Some((st, Some(v))) = &seat {
            // A hand left too long stands where it is, as it does in chat.
            if let Some(hand) = self.open_hand(&st.id)? {
                if now - hand.at > ANSWER_MS {
                    let who = actor(v);
                    let mut draw = drawer()?;
                    let pays = self.loyalty_settings()?.games.odds.blackjack_natural;
                    if let Play::Done { back, .. } = stand(hand, pays, &mut draw, "", "") {
                        self.end_hand(&who, back, now)?;
                    }
                }
            }
        }
        let Some(game) = ask.game.as_deref() else {
            return Response::from_json(&self.page_view(&ask, seat.as_ref(), now)?);
        };
        let s = self.loyalty_settings()?;
        let g = &s.games;
        let name = s.name.as_str();
        let kind = if game == "slots" {
            Game::Slots
        } else {
            Game::Blackjack
        };
        let view = |seat: Option<&(Seat, Option<Viewer>)>| self.page_view(&ask, seat, now);
        if !s.enabled || !g.on_page(kind) {
            return refuse(
                409,
                "This game is off on this channel.",
                view(seat.as_ref())?,
            );
        }
        let Some((st, v)) = &seat else {
            return refuse(403, "Sign in with that account to play.", view(None)?);
        };
        let Some(v) = v else {
            return refuse(
                409,
                &format!(
                    "You have no {name} on this channel yet. You earn them by watching the streams."
                ),
                view(seat.as_ref())?,
            );
        };
        let who = actor(v);
        let action = ask.action.as_deref().unwrap_or("deal");
        let starts = kind == Game::Slots || action == "deal";
        // A hand that is going is finished before another is dealt.
        if kind == Game::Blackjack && action == "deal" {
            if let Some(hand) = self.open_hand(&st.id)? {
                return Ok(Response::from_json(&json!({
                    "error": "Finish the hand you are playing first.",
                    "view": view(seat.as_ref())?,
                    "hand": HandView::going(&hand),
                }))?
                .with_status(409));
            }
        }
        // How often one viewer may play: the streamer's wait between spins
        // and deals, and a short floor between hits and stands.
        let (limit_key, limit_ms) = if starts {
            (
                format!("pg:{}:{}", kind.key(), st.id),
                i64::from(g.page_cooldown) * 1000,
            )
        } else {
            (format!("pg:act:{}", st.id), PAGE_MIN_ACTION_MS)
        };
        let left = self.page_wait(&limit_key, limit_ms, now)?;
        if left > 0 {
            let secs = (left + 999) / 1000;
            return refuse(
                429,
                &format!(
                    "Wait {secs} second{} before playing again.",
                    if secs == 1 { "" } else { "s" }
                ),
                view(seat.as_ref())?,
            );
        }
        let bet = ask.bet.unwrap_or(0).clamp(0, MAX_BET);
        let pays = g.odds.blackjack_natural;
        let result = match (kind, action) {
            (Game::Slots, _) => {
                if let Err(m) = g.page_check(kind, bet, v.balance, name) {
                    return refuse(400, &m, view(seat.as_ref())?);
                }
                let n = SYMBOLS.len() as u32;
                let reels = [below(n)?, below(n)?, below(n)?].map(|r| r as usize);
                let back = slots_back(reels, bet, &g.odds);
                self.mark_used(&limit_key, now)?;
                self.credit(&who, back - bet, "Slots", now)?;
                json!({ "game": "slots", "reels": reels, "bet": bet, "back": back })
            }
            (_, "deal") => {
                if let Err(m) = g.page_check(kind, bet, v.balance, name) {
                    return refuse(400, &m, view(seat.as_ref())?);
                }
                self.mark_used(&limit_key, now)?;
                self.credit(&who, -bet, "Blackjack bet", now)?;
                let mut draw = drawer()?;
                self.hand_result(&who, deal(bet, now, pays, &mut draw, "", ""), now)?
            }
            (_, "hit" | "stand") => {
                let Some(hand) = self.open_hand(&st.id)? else {
                    return refuse(409, "Deal a new hand first.", view(seat.as_ref())?);
                };
                self.mark_used(&limit_key, now)?;
                let mut draw = drawer()?;
                let play = if action == "hit" {
                    hit(hand, pays, &mut draw, "", "")
                } else {
                    stand(hand, pays, &mut draw, "", "")
                };
                self.hand_result(&who, play, now)?
            }
            _ => {
                return refuse(
                    400,
                    "That move is not part of blackjack.",
                    view(seat.as_ref())?,
                )
            }
        };
        let seat = self.seat(&PlayAsk {
            seats: vec![st.clone()],
            ..PlayAsk::default()
        })?;
        Response::from_json(&json!({ "result": result, "view": view(seat.as_ref())? }))
    }

    /// Keep a hand that is going, or settle one that ended.
    fn hand_result(&self, who: &Actor, play: Play, now: i64) -> Result<serde_json::Value> {
        Ok(match play {
            Play::Going(hand, _) => {
                self.set_config(&Self::hand_key(&who.id), &serde_json::to_string(&hand)?)?;
                json!({ "game": "blackjack", "hand": HandView::going(&hand) })
            }
            Play::Done { back, hand, .. } => {
                self.end_hand(who, back, now)?;
                json!({ "game": "blackjack", "hand": HandView::done(&hand, back) })
            }
        })
    }
}

fn actor(v: &Viewer) -> Actor {
    Actor {
        id: v.id.clone(),
        login: v.login.clone(),
        display_name: v.name.clone(),
    }
}
