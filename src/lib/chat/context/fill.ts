interface FillMeta {
  usage?: { input: number; cached: number };
  // Last LLM call's actual prompt size (input+cached at that one step). Preferred
  // over `usage` below, which sums across every step of a multi-step tool-calling
  // turn and so overstates the real context size once more than one call was made.
  contextTokens?: number;
  contextWindow?: number;
  compaction?: unknown;
}

/**
 * Context-window fill for the composer meter, derived from message metadata.
 *
 * Two rules:
 *  - Walking back from the newest message, a compaction checkpoint reached
 *    before any reply with usage returns null: the reply behind it (which is
 *    what tripped compaction, ~100%) no longer reflects the collapsed context,
 *    and that stays true while the next turn's user message and still-streaming
 *    reply (no usage yet) sit after the checkpoint. The meter hides rather than
 *    lie at 100%.
 *  - Otherwise use the most recent reply that reported usage + window.
 */
export function deriveContextFill(
  messages: { metadata?: unknown }[],
): { used: number; window: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i].metadata as FillMeta | undefined;
    if (m?.compaction) return null;
    if (m?.usage && m.contextWindow) {
      const used = m.contextTokens ?? m.usage.input + m.usage.cached;
      return { used, window: m.contextWindow };
    }
  }
  return null;
}
