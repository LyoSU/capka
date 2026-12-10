import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"

import { cn } from "@/lib/utils"

/**
 * Content surfaces. `paper` carries what a person reads (a result, a question, a
 * settings group); `fill` is a quiet well inside paper or on the page (a stat
 * tile). One paper level only: never paper on paper, never paper inside a glass
 * panel — rows sit on the panel directly. Pass `render={<Link />}` to make the
 * whole card the action.
 */
function Card({
  className,
  variant = "paper",
  render,
  ...props
}: useRender.ComponentProps<"div"> & { variant?: "paper" | "fill" }) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          variant === "paper" ? "rounded-menu bg-card shadow-paper" : "rounded-row bg-fill",
          className
        ),
      },
      props
    ),
    render,
  })
}

/** Navigation and controls floating over content: a 52px glass capsule
 *  (`shape="bar"`) or a glass side panel whose rows sit on it directly. */
function Glass({
  className,
  shape = "bar",
  render,
  ...props
}: useRender.ComponentProps<"div"> & { shape?: "bar" | "panel" }) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "glass",
          shape === "bar" ? "flex min-h-bar items-center gap-1 rounded-full p-1" : "flex flex-col gap-0.5 rounded-panel p-2.5",
          className
        ),
      },
      props
    ),
    render,
  })
}

export { Card, Glass }
