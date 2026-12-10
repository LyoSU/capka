"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/** A titled run of settings: 14px/600 title and a 13px note, inset to the rows'
 *  text edge, over its Group. `action` is the one button that belongs to the
 *  whole section. */
function Section({
  title,
  description,
  footnote,
  action,
  children,
  className,
}: {
  title?: string
  description?: React.ReactNode
  footnote?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section className={cn("flex flex-col gap-1.5", className)}>
      {(title || action) && (
        // The action shares the title's line; the description runs the full width
        // under both, so a long one never squeezes into a column beside the button.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4">
          {title && <h3 className="truncate text-meta font-semibold">{title}</h3>}
          {description && <p className={cn("text-caption text-muted-foreground", title && "col-span-2 row-start-2")}>{description}</p>}
          {action && <div className="col-start-2 row-start-1 py-1">{action}</div>}
        </div>
      )}
      {children}
      {footnote && <p className="px-4 pt-1 text-caption text-muted-foreground">{footnote}</p>}
    </section>
  )
}

/** The id of the row title a control inside a SettingRow is named by (a Switch reads
 *  it), so no control in a row is left without an accessible name. */
const RowTitleId = React.createContext<string | undefined>(undefined)

/** One paper card of rows separated by hairlines, inset 16px. */
function Group({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("divide-y overflow-hidden rounded-card bg-card px-4 shadow-paper", className)} {...props} />
}

/**
 * One setting: 16px title over a 13px hint, the control at the end, 60px tall.
 * `id` is the deep-link anchor settings search jumps to; the row scrolls itself
 * into view and tints for a moment when the URL hash names it.
 */
function SettingRow({
  id,
  title,
  labelFor,
  hint,
  warning,
  disabled,
  leading,
  control,
  onLabelClick,
  children,
}: {
  id?: string
  title: string
  /** Renders the title as `<label for>`, for a native input passed as children. */
  labelFor?: string
  hint?: React.ReactNode
  warning?: React.ReactNode
  disabled?: boolean
  /** A 10px state dot or a small icon before the title. */
  leading?: React.ReactNode
  control?: React.ReactNode
  /** Makes the title a click target for a Switch (a label-for can't reach one). */
  onLabelClick?: () => void
  children?: React.ReactNode
}) {
  const { ref, highlighted } = useAnchorTarget(id)
  const titleId = React.useId()
  return (
    <div
      id={id}
      ref={ref}
      tabIndex={id ? -1 : undefined}
      className={cn("outline-none transition-colors", id && "scroll-mt-24", highlighted && "-mx-4 bg-state-work-surface px-4")}
    >
      {/* A disabled row dims what it cannot do, never its warning: the warning is
          usually WHY it is disabled, and has to stay readable. */}
      <div className="flex min-h-15 items-center gap-3.5 py-2.5">
        {leading && <div className={cn("contents", disabled && "*:opacity-60")}>{leading}</div>}
        <div
          className={cn("min-w-0 flex-1", onLabelClick && !disabled && "cursor-pointer select-none")}
          onClick={onLabelClick && !disabled ? onLabelClick : undefined}
        >
          {labelFor ? (
            <label htmlFor={labelFor} className={cn("block text-body", disabled && "opacity-60")}>{title}</label>
          ) : (
            <p id={titleId} className={cn("text-body", disabled && "opacity-60")}>{title}</p>
          )}
          {hint && <p className={cn("text-caption text-muted-foreground", disabled && "opacity-60")}>{hint}</p>}
          {warning && <p className="text-caption font-medium text-state-need">{warning}</p>}
        </div>
        {control && <div className={cn("shrink-0", disabled && "opacity-60")}><RowTitleId value={labelFor ? undefined : titleId}>{control}</RowTitleId></div>}
      </div>
      {children && <div className={cn("pb-4", disabled && "opacity-60")}>{children}</div>}
    </div>
  )
}

/** A read-only value at the end of a SettingRow: a 36px fill capsule. */
function Value({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("inline-flex h-dense items-center rounded-full bg-fill px-3.5 text-ui font-medium whitespace-nowrap tabular-nums", className)}
      {...props}
    />
  )
}

/** Next applies a hash once, while the page still shows its skeleton, so the row
 *  scrolls itself into view from its own mount effect; `hashchange` catches a
 *  second hit on the same page, which the router does not report. */
function useAnchorTarget(id?: string) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [on, setOn] = React.useState(false)
  React.useEffect(() => {
    if (!id) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      if (window.location.hash.slice(1) !== id) return
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ref.current?.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" })
      ref.current?.focus({ preventScroll: true })
      setOn(true)
      clearTimeout(timer)
      timer = setTimeout(() => setOn(false), 1600)
    }
    check()
    window.addEventListener("hashchange", check)
    return () => {
      window.removeEventListener("hashchange", check)
      clearTimeout(timer)
    }
  }, [id])
  return { ref, highlighted: on }
}

export { Section, Group, SettingRow, Value, RowTitleId }
