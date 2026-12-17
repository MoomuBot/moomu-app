import type { Slot } from './times';

const DAY = 1440;
const WEEK = 7 * DAY;

export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** A stream time and every day it repeats on. The server keeps one slot per day. */
export interface Repeat {
  id: number;
  /** Monday is zero. */
  days: number[];
  /** Minutes after midnight. An end before the start is the next morning. */
  start: number;
  end: number | null;
  around: boolean;
}

let lastId = 0;

/** A second time starts where the one above leaves off, so sharing a day never overlaps. */
export function newRepeat(above?: Repeat): Repeat {
  const start = above ? (above.end ?? above.start + 180) % DAY : 18 * 60;
  return { id: ++lastId, days: [], start, end: null, around: false };
}

/** Days with the same time become one row. There is always a row to fill in. */
export function toRepeats(slots: Slot[]): Repeat[] {
  const rows = new Map<string, Repeat>();
  for (const { day, start, end, around = false } of slots) {
    const key = [start, end, around].join();
    const row = rows.get(key);
    if (row) row.days.push(day);
    else rows.set(key, { id: ++lastId, days: [day], start, end, around });
  }
  return rows.size ? [...rows.values()] : [newRepeat()];
}

export function toSlots(rows: Repeat[]): Slot[] {
  return rows
    .flatMap(({ days, start, end, around }) => days.map(day => ({ day, start, end, ...(around && { around }) })))
    .sort((a, b) => a.day - b.day || a.start - b.start);
}

const together = new Intl.ListFormat('en-GB');

/** "Every day except Thursday", the way a streamer would say it. */
export function daysName(days: number[]) {
  const on = DAYS.filter((_, day) => days.includes(day));
  const off = DAYS.filter((_, day) => !days.includes(day));
  if (!on.length) return '';
  if (!off.length) return 'Every day';
  if (off.join() === 'Saturday,Sunday') return 'Weekdays';
  if (on.join() === 'Saturday,Sunday') return 'Weekends';
  return off.length < 3 ? 'Every day except ' + together.format(off) : together.format(on);
}

export interface Clash { message: string; on: (row: number, day: number) => boolean }

/** Find streams that can't share the week, including Sunday night into Monday. */
export function findClash(rows: Repeat[]): Clash | undefined {
  const streams = rows.flatMap(({ id, days, start, end }) => days.map(day => ({
    id, day, start: day * DAY + start,
    // A stream without an end still needs its own start.
    length: end === null ? 15 : (end - start + DAY) % DAY,
  })));
  const full = DAYS.findIndex((_, day) => streams.filter(s => s.day === day).length > 4);
  if (full >= 0) return { message: `${DAYS[full]} has more than four streams.`, on: (_, day) => day === full };
  const clashing = new Set<string>();
  let message = '';
  for (const a of streams) for (const b of streams) {
    if (a === b || (b.start - a.start + WEEK) % WEEK >= a.length) continue;
    clashing.add(a.id + ':' + a.day).add(b.id + ':' + b.day);
    message ||= a.day === b.day ? `Two streams overlap on ${DAYS[a.day]}.`
      : `${DAYS[a.day]}’s stream runs into ${DAYS[b.day]}’s.`;
  }
  return message ? { message, on: (row, day) => clashing.has(row + ':' + day) } : undefined;
}
