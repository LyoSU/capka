import { describeStep, type StepTranslator } from "./steps";
import { PLAN_TOOL, type PlanStep } from "./plan";

/** The verb a file step reads with the file's own name in it ("Читаю «звіт.xlsx»…"). */
const FILE_VERBS: Record<string, string> = { read_file: "reading", view_file: "viewing", write_file: "writing", str_replace: "editing" };

/**
 * The one calm line under a reply while the agent works and no words are arriving:
 * what it is doing, in the person's words. Built from the same step labels the
 * timeline uses, minus what would read as machinery — no tool ids, no commands, no
 * paths (a file is named by its name), no programming languages.
 *
 * `t` is `chat.taskStatus`, `tSteps` is `steps`. In order of what the person most
 * needs to know: a stalled model, the step running now, the wait being set up, the
 * plan's current step, and "Думаю…" when there is nothing more specific to say.
 */
export function activityLine(
  t: StepTranslator,
  tSteps: StepTranslator,
  { retrying, tool, phase, plan }: { retrying?: boolean; tool?: { name: string; input?: unknown } | null; phase?: string | null; plan?: readonly PlanStep[] | null },
): string {
  if (retrying) return t("retrying");
  // The plan being written is the plan, not a step: its current step says more.
  if (tool && tool.name !== PLAN_TOOL) {
    if (tool.name === "start_branch") return t("branch");
    const step = describeStep(tSteps, tool.name, tool.input);
    const verb = FILE_VERBS[tool.name.toLowerCase()];
    if (verb && step.detail) return t(verb, { name: step.detail });
    // The model's own few words for what code it runs are plain language; without
    // them a command or "Python" is jargon, and the honest line is "working".
    const summary = (tool.input as { summary?: unknown } | undefined)?.summary;
    if (step.category === "exec" && !(typeof summary === "string" && summary.trim())) return tSteps("working");
    return step.activeLabel;
  }
  if (phase) return t(phase);
  const at = plan?.findIndex((s) => s.status === "current") ?? -1;
  if (plan && at >= 0) return t("planStep", { n: at + 1, total: plan.length, title: plan[at].title });
  return t("thinking");
}
