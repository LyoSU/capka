import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "@/lib/utils"

/** The field surface every text control shares: paper, its own edge in the
 *  shadow, the focus ring drawn inside the same box. */
const field =
  "w-full min-w-0 rounded-row bg-card text-field text-foreground shadow-paper outline-none transition-micro placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-state-err"

function Input({
  className,
  size = "default",
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & { size?: "default" | "dense" }) {
  return (
    <InputPrimitive
      data-slot="input"
      className={cn(
        field,
        "px-4 file:mr-3 file:border-0 file:bg-transparent file:text-meta file:font-medium",
        size === "dense" ? "h-dense px-3 text-meta pointer-coarse:h-control" : "h-control",
        className
      )}
      {...props}
    />
  )
}

export { Input, field }
