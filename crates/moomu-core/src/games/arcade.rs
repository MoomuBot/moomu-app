//! Points-only games for the public channel page. Amounts are whole points,
//! multipliers are in hundredths. The caller supplies all randomness and time.
use super::{GameSettings, UserLevel, MAX_BET};
use serde::{Deserialize, Serialize};

pub const MAX_MULTIPLIER: u32 = 10_000;
pub const MIN_TARGET: u32 = 110;
pub const ROLLS: u32 = 100_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArcadeSettings {
    pub crash: bool,
    pub mines: bool,
    pub plinko: bool,
    pub slide: bool,
    pub min_bet: u32,
    pub max_bet: u32,
}

impl GameSettings {
    pub fn arcade(&self) -> ArcadeSettings {
        let mut settings = self.arcade.unwrap_or_else(|| {
            // Don't reopen a page a creator disabled or restricted to certain
            // viewers. Where possible inherit the overlap of the existing bets.
            let mut on = false;
            let mut min_bet = 1;
            let mut max_bet = 0;
            for (enabled, rule) in [
                (self.slots, &self.rules.slots),
                (self.blackjack, &self.rules.blackjack),
            ] {
                if !self.page || !enabled || rule.level != UserLevel::Everyone {
                    continue;
                }
                let low = rule.min_bet.unwrap_or(self.min_bet);
                let high = rule.max_bet.unwrap_or(self.max_bet);
                on = true;
                min_bet = min_bet.max(low);
                if high > 0 && (max_bet == 0 || high < max_bet) {
                    max_bet = high;
                }
            }
            if !on {
                min_bet = self.min_bet;
                max_bet = self.max_bet;
            } else if max_bet != 0 && min_bet > max_bet {
                on = false;
            }
            ArcadeSettings {
                crash: on,
                mines: on,
                plinko: on,
                slide: on,
                min_bet,
                max_bet,
            }
        });
        settings.min_bet = settings.min_bet.clamp(1, MAX_BET as u32);
        if settings.max_bet != 0 {
            settings.max_bet = settings.max_bet.clamp(settings.min_bet, MAX_BET as u32);
        }
        settings
    }

    pub fn any_page_game(&self) -> bool {
        let a = self.arcade();
        self.page && (a.crash || a.slide || a.mines || a.plinko)
    }
}

pub fn payout(bet: i64, multiplier: u32) -> i64 {
    bet * i64::from(multiplier) / 100
}

/// Uniform draw below ROLLS. For any allowed target t, the proportion
/// reaching it is floor(96 * ROLLS / t) / ROLLS. The cap never changes
/// the chance of reaching a lower target.
pub fn multiplier(draw: u32) -> u32 {
    let scaled = 96 * u64::from(ROLLS) / (u64::from(draw) + 1);
    scaled.clamp(100, u64::from(MAX_MULTIPLIER)) as u32
}

pub fn plinko_payouts(rows: u8) -> Option<&'static [u32]> {
    match rows {
        8 => Some(&[1000, 250, 125, 78, 40, 78, 125, 250, 1000]),
        12 => Some(&[
            2000, 700, 300, 150, 100, 75, 50, 75, 100, 150, 300, 700, 2000,
        ]),
        16 => Some(&[
            4000, 1600, 600, 300, 200, 140, 100, 72, 40, 72, 100, 140, 200, 300, 600, 1600, 4000,
        ]),
        _ => None,
    }
}

/// One fair bit per peg. Right moves alone determine the landing slot.
pub fn plinko(rows: u8, draw: u16) -> Option<(Vec<u8>, usize, u32)> {
    let table = plinko_payouts(rows)?;
    let path: Vec<u8> = (0..rows).map(|i| ((draw >> i) & 1) as u8).collect();
    let slot = path.iter().map(|v| usize::from(*v)).sum::<usize>();
    Some((path, slot, table[slot]))
}

