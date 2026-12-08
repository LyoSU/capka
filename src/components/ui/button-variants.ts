import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/**
 * Pure class-variance-authority config for buttons.
 *
 * Lives in its own module WITHOUT "use client" so it can be called from both
 * server and client components. The `Button` component (button.tsx) is client-only,
 * but its variant string-builder is just a pure function — keeping it here lets
 * server components (e.g. not-found.tsx) call `buttonVariants()` without crossing
 * the RSC boundary.
 */
const variants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-micro outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90 [a]:hover:bg-primary/80",
        // The visible edge comes from `shadow-btn`, not `border-*`: the base class
        // keeps a 1px transparent border so the box model is unchanged, and the
        // shadow token paints the hairline — one property for the whole rung, and
        // the same edge every other raised control in the app uses. The old
        // `dark:` overrides are gone because `--hover` is now theme-aware.
        outline:
          "bg-background shadow-btn hover:bg-hover hover:text-foreground aria-expanded:bg-hover-strong aria-expanded:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-hover-strong aria-expanded:bg-hover-strong aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-hover hover:text-foreground aria-expanded:bg-hover-strong aria-expanded:text-foreground",
        // Tinted: red text on the notice surface (5.09:1 light, 6.00:1 dark). The
        // hover tint differs by theme because it has to go DARKER in light and
        // LIGHTER in dark while the text keeps AA (≥4.55:1 light, ≥5.05:1 dark).
        destructive:
          "bg-destructive-surface text-destructive-text hover:bg-destructive-text/12 dark:hover:bg-destructive-text/20 focus-visible:border-destructive-text focus-visible:ring-destructive-text",
        // Solid: the confirm in a delete dialog (5.45:1 light, 8.77:1 dark).
        "destructive-solid": "bg-state-err text-background hover:bg-state-err/90",
        link: "text-primary underline-offset-4 hover:underline",
      },
      // The control rungs of the app-wide scale (globals.css). The old sm/xs
      // radius was `min(var(--radius-md), 10px|12px)`, and with --radius at
      // 0.7rem both clamps always resolved to --radius-md itself — so they are
      // plain `rounded-md` now, same pixels, one fewer number to keep in sync.
      // `sm` no longer restates the type size or the icon size either: text-sm
      // and size-4 already come from the base, and the old text-[0.8rem] was
      // the only off-ladder step in the app.
      size: {
        default:
          "h-9 gap-2 px-3 pointer-coarse:h-11 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 rounded-md px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 gap-1.5 rounded-md px-2.5 pointer-coarse:h-11 in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        lg: "h-10 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-9",
        "icon-xs":
          "size-6 rounded-md in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-8 rounded-md in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-10",
        // Text buttons grow to 44px on a touch screen; the mouse keeps the dense rung.
        // The page-level rung (globals.css "One UI scale"): 44px pills.
        pill: "h-11 gap-2 rounded-full px-5 text-[15px] font-semibold",
        "icon-pill": "size-11 rounded-full [&_svg:not([class*='size-'])]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

// Merged, so a size's own corner (`pill` → rounded-full) beats the base
// `rounded-lg` wherever the classes are used bare — on a Link, not only a Button.
const buttonVariants = (props?: Parameters<typeof variants>[0]) => cn(variants(props))

export { buttonVariants }
export type ButtonVariants = VariantProps<typeof buttonVariants>
