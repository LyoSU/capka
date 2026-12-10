"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { subscribeEvents } from "@/lib/event-stream";
import { activityLine } from "@/lib/chat/activity-line";
import { PLAN_TOOL, type PlanStep } from "@/lib/chat/plan";

type Step = { tool: { name: string; input?: unknown } | null; plan: PlanStep[] | null };
const NONE: Step = { tool: null, plan: null };

/**
 * What a running branch is doing now, in the typing line's words (activityLine): its
 * step running, else its plan's current step. Read off the page's one event stream,
 * which already carries every task event of the person's chats — no request of its
 * own. Null until the branch's next step arrives (a card mounted mid-step waits for
 * it), and whenever there is nothing more specific than "working".
 */
export function useBranchStep(branchId: string | undefined, running: boolean): string | null {
  const t = useTranslations("chat.taskStatus");
  const tSteps = useTranslations("steps");
  const [step, setStep] = useState<Step>(NONE);
  useEffect(() => {
    if (!branchId || !running) return;
    const off = subscribeEvents({
      onMessage: (e) => {
        const d = e as { type?: string; chatId?: string; toolName?: string; args?: unknown };
        if (d.chatId !== branchId) return;
        // The call, not its start: the label wants the arguments (a file's name, the summary).
        if (d.type === "task:tool-call" && d.toolName) {
          const steps = d.toolName === PLAN_TOOL ? (d.args as { steps?: PlanStep[] } | undefined)?.steps : undefined;
          setStep((s) => ({ tool: { name: d.toolName!, input: d.args }, plan: Array.isArray(steps) ? steps : s.plan }));
        } else if (d.type === "task:tool-result") setStep((s) => ({ ...s, tool: null }));
        else if (d.type === "task:start" || d.type === "task:finish") setStep(NONE);
      },
    });
    return () => { off(); setStep(NONE); };
  }, [branchId, running]);
  // The plan being written is not a step: its current step is.
  const tool = step.tool?.name === PLAN_TOOL ? null : step.tool;
  if (!running || (!tool && !step.plan?.some((s) => s.status === "current"))) return null;
  const line = activityLine(t, tSteps, { tool, plan: step.plan });
  // "Працює · Працюю…" says nothing the card's own word does not: the plan's step says more.
  if (line !== tSteps("working")) return line;
  return step.plan?.some((s) => s.status === "current") ? activityLine(t, tSteps, { plan: step.plan }) : null;
}
