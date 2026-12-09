"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Row } from "@/components/ui/row";

/** The phone's first screen of either shell: the sections as one list to drill into.
 *  Hidden from `md` up, where the glass column does this job. */
export function SectionList({ items, label, replace }: { items: { href: string; label: string; dot?: boolean }[]; label: string; replace?: boolean }) {
  return (
    <Card render={<nav aria-label={label} />} className="p-1.5 md:hidden">
      {items.map((it) => (
        <Row key={it.href} render={<Link href={it.href} replace={replace} />}>
          <span className="min-w-0 flex-1 truncate">{it.label}</span>
          {it.dot && <span aria-hidden className="size-2 rounded-full bg-state-need" />}
          <ChevronRight className="text-faint" />
        </Row>
      ))}
    </Card>
  );
}
