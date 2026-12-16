"use client";

import type { ReactNode } from "react";
import { NumberTicker } from "@/components/motion/number-ticker";
import { cn } from "@/lib/utils";
import { usePriceTargetFan } from "./context";
import { ink, MID } from "./utils";

export function PriceTargetFanHeader({ children, className }: { children?: ReactNode; className?: string }) {
  const { head, current, fmt, t } = usePriceTargetFan();
  return (
    <div className={cn("mb-1 flex items-end justify-between px-1", className)}>
      {children ?? (
        <div className="flex flex-wrap items-center gap-2">
          <NumberTicker
            value={head.price - current}
            format={fmt}
            prefix="+"
            duration={0.5}
            className="text-2xl font-semibold tabular-nums tracking-tight text-foreground"
          />
          <span className="text-xs font-medium" style={{ color: ink(head.color ?? MID) }}>{t("target", { key: head.key })}</span>
        </div>
      )}
    </div>
  );
}
