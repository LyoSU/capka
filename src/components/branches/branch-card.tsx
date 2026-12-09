"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { StateGlyph } from "@/components/ui/status-pill";
import { cn } from "@/lib/utils";
import { branchState, useBranchListIfAny, type BranchItem } from "@/hooks/use-branch-list";

/** A failure waiting to be seen, or one already seen: it never turns into "done". */
const failed = (chat: BranchItem, s = branchState(chat)) =>
  s === "needs_you" ? chat.attention?.kind === "failed" : s === "done" && !!chat.failed;

/** The card's one status line, as an i18n key under `branches`. */
export function branchCardStatus(chat: BranchItem | null): string {
  if (!chat) return "card.gone";
  const s = branchState(chat);
  if (s === "working") return "status.working";
  if (failed(chat, s)) return "status.failed";
  if (s === "done") return "status.done";
  return chat.attention?.kind === "approval" ? "card.approval" : "status.needsYou";
}

const TONE = { needs_you: "need", failed: "err", working: "work", done: "done" } as const;
const INK = { need: "text-state-need", err: "text-state-err", work: "text-state-work", done: "text-state-done" } as const;

/**
 * What a `start_branch` call or a branch's report leaves in a conversation: one inline
 * line, "◌ Name ›" (Main mockup) — the branch's state as its glyph, the way into it. No
 * card and no progress: those live in the branches panel and the branch's own header.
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
  const tone = cancelled ? null : chat ? TONE[failed(chat) ? "failed" : branchState(chat)] : chat === undefined && state ? TONE[state] : null;
  const body = (
    <>
      {tone && <StateGlyph state={tone} className="size-3.5" />}
      <span className="min-w-0 truncate">{name}</span>
      {cancelled && <span className="shrink-0 font-normal">· {tc("branchCancelled")}</span>}
      {/* The glyph says the state by shape and colour; this says it in words. */}
      {list && chat !== undefined && !cancelled && <span className="sr-only"> — {t(branchCardStatus(chat))}</span>}
    </>
  );
  const shape = cn("my-1 flex min-h-11 max-w-full items-center gap-1.5 text-meta font-semibold transition-opacity duration-200", list && !list.loaded && !tone && "opacity-0");
  // A published conversation has no list (and no access); a deleted branch has nowhere to go.
  if (!list || !branchId || chat === null) return <p className={cn(shape, "text-muted-foreground")}>{body}</p>;
  return (
    <Link href={`/chat/${branchId}`} className={cn(shape, "w-fit rounded-chip outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring", tone ? INK[tone] : cancelled ? "text-muted-foreground" : "text-foreground")}>
      {body}
      <ChevronRight aria-hidden className="size-4 shrink-0 opacity-70" />
    </Link>
  );
}
