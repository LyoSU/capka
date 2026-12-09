"use client"

import * as React from "react"
import Link from "next/link"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { MoreVertical } from "lucide-react"

import { ActionMenu, type ActionItem } from "@/components/ui/action-menu"
import { Button } from "@/components/ui/button"
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/**
 * The list row of the whole app — navigation, a project, a branch, a file.
 * 44px (`tall`: 52px, for a title over a subtitle), 14px corner, hover is the
 * fill and a press the stronger fill (never a shrink: a slab or a card's footer
 * scaling reads as a glitch, and touch has no hover), the current one is solid ink. Rows sit directly on a glass panel or
 * inside one paper card; they never bring a surface of their own.
 */
function Row({
  className,
  active,
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"button"> & { active?: boolean; size?: "default" | "tall" }) {
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        className: cn(
          "flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-row px-3 text-left text-ui font-medium text-foreground outline-offset-[-2px] transition-colors duration-150 ease-strong hover:bg-fill active:bg-fill-strong disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0 [&_svg]:stroke-[1.7] [&_svg:not([class*='size-'])]:size-5",
          size === "tall" ? "min-h-bar py-1.5" : "min-h-control",
          active && "bg-primary text-primary-foreground hover:bg-primary active:bg-primary",
          className
        ),
        "aria-current": active ? "page" : undefined,
      },
      props
    ),
    render,
  })
}

/** Title over a one-line subtitle, both truncated — the inside of a tall Row. */
function RowText({ title, sub }: { title: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate font-semibold">{title}</span>
      {sub && <span className="block truncate text-meta font-normal text-muted-foreground">{sub}</span>}
    </span>
  )
}

/** A Row that is a link, with its actions behind one ⋮ that never squeezes the
 *  title. Goes inside a paper Card with `p-1.5`. */
function MenuRow({
  href,
  title,
  meta,
  leading,
  menuLabel,
  items,
}: {
  href: string
  title: string
  meta?: React.ReactNode
  leading?: React.ReactNode
  menuLabel: string
  items: ActionItem[]
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <li className="relative list-none">
      <Row size="tall" render={<Link href={href} />} className="pr-14">
        {leading}
        <RowText title={title} sub={meta} />
      </Row>
      <ActionMenu open={open} onOpenChange={setOpen} title={title} ariaLabel={menuLabel} items={items} contentProps={{ align: "end" }}>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon" aria-label={menuLabel} className="absolute top-1/2 right-1 -translate-y-1/2" />}
        >
          <MoreVertical />
        </DropdownMenuTrigger>
      </ActionMenu>
    </li>
  )
}

export { Row, RowText, MenuRow }
