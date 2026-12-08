import * as React from "react"

import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        // One surface, matching Input — these were `bg-field` and `bg-transparent`,
        // so a one-line answer and a multi-line one sat on different surfaces in the
        // same form. The dark-mode `bg-input/30` that papered over the transparency
        // goes with it.
        //
        // `bg-field` specifically — see input.tsx for why no other token works on
        // all four host surfaces. Whatever these two use, they must use the same one.
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-field px-3 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-[size=page]:rounded-[14px] data-[size=page]:px-4 data-[size=page]:text-base",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