/// Only stored inside the channel. The result below never includes the
/// hidden stop while the round is live.
#[derive(Serialize, Deserialize)]
pub struct Flight {
    round: String,
    bet: i64,
    target: u32,
    takeoff: i64,
    stop: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Finish {
    Auto,
    Crash,
    Collect,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FlightView {
    pub round: String,
    pub bet: i64,
    pub target: u32,
    pub elapsed: i64,
    pub multiplier: u32,
    pub back: i64,
    pub outcome: Option<Finish>,
    /// Revealed after settlement for the rest of the animation. The payout
    /// stays fixed at multiplier, even if the flight continued much further.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop: Option<u32>,
    /// Only a view constructed from the server's original flight can collect.
    #[serde(skip)]
    hidden_stop: Option<u32>,
}

impl FlightView {
    /// Mark a still-live receipt for payout once takeoff has happened.
    pub fn collect(&mut self) -> bool {
        if self.elapsed < 0 || self.outcome.is_some() {
            return false;
        }
        let Some(stop) = self.hidden_stop.take() else {
            return false;
        };
        self.outcome = Some(Finish::Collect);
        self.stop = Some(stop);
        true
    }
}

impl Flight {
    pub fn new(round: String, bet: i64, target: u32, now: i64, stop: u32) -> Self {
        Self {
            round,
            bet,
            target,
            takeoff: now + 500,
            stop,
        }
    }

    pub fn due(&self) -> i64 {
        let limit = f64::from(self.stop.min(self.target)) / 100.0;
        self.takeoff + (limit.ln() * 4_200.0).ceil() as i64
    }

    pub fn view(&self, now: i64) -> FlightView {
        // Check the deadline first. Network or alarm delays cannot move a
        // manual collection past the stop, even by a single tick.
        let due = self.due();
        let elapsed = due.min(now) - self.takeoff;
        let (multiplier, outcome) = if now >= due {
            if self.stop >= self.target {
                (self.target, Some(Finish::Auto))
            } else {
                (self.stop, Some(Finish::Crash))
            }
        } else {
            let current = (100.0 * (elapsed.max(0) as f64 / 4_200.0).exp()).floor() as u32;
            (current, None)
        };
        FlightView {
            round: self.round.clone(),
            bet: self.bet,
            target: self.target,
            elapsed,
            multiplier,
            back: if outcome == Some(Finish::Crash) {
                0
            } else {
                payout(self.bet, multiplier)
            },
            outcome,
            stop: outcome.map(|_| self.stop),
            hidden_stop: outcome.is_none().then_some(self.stop),
        }
    }
}

const TILES: u8 = 25;

/// All board counts fit u32 for the supported sizes.
fn choose(n: u8, k: u8) -> u32 {
    if k > n {
        return 0;
    }
    (1..=k).fold(1, |v, i| v * u32::from(n + 1 - i) / u32::from(i))
}

pub fn boards(mines: u8) -> Option<u32> {
    (1..=10).contains(&mines).then(|| choose(TILES, mines))
}

#[derive(Serialize, Deserialize)]
pub struct Board {
    pub round: String,
    pub bet: i64,
    bombs: Vec<u8>,
    picks: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BoardFinish {
    Mine,
    Collect,
    Clear,
}

#[derive(Debug, Serialize)]
pub struct BoardView<'a> {
    round: &'a str,
    pub bet: i64,
    mines: usize,
    picks: &'a [u8],
    multiplier: u32,
    next: u32,
    pub back: i64,
    pub outcome: Option<BoardFinish>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bombs: Option<&'a [u8]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hit: Option<u8>,
}

impl Board {
    /// Map a single uniform index to one of C(25, mines) distinct boards.
    /// At each step partition the remaining choices by whether tile i is safe.
    pub fn new(round: String, bet: i64, mines: u8, mut draw: u32) -> Option<Self> {
        if draw >= boards(mines)? {
            return None;
        }
        let mut left = mines;
        let mut bombs = Vec::with_capacity(usize::from(mines));
        for i in 0..TILES {
            let safe = choose(TILES - i - 1, left);
            if draw >= safe {
                bombs.push(i);
                left -= 1;
                if left == 0 {
                    break;
                }
                draw -= safe;
            }
        }
        Some(Self {
            round,
            bet,
            bombs,
            picks: vec![],
        })
    }

    // After n safe picks, C(25-n, mines) boards could still be in play.
    // Calculate directly instead of accumulating rounding on every pick.
    fn factor(&self, n: u8) -> u32 {
        if n == 0 {
            return 100;
        }
        let m = self.bombs.len() as u8;
        let remaining = choose(TILES - n, m);
        if remaining == 0 {
            return 0;
        }
        (96 * choose(TILES, m) / remaining).min(MAX_MULTIPLIER)
    }

    fn result(&self, outcome: Option<BoardFinish>, hit: Option<u8>) -> BoardView<'_> {
        let n = self.picks.len() as u8;
        let multiplier = self.factor(n);
        BoardView {
            round: &self.round,
            bet: self.bet,
            mines: self.bombs.len(),
            picks: &self.picks,
            multiplier,
            next: if outcome.is_none() {
                self.factor(n + 1)
            } else {
                0
            },
            back: if hit.is_none() {
                payout(self.bet, multiplier)
            } else {
                0
            },
            outcome,
            bombs: outcome.map(|_| self.bombs.as_slice()),
            hit,
        }
    }

    pub fn active(&self) -> BoardView<'_> {
        self.result(None, None)
    }

