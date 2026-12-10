"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Rows2 } from "lucide-react";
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
 * What a `start_branch` call or a branch's report leaves in a conversation: one light
 * line under the reply, "╰ ◌ Name · state" — the branch's state as its mark, the way
 * into it, then the step it is on while it runs, or how it ended.
 * Live through the list's event stream (`started`). Until a list holds the branch the
 * line says only what the row itself knows — `state` from a report, working for a call
 * on screen right now — so the first paint never shows a state the list then takes
 * back; knowing neither, it waits unseen for the list's first answer and fades in with
 * its state, rather than painting plain and then popping a colour. Gone (deleted) only when the open main's own list of
 * branches, read after the line appeared, does not hold it.
 */
export function BranchCard({ branchId, title, live, state, fromOwn }: { branchId?: string; title: string; live?: boolean; state?: "done" | "failed";
  /** The first thing in a reply, right under the person's message that started it: the
   *  line hangs from THAT bubble — on its side, the connector leaving its bottom edge. */
  fromOwn?: boolean }) {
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
  // After the name, always one line, so the line keeps its height from working to
  // done: the step it is on while it runs (the typing line's words), then how it ended.
  const step = useBranchStep(branchId, group === "working");
  const status = note
    ?? (group === "working" ? (step ? `${t("card.working")} · ${step}` : t("status.working"))
    : chat !== undefined ? t(branchCardStatus(chat))
    : chat === undefined && state ? t(`status.${REPORTED[state].key}`)
    : null);
  // A published conversation has no list (and no access); a deleted branch has nowhere to go.
  const linked = !!list && !!branchId && chat !== null;
  // One light line hung off the reply that started it: the connector, the state's mark,
  // the name (wrapping, never cut), "· state". The name's column is sized without the
  // state (which keeps at least 6rem and is the one part that changes), so a step
  // arriving or the branch finishing never re-wraps the name: the height holds from
  // working to done. 12px above and below a 20px line keep the whole line a 44px target.
  const body = fromOwn ? (
    <>
      <span className={cn("grid size-5 place-items-center", tone?.text)}>
        {tone ? <StateGlyph state={tone.state} className="size-3.5" /> : <Rows2 aria-hidden className="size-3.5 opacity-70" />}
      </span>
      <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{name}</span>
      {/* The state's room (kept at 6rem, see above) is run through by the connector's
          own stroke, so a short state leaves a line, not a hole, before the bubble. */}
      <span data-status="" className="flex h-5 min-w-0 items-center gap-1.5 text-muted-foreground" title={status ?? undefined}>
        <span className="min-w-0 truncate">{status ? `· ${status}` : "\u00a0"}</span>
        <span aria-hidden className="h-0 min-w-2 flex-1 border-t-[1.5px] border-muted-foreground/35" />
      </span>
      <svg aria-hidden viewBox="0 0 16 30" className="absolute top-[-8px] right-4 h-7.5 w-4 overflow-visible text-muted-foreground/35" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        {/* Down from the bottom edge of the person's bubble, then into the line at its first line's middle. */}
        <path d="M15 0V22Q15 30 7 30H-1" />
      </svg>
    </>
  ) : (
    <>
      <svg aria-hidden viewBox="0 0 12 28" className="absolute top-[-6px] left-1 h-7 w-3 overflow-visible text-muted-foreground/35" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        {/* Down from the reply above, then into the mark at the first line's middle (22px). */}
        <path d="M1 0V20Q1 28 11 28" />
      </svg>
      <span className={cn("grid size-5 place-items-center", tone?.text)}>
        {tone ? <StateGlyph state={tone.state} className="size-3.5" /> : <Rows2 aria-hidden className="size-3.5 opacity-70" />}
      </span>
      <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{name}</span>
      <span data-status="" className="min-w-0 truncate text-muted-foreground" title={status ?? undefined}>{status ? `· ${status}` : "\u00a0"}</span>
    </>
  );
  // Under the person's bubble: 6px nearer it than a line under a reply, against its
  // right edge, the connector's room on that side.
  const shape = cn("relative grid max-w-full grid-cols-[auto_minmax(0,max-content)_minmax(6rem,1fr)] items-start gap-x-1.5 py-3 text-meta transition-opacity duration-200", fromOwn ? "-mt-1 mb-0.5 ml-auto pr-9" : "my-0.5 pl-5", list && !list.loaded && !tone && "opacity-0");
  if (!linked) return <p className={cn(shape, "text-muted-foreground")}>{body}</p>;
  return (
    <Link href={`/chat/${branchId}`} className={cn(shape, "w-fit rounded-chip outline-hidden hover:[&>span:nth-of-type(2)]:underline active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring", cancelled ? "text-muted-foreground" : "text-foreground")}>
      {body}
    </Link>
  );
}
