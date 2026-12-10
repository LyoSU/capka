"use client"

import * as React from "react"
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group"

import { cn } from "@/lib/utils"
import { useEdgeFade } from "@/components/ui/use-edge-fade"

/** One look for every segmented control: a fill track with a paper knob
 *  (`glass`: a glass track with a solid knob, for navigation tabs over content). */
const track = {
  fill: "inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-fill p-0.75",
  glass: "glass inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full p-1",
}
// The ring sits inside the knob: the track scrolls, so it clips anything outside.
const segment = {
  fill: "press flex shrink-0 cursor-pointer outline-offset-[-2px] items-center justify-center gap-1.5 rounded-full px-3.5 font-medium whitespace-nowrap text-muted-foreground hover:text-foreground data-on:bg-card data-on:text-foreground data-on:shadow-knob disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  glass: "press flex flex-1 shrink-0 cursor-pointer outline-offset-[-2px] items-center justify-center gap-2 rounded-full px-5 font-medium whitespace-nowrap text-foreground hover:bg-fill data-on:bg-primary data-on:text-primary-foreground [&_svg]:size-4",
}
const height = {
  default: { fill: "h-9.5 text-meta pointer-coarse:h-control", glass: "h-control text-ui" },
  dense: { fill: "h-7.5 text-meta pointer-coarse:h-control", glass: "h-dense text-meta" },
}

/**
 * Pick one of a few options in place. `as` is the meaning: a `tablist` switches
 * which view you see, a `radiogroup` picks a value. `tone` colours an option's
 * text only while it is chosen; `readout` is a state nobody chooses ("Custom"),
 * shown checked and disabled after the options.
 */
function Segmented<K extends string>({
  value,
  onChange,
  options,
  as = "tablist",
  label,
  variant = "fill",
  size = "default",
  readout,
  className,
}: {
  value: K | null
  onChange: (key: K) => void
  /** `mark`: a small state mark after the label (a "waiting for you" dot), which names itself. */
  options: { key: K; label: string; icon?: React.ComponentType<{ className?: string }>; tone?: string; mark?: React.ReactNode }[]
  as?: "tablist" | "radiogroup"
  /** Accessible name; a radiogroup needs one. */
  label?: string
  variant?: "fill" | "glass"
  size?: "default" | "dense"
  readout?: string
  className?: string
}) {
  // A row too wide for its screen scrolls sideways; the fade says there is more.
  const fade = useEdgeFade<HTMLDivElement>(options.length)
  if (options.length < 2) return null
  const tabs = as === "tablist"
  const cell = cn(segment[variant], height[size][variant])
  const state = (on: boolean) => (tabs ? { "aria-selected": on } : { "aria-checked": on })
  return (
    <div ref={fade.ref} onScroll={fade.onScroll} style={fade.style} role={as} aria-label={label} className={cn(track[variant], className)}>
      {options.map((o) => {
        const on = value === o.key
        return (
          <button
            key={o.key}
            type="button"
            role={tabs ? "tab" : "radio"}
            {...state(on)}
            data-on={on || undefined}
            onClick={() => onChange(o.key)}
            className={cn(cell, on && o.tone)}
          >
            {o.icon && <o.icon />}
            {o.label}
            {o.mark}
          </button>
        )
      })}
      {readout && (
        <span role={tabs ? "tab" : "radio"} {...state(true)} aria-disabled="true" data-on className={cn(cell, "cursor-default")}>
          {readout}
        </span>
      )}
    </div>
  )
}

/** The same control for multiple selection or an icon set (weekdays, list/grid). */
function ToggleGroup({ className, ...props }: ToggleGroupPrimitive.Props) {
  return <ToggleGroupPrimitive className={cn(track.fill, className)} {...props} />
}

function ToggleGroupItem({ className, size = "default", ...props }: Toggle.Props & { size?: "default" | "dense" }) {
  return (
    <Toggle
      className={cn(segment.fill, height[size].fill, "min-w-9.5 pointer-coarse:min-w-control px-2.5 data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-knob", className)}
      {...props}
    />
  )
}

export { Segmented, ToggleGroup, ToggleGroupItem }
