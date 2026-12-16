export const labels = {
  crash: 'Crash', mines: 'Mines', plinko: 'Plinko', slide: 'Slide',
};
export type Game = keyof typeof labels;
export const games = Object.keys(labels) as Game[];
export const LAUNCH_GAP = 0.12; // seconds between Plinko balls
export const multiplier = (hundredths: number) => (hundredths / 100).toFixed(2) + '×';
export const short = (hundredths: number) => (hundredths / 100) + '×';

interface Round { bet: number; back: number }
export interface Flight extends Round {
  game: 'crash'; stop?:number; target: number; multiplier: number; round: string; elapsed: number;
  outcome: null | 'crash' | 'collect' | 'auto';
}
export interface Board extends Round {
  game: 'mines'; round: string; mines: number; picks: number[]; multiplier: number; next: number;
  outcome: null | 'mine' | 'collect' | 'clear'; bombs?: number[]; hit?: number;
}
interface Ball extends Round {
  game: 'plinko'; rows: number; path: number[]; slot: number; multiplier: number;
}
export type Drop = (Ball & {balls?:never}) | (Round & {game:'plinko'; rows:number; balls:Ball[]});
export interface Slide extends Round { game: 'slide'; target: number; multiplier: number }
export type Result = Flight | Board | Drop | Slide;
interface Limits { on: boolean; minBet: number; maxBet: number }
export interface View extends Record<Game, Limits> {
  key?: string; on: boolean; pointsName: string; cooldown: number;
  plinko: Limits & { maxBalls?:number; cooldown?:number; payouts: Record<number, number[]> };
  me: null | {
    platforms: string[]; balance: number;
    mines: Board | null; crash: Flight | null;
    wait: Record<Game | 'action', number>;
  };
}
export interface Reply { view: View; result: Result }
export type Move = {
  balls?: number; action?: 'volley' | 'start' | 'check' | 'collect' | 'pick';
  bet?: number; rows?: number; target?: number; tile?: number; mines?: number; round?: string;
};
export function resultLine(result: Result, name: string) {
  const net = result.back - result.bet;
  const face = net > 0 ? '+' + net.toLocaleString() : net.toLocaleString();
  const line = net ? face + ' ' + name : 'Bet returned';
  switch (result.game) {
    case 'crash': return (result.outcome === 'crash' ? 'Crashed at ' : 'Collected at ') + multiplier(result.multiplier) + ' · ' + line;
    case 'slide': return multiplier(result.multiplier) + ' · ' + line;
    case 'plinko': return (result.balls ? result.balls.length + ' balls' : short(result.multiplier)) + ' · ' + line;
    case 'mines': return (result.outcome === 'mine' ? 'Mine hit' : 'Collected at ' + multiplier(result.multiplier)) + ' · ' + line;
  }
}
