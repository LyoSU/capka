import { loadActivePath } from "./tree";
import { toUIMessages } from "./presenter";
import { readTurnWrites } from "@/lib/vault/turn-writes";
import { pool } from "@/lib/db";
import type { MessageMeta, Steer } from "./contracts";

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
  at: { before?: string; around?: string } = {}, reasoning = false,
) {
  const path = await loadActivePath(chatId, activeLeafId, turnOf, turnOf === undefined ? { limit: TRANSCRIPT_WINDOW, ...at } : undefined);
  const rows = path.map((p) => ({ ...p.node, siblingIndex: p.siblingIndex, siblingCount: p.siblingCount }));
  // One extra read for the whole visible branch rather than one per message, and
  // passed to the presenter rather than merged into `rows`: the web transcript is
  // the ONLY reader that renders the notice, and the share page must never be given
  // the shape by accident.
  const memoryWrites = await readTurnWrites(rows.map((r) => r.id), userId);
  // Rows read from above `before` are all followed by more conversation.
  const out = toUIMessages(rows, memoryWrites, { isAdmin, reasoning, continues: at.before !== undefined });
  // What the person sent to the running turn that it has not taken in yet: drawn as
  // their bubbles at the reply's tail (one tick), so a reload never loses one.
  const live = out.findLast((m) => m.metadata.taskStatus === "running");
  const taskId = live && (rows.find((r) => r.id === live.id)?.metadata as MessageMeta | null)?.taskId;
  if (live && taskId) {
    const { rows: t } = await pool.query<{ steers: Steer[] }>(`SELECT steers FROM tasks WHERE id = $1 AND status = 'running'`, [taskId]);
    const read = new Set((live.metadata.steers ?? []).map((s) => s.id));
    const inbox = (t[0]?.steers ?? []).filter((s) => !read.has(s.id));
    if (inbox.length) Object.assign(live.metadata, { inbox });
  }
  return out;
}
