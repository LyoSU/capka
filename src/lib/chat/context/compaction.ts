import type { StoredPart } from "@/lib/chat/contracts";
import { clearStaleToolResults } from "./tool-clearing";

/**
 * A normalized message on the active path, ready for context shaping. A node
 * carrying a `compaction` marker IS a checkpoint: a summary that stands in for
 * everything before it. (See toCtxMessages, which derives these from DB rows.)
 */
export interface CtxMessage {
  id: string;
  role: string;
  parts?: StoredPart[];
  /** Present only on a compaction checkpoint node. */
  compaction?: { summary: string; summarizedUpTo: string; keepFrom?: string };
}

/** Heading prefixed to a checkpoint's summary so the model reads it as recap,
 *  not as the user's own words. */
export const SUMMARY_HEADING = "[Summary of the earlier conversation]";

/**
 * Collapse the history at the newest compaction checkpoint: everything up to and
 * including that checkpoint becomes a single summary message, and the messages
 * after it (the fresh tail) follow unchanged. With no checkpoint the input is
 * returned untouched.
 *
 * Positional, not id-based: the checkpoint sits after the turns it summarized, so
 * slicing at its index is what trims them — `summarizedUpTo` is kept on the node
 * only for validation/UI. Several checkpoints fold naturally: we take the LAST
 * one, so an older checkpoint lands inside the summarized zone and its recap is
 * already subsumed by the newer summary.
 *
 * A checkpoint with `keepFrom` also keeps the most recent turns it summarized
 * verbatim, after the summary: from that row (a turn's opening user message, chosen by
 * `recentWindowStart`) to the checkpoint. The person's and the agent's own words stay;
 * the tool exchanges in them keep their calls but lose their bodies, which the summary
 * already carries — and an older checkpoint inside that stretch is skipped. A
 * `keepFrom` not on the path (an edit above it) keeps nothing, as before.
 */
export function applyCompaction(messages: CtxMessage[]): CtxMessage[] {
  let lastCheckpoint = -1;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].compaction) lastCheckpoint = i;
  }
  if (lastCheckpoint === -1) return messages;

  const cp = messages[lastCheckpoint];
  const summaryMessage: CtxMessage = {
    id: cp.id,
    role: "user",
    parts: [{ type: "text", text: `${SUMMARY_HEADING}\n${cp.compaction!.summary}` }],
  };
  const keep = messages.findIndex((m, i) => i < lastCheckpoint && m.id === cp.compaction!.keepFrom);
  const kept = keep === -1 ? [] : clearStaleToolResults(messages.slice(keep, lastCheckpoint).filter((m) => !m.compaction), 0);
  return [summaryMessage, ...kept, ...messages.slice(lastCheckpoint + 1)];
}
