import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/** A short static label ("Default", "Shared", a count). For a state, use
 *  StatusPill instead. */
const badgeVariants = cva(
  "inline-flex h-7 w-fit shrink-0 items-center gap-1.5 rounded-full px-3 text-caption font-medium whitespace-nowrap [&>svg]:size-3.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        neutral: "bg-fill text-muted-foreground",
        solid: "bg-primary text-primary-foreground",
        need: "bg-state-need-surface text-state-need",
        err: "bg-fill text-state-err",
      },
    },
    defaultVariants: { variant: "neutral" },
  }
)

function Badge({ className, variant, render, ...props }: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">({ className: cn(badgeVariants({ variant }), className) }, props),
    render,
  })
}

export { Badge, badgeVariants }
