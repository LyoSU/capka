"use client";

import { cloneElement, type ReactElement, type ReactNode, type RefObject } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useCoarsePointer } from "@/components/ui/action-menu";
import { cn } from "@/lib/utils";
import { Hint } from "@/components/ui/tooltip";

/**
 * Everything that opens from the composer (and the model field in settings):
 * a 20px popover under a mouse, a bottom sheet under a finger — decided by input,
 * like ActionMenu, so an iPad gets the sheet and a narrow desktop window the
 * popover. Both portal out through the primitives, so no overflow ancestor can
 * clip the list. Opened either by its own `trigger` or, with no trigger, against
 * `anchor` (the mic's long-press).
 */
export function FloatingPanel({
  open, onOpenChange, trigger, hint, anchor, title, titleHidden, side = "top", align = "start", className, children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement<{ onClick?: () => void }>;
  /** The hover name of an icon-only trigger (desktop; touch never sees it). */
  hint?: string;
  anchor?: RefObject<HTMLElement | null>;
  /** Names the surface; shown as the sheet's heading unless `titleHidden`. */
  title: string;
  titleHidden?: boolean;
  side?: "top" | "bottom";
  align?: "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  const coarse = useCoarsePointer();
  if (coarse) {
    return (
      <>
        {trigger && cloneElement(trigger, { onClick: () => onOpenChange(true) })}
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent aria-label={title}>
            <SheetTitle className={titleHidden ? "sr-only" : "px-5 pb-2"}>{title}</SheetTitle>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2">{children}</div>
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {trigger && <Hint label={hint}><PopoverTrigger render={trigger} /></Hint>}
      <PopoverContent
        anchor={anchor}
        finalFocus={anchor}
        side={side}
        align={align}
        aria-label={title}
        className={cn("flex max-h-(--available-height) w-80 max-w-(--available-width) flex-col p-1.5", className)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
