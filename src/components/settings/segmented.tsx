"use client";

import { cn } from "@/lib/utils";

/**
 * The one segmented control in the app: a sunken track with a single raised knob
 * riding in it.
 *
 * There were five hand-rolled copies of this markup — settings tabs, the plugins
 * hub, the agent-mode preset, and the connector form's kind + auth pickers — all
 * identical to the pixel and all but one with no accessible role at all, so a
 * screen reader met a row of unrelated buttons instead of one control with a
 * chosen value. The skin lives here; the MEANING is the caller's, which is what
 * `as` is for: a tablist switches which view you're looking at, a radiogroup
 * picks a value. Those are different promises and the control has to make the
 * right one, even though they look alike.
 *
 * Pill segments on a `bg-muted` track; the selection is a solid ink pill, the
 * same fill as the active sidebar row. A `tone` option keeps a raised white knob
 * instead, because its state colour has no contrast on ink. Segments grow to
 * 44px on touch.
 */
export function Segmented<K extends string>({
  value,
  onChange,
  options,
  as = "tablist",
  label,
  size = "default",
  readout,
}: {
  /** `null` = none of the options is the current value, which only a radiogroup
   *  with a `readout` can honestly be in. */
  value: K | null;
  onChange: (key: K) => void;
  /** `tone` colours the option ONLY while it is the selection — a governance
   *  effect encodes risk in colour, and a knob painted allow-green or deny-red
   *  says which way the switch is thrown from across the room. Unselected
   *  options stay grey so the track never reads as three lit buttons. */
  options: { key: K; label: string; icon?: React.ComponentType<{ className?: string }>; tone?: string }[];
  /** `tablist` switches views (the default); `radiogroup` picks a value. */
  as?: "tablist" | "radiogroup";
  /** Accessible name. A radiogroup needs one — its options are values, and
   *  "assistant / raw" says nothing without the question they answer. Tabs are
   *  named by the view they reveal, so they don't. */
  label?: string;
  size?: "default" | "sm";
  /** A state the user can't choose, shown after the options — e.g. "Custom",
   *  meaning the current value matches none of them. Declared as a checked,
   *  disabled option so the group is still made of options only. */
  readout?: string;
}) {
  if (options.length < 2) return null;
  const tabs = as === "tablist";
  const cell = cn("rounded-full text-sm pointer-coarse:h-11", size === "sm" ? "h-8 px-3" : "h-9 px-4");
  const chosen = "bg-primary font-medium text-primary-foreground";

  return (
    <div role={as} aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-full bg-muted p-1">
      {options.map((option) => {
        const on = value === option.key;
        return (
          <button
            key={option.key}
            type="button"
            role={tabs ? "tab" : "radio"}
            {...(tabs ? { "aria-selected": on } : { "aria-checked": on })}
            onClick={() => onChange(option.key)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 whitespace-nowrap transition-micro",
              cell,
              !on ? "text-muted-foreground hover:text-foreground" : option.tone ? cn("bg-card font-medium shadow-btn", option.tone) : chosen,
            )}
          >
            {option.icon && <option.icon className="size-4" />}
            {option.label}
          </button>
        );
      })}
      {readout && (
        <span
          role={tabs ? "tab" : "radio"}
          {...(tabs ? { "aria-selected": true } : { "aria-checked": true })}
          aria-disabled="true"
          className={cn("flex shrink-0 items-center whitespace-nowrap", chosen, cell)}
        >
          {readout}
        </span>
      )}
    </div>
  );
}
