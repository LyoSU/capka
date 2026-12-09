"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react"

import { useTheme } from "@/components/providers"

/** A toast is a floating card: solid, 20px corner, 15px text, the state glyph's
 *  colour on its icon only. */
const Toaster = (props: ToasterProps) => {
  const { theme = "system" } = useTheme()
  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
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
          actionButton: "!h-dense !rounded-full !bg-primary !px-4 !text-meta !font-semibold !text-primary-foreground",
          cancelButton: "!h-dense !rounded-full !bg-fill !px-4 !text-meta !text-foreground",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
