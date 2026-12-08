import type { BranchState } from "./types";

/**
 * A conversation branch's state, derived from what the chats list already computes:
 * stopped for a person (the `?attention=true` bucket) unless a task is already in
 * flight (an approved/answered continuation runs before its row stops reading
 * awaiting_*), then working, and anything else is done — same rule as deriveTabState.
 */
export function resolveBranchState({ attention, running }: { attention: unknown; running: unknown }): BranchState {
  if (attention && !running) return "needs_you";
  return running ? "working" : "done";
}
