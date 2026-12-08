"use client";

import { useState } from "react";
import Link from "next/link";
import { MoreVertical } from "lucide-react";
import { ActionMenu, type ActionItem } from "@/components/ui/action-menu";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";

/** A list row on paper (the BranchRow language): the whole row is one link, and its
 *  actions sit behind one ⋮ that never squeezes the title. Goes inside a
 *  `rounded-3xl bg-card p-1.5 shadow-hairline` list. */
export function MenuRow({
  href, title, meta, leading, menuLabel, items,
}: {
  href: string;
  title: string;
  meta?: React.ReactNode;
  leading?: React.ReactNode;
  menuLabel: string;
  items: ActionItem[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="relative">
      <Link
        href={href}
        className="flex min-h-16 items-center gap-3 rounded-2xl py-2.5 pl-3 pr-14 outline-hidden transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-hover-strong"
      >
        {leading}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{title}</span>
          {meta && <span className="mt-0.5 block text-sm text-muted-foreground">{meta}</span>}
        </span>
      </Link>
      <ActionMenu open={open} onOpenChange={setOpen} title={title} ariaLabel={menuLabel} items={items} contentProps={{ align: "end" }}>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-pill" aria-label={menuLabel} className="absolute right-2.5 top-1/2 -translate-y-1/2" />}
        >
          <MoreVertical />
        </DropdownMenuTrigger>
      </ActionMenu>
    </li>
  );
}
