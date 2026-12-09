import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/** Pure, so server components (not-found.tsx) can style a Link as a button. */
const variants = cva(
  "press inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap select-none disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:stroke-[1.7] [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        solid: "bg-primary font-semibold text-primary-foreground hover:bg-primary/88",
        fill: "bg-fill text-foreground hover:bg-fill-strong aria-expanded:bg-fill-strong",
        ghost: "text-foreground hover:bg-fill aria-expanded:bg-fill",
        glass: "glass text-foreground",
        danger: "bg-state-err font-semibold text-white hover:bg-state-err/88 dark:text-background",
      },
      size: {
        default: "h-control px-5 text-ui",
        dense: "h-dense px-4 text-meta pointer-coarse:h-control [&_svg:not([class*='size-'])]:size-4",
        icon: "size-control",
        "icon-dense": "size-dense pointer-coarse:size-control [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: { variant: "solid", size: "default" },
  }
)

/** Merged, so a caller's `className` overrides the variant's own classes. */
const buttonVariants = (props?: Parameters<typeof variants>[0]) => cn(variants(props))

export { buttonVariants }
export type ButtonVariants = VariantProps<typeof variants>
