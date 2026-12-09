import * as React from "react"

import { cn } from "@/lib/utils"

type State = "work" | "need" | "done" | "err" | "stop" | "wait" | "watch" | "neutral"

/** A state's glyph. Shape tells states apart without colour: a turning ring
 *  (working), a bouncing dot (waiting on you), a check (done), "!" (failed), a
 *  rounded square (stopped by the person — the Stop button's own mark), a clock
 *  (scheduled), a breathing eye-dot (watching). Inherits the ink colour. */
function StateGlyph({ state, className }: { state: State; className?: string }) {
  const c = cn("inline-block size-4 shrink-0", className)
  switch (state) {
    case "work":
      return <span aria-hidden className={cn(c, "animate-spin rounded-full border-[2.5px] border-current border-t-transparent [animation-duration:1.1s]")} />
    case "need":
      return (
        <span aria-hidden className={cn(c, "grid place-items-center")}>
          <span className="animate-nudge size-2.5 rounded-full bg-current" />
        </span>
      )
    case "done":
      return (
        <svg aria-hidden viewBox="0 0 24 24" className={c} fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )
    case "err":
      return (
        <svg aria-hidden viewBox="0 0 16 16" className={c} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
          <circle cx="8" cy="8" r="7" />
          <path d="M8 4.5v4M8 11.2v.3" />
        </svg>
      )
    case "stop":
      return (
        <span aria-hidden className={cn(c, "grid place-items-center")}>
          <span className="size-2.5 rounded-[3px] bg-current" />
        </span>
      )
    case "wait":
      return (
        <svg aria-hidden viewBox="0 0 16 16" className={c} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
          <circle cx="8" cy="8" r="7" />
          <path d="M8 4.5V8l2.2 1.4" />
        </svg>
      )
    case "watch":
      return (
        <span aria-hidden className={cn(c, "animate-breathe grid place-items-center rounded-full border-2 border-current")}>
          <span className="size-1.5 rounded-full bg-current" />
        </span>
      )
    default:
      return null
  }
}

const tone: Record<State, string> = {
  work: "bg-state-work-surface text-state-work",
  need: "bg-state-need-surface text-state-need",
  done: "bg-state-done-surface text-state-done",
  err: "bg-fill text-state-err",
  stop: "bg-fill text-muted-foreground",
  wait: "bg-fill text-muted-foreground",
  watch: "bg-fill text-muted-foreground",
  neutral: "bg-fill text-muted-foreground",
}

/** A state, said in colour, shape and a word. 32px, tinted. */
function StatusPill({
  state,
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { state: State }) {
  return (
    <span
      data-state={state}
      className={cn("inline-flex h-8 shrink-0 items-center gap-2 rounded-full px-3.5 text-meta font-medium whitespace-nowrap", tone[state], className)}
      {...props}
    >
      <StateGlyph state={state} className={state === "need" ? "size-2.5" : "size-3.5"} />
      {children}
    </span>
  )
}

export { StatusPill, StateGlyph, type State }

/** A governance decision (allow / ask / deny), coloured by risk the same way on
 *  every admin screen. The label comes translated from the call site: a control
 *  says "Allow", a report says "Allowed". */
function EffectBadge({ effect, label, className }: { effect: string; label: string; className?: string }) {
  const state: State = effect === "allow" ? "done" : effect === "ask" ? "need" : effect === "deny" ? "err" : "neutral"
  return (
    <StatusPill state={state} className={className}>
      {label}
    </StatusPill>
  )
}

export { EffectBadge }
