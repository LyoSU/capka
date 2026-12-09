import * as React from "react"

import { cn } from "@/lib/utils"

/** A data table on paper: 15px cells 44px tall, a 13px sticky header, rules
 *  between rows only, the first column pinned. Put it in a paper Card with
 *  `overflow-hidden`; it scrolls sideways inside. Numbers: `num` on the cell. */
function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div className="overflow-x-auto overscroll-x-contain">
      <table className={cn("w-full border-separate border-spacing-0 text-ui", className)} {...props} />
    </div>
  )
}

function TableHead({ className, num, ...props }: React.ComponentProps<"th"> & { num?: boolean }) {
  return (
    <th
      className={cn(
        "sticky top-0 h-10 border-b bg-card px-3.5 text-left text-caption font-medium whitespace-nowrap text-muted-foreground first:sticky first:left-0 first:z-[2]",
        num && "text-right",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, num, ...props }: React.ComponentProps<"td"> & { num?: boolean }) {
  return (
    <td
      className={cn(
        "h-11 border-b px-3.5 whitespace-nowrap in-[tr:last-child]:border-b-0 first:sticky first:left-0 first:z-[1] first:bg-card first:font-medium",
        num && "text-right tabular-nums",
        className
      )}
      {...props}
    />
  )
}

export { Table, TableHead, TableCell }
