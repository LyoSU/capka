"use client"

import * as React from "react"
import { Toaster as Sonner, useSonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react"

import { useTheme } from "@/components/providers"
import { buttonVariants } from "@/components/ui/button-variants"

type Spot = Pick<ToasterProps, "offset" | "mobileOffset" | "style">

/** Where toasts stand: over the main column, just above its composer — clear of the
 *  sidebar, the docked panels and the composer's own controls, above the phone's
 *  safe area (the composer already sits over it). With no composer on screen, centred
 *  on the main area at its foot. Re-measured every frame while a toast is up: the
 *  toast often outlives its page (cancel a branch, land in the conversation) and a
 *  panel can dock beside it, neither of which is a window resize. */
function useToastSpot(): Spot {
  const count = useSonner().toasts.length
  const [spot, setSpot] = React.useState<Spot>({})
  React.useLayoutEffect(() => {
    if (!count) return
    let frame = 0
    let last = ""
    const measure = () => {
      frame = requestAnimationFrame(measure)
      const main = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]')
      const areas = main?.querySelectorAll("textarea")
      const composer = areas?.[areas.length - 1]?.closest<HTMLElement>(".glass")
      const box = (composer ?? main)?.getBoundingClientRect()
      const bottom = box && composer ? Math.round(innerHeight - box.top + 12) : 24
      // Under 600px Sonner lays toasts edge to edge itself; above, its centre is ours.
      const left = box && innerWidth > 600 ? Math.round(box.left + box.width / 2) : null
      if (`${bottom} ${left}` === last) return
      last = `${bottom} ${left}`
      setSpot(box ? { offset: { bottom }, mobileOffset: { bottom }, style: left === null ? undefined : { left } } : {})
    }
    measure()
    return () => cancelAnimationFrame(frame)
  }, [count])
  return spot
}

/** A toast is a floating card: solid, 20px corner, 15px text, the state glyph's
 *  colour on its icon only. */
const Toaster = (props: ToasterProps) => {
  const { theme = "system" } = useTheme()
  const spot = useToastSpot()
  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      position="bottom-center"
      {...spot}
      icons={{
        success: <CircleCheckIcon className="size-5 text-state-done" />,
        info: <InfoIcon className="size-5 text-muted-foreground" />,
        warning: <TriangleAlertIcon className="size-5 text-state-need" />,
        error: <TriangleAlertIcon className="size-5 text-state-err" />,
        loading: <Loader2Icon className="size-5 animate-spin text-state-work" />,
      }}
      toastOptions={{
        classNames: {
          toast: "!rounded-menu !bg-popover !text-foreground !shadow-float !border-0 !text-ui !gap-3 !px-4 !py-3",
          description: "!text-meta !text-muted-foreground",
          // Plain app buttons: Sonner's own skin is reverted in globals.css.
          actionButton: buttonVariants({ size: "dense" }),
          cancelButton: buttonVariants({ variant: "fill", size: "dense" }),
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
