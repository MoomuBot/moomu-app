import type { ReactNode } from "react";
import type { ReturnsCalendarMessages } from "./messages";

/** A zero-based calendar position. The last column contains the row total. */
export type ReturnsCalendarCell = {
  y: number;
  m: number;
};

export interface ReturnsCalendarSelection {
  /** The pinned cell, or the anchor of a span. */
  start: ReturnsCalendarCell;
  /** Other end of a span, either individual cells or row totals. */
  end?: ReturnsCalendarCell;
}

export interface ActivityRow {
  label: string;
  periods: (string | null)[];
  counts: number[];
}

export interface ReturnsCalendarProps {
  /** Day or month names, followed in the grid by a total column. */
  columns: string[];
  /** Empty dates have null period labels so they cannot be selected. */
  rows: ActivityRow[];
  /** Classes merged onto the root element. */
  className?: string;
  children?: ReactNode;
  /** The pinned cell or range of cells, or null, for controlled use. */
  selection?: ReturnsCalendarSelection | null;
  /** The initial selection when uncontrolled. Default: null */
  defaultSelection?: ReturnsCalendarSelection | null;
  /** Called with the new cell or range, or null when cleared. */
  onSelectionChange?: (selection: ReturnsCalendarSelection | null) => void;
  /** Override any built-in string. */
  labels?: Partial<ReturnsCalendarMessages>;
}

export interface ReturnsCalendarTooltipData {
  label: string;
  value: number;
  note: string | null;
}
