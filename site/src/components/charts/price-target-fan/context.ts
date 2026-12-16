"use client";

import { useReducedMotion } from "motion/react";
import { createContext, useCallback, useContext, useId, useMemo, useRef } from "react";
import { useControllable } from "@/lib/hooks/use-controllable";
import { useHoverCapable } from "@/lib/hooks/use-hover-capable";
import { useLocale, useMessages } from "@/lib/i18n";
import { priceTargetFanMessages } from "./messages";
import type { PriceTargetFanActive, PriceTargetFanProps } from "./types";
import { dailyRate, EMPTY_HISTORY, fmtScrubDate, H, LOW, MID, PAD, UP, W } from "./utils";

/**
 * Cumulative activity. History draws itself to yesterday, then three
 * dashed projections fan out to the high, mean and low targets. The hot target
 * owns the header: its count rolls in on the shared NumberTicker and its
 * projection draws itself solid; the mean takes the header back on leave.
 * Scrubbing the history or hovering a target glides a value card
 * beside the point on a spring, one metric per row. Targets are focusable and
 * a tap toggles them on touch; Escape lets go. The now dot sends a slow ring
 * outward as the latest count. Reduced motion shows the finished chart,
 * moves the card without travel, and drops the ring.
 */
export function usePriceTargetFanModel({
  label: customLabel,
  current,
  targets,
  dates = {},
  history = EMPTY_HISTORY,
  active: controlledActive,
  defaultActive = null,
  onActiveChange,
  labels,
}: PriceTargetFanProps) {
  const t = useMessages("priceTargetFan", priceTargetFanMessages, labels);
  const { locale } = useLocale();
  const label = customLabel ?? t("label");
  const reduce = useReducedMotion();
  const clipId = useId();
  const fadeId = `${clipId}-fade`;
  const svgRef = useRef<SVGSVGElement>(null);
  const canHover = useHoverCapable();
  const tooltipId = useId();
  const [requestedActive, setActive, setInternalActive] = useControllable<PriceTargetFanActive | null>(
    controlledActive,
    defaultActive,
    onActiveChange,
  );
  const targetIndex =
    requestedActive?.type === "target"
      ? targets.findIndex((target) => target.key === requestedActive.key)
      : -1;
  const historyIndex =
    requestedActive?.type === "history"
      ? history.findIndex((point) => point.date === requestedActive.date)
      : -1;
  const active = targetIndex >= 0 || historyIndex >= 0 ? requestedActive : null;
  if (requestedActive && !active && controlledActive === undefined) setInternalActive(null);
  const hotT = targetIndex >= 0 ? targetIndex : null;
  const scrub = historyIndex >= 0 ? historyIndex : null;
  const setHotT = (index: number | null) =>
    setActive(index === null ? null : { type: "target", key: targets[index].key });
  const setScrub = (index: number | null) =>
    setActive(index === null ? null : { type: "history", date: history[index].date });
  const hist = useMemo(() => {
    let previous = Number.NEGATIVE_INFINITY;
    return history.map((point) => {
      const time = Date.parse(point.date);
      if (
        !/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(point.date) ||
        !Number.isFinite(time) ||
        time <= previous ||
        !Number.isFinite(point.price) ||
        point.price < 0
      ) {
        throw new RangeError(
          "PriceTargetFan history must contain non-negative totals and ascending, unique ISO dates",
        );
      }
      previous = time;
      return point.price;
    });
  }, [history]);
  if (
    !Number.isFinite(current) ||
    current <= 0 ||
    targets.length !== 3 ||
    targets.some((target) => !Number.isFinite(target.price) || target.price <= 0) ||
    new Set(targets.map((target) => target.key)).size !== 3
  ) {
    throw new RangeError(
      "PriceTargetFan requires a positive current count and three positive targets with unique keys",
    );
  }
  // Counts are never negative.
  const yLo = Math.min(current, ...hist, ...targets.map((t) => t.price));
  const yHi = Math.max(current, ...hist, ...targets.map((t) => t.price));
  const yPad = Math.max((yHi - yLo) * 0.06, 0.5);
  const yMin = Math.max(0, yLo - yPad);
  const yMax = yHi + yPad;
  const y = useCallback(
    (v: number) => PAD.t + (1 - (v - yMin) / (yMax - yMin)) * (H - PAD.t - PAD.b),
    [yMin, yMax],
  );
  const fmt = (p: number) => p.toLocaleString();

  const geo = useMemo(() => {
    const histW = (W - PAD.l - PAD.r) * 0.56;
    const nowX = PAD.l + histW;
    const times = history.map((point) => Date.parse(point.date));
    const first = times[0] ?? 0;
    const last = times[times.length - 1] ?? first;
    const hx = (i: number) =>
      last === first ? nowX : PAD.l + ((times[i] - first) / (last - first)) * histW;
    const nowY = y(current);
    const endX = W - PAD.r;
    const line =
      hist.map((v, i) => `${i === 0 ? "M" : "L"}${hx(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ") +
      (hist.length ? ` L${nowX},${nowY}` : "");
    const proj = targets.map((t, i) => {
      const ty = y(t.price);
      const cx = nowX + (endX - nowX) * 0.5;
      // A fixed rate must have a constant slope.
      const cy = (nowY + ty) / 2;
      const visible = i === 1 || t.price !== targets[1].price;
      const labelY = i === 1 ? ty : i === 0
        ? Math.min(ty, y(targets[1].price) - 18)
        : Math.max(ty, y(targets[1].price) + 18);
      const color = t.color ?? [UP, MID, LOW][i];
      return { ...t, color, ty, labelY, visible, d: `M${nowX},${nowY} Q${cx},${cy} ${endX},${ty}`, cx, cy };
    });
    return { hx, nowX, nowY, endX, line, proj };
  }, [hist, history, targets, current, y]);

  const onMove = (e: React.PointerEvent) => {
    if (!canHover || e.pointerType === "touch") return;
    const el = svgRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    if (px > geo.nowX + 6) {
      // in the fan the nearest projection owns the pointer, so the card walks
      // from high to mean to low as the pointer drifts instead of dropping out
      const py = ((e.clientY - r.top) / r.height) * H;
      const t = Math.min(1, (px - geo.nowX) / (geo.endX - geo.nowX));
      let nearest = 1;
      let best = Number.POSITIVE_INFINITY;
      const ys = geo.proj.map((p) => (1 - t) * (1 - t) * geo.nowY + 2 * (1 - t) * t * p.cy + t * t * p.ty);
      ys.forEach((cy, i) => {
        if (!geo.proj[i].visible) return;
        const d = Math.abs(py - (px > geo.endX ? geo.proj[i].labelY : cy));
        if (d < best) {
          best = d;
          nearest = i;
        }
      });
      // right after now the three curves still overlap; picking one there would be a guess
      const spread = Math.max(...ys) - Math.min(...ys);
      setHotT(spread < 16 && t < 0.6 ? null : nearest);
      return;
    }
    if (!hist.length) {
      setActive(null);
      return;
    }
    let nearest = 0;
    for (let i = 1; i < hist.length; i++) {
      if (Math.abs(geo.hx(i) - px) < Math.abs(geo.hx(nearest) - px)) nearest = i;
    }
    setScrub(nearest);
  };

  // a hovered target wins over the scrub; the card sits on whichever side keeps it in view
  const overlay = (() => {
    if (hotT !== null) {
      const p = geo.proj[hotT];
      return {
        px: geo.endX,
        py: p.ty,
        // the horizon rides in the faint header so the target has a date without a row
        title: `${t("target", { key: p.key })}${dates.horizon ? ` · ${dates.horizon}` : ""}`,
        // one metric per row, label against value; the move sits alone under a hairline
        metrics: [
          { label: t("price"), value: fmt(p.price) },
          { label: t("pace"), value: dailyRate.format(p.rate) },
        ],
        accent: {
          label: t("vsNow"),
          value: "+" + fmt(p.price - current),
          color: p.color as string,
        } as { label: string; value: string; color: string } | null,
      };
    }
    if (scrub !== null) {
      const title = fmtScrubDate(history[scrub].date, locale);
      return {
        px: geo.hx(scrub),
        py: y(hist[scrub]),
        title,
        metrics: [{ label: t("price"), value: fmt(hist[scrub]) }],
        accent: null as { label: string; value: string; color: string } | null,
      };
    }
    return null;
  })();

  const mean = targets[1];
  // whichever target is hot owns the header; the mean holds it otherwise
  const head = hotT !== null ? geo.proj[hotT] : { key: mean.key, price: mean.price, color: undefined };
  // round-numbered gridlines derived from the domain, at most four of them
  const gridVals = useMemo(() => {
    const span = yMax - yMin;
    const mag = 10 ** Math.floor(Math.log10(span / 3.2));
    const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= 1 && span / s <= 4.2) ?? Math.max(1, 10 * mag);
    const out: number[] = [];
    for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) out.push(v);
    return { step, out };
  }, [yMin, yMax]);
  const drawn = reduce ? { duration: 0 } : undefined;

  return {
    reduce,
    clipId,
    fadeId,
    svgRef,
    tooltipId,
    active,
    setActive,
    scrub,
    hotT,
    setHotT,
    setScrub,
    hist,
    history,
    current,
    targets,
    dates,
    label,
    locale,
    t,
    y,
    fmt,
    geo,
    overlay,
    mean,
    head,
    gridVals,
    drawn,
    onMove,
  };
}

export const PriceTargetFanContext = createContext<ReturnType<typeof usePriceTargetFanModel> | null>(null);

export function usePriceTargetFan() {
  const context = useContext(PriceTargetFanContext);
  if (!context) throw new Error("PriceTargetFan parts must be inside PriceTargetFan");
  return context;
}
