"use client";

import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { EASE_OUT, SPRING_PRESS } from "@/lib/ease";
import { cn } from "@/lib/utils";
import { useReturnsCalendar } from "./context";
import { RING, same, shortCount, tint, UP } from "./utils";

export function ReturnsCalendarGrid({ children, className }: { children?: ReactNode; className?: string }) {
  const {
    rows,
    columns,
    width,
    rowPeriod,
    t,
    reduce,
    canHover,
    pinned,
    settled,
    totals,
    range,
    span,
    rowSpan,
    hot,
    sweepRow,
    enter,
    press,
    clearOnEscape,
    setHover,
    gridRef,
    tooltipId,
  } = useReturnsCalendar();
  return (
    <div
      ref={gridRef}
      className={cn("@container relative grid gap-1", className)}
      style={{ gridTemplateColumns: width === 7
        ? "48px repeat(7, minmax(0, 1fr)) 45px"
        : "32px repeat(12, minmax(0, 1fr)) 45px" }}
      onPointerLeave={() => setHover(null)}
    >
      <span />
      {columns.map((name, m) => (
        <span
          key={name}
          className={cn(
            "pb-1 text-center text-[11px] transition-colors duration-200",
            hot?.m === m ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <span className="@min-[29rem]:hidden">{name[0]}</span>
          <span className="hidden @min-[29rem]:inline">{name}</span>
        </span>
      ))}
      <span
        className={cn(
          "pb-1 text-center text-[11px] transition-colors duration-200",
          hot?.m === width ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {t("total")}
      </span>

      {rows.map((row, y) => (
        <div key={row.label} className="contents">
          <span
            className={cn(
              "flex items-center justify-end pr-1.5 font-mono text-[11px] tabular-nums transition-colors duration-200",
              hot?.y === y ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {row.label}
          </span>

          {columns.map((name, m) => {
            const period = row.periods[m];
            if (!period) return <span aria-hidden key={m} />;
            const v = row.counts[m];
            const i = y * width + m;
            const on = same(hot, y, m);
            const isEnd = span ? i === span.lo || i === span.hi : same(pinned, y, m);
            // a row span lights whole rows; cells in the picked rows stay lit, the rest dim
            const dim = span
              ? i < span.lo || i > span.hi
              : rowSpan
                ? y < rowSpan.lo || y > rowSpan.hi
                : !!hot && !on && hot.y !== y && hot.m !== m;
            const lift = settled && on && canHover && !reduce ? 1.15 : 1;
            return (
              // the outer span owns the dim so it never fights the transforms inside
              <span
                key={name}
                className="relative block h-[clamp(23px,6cqw,34px)] w-full transition-opacity duration-200"
                style={{ opacity: dim ? 0.35 : 1 }}
              >
                {/* the hit area is the cell plus half the gap on every side, so the grid
                      has no dead space; the visual inside never takes pointer events */}
                <motion.button
                  type="button"
                  data-return-cell={`${y}-${m}`}
                  aria-describedby={on ? tooltipId : undefined}
                  aria-label={t("cell", { period, value: v.toLocaleString() })}
                  aria-pressed={isEnd}
                  onPointerEnter={enter(y, m)}
                  onFocus={enter(y, m)}
                  onBlur={() => setHover(null)}
                  onClick={press(y, m)}
                  onKeyDown={clearOnEscape}
                  className="absolute -inset-0.5 block rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  whileTap={reduce ? undefined : { scale: 0.92, transition: SPRING_PRESS }}
                >
                  <motion.span
                    className="pointer-events-none absolute inset-0.5 grid place-items-center rounded-[4px] font-mono text-[11px] font-medium tabular-nums"
                    style={{
                      background: tint(v, range, on),
                      color: `color-mix(in srgb, var(--foreground) ${Math.round(85 + Math.min(Math.abs(v) / range, 1) * 15)}%, transparent)`,
                      boxShadow: isEnd ? RING : "none",
                      transition: "background 150ms, box-shadow 150ms",
                    }}
                    initial={reduce ? false : { opacity: 0, scale: 0.6 }}
                    // the diagonal wave on entrance; after it lands the hovered cell lifts,
                    // and hovering the row total replays the row from left to right
                    animate={
                      sweepRow === y && !reduce
                        ? {
                            opacity: 1,
                            // a gentle pulse: kept under the cell gap so a peaking cell
                            // never grows into its neighbours as the wave passes
                            scale: [1, 1.1, 1],
                            transition: { duration: 0.36, ease: EASE_OUT, delay: m * 0.035 },
                          }
                        : settled
                          ? { opacity: 1, scale: lift, transition: SPRING_PRESS }
                          : {
                              opacity: 1,
                              scale: 1,
                              transition: reduce
                                ? { duration: 0 }
                                : { ...SPRING_PRESS, delay: (y + m) * 0.02 },
                            }
                    }
                  >
                    {/* the ring lives INSIDE the cell: inset-0 fills its box and
                          borderRadius:inherit copies its corner, so it always shares the
                          cell's exact size, scale (hover lift included) and roundness and
                          cannot drift however the cells are restyled */}
                    <AnimatePresence>
                      {on && !isEnd ? (
                        <motion.span
                          className="pointer-events-none absolute inset-0 border-[1.5px]"
                          style={{ borderRadius: "inherit", borderColor: UP }}
                          initial={reduce ? false : { opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.12, ease: EASE_OUT }}
                        />
                      ) : null}
                    </AnimatePresence>
                    {v > 0 ? (
                      <span className={width === 7 ? "hidden @min-[22rem]:inline" : "hidden @min-[32rem]:inline"}>{shortCount(v)}</span>
                    ) : null}
                  </motion.span>
                </motion.button>
              </span>
            );
          })}

          <span
            className="relative block transition-opacity duration-200"
            style={{
              opacity: (
                span
                  ? y < Math.floor(span.lo / width) || y > Math.floor(span.hi / width)
                  : rowSpan
                    ? y < rowSpan.lo || y > rowSpan.hi
                    : hot && hot.y !== y
              )
                ? 0.35
                : 1,
            }}
          >
            <motion.button
              type="button"
              data-return-cell={`${y}-${width}`}
              aria-describedby={same(hot, y, width) ? tooltipId : undefined}
              aria-label={t("row", { period: rowPeriod(y), value: totals[y].toLocaleString() })}
              aria-pressed={rowSpan ? y === rowSpan.lo || y === rowSpan.hi : same(pinned, y, width)}
              onPointerEnter={enter(y, width)}
              onFocus={enter(y, width)}
              onBlur={() => setHover(null)}
              onClick={press(y, width)}
              onKeyDown={clearOnEscape}
              className="absolute -inset-0.5 block rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
              whileTap={reduce ? undefined : { scale: 0.96, transition: SPRING_PRESS }}
            >
              <motion.span
                className="pointer-events-none absolute inset-0.5 grid place-items-center rounded-[4px] font-mono text-[11px] font-medium tabular-nums"
                // a neutral cell under the colored number: the tint of the same hue ate its contrast
                style={{
                  background: same(hot, y, width)
                    ? "var(--background)"
                    : "color-mix(in srgb, var(--foreground) 6%, transparent)",
                  color: "var(--foreground)",
                  // the ends of a row span carry the locked ring, like a month span's ends
                  boxShadow: (rowSpan ? y === rowSpan.lo || y === rowSpan.hi : same(pinned, y, width))
                    ? RING
                    : same(hot, y, width)
                      ? "inset 0 0 0 1px var(--border-strong)"
                      : "none",
                  transition: "background 150ms, box-shadow 150ms",
                }}
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={
                  reduce ? { duration: 0 } : { duration: 0.4, ease: EASE_OUT, delay: 0.02 * (y + 13) }
                }
              >
                {/* the row total gets the same flush hover ring as the date cells,
                      unless it already carries a span-end ring */}
                <AnimatePresence>
                  {same(hot, y, width) &&
                  !(rowSpan ? y === rowSpan.lo || y === rowSpan.hi : same(pinned, y, width)) ? (
                    <motion.span
                      className="pointer-events-none absolute inset-0 border-[1.5px]"
                      style={{ borderRadius: "inherit", borderColor: UP }}
                      initial={reduce ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.12, ease: EASE_OUT }}
                    />
                  ) : null}
                </AnimatePresence>
                {shortCount(totals[y])}
              </motion.span>
            </motion.button>
          </span>
        </div>
      ))}

      {children}
    </div>
  );
}
