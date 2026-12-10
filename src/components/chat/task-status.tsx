"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { formatLiveElapsed } from "@/lib/chat/duration";
import { gatePhase } from "@/lib/chat/phase-gate";
import { activityLine } from "@/lib/chat/activity-line";
import type { PlanStep } from "@/lib/chat/plan";

type Phase = "queued" | "preparing" | "sandbox";

/** How long the stream must stay silent after streamed text before this row says
 *  "Thinking…" under it. Deltas land every ~250ms while the model writes, so a
 *  pause this long is not the gap between two batches — it is the model working
 *  on something the provider does not stream (Gemini returns a tool call's
 *  arguments in one piece, after generating all of them), and without the row
 *  the only sign the turn was alive was the Stop button. Longer than the caret's
 *  600ms on purpose: a caret blinking early is quiet, a row appearing early is a
 *  twitch. */
const QUIET_MS = 2000;

/**
 * The messenger's "typing…": three dots and one calm line saying what the agent is
 * doing, shown while it works and no words are arriving. It never takes a place in
 * the transcript — the panel lays it over the band at the foot of the reading area
 * (see chat-panel), so it coming and going moves nothing a person is reading.
 */
export function TaskStatus({
  startedAt,
  tool,
  plan,
  retrying,
  phase,
  quietSince,
}: {
  startedAt: number;
  // The step running now, with its arguments once they have arrived (a file's name).
  tool: { name: string; input?: unknown } | null;
  // The turn's plan, whose current step names the wait between tools.
  plan?: readonly PlanStep[] | null;
  // Set while the runner is re-streaming after a provider stall — takes over the
  // label so the user sees the model is slow rather than a frozen spinner.
  retrying?: { attempt: number; max: number } | null;
  // Which contentless stretch of the turn we're in, when we know (see
  // useBackgroundChat). Names the wait instead of calling all of it "Thinking…".
  phase?: Phase | null;
  // Set when the turn's last part is streamed text: the time the last realtime
  // event arrived. The row then stays hidden while words are still landing (the
  // growing text is the signal) and appears only once the stream has been quiet
  // for QUIET_MS. Undefined means "show at once", the row's other call sites.
  quietSince?: number;
}) {
  const [elapsed, setElapsed] = useState(0);
  const tSteps = useTranslations("steps");
  const tDuration = useTranslations("chat.duration");
  const t = useTranslations("chat.taskStatus");

  useEffect(() => {
    if (!startedAt) return;
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  // A phase is only worth naming when the wait is long enough to need explaining,
  // and `gatePhase` decides that on two clocks (see its file). Most phases here
  // are over in a few hundred milliseconds, and the label announcing them used to
  // register as a twitch rather than a word — which is worse than silence, because
  // it pulls the eye to text that is gone before it can be read.
  //
  // Declared BEFORE the gate effect on purpose: both fire on a `phase` change, and
  // effects run in declaration order, so the timestamp is current by the time the
  // gate reads it.
  const phaseSince = useRef(0);
  useEffect(() => {
    phaseSince.current = Date.now();
  }, [phase]);

  const [gated, setGated] = useState<{ shown: Phase | null; shownAt: number }>({ shown: null, shownAt: 0 });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const next = gatePhase<Phase>({
        phase: phase ?? null,
        phaseSince: phaseSince.current,
        shown: gated.shown,
        shownAt: gated.shownAt,
        now: Date.now(),
      });
      if (next.shown !== gated.shown || next.shownAt !== gated.shownAt) {
        setGated({ shown: next.shown, shownAt: next.shownAt });
      }
      // Re-entered through this effect's own deps after a state change, so the
      // chain always terminates: the gate returns a null `recheckIn` exactly when
      // the displayed state is the settled one.
      if (next.recheckIn != null) timer = setTimeout(settle, next.recheckIn);
    };
    settle();
    return () => clearTimeout(timer);
  }, [phase, gated.shown, gated.shownAt]);

  // One row, one label, in order of what the user most needs to know. A stall
  // outranks everything (it explains a spinner that has stopped meaning
  // progress); a running tool outranks a phase (the concrete action beats the
  // machinery behind it); a known phase outranks the generic word. "Thinking…"
  // is the honest floor: the model is working and we have nothing more specific.
  // Note the asymmetry: only the PHASE goes through the gate. A running tool or a
  // stall is a stronger, rarer signal that has earned the slot immediately —
  // delaying those would withhold the most useful thing we know in order to
  // suppress a jitter they do not cause.
  const label = activityLine(t, tSteps, { retrying: !!retrying, tool, phase: gated.shown, plan });
  const time = formatLiveElapsed(elapsed, tDuration);

  // Evaluated on every render, and the elapsed tick above re-renders this row once
  // a second, so the quiet period is noticed within a second of elapsing. A stall
  // or a running tool is stronger evidence than silence and is never withheld.
  if (quietSince != null && !retrying && !tool && Date.now() - quietSince < QUIET_MS) return null;

  return (
    // The live region is the panel's slot around this, which outlives it.
    <div className="flex min-h-6 animate-in items-center gap-2 text-meta leading-snug text-muted-foreground fade-in duration-300">
      {/* Messenger dots: the motion says "working", the words say what. The global
          reduced-motion reset stops them still, which still reads as "typing". */}
      <span aria-hidden="true" className="flex shrink-0 items-center gap-0.75 rounded-full bg-fill px-2 py-1.5">
        {[0, 160, 320].map((d) => (
          <span key={d} className="size-1.5 animate-pulse rounded-full bg-current" style={{ animationDelay: `${d}ms` }} />
        ))}
      </span>
      {/* Keyed on the text so a CHANGE of label cross-fades rather than snapping. */}
      <span key={label} className="min-w-0 truncate animate-in fade-in duration-200">{label}</span>
      {/* Withheld for the first 5s by `formatLiveElapsed`: a number on a fast step
          makes it feel slow. Hidden from the live region, which would re-announce
          it every second. */}
      {time ? <span aria-hidden="true" className="shrink-0 text-caption tabular-nums">· {time}</span> : null}
    </div>
  );
}
