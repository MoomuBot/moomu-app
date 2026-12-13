// What /v1/channels/{key}/loyalty and loyalty/store send and take. The rules
// live in crates/moomu-core/src/loyalty.rs, store.rs and games.rs.
import type { UserLevel } from '../commands/types';

export type GameKey = 'gamble' | 'roulette' | 'slots' | 'blackjack' | 'duel';
export interface GameRule { level: UserLevel; cooldown: number | null; globalCooldown: number; minBet: number | null; maxBet: number | null }
/** Payouts as the percent of a bet that comes back (200 doubles it). */
export interface GameOdds {
  gambleWinAt: number; gambleWin: number; gambleJackpot: number; rouletteColor: number; rouletteNumber: number;
  slotsPair: number; slotsTriple: number; slotsJackpot: number; blackjackNatural: number; duelWait: number;
}
export interface GameSettings {
  gamble: boolean; roulette: boolean; slots: boolean; blackjack: boolean; duel: boolean;
  minBet: number; maxBet: number; cooldown: number;
  rules: Record<GameKey, GameRule>;
  odds: GameOdds;
  page: boolean; pageCooldown: number;
}
export interface RaffleSettings { enabled: boolean; duration: number; maxAmount: number; start: string; running: string; end: string }
export interface LoyaltySettings {
  enabled: boolean; name: string; watch: number; active: number; follow: number; sub: number;
  gift: number; cheer: number; give: boolean; games: GameSettings; raffle: RaffleSettings;
}
export interface LoyaltyView {
  settings: LoyaltySettings; permission: 'ok' | 'missing' | 'expired'; live: boolean; botOn: boolean;
  viewers: number; everyMinutes: number;
}
export type ViewerPlatform = 'twitch' | 'kick' | 'youtube';
export interface PointsViewer { id: string; platform: ViewerPlatform; login: string; name: string; balance: number; earned: number }
export interface PointsEntry { id: number; delta: number; reason: string; at: number }
export interface StoreItem { id: string; name: string; description: string; cost: number; enabled: boolean; stock: number | null; cooldown: number; input: boolean }
export interface StoreSettings { enabled: boolean; items: StoreItem[] }
export interface StoreView { settings: StoreSettings; pointsOn: boolean; pointsName: string; botOn: boolean; login?: string; pending: number }
