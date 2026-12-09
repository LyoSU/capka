"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronRight } from "lucide-react";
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
    surface: "bg-state-err-surface",
    text: "text-state-err",
    glyph: <span className="flex size-[18px] items-center justify-center rounded-full border-2 border-current text-xs font-bold leading-none">!</span>,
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

/**
 * What a `start_branch` call leaves in the main conversation: the branch's live state
 * and the way into it. Live through the list's event stream (`started`); a branch no
 * list holds is gone (deleted), unless this card appeared after the last read began —
 * then it was started a moment ago and is working.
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

  const body = (
    <>
      {/* The line below says the state in words; the badge would only repeat it. */}
      {chat && <span aria-hidden className="contents"><BranchStateBadge chat={chat} className="size-10" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold text-foreground [overflow-wrap:anywhere]">{name}</span>
        {list && <span className="mt-0.5 block text-sm text-muted-foreground">{t(branchCardStatus(chat))}</span>}
      </span>
    </>
  );
  const shape = "my-2 flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3 py-2.5 shadow-panel";
  // A published conversation has no list (and no access to the branch); a deleted one
  // has nowhere to go.
  if (!list || !chat) return <div className={shape}>{body}</div>;
  return (
    <Link
      href={`/chat/${branchId}`}
      className={`${shape} outline-hidden transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-hover-strong motion-reduce:transition-none`}
    >
      {body}
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
    </Link>
  );
}
