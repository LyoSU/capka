"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"

import { cn } from "@/lib/utils"

/** 52×32, green when on. Off draws its own 1.5px ink ring so the track clears
 *  3:1 on every surface; the hit area extends past the track. */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "relative inline-flex h-8 w-13 shrink-0 cursor-pointer items-center rounded-full p-0.75 transition-[background-color,box-shadow] duration-250 after:absolute after:-inset-x-2 after:-inset-y-1.5 data-checked:bg-state-done data-unchecked:bg-border data-unchecked:shadow-[inset_0_0_0_1.5px_var(--faint)] data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-6.5 rounded-full bg-white shadow-knob transition-transform duration-300 ease-out data-checked:translate-x-5 dark:data-checked:bg-background"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
