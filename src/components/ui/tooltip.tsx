"use client"

import type { ReactElement } from "react"
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

import { cn } from "@/lib/utils"

function TooltipProvider({ delay = 400, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider delay={delay} {...props} />
}

const Tooltip = TooltipPrimitive.Root
const TooltipTrigger = TooltipPrimitive.Trigger

/** Ink on the page's inverse: a passing label, not a surface. */
function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner align={align} alignOffset={alignOffset} side={side} sideOffset={sideOffset} className="isolate z-50">
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "z-50 inline-flex max-w-xs origin-(--transform-origin) items-center gap-2 rounded-chip bg-foreground px-2.5 py-1.5 text-caption font-medium text-background transition-[opacity,scale] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:opacity-0 data-instant:transition-none",
            className
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

const MODIFIERS: Record<string, [mac: string, other: string]> = {
  mod: ["⌘", "Ctrl"],
  shift: ["⇧", "Shift"],
  alt: ["⌥", "Alt"],
  enter: ["↵", "Enter"],
}

/**
 * The hover/focus name of a control its icon alone doesn't explain. `label` is
 * also the trigger's accessible name, so never put one on a control that shows
 * its own text (WCAG 2.5.3). A falsy label renders the child untouched. Touch
 * never sees it.
 */
function Hint({
  label,
  keys,
  children,
  ...positioning
}: {
  label: string | false | null | undefined
  /** e.g. `["mod", "K"]`, rendered per platform. */
  keys?: string[]
  children: ReactElement
} & Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  if (!label) return children
  const mac = typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform)
  return (
    <Tooltip>
      <TooltipTrigger aria-label={label} render={children} />
      <TooltipContent {...positioning}>
        {label}
        {keys?.length ? (
          <span data-slot="kbd" className="opacity-70">
            {keys.map((k) => MODIFIERS[k]?.[mac ? 0 : 1] ?? k).join(mac ? "" : "+")}
          </span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, Hint }
