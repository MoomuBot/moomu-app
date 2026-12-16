// Adapted from beUI (https://beui.dev/casino). MIT license in LICENSE.md.
import { motion } from 'motion/react';
import { EASE_OUT } from '@/lib/ease';

// Crash follows the server clock and does not decide the stopping point here.

export const GROWTH = 1 / 4.2;
export const growth = (seconds: number) => Math.exp(GROWTH * seconds);
export const timeAt = (multiplier: number) => Math.log(multiplier) / GROWTH;

export function minesMultiplier(tiles: number, mines: number, gems: number) {
  const safeMines = Math.max(0, Math.min(Math.round(mines), tiles - 1));
  const safeGems = Math.max(0, Math.min(Math.round(gems), tiles - safeMines));
  let multiplier = 1;
  for (let i = 0; i < safeGems; i++) multiplier *= (tiles - i) / (tiles - safeMines - i);
  return multiplier;
}

/** A small ring that fills with the chance the next pick is safe. */
export function OddsRing({ safe, reduce }: { safe: number; reduce: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 14 14" className="size-3.5 -rotate-90">
      <circle cx={7} cy={7} r={5.5} fill="none" strokeWidth={2} className="stroke-foreground/10" />
      <motion.circle
        cx={7}
        cy={7}
        r={5.5}
        fill="none"
        strokeWidth={2}
        strokeLinecap="round"
        className="stroke-current"
        initial={false}
        animate={{ pathLength: safe }}
        transition={reduce ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
      />
    </svg>
  );
}

/** Rings between two tiles: 0 for the same tile, 1 for its neighbours. */
export function ringFrom(from: number, tile: number, size: number) {
  return Math.max(
    Math.abs(Math.floor(tile / size) - Math.floor(from / size)),
    Math.abs((tile % size) - (from % size)),
  );
}

// Presentation only. The result card always comes from the server.

export function decorativeValue(random: () => number, houseEdge = 0.04) {
  const edge = Math.min(Math.max(houseEdge, 0), 1);
  return Math.min(1_000_000, Math.max(1, Math.floor((100 * (1 - edge)) / (1 - random())) / 100));
}

/** Seeded by the round, so the server and client agree on every card. */
export function seeded(seed: string) {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SLIDE_EASE = [0.12, 0.7, 0.16, 1] as const;
export const DETENT = { type: 'spring', duration: .28, bounce: .2 } as const;
export const PULSE = { type: 'spring', duration: .35, bounce: .3 } as const;

// beUI's cover-flow geometry. Each slot keeps its DOM node until it moves
// completely past the edge of the mask.
export function slidePose(distance: number) {
  const gap = Math.abs(distance);
  const turn = Math.max(-50, Math.min(50, -distance * 30));
  const scale = Math.max(.8, 1.12 - .1 * gap);
  return {
    transform: 'translate3d(calc(-50% + ' + distance * 98 + 'px),-50%,0) rotateY(' + turn + 'deg) scale(' + scale + ')',
    opacity: String(Math.max(0, 1 - .2 * gap)),
  };
}

// Plinko motion planner. Every deflection comes from the server path.

export const GAP = 40; // horizontal space between pegs
export const ROW = 25; // vertical space between peg rows
export const PEG = 3.5;
export const BALL = 7;
export const TOP = 48; // first peg row
export const SLOT = 34; // slot height

const HOP_TIME = 0.066; // seconds rising after a peg
const DROP_TIME = 0.122; // seconds falling to the next peg
const HOP_HEIGHT = 7;
export const FIRST_FALL = 0.22;

const contactY = (row: number) => TOP + row * ROW - PEG - BALL;

export function plan(path: number[], width: number) {
  const rows = path.length;
  const center = width / 2;
  const points = [{ x: center, y: BALL }]; // enters fully inside the board
  const steps: number[] = [FIRST_FALL]; // first fall from the chute to the top peg
  const pegs: string[] = [];
  let k = 0; // rightward steps so far
  for (let row = 0; row < rows; row++) {
    const x = center + (k - row / 2) * GAP;
    pegs.push(`${row}-${k}`);
    points.push({ x, y: contactY(row) });
    const right = path[row] === 1;
    points.push({ x: x + (right ? GAP / 4 : -GAP / 4), y: contactY(row) - HOP_HEIGHT });
    steps.push(HOP_TIME, DROP_TIME);
    if (right) k++;
  }
  // Come to rest just inside the slot's top edge, clear of its label.
  const slotY = TOP + rows * ROW - BALL + 3;
  points.push({ x: center + (k - rows / 2) * GAP, y: slotY });
  const duration = steps.reduce((sum, step) => sum + step, 0);
  const times = [0];
  for (const step of steps) times.push(times[times.length - 1] + step / duration);
  return { path: points, times, slot: k, duration, pegs };
}
