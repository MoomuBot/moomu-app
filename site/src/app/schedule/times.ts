export interface Slot {
  /** Monday is zero. Times are minutes after local midnight. */
  day: number;
  start: number;
  end: number | null;
  around?: boolean;
}

export interface WeeklySchedule {
  timeZone: string;
  slots: Slot[];
}

const minute = 60_000;
const day = 1440 * minute;

export function localZone() {
  const name = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return name?.includes('/') ? name : 'UTC';
}

export const zoneName = (zone: string) => zone.replaceAll('_', ' ').replaceAll('/', ' / ');

/** Convert a moment to a UTC-shaped number carrying the creator's wall time.
 * Date.UTC handles day/month/year rollover without using the viewer's zone.
 */
function wallClock(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', hourCycle: 'h23', minute: 'numeric',
  });
  return (utc: number) => {
    const fields = Object.fromEntries(format.formatToParts(utc).map(part => [part.type, Number(part.value)]));
    return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute);
  };
}

export interface StreamTime { start: number; end: number; startOnly:boolean; around:boolean }

/** Get the next occurrence of each weekly stream, including one in progress.
 * A timezone transition can change the offset between the start and end of
 * the same stream. Try offsets on both sides of the date. During a clock
 * change choose the earlier repeated hour and shift skipped times forward.
 */
export function upcoming({ timeZone, slots }: WeeklySchedule, now: number) {
  const wall = wallClock(timeZone);
  const midnight = Math.floor(wall(now) / day) * day;
  const monday = midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * day;
  const offsets = new Map<number, number[]>();
  const instant = (local: number) => {
    const date = Math.floor(local / day) * day;
    let possible = offsets.get(date);
    if (!possible) {
      possible = [...new Set([date - day, date + day, date + 2 * day].map(t => t - wall(t)))];
      offsets.set(date, possible);
    }
    const candidates = possible.map(offset => local + offset).sort((a, b) => a - b);
    return candidates.find(utc => wall(utc) >= local) ?? candidates[candidates.length - 1];
  };
  const results: StreamTime[] = [];
  for (const slot of slots) {
    const length = slot.end == null ? 0 : (slot.end - slot.start + 1440) % 1440 * minute;
    let date = monday + slot.day * day + slot.start * minute;
    // A Sunday night stream can continue into the following Monday.
    if (date >= midnight + 6 * day) date -= 7 * day;
    for (let week = 0; week < 3; week++, date += 7 * day) {
      const start = instant(date);
      // A clock jump can erase the planned start. Shift the whole stream
      // forward and preserve its length, including when the original end
      // would now be earlier than or equal to the shifted start.
      const end = wall(start) !== date ? start + length : instant(date + length);
      if (slot.end == null ? start + (slot.around ? 30 : 1) * minute <= now : end <= now) continue;
      results.push({ start, end, startOnly:slot.end == null, around:!!slot.around });
      break;
    }
  }
  return results.sort((a, b) => a.start - b.start);
}

/** Validate against a whole week so Sunday to Monday overlaps count too. */
export function overlap(slots: Slot[]) {
  const taken = new Set<number>();
  for (const { day, start, end } of slots) {
    const startMinute = day * 1440 + start;
    const length = end == null ? 15 : (end - start + 1440) % 1440;
    for (let offset = 0; offset < length; offset += 15) {
      const at = (startMinute + offset) % (7 * 1440);
      if (taken.has(at)) return Math.floor(at / 1440);
      taken.add(at);
    }
  }
  return undefined;
}
