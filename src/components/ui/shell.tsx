"use client"

import * as React from "react"
import Link from "next/link"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { ChevronLeft } from "lucide-react"

import { DialogCloseButton, modal, scrim } from "@/components/ui/dialog"
import { Row } from "@/components/ui/row"
import { cn } from "@/lib/utils"

/** The glass column of sections both shells share. Rows sit on it directly;
 *  `footer` is a quiet line at its foot (the version). */
function ShellNav({
  label,
  footer,
  className,
  children,
}: {
  label: string
  footer?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "glass flex shrink-0 gap-0.5 rounded-card p-2 max-md:overflow-x-auto md:w-60 md:flex-col md:py-2.5",
        className
      )}
    >
      {children}
      {footer && <div className="mt-auto truncate px-3 pt-4 pb-1.5 text-caption text-faint max-md:hidden">{footer}</div>}
    </nav>
  )
}

/** One section in a ShellNav: a link (`href`) or a button (`onClick`). */
function ShellNavItem({
  href,
  active,
  replace,
  className,
  children,
  ...props
}: { href?: string; active?: boolean; replace?: boolean } & React.ComponentProps<"button">) {
  return (
    <Row
      active={active}
      render={href ? <Link href={href} replace={replace} /> : undefined}
      className={cn("max-md:w-auto max-md:shrink-0 max-md:rounded-full max-md:px-4", className)}
      {...props}
    >
      <span className="truncate">{children}</span>
    </Row>
  )
}

/**
 * The personal settings sheet: a 920px modal over the conversation, the page's
 * own ground lifted on the dialog rung, sections in a glass column, the
 * section's groups on the right under a 30px title and a round close.
 * On a phone it fills the screen and the sections run along the top.
 */
function SheetShell({
  open,
  onOpenChange,
  title,
  back,
  nav,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The current section's name: the dialog's title and the page heading. */
  title: React.ReactNode
  /** Optional control before the title (the phone's way back to the section list). */
  back?: React.ReactNode
  /** A ShellNav. */
  nav: React.ReactNode
  children: React.ReactNode
}) {
  const popup = React.useRef<HTMLDivElement>(null)
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className={scrim} />
        <DialogPrimitive.Popup
          // Opened by a pointer or by loading the URL, focus rests on the sheet itself
          // rather than ringing its first nav row; a keyboard open keeps the default.
          initialFocus={(type) => (type === "keyboard" ? true : popup.current)}
          ref={popup}
          className={cn(
            modal,
            "max-w-[920px] overflow-hidden p-2.5 md:h-[min(640px,calc(100dvh-2rem))] md:flex-row max-md:inset-2 max-md:max-h-none max-md:w-auto max-md:translate-x-0 max-md:translate-y-0"
          )}
        >
          {nav}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4.5 pt-4.5 pr-4.5 pb-3.5 pl-3.5">
            <div className="flex items-center gap-3">
              {back}
              <DialogPrimitive.Title className="min-w-0 flex-1 truncate text-page font-semibold">{title}</DialogPrimitive.Title>
              <DialogCloseButton className="static shrink-0" />
            </div>
            <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-2 [&>*]:shrink-0">{children}</div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/**
 * The admin window: a whole screen of its own. A glass back pill and the
 * window's name across the top, sections in a glass column, the section's
 * paper groups in an 820px column.
 */
function WindowShell({
  backHref,
  backLabel,
  name,
  badge,
  nav,
  title,
  note,
  children,
}: {
  backHref: string
  backLabel: string
  /** The window's own name ("Capka administration"), beside the back pill. */
  name: string
  /** Trailing slot on the title bar, e.g. the role pill. */
  badge?: React.ReactNode
  nav: React.ReactNode
  /** The current section's heading. */
  title: React.ReactNode
  note?: string
  children: React.ReactNode
}) {
  return (
    <div className="flex h-dvh flex-col bg-background">
      <header className="flex shrink-0 items-center gap-3 px-4 pt-3">
        <Link
          href={backHref}
          className="glass press inline-flex min-h-12 shrink-0 items-center gap-1 rounded-full pr-4.5 pl-3 text-ui font-medium"
        >
          <ChevronLeft className="size-5" strokeWidth={1.7} />
          {backLabel}
        </Link>
        <span className="min-w-0 flex-1 truncate text-title font-semibold">{name}</span>
        {badge}
      </header>
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <div className="flex shrink-0 flex-col p-3 md:[&>nav]:w-62 md:[&>nav]:flex-1">{nav}</div>
        <main className="min-w-0 flex-1 overflow-y-auto px-4 pb-7 md:pt-5 md:pr-7 md:pl-2">
          <div className="flex max-w-[820px] flex-col gap-4">
            <div>
              <h1 className="truncate text-page font-semibold">{title}</h1>
              {note && <p className="text-ui text-muted-foreground">{note}</p>}
            </div>
            {children}
          </div>
        </main>
      </div>
    </div>
  )
}

export { ShellNav, ShellNavItem, SheetShell, WindowShell }
