import { loadActivePath } from "./tree";
import { toUIMessages } from "./presenter";
import { readTurnWrites } from "@/lib/vault/turn-writes";

/** How many rows of the active branch the web transcript opens with — about twenty turns,
 *  twice the tail the panel keeps rendered (`foldableCount`). A main conversation never
 *  ends, and one promoted from Telegram starts out thousands of rows long; the rest is a
 *  "Show earlier" away. */
export const TRANSCRIPT_WINDOW = 40;

/**
 * The web transcript of a chat the caller has ALREADY checked is `userId`'s: the
 * active branch (root → `activeLeafId`), each node with its "‹ i/N ›" sibling
 * position and the turn's "saved to memory" notice. Only its last
 * `TRANSCRIPT_WINDOW` rows, reaching back to `around` when given; with `before`, the
 * rows above that one instead. With `turnOf`, that one turn onward instead — what a
 * client already holding the rest needs after `task:finish`; empty when that message
 * is not on the active branch.
 *
 * One function for both readers of it, GET /api/chat and the chat page that hands
 * its first paint the same answer, so the two cannot drift apart. The model's
 * context, export, share and fork read the whole branch on their own.
 */
export async function loadTranscript(
  chatId: string, userId: string, isAdmin: boolean, activeLeafId: string | null, turnOf?: string,
  at: { before?: string; around?: string } = {},
) {
  const path = await loadActivePath(chatId, activeLeafId, turnOf, turnOf === undefined ? { limit: TRANSCRIPT_WINDOW, ...at } : undefined);
  const rows = path.map((p) => ({ ...p.node, siblingIndex: p.siblingIndex, siblingCount: p.siblingCount }));
  // One extra read for the whole visible branch rather than one per message, and
  // passed to the presenter rather than merged into `rows`: the web transcript is
  // the ONLY reader that renders the notice, and the share page must never be given
  // the shape by accident.
  const memoryWrites = await readTurnWrites(rows.map((r) => r.id), userId);
  // Rows read from above `before` are all followed by more conversation.
  return toUIMessages(rows, memoryWrites, { isAdmin, continues: at.before !== undefined });
}
