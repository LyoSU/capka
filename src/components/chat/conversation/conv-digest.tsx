"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { StateGlyph } from "@/components/ui/status-pill";
import { useBranchListIfAny, type BranchItem } from "@/hooks/use-branch-list";
import { branchGroup } from "@/components/branches/state";
import { cn } from "@/lib/utils";

type DigestRow = { c: BranchItem; g: ReturnType<typeof branchGroup> };

/** The branches a main conversation's digest lists: those it started that wait for the
 *  person, or finished or stopped and have not been opened since — waiting first.
 *  Read from the open main's own branch list (`started`). */
export function useDigestRows(): DigestRow[] {
  return (useBranchListIfAny()?.started?.rows ?? [])
    .filter((c) => !c.archived)
    .map((c) => ({ c, g: branchGroup(c) }))
    .filter(({ c, g }) => g === "needs_you" || (c.unread && (g === "done" || g === "failed" || g === "stopped")))
    .sort((a, b) => Number(b.g === "needs_you") - Number(a.g === "needs_you"))
    .slice(0, 4);
}

/** Where the digest goes: at the top of what arrived while the person was away — the
 *  first message from the moment the earliest unseen branch finished or stopped — and
 *  never below the person's last message, so it is read on arrival, not found under
 *  the composer. -1: nothing to show. */
export function digestIndex(rows: DigestRow[], messages: { role: string; metadata?: unknown }[]): number {
  if (!rows.length || !messages.length) return -1;
  // What finished unseen marks the boundary; a branch still waiting may have waited
  // through several visits, so it does not pull the digest up into read history.
  const since = Math.min(...rows.filter(({ g }) => g !== "needs_you").map(({ c }) => Date.parse(c.updatedAt ?? "") || Infinity));
  const at = (m: { metadata?: unknown }) => Date.parse((m.metadata as { createdAt?: string | null } | undefined)?.createdAt ?? "") || 0;
  const own = (m: { role: string; metadata?: unknown }) => m.role === "user" && !(m.metadata as { jobNotice?: unknown } | undefined)?.jobNotice;
  const lastTurn = messages.findLastIndex(own);
  const first = messages.findIndex((m) => at(m) >= since);
  const end = lastTurn >= 0 ? lastTurn : messages.length;
  return first < 0 ? end : Math.min(first, end);
}

/**
 * "Поки вас не було" (Main mockup): the digest card at the top of the unseen part of a
 * main conversation. Nothing when there is nothing unseen.
 */
export function ConvDigest({ rows }: { rows: DigestRow[] }) {
  const t = useTranslations("conversation.digest");
  if (!rows.length) return null;
  return (
    <div className="px-4 pb-3 md:px-6">
      <Card className="p-2">
        <p className="px-3 pt-2 pb-1 text-meta text-muted-foreground">{t("title")}</p>
        <ul>
          {rows.map(({ c, g }) => {
            const need = g === "needs_you";
            const state = need ? "need" : g === "failed" ? "err" : g === "stopped" ? "stop" : "done";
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
                  <StateGlyph state={state} className={cn("size-3.5", need ? "text-state-need" : g === "failed" ? "text-state-err" : g === "stopped" ? "text-muted-foreground" : "text-state-done")} />
                  <span className="min-w-0 flex-1 truncate">{t(need ? "waiting" : g === "failed" ? "failed" : g === "stopped" ? "stopped" : "done", { name })}</span>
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
