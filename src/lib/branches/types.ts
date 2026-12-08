/**
 * "Branch" here is a conversation branch (a chats row with kind 'branch'), not a
 * message-tree version from `src/lib/chat/tree.ts`.
 */

/** Derived, never stored. Also the display order of the groups in a branch list. */
export const BRANCH_STATES = ["needs_you", "working", "done"] as const;
export type BranchState = (typeof BRANCH_STATES)[number];
