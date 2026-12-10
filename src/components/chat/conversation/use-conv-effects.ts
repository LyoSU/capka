"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { foldableCount, placeholderPx } from "@/lib/chat/fold";
import { recheckFiles } from "@/components/chat/file-preview";
import { haptic } from "@/lib/haptics";
import type { useChatScroll } from "@/components/chat/use-chat-scroll";

/** How long the transcript must stay unchanged before older rows fold — longer than
 *  the lazy code-highlight chunk takes to land and re-lay-out old code blocks. */
const FOLD_QUIET_MS = 1500;

/**
 * Fold older messages out of layout and paint once they have been rendered and
 * MEASURED: `content-visibility: auto` on a never-rendered row guesses its size, and a
 * wrong guess moves the page under a reader scrolling up. So it is imperative, after a
 * quiet spell, never during a turn, with a placeholder taken from the row's own box.
 */
export function useFoldOldMessages(scrollRef: RefObject<HTMLDivElement | null>, count: number, isLoading: boolean) {
  useEffect(() => {
    if (isLoading) return;
    const el = scrollRef.current;
    if (!el) return;
    const t = setTimeout(() => {
      const rows = el.querySelectorAll<HTMLElement>("[data-msg-id]");
      const n = foldableCount(rows.length);
      for (let i = 0; i < n; i++) {
        const row = rows[i];
        if (row.style.contentVisibility) continue;
        const cs = getComputedStyle(row);
        // The box itself, fractional: `clientHeight` rounds, and folding moved the page by the remainder.
        const px = placeholderPx({ clientHeight: row.getBoundingClientRect().height, paddingTop: parseFloat(cs.paddingTop) || 0, paddingBottom: parseFloat(cs.paddingBottom) || 0 });
        row.style.containIntrinsicSize = `auto ${px}px`;
        row.style.contentVisibility = "auto";
      }
    }, FOLD_QUIET_MS);
    return () => clearTimeout(t);
  }, [count, isLoading, scrollRef]);
}

/**
 * Arriving on one message (`?m=<id>` from search, or `jump(id)` from the pinned bar):
 * put it on the reading line through the engine (so nothing pulls the view back), mark
 * it for a moment, drop the parameter. A message above what was loaded is read back
 * to, once per ask.
 */
export function useMessageJump({ scroll, historyLoaded, has, seekMessage }: {
  scroll: ReturnType<typeof useChatScroll>["actions"];
  historyLoaded: boolean;
  has: (id: string) => boolean;
  seekMessage: (id: string) => void;
}) {
  const router = useRouter();
  const fromUrl = useSearchParams().get("m");
  // A fresh object per ask, so pressing the same pin again runs again.
  const [asked, setAsked] = useState<{ id: string } | null>(null);
  const target = asked?.id ?? fromUrl;
  const sought = useRef<string | null>(null);
  useEffect(() => {
    if (!target) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const marks = still ? ["rounded-menu", "bg-fill-strong"] : ["rounded-menu", "bg-fill-strong", "transition-colors", "duration-700"];
    const deadline = Date.now() + 5000;
    let frame = 0;
    const seek = () => {
      const el = document.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(target)}"]`);
      if (!el) {
        if (Date.now() < deadline) frame = requestAnimationFrame(seek);
        return;
      }
      scroll.jumpToMessage(target);
      el.classList.add(...marks);
      // Not cleared with the effect: the ask ends right below, and the mark must still fade.
      window.setTimeout(() => el.classList.remove(...marks), 2000);
      sought.current = null;
      setAsked(null);
      if (target !== fromUrl) return;
      const rest = new URLSearchParams(window.location.search);
      rest.delete("m");
      router.replace(window.location.pathname + (rest.toString() ? `?${rest}` : ""), { scroll: false });
    };
    frame = requestAnimationFrame(seek);
    return () => cancelAnimationFrame(frame);
  }, [target, asked, fromUrl, scroll, router]);

  const missing = !!target && historyLoaded && !has(target);
  useEffect(() => {
    if (!target || !missing || sought.current === target) return;
    sought.current = target;
    seekMessage(target);
  }, [target, missing, seekMessage]);

  return useCallback((id: string) => { sought.current = null; setAsked({ id }); }, []);
}

/** Sandbox tools that can remove a workspace file. */
const REMOVES_FILES = new Set(["execute_bash", "execute_python", "execute_node", "check_job", "delete_path"]);

type ToolishPart = { type: string; state?: string; toolName?: string };
const finished = (p: ToolishPart) => p.type === "dynamic-tool" && (p.state === "output-available" || p.state === "output-error");

/** Completed tool calls across the thread: rises the moment a tool may have written a file. */
export function toolRevision(messages: { parts?: unknown[] }[]): number {
  return messages.reduce((n, m) => n + ((m.parts as ToolishPart[] | undefined)?.filter(finished).length ?? 0), 0);
}

/**
 * At the end of a turn: a buzz on touch, local folders pulled back, and the file chips
 * re-asked whether their file still exists — every chip if the turn ran something
 * able to delete one, only the "gone" ones if it merely wrote.
 */
export function useTurnEnd({ messages, isLoading, pullAll }: { messages: { parts?: unknown[] }[]; isLoading: boolean; pullAll: () => Promise<unknown> }) {
  const tools = toolRevision(messages);
  const removals = messages.reduce(
    (n, m) => n + ((m.parts as ToolishPart[] | undefined)?.filter((p) => finished(p) && REMOVES_FILES.has(p.toolName ?? "")).length ?? 0),
    0,
  );
  const atStart = useRef<{ tools: number; removals: number } | null>(null);
  useEffect(() => {
    if (isLoading) { atStart.current ??= { tools, removals }; return; }
    const s = atStart.current;
    atStart.current = null;
    if (!s) return;
    haptic("success");
    void pullAll();
    if (s.removals !== removals) recheckFiles();
    else if (s.tools !== tools) recheckFiles("gone");
  }, [isLoading, removals, tools, pullAll]);
  return tools;
}

type Row = { id: string; role: string; metadata?: unknown };
const isReport = (m: Row | undefined) => (m?.metadata as { jobNotice?: { outcome?: string } } | undefined)?.jobNotice?.outcome === "branch";

/**
 * Runs of branch reports in a main conversation (Dense, "Багато подій від гілок"): a
 * report is its notice row plus the agent's reply relaying it, and two or more back to
 * back fold into one pill after the first — "Ще N від гілок". Returns, per index where a
 * fold starts, the ids it hides. A message still being written is never folded away.
 */
export function branchRuns(messages: Row[], live: boolean): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const end = live ? messages.length - 2 : messages.length;
  for (let i = 0; i < end; ) {
    if (!isReport(messages[i])) { i++; continue; }
    const units: number[][] = [];
    let j = i;
    while (j < end && isReport(messages[j])) {
      const unit = messages[j + 1]?.role === "assistant" && j + 1 < end ? [j, j + 1] : [j];
      units.push(unit);
      j = unit[unit.length - 1] + 1;
    }
    if (units.length > 1) out.set(units[1][0], units.slice(1).flat().map((k) => messages[k].id));
    i = j;
  }
  return out;
}
