"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { StateGlyph } from "@/components/ui/status-pill";
import { useBranchListIfAny } from "@/hooks/use-branch-list";
import { branchGroup } from "@/components/branches/state";
import { cn } from "@/lib/utils";

/**
 * "Поки вас не було" (Main mockup): at the top of a main conversation, the branches it
 * started that finished or stopped for the person and have not been opened since —
 * the ones waiting first. Read from the open main's own branch list (`started`), which
 * carries `unread` and `attention`; nothing when there is nothing unseen.
 */
export function ConvDigest() {
  const t = useTranslations("conversation.digest");
  const rows = (useBranchListIfAny()?.started?.rows ?? [])
    .filter((c) => !c.archived)
    .map((c) => ({ c, g: branchGroup(c) }))
    .filter(({ c, g }) => g === "needs_you" || (c.unread && (g === "done" || g === "failed")))
    .sort((a, b) => Number(b.g === "needs_you") - Number(a.g === "needs_you"))
    .slice(0, 4);
  if (!rows.length) return null;
  return (
    <div className="px-4 pb-3 md:px-6">
      <Card className="p-2">
        <p className="px-3 pt-2 pb-1 text-meta text-muted-foreground">{t("title")}</p>
        <ul>
          {rows.map(({ c, g }) => {
            const need = g === "needs_you";
            const state = need ? "need" : g === "failed" ? "err" : "done";
            const name = c.title || t("untitled");
            return (
              <li key={c.id}>
                <Link
                  href={`/chat/${c.id}`}
                  className={cn(
                    "press flex min-h-control items-center gap-3 rounded-row px-3 text-ui text-foreground outline-offset-[-2px]",
                    need ? "bg-state-need-surface" : "hover:bg-fill",
                  )}
                >
                  <StateGlyph state={state} className={cn("size-3.5", need ? "text-state-need" : g === "failed" ? "text-state-err" : "text-state-done")} />
                  <span className="min-w-0 flex-1 truncate">{t(need ? "waiting" : g === "failed" ? "stopped" : "done", { name })}</span>
                  <ChevronRight aria-hidden className={cn("size-5 shrink-0", need ? "text-state-need" : "text-muted-foreground")} />
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
