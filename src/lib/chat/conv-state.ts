import { toolVerb, type Verb } from "@/lib/governance/describe";

/** What a conversation's header says about it, beside its name: nothing when idle. */
export type ConvState = "work" | "ask" | "approval" | null;

type Part = { type: string; state?: string; toolName?: string; input?: unknown; askForm?: { title?: string; fields?: { label?: string }[] } | unknown };

type Last = { role: string; parts: readonly Part[] } | undefined;

const waitingAsk = (p: Part) => p.type === "dynamic-tool" && p.toolName === "ask" && !!p.askForm && p.state === "input-available";
const waitingApproval = (p: Part) => p.type === "dynamic-tool" && p.state === "approval-requested";

/**
 * From what the page already holds: the last row (a card waiting on the person is
 * always on it — see useBackgroundChat's `awaitingInput`) and whether a turn runs.
 * A waiting card outranks "working": the turn is suspended on the person.
 */
export function convState(last: Last, running: boolean): ConvState {
  if (last?.role === "assistant") {
    if (last.parts.some(waitingApproval)) return "approval";
    if (last.parts.some(waitingAsk)) return "ask";
  }
  return running ? "work" : null;
}

/** What a waiting card asks for: an ask's question, a connector call as what it would
 *  do in which app (the approval card's own "wants to send this through «app»"), or a
 *  skill's name. */
export type ConvNeed = { ask: string } | { verb: Verb; app: string } | { skill: string };

/**
 * What the waiting card asks for, in the card's own words, so the header can say it
 * without a scroll. Null when the card has no words of its own to lend (a settings
 * change, whose title is fetched).
 */
export function convNeed(last: Last): ConvNeed | null {
  if (last?.role !== "assistant") return null;
  const approval = last.parts.find(waitingApproval);
  if (approval) {
    const app = /^mcp__(.+?)__/.exec(approval.toolName ?? "")?.[1];
    if (app) return { verb: toolVerb(approval.toolName!), app };
    const name = (approval.input as { name?: unknown } | undefined)?.name;
    return approval.toolName === "skill" && typeof name === "string" ? { skill: name } : null;
  }
  const form = last.parts.find(waitingAsk)?.askForm as { title?: string; fields?: { label?: string }[] } | undefined;
  const ask = form?.fields?.[0]?.label?.trim() || form?.title?.trim();
  return ask ? { ask } : null;
}
