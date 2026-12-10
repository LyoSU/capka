/** What a conversation's header says about it, beside its name: nothing when idle. */
export type ConvState = "work" | "ask" | "approval" | null;

type Part = { type: string; state?: string; toolName?: string; askForm?: unknown };

/**
 * From what the page already holds: the last row (a card waiting on the person is
 * always on it — see useBackgroundChat's `awaitingInput`) and whether a turn runs.
 * A waiting card outranks "working": the turn is suspended on the person.
 */
export function convState(last: { role: string; parts: readonly Part[] } | undefined, running: boolean): ConvState {
  if (last?.role === "assistant") {
    if (last.parts.some((p) => p.type === "dynamic-tool" && p.state === "approval-requested")) return "approval";
    if (last.parts.some((p) => p.type === "dynamic-tool" && p.toolName === "ask" && !!p.askForm && p.state === "input-available")) return "ask";
  }
  return running ? "work" : null;
}
