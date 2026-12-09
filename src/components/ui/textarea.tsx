import * as React from "react"

import { field } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** Grows with its content (`field-sizing`), so it never needs a resize grip. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(field, "field-sizing-content min-h-24 resize-none px-4 py-2.5", className)}
      {...props}
    />
  )
}

export { Textarea }
