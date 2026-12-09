"use client";

import { useState } from "react";
import { MoreVertical } from "lucide-react";
import { ActionMenu, type ActionItem } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** A list row's secondary actions behind one ⋮ (a sheet on touch), so the row's end holds
 *  its switch and nothing that squeezes the title. Renders nothing with no items. */
export function RowMenu({ label, title, items }: { label: string; title: string; items: ActionItem[] }) {
  const [open, setOpen] = useState(false);
  if (!items.some((i) => !i.hidden)) return null;
  return (
    <ActionMenu open={open} onOpenChange={setOpen} title={title} ariaLabel={label} items={items} contentProps={{ align: "end" }}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={label} />}>
        <MoreVertical />
      </DropdownMenuTrigger>
    </ActionMenu>
  );
}
