"use client";

import { motion, useReducedMotion } from "motion/react";
import { useId } from "react";
import { useSound } from "@/lib/sound";
import { toggleOffSound, toggleOnSound } from "@/lib/sounds/toggle";
import { cn } from "@/lib/utils";

const THUMB_TRANSITION = { duration: 0.16, ease: [0.2, 0, 0, 1] } as const;

export interface SwitchProps {
  /** Whether the switch is on. */
  checked: boolean;
  /** Called with the new state when the switch is toggled. */
  onCheckedChange: (checked: boolean) => void;
  /** Dims the switch and stops it from toggling. */
  disabled?: boolean;
  /** Visible text beside the switch, also its accessible name. */
  label?: string;
  /** Accessible name when there is no visible `label`. */
  ariaLabel?: string;
  /** Play a rising blip on, a falling one off. Off by default; a `SoundProvider` can mute it app-wide. */
  sound?: boolean;
  /** Classes merged onto the root element. */
  className?: string;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  ariaLabel,
  sound = false,
  className,
}: SwitchProps) {
  const id = useId();
  const playOn = useSound(toggleOnSound, { enabled: sound });
  const playOff = useSound(toggleOffSound, { enabled: sound });
  const reduce = useReducedMotion();
  return (
    <span className={cn("inline-flex items-center gap-3", className)}>
      <motion.button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (checked) playOff();
          else playOn();
          onCheckedChange(!checked);
        }}
        initial={false}
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "ui-switch relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center px-1 rounded-full outline-none transition-colors duration-150",
          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          "disabled:cursor-not-allowed disabled:opacity-60",
          checked ? "bg-primary inset-ring inset-ring-primary-edge" : "bg-muted-foreground/70",
        )}
      >
        <motion.div
          initial={false}
          animate={{ x: checked ? "100%" : "0%" }}
          transition={reduce ? { duration: 0 } : THUMB_TRANSITION}
          className={cn("pointer-events-none block size-5 rounded-full shadow-sm", checked ? "bg-primary-foreground" : "bg-white")}
        />
      </motion.button>
      {label ? (
        <label htmlFor={id} className={cn("text-sm", disabled ? "cursor-default text-muted-foreground" : "cursor-pointer text-foreground")}>
          {label}
        </label>
      ) : null}
    </span>
  );
}
