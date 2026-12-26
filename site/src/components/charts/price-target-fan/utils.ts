import type { PriceHistoryPoint } from "./types";

/** e.g. "Mon, Jul 15" - the scrub read-out's date. English without a locale. */
export const fmtScrubDate = (date: string, locale?: string) =>
  new Intl.DateTimeFormat(locale ?? "en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(date));

export const UP = "var(--foreground)";

export const MID = "var(--brand-ink)";

export const LOW = "var(--muted-foreground)";

export const W = 520;

export const H = 236;

export const PAD = { l: 58, r: 76, t: 22, b: 32 };

/** A hue as text: on the light page its lightness is capped so 11px numbers reach AA while the chroma stays, in dark it is native (`--ink-l` flips per theme on the root). */
export const ink = (c: string) => `oklch(from ${c} min(l, var(--ink-l, 1)) c h)`;

export const axisCount = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
export const dailyRate = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export const EMPTY_HISTORY: PriceHistoryPoint[] = [];

export const fmtAxisDate = (date: string, locale?: string) =>
  new Intl.DateTimeFormat(locale ?? "en-US", {
    timeZone: "UTC",
    month: "short",
    year: "numeric",
  }).format(new Date(date));
