import type { Translator } from "@/lib/i18n/translator";

/** Renders a whole number of seconds through the `chat.duration` messages.
 *  Localized rather than latin `s`/`m` because these numbers sit inside translated
 *  sentences, where a bare `8s` reads as untranslated UI. This is
 *  the shape the (i) popover's `chat.details.durationSec` uses, and past a
 *  minute the popover renders through here too, so header and popover agree. */
function render(sec: number, t: Translator): string {
  if (sec < 60) return t("sec", { s: sec });
  // Padded: this is the one string that ticks under the reader's eye, and an
  // unpadded "1 m 5 s" → "1 m 10 s" jogs the row a character wider every
  // tenth second. `tabular-nums` fixes digit WIDTH, not digit COUNT.
  const min = Math.floor(sec / 60);
  if (min < 10) return t("minSec", { m: min, s: String(sec % 60).padStart(2, "0") });
  // Past ten minutes seconds are noise, and a ticking pair of numbers is restless.
  if (min < 60) return t("min", { m: min });
  return t("hourMin", { h: Math.floor(min / 60), m: min % 60 });
}

/** A finished span, for the "Thought for …" / "Worked for …" group header. Rounds:
 *  the measurement is over, so the nearest second is the truest single number. */
export function formatShortDuration(ms: number, t: Translator): string {
  return render(Math.max(0, Math.round(ms / 1000)), t);
}

/** The header of a run of steps, as `{ label, count }` (`t` is `chat.message`). One rule
 *  for every run: a duration only once it rounds to a whole second ("Worked 0 s" measures
 *  nothing), the action count whenever the finished run took one, and a bare noun
 *  ("Activity") only when neither number exists — never "Activity · 12 actions", which
 *  names the same thing twice. The count waits for the run to end: live it would climb
 *  under the reader's eye. */
export function activityHeader(
  t: Translator,
  tDuration: Translator,
  { ms, streaming, toolCount, hasReasoning }: { ms: number | null | undefined; streaming: boolean; toolCount: number; hasReasoning: boolean },
): { label: string | null; count: string | null } {
  const count = !streaming && toolCount > 0 ? t("stepCount", { count: toolCount }) : null;
  const label = ms != null && Math.round(ms / 1000) >= 1
    ? t(streaming ? "workingFor" : "workedFor", { duration: formatShortDuration(ms, tDuration) })
    : count ? null
      : streaming && hasReasoning ? t("thinking") : t(hasReasoning ? "reasoning" : "activity");
  return { label, count };
}

/** The live stopwatch on the running-turn status row. Floors instead of
 *  rounding — a clock that shows a second which has not elapsed yet is wrong in
 *  the one direction users notice — and returns "" for the first five seconds:
 *  putting a number on a fast operation measures it for the user and thereby
 *  makes it feel slow. It appears only once not knowing is worse than knowing. */
export function formatLiveElapsed(ms: number, t: Translator): string {
  const sec = Math.floor(Math.max(0, ms) / 1000);
  return sec < 5 ? "" : render(sec, t);
}
