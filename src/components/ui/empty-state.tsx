import { Inbox, type LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * "Nothing here yet" and "nothing found": a dashed circle with the icon, a
 * 15px title, one calm sentence, and the way forward. `page` fills a route;
 * `card` sits the state on its own paper (an empty settings list).
 */
function EmptyState({
  icon: Icon = Inbox,
  title,
  hint,
  detail,
  children,
  action,
  size = "panel",
  card,
  as: Title = "p",
  className,
}: {
  icon?: LucideIcon
  title: string
  hint?: string
  /** Raw operator text, kept in the `title` attribute only — never shown. */
  detail?: string
  children?: React.ReactNode
  /** The one way forward; same slot as `children`. */
  action?: React.ReactNode
  size?: "page" | "panel"
  card?: boolean
  /** A route whose whole content is this state owns the `h1`. */
  as?: "h1" | "h2" | "p"
  className?: string
}) {
  const page = size === "page"
  return (
    <div
      title={detail}
      className={cn(
        "flex w-full flex-col items-center gap-2.5 text-center",
        page ? "min-h-[60dvh] justify-center p-6" : "px-6 py-8",
        card && "rounded-card bg-card shadow-paper",
        className
      )}
    >
      <span
        aria-hidden
        className={cn("mb-1 grid place-items-center rounded-full border-2 border-dashed text-faint", page ? "size-18" : "size-14")}
      >
        <Icon className={page ? "size-7" : "size-5"} strokeWidth={1.7} />
      </span>
      <Title className={cn("font-semibold", page ? "text-title" : "text-ui")}>{title}</Title>
      {hint && <p className="max-w-sm text-meta text-pretty text-muted-foreground">{hint}</p>}
      {(children || action) && (
        <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
          {children}
          {action}
        </div>
      )}
    </div>
  )
}

export { EmptyState }
