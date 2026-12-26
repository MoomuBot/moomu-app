import type { ReturnsCalendarCell } from "./types";

export const UP = "var(--brand-ink)";

const compact = new Intl.NumberFormat(undefined, {notation:"compact",maximumFractionDigits:0});
export const shortCount = (v:number) => v >= 1000 ? compact.format(v) : String(v);

export const total = (run:number[]) => run.reduce((sum, n) => sum + n, 0);

/** A square-root scale keeps quieter days visible next to a peak stream. */
export const tint = (v: number, range: number, on: boolean) =>
  v === 0 && !on ? "var(--muted)" :
  `color-mix(in srgb, var(--activity-fill) ${Math.round(Math.sqrt(v / range) * 56 + (on ? 22 : 9))}%, transparent)`;

export const same = (a: ReturnsCalendarCell | null, y: number, m: number) => a?.y === y && a?.m === m;

export const RING = "inset 0 0 0 1.5px var(--foreground)";
