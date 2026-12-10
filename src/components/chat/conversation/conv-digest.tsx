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
 *  person, or finished and have not been opened since — waiting first. Not stopped
 *  ones: stopping a branch means opening it, which marks it read.
 *  Read from the open main's own branch list (`started`). */
export function useDigestRows(): DigestRow[] {
  return (useBranchListIfAny()?.started?.rows ?? [])
    .filter((c) => !c.archived)
    .map((c) => ({ c, g: branchGroup(c) }))
    .filter(({ c, g }) => g === "needs_you" || (c.unread && (g === "done" || g === "failed")))
    .sort((a, b) => Number(b.g === "needs_you") - Number(a.g === "needs_you"))
    .slice(0, 4);
}

type Row = { id: string; role: string; metadata?: unknown; parts?: { type: string; toolName?: string; output?: unknown }[] };

/** The branches a reply started: each `start_branch` call draws the branch's line,
 *  which shows its live state from then on. */
function startedIn(m: Row | undefined): string[] {
  if (m?.role !== "assistant") return [];
  return (m.parts ?? []).flatMap((p) => {
    const name = p.toolName ?? (p.type.startsWith("tool-") ? p.type.slice(5) : "");
    const id = name === "start_branch" ? (p.output as { branchId?: string } | undefined)?.branchId : undefined;
    return id ? [id] : [];
  });
}

const reportedIn = (m: Row) => {
  const n = (m.metadata as { jobNotice?: { outcome?: string; branches?: { id: string }[] } } | undefined)?.jobNotice;
  return n?.outcome === "branch" ? (n.branches ?? []).map((b) => b.id) : [];
};

/** Per report notice, the branches it would name again right under the reply that
 *  started them: nothing between the two, so that reply's line already says how the
 *  branch ended and the report adds no line of its own. Anything said in between, and
 *  the report is introduced by its line again. */
export function repeatedReports(messages: Row[]): Map<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  messages.forEach((m, i) => {
    const started = startedIn(messages[i - 1]);
    const ids = reportedIn(m).filter((id) => started.includes(id));
    if (ids.length) out.set(m.id, new Set(ids));
  });
  return out;
}

/** Every branch the loaded transcript names already — by its line under the reply
 *  that started it, or by its report. The digest does not name them a third time. */
export function shownBranches(messages: Row[]): Set<string> {
  return new Set(messages.flatMap((m) => [...startedIn(m), ...reportedIn(m)]));
}

/** Where the digest goes, decided once per visit: at the end of what it sums up — after
 *  the last message there was on arrival, where the person picks up reading — and never
 *  between the person's message and the reply still being written to it (then above
 *  that message). The index of the message it follows; -1: at the very top. */
export function digestAfter(messages: Row[], live: boolean): number {
  const last = messages.length - 1;
  const own = (m: Row) => m.role === "user" && !(m.metadata as { jobNotice?: unknown } | undefined)?.jobNotice;
  if (last >= 0 && (own(messages[last]) || live)) {
    const turn = messages.findLastIndex(own);
    if (turn >= 0) return turn - 1;
  }
  return last;
}

/**
 * "Поки вас не було" (Main mockup): the digest card at the end of what came in while the
 * person was away. Nothing when there is nothing unseen.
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
                  <span className="min-w-0 flex-1 truncate">{t(need ? "waiting" : g === "failed" ? "failed" : "done", { name })}</span>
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
