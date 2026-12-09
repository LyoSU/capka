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
  focusKey,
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
  /** The current section; on a phone a drill-in moves focus to its heading. */
  focusKey?: string
  children: React.ReactNode
}) {
  const popup = React.useRef<HTMLDivElement>(null)
  const heading = useFocusOnPhone<HTMLHeadingElement>(focusKey)
  const inset = useMainInset(open)
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className={scrim} style={inset ? { left: inset } : undefined} />
        <DialogPrimitive.Popup
          // Opened by a pointer or by loading the URL, focus rests on the sheet itself
          // rather than ringing its first nav row; a keyboard open keeps the default.
          // On a phone a section opened by drill-in starts at its heading instead.
          initialFocus={(type) => (focusKey && phoneWidth() ? heading.current : type === "keyboard" ? true : popup.current)}
          ref={popup}
          // Centred in the main area beside the sidebar, which stays in view undimmed.
          style={inset ? { left: `calc(50% + ${inset / 2}px)`, width: `calc(100% - ${inset}px - 2rem)` } : undefined}
          className={cn(
            modal,
            "max-w-[920px] overflow-hidden p-2.5 md:h-[min(640px,calc(100dvh-2rem))] md:flex-row max-md:inset-2 max-md:max-h-none max-md:w-auto max-md:translate-x-0 max-md:translate-y-0"
          )}
        >
          {nav}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4.5 pt-4.5 pr-4.5 pb-3.5 pl-3.5">
            <div className="flex items-center gap-3">
              {back}
              <DialogPrimitive.Title ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-page font-semibold outline-none">{title}</DialogPrimitive.Title>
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
  phoneBack,
  focusKey,
  name,
  badge,
  nav,
  title,
  note,
  children,
}: {
  backHref: string
  backLabel: string
  /** On a phone, the bar's pill leads here instead (a section's way back to the list). */
  phoneBack?: { href: string; label: string }
  /** The current section; on a phone a drill-in moves focus to its heading. */
  focusKey?: string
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
  const heading = useFocusOnPhone<HTMLHeadingElement>(focusKey)
  const pill = "glass press inline-flex min-h-12 shrink-0 items-center gap-1 rounded-full pr-4.5 pl-3 text-ui font-medium"
  return (
    <div className="flex h-dvh flex-col bg-background">
      <header className="flex shrink-0 items-center gap-3 px-4 pt-3">
        <Link href={backHref} className={cn(pill, phoneBack && "max-md:hidden")}>
          <ChevronLeft className="size-5" strokeWidth={1.7} />
          {backLabel}
        </Link>
        {phoneBack && (
          <Link href={phoneBack.href} className={cn(pill, "md:hidden")}>
            <ChevronLeft className="size-5" strokeWidth={1.7} />
            {phoneBack.label}
          </Link>
        )}
        {/* A phone has room for one name: the page heading below carries it. */}
        <span className="min-w-0 flex-1 truncate text-title font-semibold max-md:invisible">{name}</span>
        {badge}
      </header>
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <div className="flex shrink-0 flex-col p-3 md:[&>nav]:w-62 md:[&>nav]:flex-1">{nav}</div>
        <main className="min-w-0 flex-1 overflow-y-auto px-4 pb-7 md:pt-5 md:pr-7 md:pl-2">
          <div className="flex max-w-[820px] flex-col gap-4">
            <div>
              <h1 ref={heading} tabIndex={-1} className="truncate text-page font-semibold outline-none">{title}</h1>
              {note && <p className="text-ui text-muted-foreground">{note}</p>}
            </div>
            {children}
          </div>
        </main>
      </div>
    </div>
  )
}

/** The settings sheet belongs to the main area: from `md` up it centres there and dims
 *  only it, so the sidebar beside it stays as it was. The sidebar's gap element is the
 *  one box that knows its current width (resized, collapsed to icons, or hidden). */
function useMainInset(open: boolean) {
  const [inset, setInset] = React.useState(0)
  React.useLayoutEffect(() => {
    if (!open) return
    const measure = () => {
      const gap = document.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')
      setInset(gap && !phoneWidth() ? Math.round(gap.getBoundingClientRect().right) : 0)
    }
    measure()
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [open])
  return inset
}

/** On a phone a section replaces the list it was picked from, so focus follows to its
 *  heading (a screen reader announces where it landed); from `md` up the nav stays
 *  put and keeps focus. */
const phoneWidth = () => window.matchMedia("(max-width: 47.99rem)").matches

function useFocusOnPhone<E extends HTMLElement>(key: string | undefined) {
  const ref = React.useRef<E>(null)
  React.useEffect(() => {
    if (key && phoneWidth()) ref.current?.focus({ preventScroll: true })
  }, [key])
  return ref
}

export { ShellNav, ShellNavItem, SheetShell, WindowShell }
