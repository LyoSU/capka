"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"

import { cn } from "@/lib/utils"

// 52×32 with a 26px thumb. Every edge that tells on from off clears 3:1
// (WCAG 1.4.11), measured on page, card and popover:
//   off  track `muted-foreground/70`: white thumb 3.52–3.67:1, track vs surface
//        3.36–3.52:1 (light); thumb 3.57–3.90:1, track 4.67–5.14:1 (dark)
//   on   track `state-done`: white thumb 5.90:1, track 5.40–5.90:1 (light); the
//        dark track is light mint, so its thumb turns dark: 11.83:1, track
//        9.84–11.83:1.
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer group/switch relative inline-flex h-8 w-[52px] shrink-0 items-center rounded-full border border-transparent p-0.5 transition-[background-color,border-color,box-shadow] outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-state-done data-unchecked:bg-muted-foreground/70 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-[26px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/.25)] transition-transform data-checked:translate-x-5 dark:data-checked:bg-background"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
