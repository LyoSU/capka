"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown } from "lucide-react";

import type { PlanStep } from "@/lib/chat/plan";
import { cn } from "@/lib/utils";
import { useDisclosureAnchor } from "./use-chat-scroll";

/** The turn's plan as a checklist: ✓ done, a spinning ring on the current step,
 *  a hollow circle for what is next. Rows that arrive while it is on screen rise
 *  in one after another (`fade-up`, staggered by `--i`); a row's mark crossfades
 *  when its status changes. Reduced motion drops both via the global reset. */
export function PlanChecklist({ steps, live }: { steps: PlanStep[]; live?: boolean }) {
  const t = useTranslations("chat.message");
  // Only rows added after mount animate: a finished plan opened from history,
  // or the same plan re-rendered on every streamed token, stays still.
  const [initial] = useState(() => (live ? 0 : steps.length));
  return (
    <ol aria-label={t("plan")} className="flex flex-col gap-1 py-1">
      {steps.map((s, i) => (
        <li
          key={`${i}:${s.title}`}
          className={cn("flex items-start gap-2.5 text-meta", i >= initial && "animate-fade-up")}
          style={i >= initial ? ({ "--i": i - initial } as React.CSSProperties) : undefined}
        >
          <span className="sr-only">{t(`planStep.${s.status}`, { title: s.title })}</span>
          <span aria-hidden className="relative mt-0.5 grid size-4 shrink-0 place-items-center">
            {s.status === "done" ? (
              <span key="done" className="animate-step-in grid size-4 place-items-center rounded-full bg-state-done text-background">
                <Check className="size-2.5" strokeWidth={3} />
              </span>
            ) : s.status === "current" && live ? (
              <span key="current" className="spinner-ring size-3.5 animate-spin rounded-full text-state-work" />
            ) : (
              <span key="pending" className="size-3.5 rounded-full border border-muted-foreground/40" />
            )}
          </span>
          <span
            aria-hidden
            className={cn(
              "min-w-0 transition-colors duration-300",
              s.status === "pending" ? "text-muted-foreground" : "text-foreground",
              s.status === "current" && live && "font-medium",
            )}
          >
            {s.title}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A turn's plan where its reply sits. While the turn runs the checklist stands open
 *  above what it produces; when the turn ends it folds, and in the same motion one
 *  quiet line unfolds in its place — "Plan · 3 steps" — which opens back onto the
 *  ticked list. The same line after a reload: the plan is the latest `update_plan`
 *  call in the parts, so nothing more is stored. One change of shape, at turn end. */
export function PlanTrace({ steps, running, live }: { steps: PlanStep[]; running: boolean; live: boolean }) {
  const t = useTranslations("chat.message");
  const anchor = useDisclosureAnchor();
  const [open, setOpen] = useState(false);
  const shown = running || open;
  return (
    <div>
      <div className="reveal" data-shut={running ? "" : undefined} inert={running}>
        {/* The reveal clips 4px out; the line's 44px touch target needs 8. */}
        <div className="[overflow-clip-margin:8px]">
          <button
            type="button"
            aria-expanded={open}
            onClick={(e) => {
              // Before the height changes: the pressed line holds still while the list opens.
              anchor({ reason: "trigger-press", trigger: e.currentTarget });
              setOpen((o) => !o);
            }}
            className="group/plan hit inline-flex max-w-full items-center gap-1.5 py-1 text-left text-meta text-muted-foreground transition-micro hover:text-foreground active:text-foreground"
          >
            <span className="min-w-0 truncate">{t("plan")} · {t("planSteps", { count: steps.length })}</span>
            <ChevronDown aria-hidden className={cn("size-4 shrink-0 opacity-60 transition-[opacity,transform] duration-200 group-hover/plan:opacity-100", open && "rotate-180")} />
          </button>
        </div>
      </div>
      <div className="reveal" data-shut={shown ? undefined : ""} inert={!shown}>
        <div><div className="pb-2"><PlanChecklist steps={steps} live={live} /></div></div>
      </div>
    </div>
  );
}