    pub fn collect(&self) -> Option<BoardView<'_>> {
        (!self.picks.is_empty()).then(|| self.result(Some(BoardFinish::Collect), None))
    }

    /// Caller consumes the stored board after every terminal result.
    pub fn pick(&mut self, tile: u8) -> Option<BoardView<'_>> {
        if tile >= TILES || self.picks.contains(&tile) {
            return None;
        }
        if self.bombs.contains(&tile) {
            return Some(self.result(Some(BoardFinish::Mine), Some(tile)));
        }
        self.picks.push(tile);
        let cleared = self.picks.len() + self.bombs.len() == usize::from(TILES)
            || self.factor(self.picks.len() as u8) == MAX_MULTIPLIER;
        Some(self.result(cleared.then_some(BoardFinish::Clear), None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::games::check_page_bet;

    #[test]
    fn defaults_preserve_previous_settings_and_respect_the_master_switch() {
        let fresh = GameSettings::default();
        let a = fresh.arcade();
        assert!(a.crash && a.plinko && a.mines && a.slide);
        assert_eq!((a.min_bet, a.max_bet), (10, 0));
        let mut old = GameSettings::default();
        old.rules.slots.max_bet = Some(250);
        old.rules.blackjack.min_bet = Some(25);
        let inherited = old.arcade();
        assert_eq!((inherited.min_bet, inherited.max_bet), (25, 250));
        old.rules.slots.level = UserLevel::Subscriber;
        old.blackjack = false;
        assert!(!old.any_page_game());
        old.arcade = Some(a);
        assert!(old.any_page_game());
        old.page = false;
        assert!(!old.any_page_game());
        let mut restored: GameSettings =
            serde_json::from_str(&serde_json::to_string(&old).unwrap()).unwrap();
        restored.page = true;
        assert_eq!(restored.arcade(), a);
        let disabled: GameSettings =
            serde_json::from_str(r#"{"slots":false,"blackjack":false}"#).unwrap();
        assert!(!disabled.validated().any_page_game());
    }

    #[test]
    fn whole_point_bets_have_an_absolute_limit() {
        for bet in [-1, 0, 9, 501, MAX_BET + 1] {
            assert!(check_page_bet(10, 500, bet, MAX_BET + 2, "stars").is_err());
        }
        assert!(check_page_bet(1, 0, MAX_BET + 1, MAX_BET + 2, "stars").is_err());
        assert!(check_page_bet(1, 0, 101, 100, "stars").is_err());
        assert!(check_page_bet(1, 0, MAX_BET, MAX_BET, "stars").is_ok());
        assert!(check_page_bet(10, 500, 500, 500, "stars").is_ok());
        assert_eq!(payout(11, 125), 13);
        assert_eq!(payout(MAX_BET, MAX_MULTIPLIER), 1_000_000_000);
    }

    #[test]
    fn thresholds_have_the_promised_chance_of_success() {
        assert_eq!(multiplier(0), MAX_MULTIPLIER);
        assert_eq!(multiplier(ROLLS - 1), 100);
        for target in MIN_TARGET..=MAX_MULTIPLIER {
            let winners = (96 * u64::from(ROLLS) / u64::from(target)) as u32;
            assert!(multiplier(winners - 1) >= target);
            assert!(multiplier(winners) < target);
        }
    }

    #[test]
    fn every_drop_matches_the_physical_slot_and_the_table_average() {
        for rows in [8, 12, 16] {
            let table = plinko_payouts(rows).unwrap();
            assert!(table.iter().eq(table.iter().rev()));
            let mut total = 0u64;
            for draw in 0..(1u32 << rows) {
                let (path, slot, multiplier) = plinko(rows, draw as u16).unwrap();
                assert_eq!(path.len(), usize::from(rows));
                assert_eq!(slot, draw.count_ones() as usize);
                assert_eq!(multiplier, table[slot]);
                total += u64::from(multiplier);
            }
            assert!((95.0..96.0).contains(&(total as f64 / f64::from(1u32 << rows))));
        }
        assert!(plinko(7, 0).is_none());
    }

    #[test]
    fn collection_is_possible_only_during_an_active_flight() {
        let f = Flight::new("one".into(), 100, 200, 0, 150);
        assert!(!f.view(499).collect());
        let mut airborne = f.view(900);
        assert_eq!((airborne.elapsed, airborne.multiplier), (400, 109));
        let data = serde_json::to_value(&airborne).unwrap();
        assert!(data.get("stop").is_none() && data.get("due").is_none());
        assert!(data.get("hidden_stop").is_none());
        assert!(!serde_json::from_value::<FlightView>(data)
            .unwrap()
            .collect());
        assert!(airborne.collect());
        assert_eq!(airborne.stop, Some(150));
        assert_eq!(
            (airborne.outcome, airborne.back),
            (Some(Finish::Collect), 109)
        );
        assert!(!airborne.collect());
        let mut crashed = f.view(f.due());
        assert_eq!(
            (crashed.multiplier, crashed.back, crashed.outcome),
            (150, 0, Some(Finish::Crash))
        );
        assert!(!crashed.collect());
        assert_eq!(crashed.stop, Some(150));
        let win = Flight::new("two".into(), 100, 200, 0, 200);
        assert!(win.view(win.due() - 1).outcome.is_none());
        assert_eq!(win.view(1_000_000).outcome, Some(Finish::Auto));
        assert_eq!(win.view(win.due()).back, 200);
        let early = Flight::new("three".into(), 100, 200, 0, 100);
        assert_eq!(early.view(500).outcome, Some(Finish::Crash));
    }

    #[test]
    fn terminal_flight_reveals_the_stop_without_changing_the_payout() {
        let flight = Flight::new("auto".into(), 73, 210, 0, 1435);
        for now in [0, 500, flight.due() - 1] {
            let receipt = serde_json::to_value(flight.view(now)).unwrap();
            assert!(receipt.get("stop").is_none());
            assert!(receipt.get("hidden_stop").is_none());
            assert!(receipt.get("due").is_none());
        }
        let mut saved = serde_json::to_value(flight.view(flight.due())).unwrap();
        assert_eq!(saved["stop"], 1435);
        assert_eq!(saved["multiplier"], 210);
        assert_eq!(saved["back"], 153);
        assert_eq!(saved["outcome"], "auto");
        for legacy in [false, true] {
            if legacy {
                saved.as_object_mut().unwrap().remove("stop");
            }
            let mut replay: FlightView = serde_json::from_value(saved.clone()).unwrap();
            assert!(!replay.collect());
            assert_eq!(serde_json::to_value(replay).unwrap(), saved);
        }
    }

    #[test]
    fn all_three_mine_boards_are_equally_likely_and_unique() {
        assert_eq!(boards(0), None);
        assert_eq!(boards(11), None);
        let mut layouts = std::collections::HashSet::new();
        for draw in 0..boards(3).unwrap() {
            let b = Board::new("a".into(), 100, 3, draw).unwrap();
            assert_eq!(b.bombs.len(), 3);
            assert!(layouts.insert(b.bombs));
        }
        assert_eq!(layouts.len(), 2300);
    }

    #[test]
    fn no_hidden_tiles_escape_until_a_board_ends() {
        let mut b = Board::new("a".into(), 100, 3, 0).unwrap();
        assert!(b.collect().is_none());
        assert!(b.pick(25).is_none());
        let first = b.pick(0).unwrap();
        assert_eq!((first.multiplier, first.back), (109, 109));
        assert!(serde_json::to_value(&first).unwrap().get("bombs").is_none());
        assert!(b.pick(0).is_none());
        let mut restored: Board =
            serde_json::from_str(&serde_json::to_string(&b).unwrap()).unwrap();
        assert_eq!(restored.active().picks, &[0]);
        let collected = b.collect().unwrap();
        assert_eq!(collected.bombs.unwrap(), &[22, 23, 24]);
        let hit = restored.pick(23).unwrap();
        assert_eq!(
            (hit.hit, hit.back, hit.outcome),
            (Some(23), 0, Some(BoardFinish::Mine))
        );
    }

    #[test]
    fn each_safe_pick_pays_the_preview_and_stops_at_the_cap() {
        for mines in 1..=10 {
            let mut b = Board::new("a".into(), MAX_BET, mines, 0).unwrap();
            for i in 0..(TILES - mines) {
                let preview = b.active().next;
                let v = b.pick(i).unwrap();
                assert_eq!(preview, v.multiplier);
                assert!(v.multiplier <= MAX_MULTIPLIER);
                if v.outcome == Some(BoardFinish::Clear) {
                    assert!(v.multiplier == MAX_MULTIPLIER || i + 1 == TILES - mines);
                    break;
                }
                assert_ne!(v.next, 0);
            }
        }
    }
}
