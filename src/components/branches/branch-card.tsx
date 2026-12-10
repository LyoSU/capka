"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { StateGlyph } from "@/components/ui/status-pill";
import { cn } from "@/lib/utils";
import { branchState, useBranchListIfAny, type BranchItem } from "@/hooks/use-branch-list";
import { GROUP_TONE, branchGroup } from "./state";
import { useBranchStep } from "@/components/chat/use-branch-step";

/** The card's one status line, as an i18n key under `branches`. */
export function branchCardStatus(chat: BranchItem | null): string {
  if (!chat) return "card.gone";
  const g = branchGroup(chat);
  return g === "needs_you" && chat.attention?.kind === "approval" ? "card.approval" : `status.${GROUP_TONE[g].key}`;
}

// A report names only how the branch ended.
const REPORTED = { done: GROUP_TONE.done, failed: GROUP_TONE.failed };

/**
 * What a `start_branch` call or a branch's report leaves in a conversation: one inline
 * line, "◌ Name ›" (Main mockup) — the branch's state as its glyph, the way into it —
 * over one quiet line: the step it is on while it runs, then how it ended.
 * Live through the list's event stream (`started`). Until a list holds the branch the
 * line says only what the row itself knows — `state` from a report, working for a call
 * on screen right now — so the first paint never shows a state the list then takes
 * back; knowing neither, it waits unseen for the list's first answer and fades in with
 * its state, rather than painting plain and then popping a colour. Gone (deleted) only when the open main's own list of
 * branches, read after the line appeared, does not hold it.
 */
export function BranchCard({ branchId, title, live, state }: { branchId?: string; title: string; live?: boolean; state?: "done" | "failed" }) {
  const t = useTranslations("branches");
  const tc = useTranslations("chat.tool");
  const list = useBranchListIfAny();
  const [since] = useState(() => (live ? Date.now() : 0));
  const started = list?.started;
  const row = (branchId && (started?.rows.find((c) => c.id === branchId) ?? list?.chats.find((c) => c.id === branchId))) || null;
  const gone = !!branchId && !row && !!started && started.at >= since && !state;
  const chat = row ?? (gone ? null : live ? ({ id: branchId, title, running: true } as BranchItem) : undefined);
  const name = row?.title || title;
  // A stopped branch the person saw and put away ("Скасувати гілку") is their decision,
  // not a failure still waiting: said quietly. Archived in any other state — a failure
  // nobody has seen yet included — reads as itself.
  const cancelled = !!row?.archived && branchState(row) === "done" && !!row.failed;
  const group = chat ? branchGroup(chat) : null;
  const tone = cancelled ? null : group ? GROUP_TONE[group] : chat === undefined && state ? REPORTED[state] : null;
  // Stopped by the person is said in words too: the glyph alone, beside a reply whose
  // first line says the work is written, read as finished.
  const note = cancelled ? tc("branchCancelled") : group === "stopped" ? tc("branchStopped") : null;
  // Under the name, always one line, so the card keeps its height from working to
  // done: the step it is on while it runs (the typing line's words), then how it ended.
  const step = useBranchStep(branchId, group === "working");
  const status = note
    ?? (group === "working" ? (step ? `${t("card.working")} · ${step}` : t("status.working"))
    : chat !== undefined ? t(branchCardStatus(chat))
    : chat === undefined && state ? t(`status.${REPORTED[state].key}`)
    : null);
  // A published conversation has no list (and no access); a deleted branch has nowhere to go.
  const linked = !!list && !!branchId && chat !== null;
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        {tone && <StateGlyph state={tone.state} className="size-3.5" />}
        <span className="min-w-0 truncate">{name}</span>
        {linked && <ChevronRight aria-hidden className="size-4 shrink-0 opacity-70" />}
      </span>
      <span className="block min-w-0 truncate text-caption font-normal text-muted-foreground">{status ?? "\u00a0"}</span>
    </>
  );
  const shape = cn("my-1 flex min-h-11 max-w-full flex-col justify-center text-meta font-semibold transition-opacity duration-200", list && !list.loaded && !tone && "opacity-0");
  if (!linked) return <p className={cn(shape, "text-muted-foreground")}>{body}</p>;
  return (
    <Link href={`/chat/${branchId}`} className={cn(shape, "w-fit rounded-chip outline-hidden hover:underline active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring", tone ? tone.text : cancelled ? "text-muted-foreground" : "text-foreground")}>
      {body}
    </Link>
  );
}
