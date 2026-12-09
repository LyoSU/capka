"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"

import { IconButton } from "@/components/ui/button"
import { cn } from "@/lib/utils"

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close
const DialogPortal = DialogPrimitive.Portal

/** Dims the page behind a modal. A plain dim, no blur: the page stays legible
 *  as the place you will return to. */
const scrim =
  "fixed inset-0 z-50 bg-scrim transition-opacity duration-300 data-starting-style:opacity-0 data-ending-style:opacity-0"

/** The modal surface: the page's own ground lifted on the dialog rung. Panels
 *  leave the way they came, 300ms, no bounce. */
const modal =
  "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-dialog bg-background text-foreground shadow-dialog outline-none transition-[opacity,scale,translate] duration-300 ease-out data-starting-style:scale-[0.985] data-starting-style:opacity-0 data-ending-style:scale-[0.985] data-ending-style:opacity-0"

/** Opt-in for a form modal (pass it as `className`): the content scrolls inside the
 *  modal under a sticky action row, and on a phone the modal becomes a bottom sheet
 *  8px off the edges, its actions held above the safe area. */
const phoneSheet =
  "overflow-y-auto overscroll-contain pb-0 [&_[data-slot$=dialog-footer]]:sticky [&_[data-slot$=dialog-footer]]:bottom-0 [&_[data-slot$=dialog-footer]]:z-10 [&_[data-slot$=dialog-footer]]:-mx-7 [&_[data-slot$=dialog-footer]]:mt-auto [&_[data-slot$=dialog-footer]]:bg-background [&_[data-slot$=dialog-footer]]:px-7 [&_[data-slot$=dialog-footer]]:pt-3 [&_[data-slot$=dialog-footer]]:pb-7 max-sm:left-2 max-sm:right-2 max-sm:top-auto max-sm:bottom-2 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[calc(100dvh-1rem)] max-sm:translate-x-0 max-sm:translate-y-0 max-sm:p-5 max-sm:pb-0 max-sm:data-starting-style:translate-y-[110%] max-sm:data-starting-style:scale-100 max-sm:data-ending-style:translate-y-[110%] max-sm:data-ending-style:scale-100 max-sm:[&_[data-slot$=dialog-footer]]:-mx-5 max-sm:[&_[data-slot$=dialog-footer]]:px-5 max-sm:[&_[data-slot$=dialog-footer]]:pb-[max(env(safe-area-inset-bottom),1.25rem)]"

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return <DialogPrimitive.Backdrop data-slot="dialog-overlay" className={cn(scrim, className)} {...props} />
}

/** The round fill close in a modal's top-right corner. */
function DialogCloseButton({ className }: { className?: string }) {
  const tc = useTranslations("common")
  return (
    <DialogPrimitive.Close
      render={<IconButton label={tc("close")} variant="fill" hint={false} className={cn("absolute top-5 right-5", className)} />}
    >
      <XIcon />
    </DialogPrimitive.Close>
  )
}

function DialogContent({
  className,
  children,
  size = "default",
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & { size?: "default" | "wide"; showCloseButton?: boolean }) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(modal, "gap-5 p-7", size === "wide" ? "max-w-[920px]" : "max-w-[460px]", className)}
        {...props}
      >
        {children}
        {showCloseButton && <DialogCloseButton />}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1.5 pr-12", className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-page font-semibold", className)} {...props} />
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-body text-muted-foreground *:[a]:underline *:[a]:underline-offset-3", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  modal,
  phoneSheet,
  scrim,
}
