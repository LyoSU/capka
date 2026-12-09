"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronRight } from "lucide-react";
import { StateGlyph } from "@/components/ui/status-pill";
import type { BranchState } from "@/lib/branches/types";
import { cn } from "@/lib/utils";
import { branchState, useBranchListIfAny, type BranchItem } from "@/hooks/use-branch-list";

/** Per state: the i18n leaf, the tint of the round badge and its glyph — a ring that
 *  turns while working, a dot that waits for you, a check once done. A failed reply
 *  waits in "needs you" until it is seen, then is listed under its own `failed`. */
export const STATE = {
  needs_you: {
    key: "needsYou",
    surface: "bg-state-need-surface",
    text: "text-state-need",
    glyph: <span className="size-2.5 rounded-full bg-current" />,
  },
  failed: {
    key: "failed",
    surface: "bg-fill",
    text: "text-state-err",
    glyph: <span className="flex size-[18px] items-center justify-center rounded-full border-2 border-current text-caption font-bold leading-none">!</span>,
  },
  working: {
    key: "working",
    surface: "bg-state-work-surface",
    text: "text-state-work",
    glyph: <span className="size-4 animate-spin rounded-full border-[2.5px] border-current border-t-transparent motion-reduce:animate-none" />,
  },
  done: {
    key: "done",
    surface: "bg-state-done-surface",
    text: "text-state-done",
    glyph: <Check className="size-4" strokeWidth={2.6} />,
  },
} as const satisfies Record<BranchState | "failed", unknown>;

/** A failure waiting to be seen, or one already seen: it never turns into "done". */
const failed = (chat: BranchItem, s = branchState(chat)) =>
  s === "needs_you" ? chat.attention?.kind === "failed" : s === "done" && !!chat.failed;

/** The group a branch is listed under: a failure already seen no longer needs you,
 *  but it is not done either, so it gets a group of its own rather than sitting under
 *  "Done" with a failed badge. */
export const branchGroup = (chat: BranchItem) => {
  const s = branchState(chat);
  return s === "done" && failed(chat, s) ? "failed" : s;
};

/** The round state badge; `className` sizes it (44px in a row, 20px in the palette). */
export function BranchStateBadge({ chat, className }: { chat: BranchItem; className?: string }) {
  const t = useTranslations("branches");
  const s = branchState(chat);
  const state = STATE[failed(chat, s) ? "failed" : s];
  return (
    <span role="img" aria-label={t(`status.${state.key}`)} className={cn("flex shrink-0 items-center justify-center rounded-full", state.surface, state.text, className)}>
      {state.glyph}
    </span>
  );
}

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
 * What a `start_branch` call leaves in a conversation: one inline line, "◌ Name ›"
 * (Main mockup) — the branch's state as its glyph, the way into it. No card and no
 * progress: those live in the branches panel and the branch's own header. Live through
 * the list's event stream (`started`); a branch no list holds is gone (deleted), unless
 * the line appeared after the last read began — then it was started a moment ago.
 */
export function BranchCard({ branchId, title, live }: { branchId: string; title: string; live?: boolean }) {
  const t = useTranslations("branches");
  const list = useBranchListIfAny();
  const [since] = useState(() => (live ? Date.now() : 0));
  const started = list?.started;
  const row = started?.rows.find((c) => c.id === branchId) ?? list?.chats.find((c) => c.id === branchId) ?? null;
  const gone = !row && !!started && started.at >= since;
  const chat = row ?? (gone ? null : ({ id: branchId, title, running: true } as BranchItem));
  const name = row?.title || title;
  const tone = chat ? TONE[failed(chat) ? "failed" : branchState(chat)] : null;
  const body = (
    <>
      {list && tone && <StateGlyph state={tone} className="size-3.5" />}
      <span className="min-w-0 truncate">{name}</span>
      {/* The glyph says the state by shape and colour; this says it in words. */}
      {list && <span className="sr-only"> — {t(branchCardStatus(chat))}</span>}
    </>
  );
  const shape = "my-1 flex min-h-11 max-w-full items-center gap-1.5 text-meta font-semibold";
  // A published conversation has no list (and no access); a deleted branch has nowhere to go.
  if (!list || !chat || !tone) return <p className={cn(shape, "text-muted-foreground")}>{body}</p>;
  return (
    <Link href={`/chat/${branchId}`} className={cn(shape, "w-fit rounded-chip outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring", INK[tone])}>
      {body}
      <ChevronRight aria-hidden className="size-4 shrink-0 opacity-70" />
    </Link>
  );
}
