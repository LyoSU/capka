import { branchState, type BranchItem } from "@/hooks/use-branch-list";
import { plainSnippet } from "@/lib/plain-snippet";
import { withoutReplies } from "@/lib/chat/quick-replies";

/** What a channel's second nav line says, most pressing first. */
export type ChannelStatus =
  | { kind: "approval" | "ask" | "failed" }
  | { kind: "working"; title: string | null }
  | { kind: "reply"; text: string };

/**
 * Where a channel stands, from rows the nav already holds: its main conversation (from
 * the bucket's `channels`) and its branches. Waiting on an approval, then on an
 * answer, then working (named after the running branch, if one is), then a failure,
 * else the start of the main's last reply as drawn (no quick-replies line); null for
 * an empty channel.
 *
 * A branch's failure counts only until it is seen (`attention`), or one old failure
 * would pin the line for good; the main's own last reply failing counts until the next
 * one, since the reply snippet it would otherwise show is older than the failure.
 */
export function channelStatus(main: BranchItem | undefined, branches: BranchItem[]): ChannelStatus | null {
  const rows = [...(main ? [main] : []), ...branches.filter((b) => !b.archived)];
  const waiting = (kind: "approval" | "ask") => rows.some((c) => branchState(c) === "needs_you" && c.attention?.kind === kind);
  if (waiting("approval")) return { kind: "approval" };
  if (waiting("ask")) return { kind: "ask" };
  const running = rows.filter((c) => c.running);
  if (running.length) return { kind: "working", title: running.find((c) => c !== main && c.title)?.title ?? null };
  if (rows.some((c) => c.attention?.kind === "failed") || main?.failed) return { kind: "failed" };
  const text = main?.lastReply ? plainSnippet(withoutReplies(main.lastReply)) : "";
  return text ? { kind: "reply", text } : null;
}
