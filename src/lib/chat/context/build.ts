import type { MessageMeta } from "@/lib/chat/contracts";
import { applyCompaction, type CtxMessage } from "./compaction";
import { clearStaleToolResults } from "./tool-clearing";
import { BYTES_PER_TOKEN } from "./step-control";

/**
 * The DB-row shape `toUIMessages` consumes. `buildModelContext` takes the active
 * path in this shape and returns it in the same shape, so the runner can pipe it
 * straight into `toUIMessages` → `convertToModelMessages` with no other changes.
 */
export interface ContextRow {
  id: string;
  role: string;
  content: string;
  metadata: unknown;
  createdAt: Date | null;
  platform: string | null;
  parentId?: string | null;
  siblingIndex?: number;
  siblingCount?: number;
  /** "Untrusted content sits behind this row." Optional here and not on `MessageRow`
   *  because the shaping functions synthesize rows that never came from the table. */
  untrustedIngress?: boolean | null;
}

/**
 * Emergency mechanical trim for the reactive `context_too_long` path: keep only
 * the most recent `keepRecent` messages, then drop any leading non-user turns so
 * the trimmed conversation still starts on a user message (some providers reject
 * a leading assistant turn). No LLM involved — used precisely when the prefix is
 * already too big to summarize. Returns the input untouched when it's already
 * within the limit.
 */
export function trimToRecent<T extends { role: string }>(rows: T[], keepRecent: number): T[] {
  if (rows.length <= keepRecent) return rows;
  const tail = rows.slice(-keepRecent);
  let start = 0;
  while (start < tail.length && tail[start].role !== "user") start++;
  return tail.slice(start);
}

/** At most this many tokens of the latest turns stay verbatim across a compaction
 *  (applyCompaction) — about six ordinary exchanges, sized by tokens rather than by
 *  count so one long turn cannot carry a whole file back past the summary. */
export const RECENT_KEEP_TOKENS = 12_000;

/**
 * Where the verbatim recent window opens: the earliest turn start (a user row after a
 * non-user one) from which the rows to the end weigh at most `maxTokens`, or undefined
 * when not even the last turn fits. Rows are whole messages, so a tool call and its
 * result, and both halves of an ask/approval continuation (one row, written twice),
 * are never split. Weighed as applyCompaction will send them: text and reasoning in
 * full, every other part as a short placeholder. Never the first row: something has
 * to be left for the summary to replace.
 */
export function recentWindowStart(rows: ContextRow[], maxTokens: number): string | undefined {
  let bytes = 0;
  let start: string | undefined;
  for (let i = rows.length - 1; i > 0; i--) {
    const meta = rows[i].metadata as MessageMeta | null;
    if (meta?.compaction) continue;
    bytes += Buffer.byteLength(rows[i].content ?? "");
    for (const p of meta?.parts ?? []) bytes += p.type === "text" || p.type === "reasoning" ? Buffer.byteLength(p.text) : 100;
    if (bytes / BYTES_PER_TOKEN > maxTokens) break;
    if (rows[i].role === "user" && rows[i - 1].role !== "user") start = rows[i].id;
  }
  return start;
}

export interface BuildOptions {
  /** When set, clear tool-result bodies older than this many (global) results.
   *  Omit to leave tool results intact (the cache-friendly default between
   *  compaction events). */
  clearToolsKeepLast?: number;
}

/**
 * Shape the active path into what we actually feed the model:
 *   1. collapse history at the newest compaction checkpoint into a summary, then
 *   2. (optionally) clear stale tool-result bodies in the surviving tail.
 *
 * Step 1 collapses at the NEWEST checkpoint, which doesn't move between
 * compaction events, so that stretch of the prefix stays byte-stable. Step 2 is
 * gated per turn: the runner passes `clearToolsKeepLast` on every turn where
 * `shouldClearToolResults` finds the conversation already deep — and that gate is
 * STICKY precisely so the answer can't flip turn to turn and re-shape the prefix.
 * The DB and the UI transcript keep the full history regardless; this only trims
 * the model's view.
 */
export function buildModelContext(rows: ContextRow[], opts: BuildOptions): ContextRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));

  // Lift the per-row metadata the shaping functions need to the top level.
  const ctx: CtxMessage[] = rows.map((r) => {
    const meta = r.metadata as MessageMeta | null;
    return {
      id: r.id,
      role: r.role,
      parts: meta?.parts,
      compaction: meta?.compaction,
    };
  });

  let shaped = applyCompaction(ctx);
  if (opts.clearToolsKeepLast !== undefined) {
    shaped = clearStaleToolResults(shaped, opts.clearToolsKeepLast);
  }

  // Lower back to DB rows. A surviving message reuses its original row (with
  // possibly-cleared parts merged back into metadata); the synthetic summary
  // message has no original, so we mint a fresh row for it.
  return shaped.map((m): ContextRow => {
    const orig = byId.get(m.id);
    if (orig && m.role === orig.role) {
      const meta = (orig.metadata ?? {}) as MessageMeta;
      return { ...orig, metadata: { ...meta, parts: m.parts } };
    }
    // Synthetic summary message (its role was rewritten to "user").
    return {
      id: m.id,
      role: m.role,
      content: "",
      metadata: { parts: m.parts } satisfies Pick<MessageMeta, "parts">,
      createdAt: orig?.createdAt ?? null,
      platform: orig?.platform ?? "web",
      // THE CHECKPOINT'S MARK, and this line is why the taint fold survives compaction.
      // This branch does NOT spread `...orig` — it mints a fresh row because the summary
      // is not any original message — and it is reached only for the checkpoint, whose
      // role `applyCompaction` rewrote to "user". Dropping the column here would fold a
      // compacted prompt CLEAN while the poisoned paragraph's summary sits in it, through
      // an object literal rather than through a `role` check. The surviving-message branch
      // above carries it through `...orig` and needs nothing.
      untrustedIngress: orig?.untrustedIngress ?? null,
    };
  });
}
