"use client"

import * as React from "react"

import { field } from "@/components/ui/input"
import { cn } from "@/lib/utils"

const pad = (n: number) => String(n).padStart(2, "0")

/** A 24-hour "HH:MM" value as two two-digit parts. Replaces `type=time`, which
 *  the browser renders in its own locale and clips to "09:00 A". Arrow keys step
 *  a part; typing two digits moves on to the minutes. */
function TimeField({
  value,
  onChange,
  disabled,
  className,
  "aria-label": label,
  id,
}: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
  "aria-label"?: string
  id?: string
}) {
  const [h = 0, m = 0] = value.split(":").map((p) => Number.parseInt(p, 10) || 0)
  const minutes = React.useRef<HTMLInputElement>(null)
  const set = (nh: number, nm: number) => onChange(`${pad((nh + 24) % 24)}:${pad((nm + 60) % 60)}`)

  const part = (which: "h" | "m") => {
    const v = which === "h" ? h : m
    const max = which === "h" ? 23 : 59
    return (
      <input
        id={which === "h" ? id : undefined}
        ref={which === "m" ? minutes : undefined}
        inputMode="numeric"
        maxLength={2}
        disabled={disabled}
        aria-label={label ? `${label} ${which === "h" ? "hh" : "mm"}` : undefined}
        value={pad(v)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
          e.preventDefault()
          const d = e.key === "ArrowUp" ? 1 : -1
          if (which === "h") set(h + d, m)
          else set(h, m + d)
        }}
        onChange={(e) => {
          const digits = e.currentTarget.value.replace(/\D/g, "").slice(-2)
          const n = Math.min(Number.parseInt(digits || "0", 10), max)
          if (which === "h") set(n, m)
          else set(h, n)
          if (which === "h" && digits.length === 2) minutes.current?.focus()
        }}
        className="w-[2ch] bg-transparent text-center tabular-nums outline-none"
      />
    )
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={cn(field, "inline-flex h-control w-auto items-center px-4 focus-within:ring-2 focus-within:ring-ring", disabled && "opacity-50", className)}
    >
      {part("h")}
      <span aria-hidden className="px-0.5 text-faint">:</span>
      {part("m")}
    </div>
  )
}

export { TimeField }
