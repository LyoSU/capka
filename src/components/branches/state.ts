import type { State } from "@/components/ui/status-pill";
import { branchState, type BranchItem } from "@/hooks/use-branch-list";
import { plainSnippet } from "@/lib/plain-snippet";
import { withoutReplies } from "@/lib/chat/quick-replies";

/** The groups a branch list shows, in display order. */
export const BRANCH_GROUPS = ["needs_you", "failed", "working", "stopped", "done"] as const;
export type BranchGroup = (typeof BRANCH_GROUPS)[number];

/** Where a branch is listed. A failure is its own group whether or not it has been
 *  seen yet: an unseen one used to sit under "needs you", which read as a question
 *  waiting when there was nothing to answer. */
export function branchGroup(chat: BranchItem): BranchGroup {
  const s = branchState(chat);
  if (s === "needs_you") return chat.attention?.kind === "failed" ? "failed" : "needs_you";
  if (s === "done" && chat.failed) return "failed";
  if (s === "done" && chat.stopped) return "stopped";
  return s;
}

/** Per group: the `StateGlyph` state, the i18n leaf (under `branches.groups` and
 *  `branches.status`), and the ink and tint of its round badge. */
export const GROUP_TONE: Record<BranchGroup, { state: State; key: string; text: string; surface: string }> = {
  needs_you: { state: "need", key: "needsYou", text: "text-state-need", surface: "bg-state-need-surface" },
  failed: { state: "err", key: "failed", text: "text-state-err", surface: "bg-fill" },
  working: { state: "work", key: "working", text: "text-state-work", surface: "bg-state-work-surface" },
  // The person's own decision: neutral ink, not a state that asks for anything.
  stopped: { state: "stop", key: "stopped", text: "text-muted-foreground", surface: "bg-fill" },
  done: { state: "done", key: "done", text: "text-state-done", surface: "bg-state-done-surface" },
};

export const branchTone = (chat: BranchItem) => GROUP_TONE[branchGroup(chat)];

/** The groups of the branch lists (/branches, the panel), by what each asks of the
 *  person, in display order. `done` splits on the existing unread mark: a reply not
 *  opened yet is ready to review, an opened one is seen. */
export const LIST_GROUPS = ["needs_you", "ready", "working", "failed", "stopped", "seen"] as const;
export type ListGroup = (typeof LIST_GROUPS)[number];

export function listGroup(chat: BranchItem): ListGroup {
  const g = branchGroup(chat);
  return g === "done" ? (chat.unread ? "ready" : "seen") : g;
}

/** Per list group: the row's badge and the heading's ink, as GROUP_TONE; `key` is the
 *  heading's leaf under `branches.groups`. */
export const LIST_TONE: Record<ListGroup, (typeof GROUP_TONE)[BranchGroup]> = {
  needs_you: GROUP_TONE.needs_you,
  ready: { ...GROUP_TONE.done, key: "ready" },
  working: GROUP_TONE.working,
  failed: GROUP_TONE.failed,
  stopped: GROUP_TONE.stopped,
  // Opened already: nothing left to do with it, so neutral ink like stopped.
  seen: { state: "done", key: "seen", text: "text-muted-foreground", surface: "bg-fill" },
};

/** A finished branch's outcome under its title: the start of its last reply as drawn
 *  (no quick-replies line, no Markdown), or for a failed one why, in the reader's
 *  language: the server sends only the error's category (`lastErrorCategory`), which
 *  `failure` words as the transcript's own notice does. Nothing while it works or
 *  waits: the status says that. */
export function branchOutcome(chat: BranchItem, failure: (category: string) => string): string {
  const group = listGroup(chat);
  if (group === "failed") return chat.lastErrorCategory ? failure(chat.lastErrorCategory) : "";
  if (!chat.lastReply || !["ready", "seen", "stopped"].includes(group)) return "";
  return plainSnippet(withoutReplies(chat.lastReply));
}
