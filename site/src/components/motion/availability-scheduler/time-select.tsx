"use client";

import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/motion/select";
import type { TimeOption } from "./types";

// Keep the scheduler's controlled, direction-aware Select. Mount the full list
// on first open so a saved week doesn't render thousands of invisible options.
export function TimeSelect({
  label,
  value,
  onChange,
  open,
  onOpenChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: TimeOption[];
}) {
  const [visited, setVisited] = useState(false);
  const selected = options.find((o) => o.value === value);
  const full = open || visited;
  return (
    <Select
      value={value}
      onValueChange={onChange}
      open={open}
      onOpenChange={(next) => {
        if (next) setVisited(true);
        onOpenChange(next);
      }}
      className="w-full"
    >
      <SelectTrigger aria-label={label + ", " + (selected?.label ?? value)}
        className="gap-1 px-2 tabular-nums max-[390px]:text-xs">
        <SelectValue className="whitespace-nowrap" />
      </SelectTrigger>
      <SelectContent className="min-w-[124px]">
        <div className="max-h-56 overflow-y-auto overscroll-contain">
          {(full ? options : selected ? [selected] : []).map((o) => (
            <SelectItem key={full ? o.value : "current"} value={o.value} className="gap-1 whitespace-nowrap px-1.5 tabular-nums">
              {o.label}
            </SelectItem>
          ))}
        </div>
      </SelectContent>
    </Select>
  );
}
