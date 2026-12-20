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
  events?: StreamEvent[];
}

export interface StreamEvent {
  title: string;
  /** A one-off event is a fixed instant, in UTC milliseconds. */
  startsAt: number;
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

// Try offsets on both sides of the date. A clock change can affect the
// start and end differently. Pick the earlier occurrence of a repeated hour.
function toInstant(wall: ReturnType<typeof wallClock>) {
  const offsets = new Map<number, number[]>();
  return (local: number) => {
    const date = Math.floor(local / day) * day;
    let possible = offsets.get(date);
    if (!possible) {
      possible = [...new Set([date - day, date + day, date + 2 * day].map(t => t - wall(t)))];
      offsets.set(date, possible);
    }
    const candidates = possible.map(offset => local + offset).sort((a, b) => a - b);
    return candidates.find(utc => wall(utc) >= local) ?? candidates[candidates.length - 1];
  };
}

/** A datetime-local field always refers to the selected channel zone, even
 * if the creator's device is in a different zone. Reject skipped hours for
 * one-off events instead of silently moving a specific appointment. */
export function eventInstant(value: string, timeZone: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const local = Date.parse(value + 'Z');
  if (!Number.isFinite(local)) return null;
  const wall = wallClock(timeZone);
  const utc = toInstant(wall)(local);
  return wall(utc) === local && new Date(local).toISOString().slice(0, 16) === value ? utc : null;
}

export function eventField(utc: number, timeZone: string) {
  return new Date(wallClock(timeZone)(utc)).toISOString().slice(0, 16);
}

export interface StreamTime { start: number; end: number; startOnly:boolean; around:boolean }

/** Get the next occurrence of each weekly stream, including one in progress. */
export function upcoming({ timeZone, slots }: WeeklySchedule, now: number) {
  const wall = wallClock(timeZone);
  const midnight = Math.floor(wall(now) / day) * day;
  const monday = midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * day;
  const instant = toInstant(wall);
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

/** Resolve the next real offsets, then group by the displayed weekday.
 * A late Sunday stream can be a Monday morning stream for a viewer. */
export function weeklyPattern(schedule: WeeklySchedule, now: number, timeZone: string) {
  const wall = wallClock(timeZone);
  const groups: StreamTime[][] = Array.from({ length: 7 }, () => []);
  for (const stream of upcoming(schedule, now)) {
    const weekday = (new Date(wall(stream.start)).getUTCDay() + 6) % 7;
    groups[weekday].push(stream);
  }
  return groups.filter(group => group.length).map(group =>
    group.sort((a, b) => wall(a.start) % day - wall(b.start) % day));
}
