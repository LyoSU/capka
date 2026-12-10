import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A turn in the conversation, messenger-style. The person's is filled blue with
 * its tail bottom-right; Capka's is a quiet grey fill with the tail bottom-left on the last
 * of a run (wrap a run in BubbleGroup). Both 20px with a 6px tail.
 */
function Bubble({ from, className, ...props }: React.ComponentProps<"div"> & { from: "me" | "agent" }) {
  return (
    <div
      data-from={from}
      className={cn(
        "rounded-menu text-read",
        from === "me"
          ? "max-w-[86%] self-end rounded-br-mark bg-bubble px-4.5 py-3 text-bubble-foreground"
          : "bg-reply px-4.25 py-3 in-data-[slot=bubble-group]:last:rounded-bl-mark",
        className
      )}
      {...props}
    />
  )
}

function BubbleGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-group" className={cn("flex max-w-[82%] flex-col items-start gap-1", className)} {...props} />
}

export { Bubble, BubbleGroup }
