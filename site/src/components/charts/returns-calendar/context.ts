"use client";

import { useReducedMotion } from "motion/react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useControllable } from "@/lib/hooks/use-controllable";
import { useHoverCapable } from "@/lib/hooks/use-hover-capable";
import { useMessages } from "@/lib/i18n";
import { returnsCalendarMessages } from "./messages";
import type { ReturnsCalendarCell, ReturnsCalendarProps, ReturnsCalendarSelection } from "./types";
import { same, total } from "./utils";

/** Be UI's calendar interaction model. Activity counts add across a span.
 * Each row is a week for daily activity or a year for monthly activity. */
export function useReturnsCalendarModel({
  rows,
  columns,
  selection: controlledSelection,
  defaultSelection = null,
  onSelectionChange,
  labels,
}: ReturnsCalendarProps) {
  const t = useMessages("returnsCalendar", returnsCalendarMessages, labels);
  const width = columns.length;
  const reduce = useReducedMotion();
  const canHover = useHoverCapable();
  const [storedHover, setHover] = useState<ReturnsCalendarCell | null>(null);
  const [requestedSelection, setSelection, setInternalSelection] =
    useControllable<ReturnsCalendarSelection | null>(
      controlledSelection,
      defaultSelection,
      onSelectionChange,
    );
  const validCell = (cell: ReturnsCalendarCell) =>
    Number.isInteger(cell.y) &&
    Number.isInteger(cell.m) &&
    cell.y >= 0 &&
    cell.y < rows.length &&
    cell.m >= 0 &&
    (cell.m === width || !!rows[cell.y].periods[cell.m]);
  const selection =
    requestedSelection &&
    validCell(requestedSelection.start) &&
    (!requestedSelection.end ||
      (validCell(requestedSelection.end) &&
        (requestedSelection.start.m === width) === (requestedSelection.end.m === width)))
      ? requestedSelection
      : null;
  if (requestedSelection && !selection && controlledSelection === undefined) setInternalSelection(null);
  const hover = storedHover && validCell(storedHover) ? storedHover : null;
  if (storedHover && !hover) setHover(null);
  const pinned = selection?.start ?? null;
  const spanEnd = selection?.end ?? null;
  const gridRef = useRef<HTMLDivElement>(null);
  const tooltipId = useId();
  // the entrance wave owns the cells until it has landed; hover lifts take over after
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), reduce ? 0 : (rows.length + 13) * 20 + 500);
    return () => clearTimeout(timer);
  }, [rows.length, reduce]);

  const totals = useMemo(() => rows.map((row) => total(row.counts)), [rows]);
  const flat = useMemo(() => rows.flatMap((row) => row.counts), [rows]);
  const range = useMemo(() => Math.max(1, ...flat), [flat]);
  const period = (i: number) => rows[Math.floor(i / width)].periods[i % width]!;
  const rowPeriod = (y: number) => {
    const labels = rows[y].periods.filter(Boolean);
    return labels.length > 1 ? `${labels[0]} – ${labels.at(-1)}` : labels[0]!;
  };

  // one click on a date anchors a span and dims everything else; hovering then
  // previews the run from the anchor to the pointer and adds up the span, a
  // second click locks it, and the next click anywhere clears it
  const ci = (c: ReturnsCalendarCell) => c.y * width + c.m;
  const clear = () => {
    setSelection(null);
  };
  const anchored = pinned !== null && pinned.m !== width;
  const spanTo = spanEnd ?? (anchored && hover && hover.m !== width ? hover : null);
  const span =
    anchored && pinned
      ? spanTo
        ? { lo: Math.min(ci(pinned), ci(spanTo)), hi: Math.max(ci(pinned), ci(spanTo)) }
        : { lo: ci(pinned), hi: ci(pinned) }
      : null;
  const spanValue = span ? total(flat.slice(span.lo, span.hi + 1)) : 0;

  // The last column selects whole rows independently of individual dates.
  const rowAnchored = pinned !== null && pinned.m === width;
  const rowTo = spanEnd ?? (rowAnchored && hover && hover.m === width ? hover : null);
  const rowSpan =
    rowAnchored && pinned
      ? { lo: Math.min(pinned.y, (rowTo ?? pinned).y), hi: Math.max(pinned.y, (rowTo ?? pinned).y) }
      : null;
  const rowSpanValue = rowSpan ? total(flat.slice(rowSpan.lo * width, (rowSpan.hi + 1) * width)) : 0;

  const select = (cell: ReturnsCalendarCell) => {
    if (spanEnd || same(pinned, cell.y, cell.m)) clear();
    // Date cells and totals are independent tracks. Changing tracks re-anchors.
    else if (pinned && (pinned.m === width) === (cell.m === width)) setSelection({ start: pinned, end: cell });
    else {
      setSelection({ start: cell });
    }
  };

  /** the cell the grid reacts to: lift, labels and the row replay follow the pointer */
  const hot = hover ?? spanEnd ?? pinned;
  /** the cell the tooltip hangs from: a locked span keeps it on its end */
  const tip = spanEnd ?? hover ?? pinned;
  // the row replay is a plain-hover flourish; hold it back while a row span is being built
  const sweepRow = !rowAnchored && hot?.m === width ? hot.y : null;
  const showSpan = span !== null && span.lo !== span.hi;
  const showRowSpan = rowSpan !== null && rowSpan.lo !== rowSpan.hi;
  const tipValue = showRowSpan
    ? rowSpanValue
    : showSpan && span
      ? spanValue
      : tip
        ? tip.m === width
          ? totals[tip.y]
          : rows[tip.y].counts[tip.m]
        : 0;
  const tipLabel = showRowSpan && rowSpan
    ? `${rows[rowSpan.lo].periods.find(Boolean)} – ${rows[rowSpan.hi].periods.filter(Boolean).at(-1)}`
    : showSpan && span
      ? `${period(span.lo)} – ${period(span.hi)}`
      : tip
        ? tip.m === width ? rowPeriod(tip.y) : period(ci(tip))
        : "";
  const tipNote = t("unit");
  const enter = (y: number, m: number) => () => setHover({ y, m });
  const press = (y: number, m: number) => () => select({ y, m });
  const clearOnEscape = (e: { key: string }) => {
    if (e.key === "Escape") clear();
  };

  return {
    rows,
    columns,
    rowPeriod,
    width,
    t,
    reduce,
    canHover,
    hover,
    pinned,
    spanEnd,
    settled,
    totals,
    range,
    clear,
    span,
    rowSpan,
    hot,
    tip,
    sweepRow,
    tipValue,
    tipLabel,
    tipNote,
    enter,
    press,
    clearOnEscape,
    setHover,
    gridRef,
    tooltipId,
    selection,
    setSelection,
  };
}

export const ReturnsCalendarContext = createContext<ReturnType<typeof useReturnsCalendarModel> | null>(null);

export function useReturnsCalendar() {
  const context = useContext(ReturnsCalendarContext);
  if (!context) throw new Error("ReturnsCalendar parts must be inside ReturnsCalendar");
  return context;
}
