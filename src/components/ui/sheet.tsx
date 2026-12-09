"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"

import { DialogCloseButton, scrim } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

const Sheet = SheetPrimitive.Root
const SheetClose = SheetPrimitive.Close

/** A panel that slides in from an edge and floats 8px off it. */
function SheetContent({
  className,
  children,
  side = "bottom",
  showCloseButton = false,
  glass,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "bottom" | "left" | "right"
  showCloseButton?: boolean
  /** Navigation (the mobile sidebar) floats as glass; everything else is solid. */
  glass?: boolean
}) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Backdrop className={scrim} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col text-foreground outline-none transition-transform duration-300 ease-out",
          glass ? "glass" : "bg-popover shadow-float",
          side === "bottom" &&
            "inset-x-2 bottom-2 max-h-[85dvh] rounded-dialog pb-[max(env(safe-area-inset-bottom),0.5rem)] data-starting-style:translate-y-[110%] data-ending-style:translate-y-[110%]",
          side === "left" && "inset-y-2 left-2 w-[min(20rem,calc(100dvw-1rem))] rounded-panel data-starting-style:-translate-x-[110%] data-ending-style:-translate-x-[110%]",
          side === "right" && "inset-y-2 right-2 w-[min(28rem,calc(100dvw-1rem))] rounded-panel data-starting-style:translate-x-[110%] data-ending-style:translate-x-[110%]",
          className
        )}
        {...props}
      >
        {side === "bottom" && <div aria-hidden className="mx-auto mt-2.5 mb-2 h-1.5 w-9 shrink-0 rounded-full bg-border" />}
        {children}
        {showCloseButton && <DialogCloseButton className="top-3 right-3" />}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1 px-4 pb-2", className)} {...props} />
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return <SheetPrimitive.Title data-slot="sheet-title" className={cn("text-title font-semibold", className)} {...props} />
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return <SheetPrimitive.Description data-slot="sheet-description" className={cn("text-meta text-muted-foreground", className)} {...props} />
}

export { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetDescription }
