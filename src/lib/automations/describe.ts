import { toForm } from "@/components/settings/automations/schedule-form";
import type { AutomationTrigger } from "./schedule";

/**
 * An automation in plain words — WHEN it runs and WHAT STATE it is in — for the
 * list, the chat card and the run header. Pure (no clock reads but `now`, no
 * cron engine) so the browser can say it on the first frame and a test can pin
 * the wording in both locales.
 *
 * Times read "about 9:00": the scheduler polls every 30 s and the run then waits
 * its turn in the queue, so a run starts within a minute or two of its time. A
 * promise of "at 9:00 sharp" is one it does not keep.
 */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

const tag = (locale: string) => (locale === "uk" ? "uk-UA" : "en-US");

/** "9:00" / "9:00 AM" — the cron's own wall time, no timezone math needed. */
function clock(time: string, locale: string): string {
  const [h, m] = time.split(":").map(Number);
  return new Intl.DateTimeFormat(tag(locale), { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, 0, 1, h, m)));
}

/** "Every day around 9:00" — capitalised; the caller lowers it mid-sentence. */
export function describeWhen(trigger: AutomationTrigger, t: Translate, locale: string): string {
  const f = toForm(trigger, trigger.timezone);
  const time = clock(f.time, locale);
  switch (f.freq) {
    case "daily":
      return t("when.daily", { time });
    case "weekly":
      if (f.weekdays.join(",") === "1,2,3,4,5") return t("when.workdays", { time });
      if (f.weekdays.length === 1) return t(`when.every.w${f.weekdays[0]}`, { time });
      return t("when.weekly", { days: f.weekdays.map((d) => t(`weekdayShort.w${d}`)).join(", "), time });
    case "monthly":
      return t("when.monthly", { day: Number(f.dayOfMonth), time });
    case "once": {
      const [date, hm] = f.at.split("T");
      const [y, mo, d] = date.split("-").map(Number);
      const day = new Intl.DateTimeFormat(tag(locale), { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y, mo - 1, d)));
      return t("when.once", { date: day, time: clock(hm, locale) });
    }
    case "webhook":
      return t("when.webhook");
    default:
      return t("when.custom");
  }
}

/** The row's "when" line: the schedule, then its run condition if it has one
 *  ("Every day around 9:00 · only when: …") — a condition that skips runs is part of WHEN. */
export function describeWhenLine(a: { trigger: AutomationTrigger; runWhen: string | null }, t: Translate, locale: string): string {
  let when: string;
  try { when = describeWhen(a.trigger, t, locale); } catch { when = t("when.custom"); }
  const condition = a.runWhen?.trim();
  return condition ? `${when} · ${t("when.onlyWhen", { condition })}` : when;
}

/** First letter down, for "Scheduled · every day around 9:00". */
export const lowerFirst = (s: string, locale: string) => s.charAt(0).toLocaleLowerCase(tag(locale)) + s.slice(1);

/** "today at 9:30" / "tomorrow at 9:30" / "Mon, 15 Dec at 9:30", in the owner's zone;
 *  `around` for a run that has not happened yet ("tomorrow around 9:00"). */
export function describeMoment(iso: string, tz: string | undefined, now: Date, t: Translate, locale: string, around = false): string {
  const at = new Date(iso);
  const dayOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz || undefined }).format(d);
  const diff = Math.round((Date.parse(dayOf(at)) - Date.parse(dayOf(now))) / 86_400_000);
  const time = new Intl.DateTimeFormat(tag(locale), { hour: "numeric", minute: "2-digit", timeZone: tz || undefined }).format(at);
  const day = diff === 0 ? t("day.today") : diff === 1 ? t("day.tomorrow") : diff === -1 ? t("day.yesterday")
    : new Intl.DateTimeFormat(tag(locale), { weekday: "short", day: "numeric", month: "short", timeZone: tz || undefined }).format(at);
  return t(around ? "day.around" : "day.at", { day, time });
}

export interface StateInput {
  trigger: AutomationTrigger;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  consecutiveFailures: number;
  lastSkip: { reason: string; at: string } | null;
  maxRunsPerDay?: number | null;
  /** Runs the daily limit turned away today (owner's local day). */
  skippedToday?: number;
}

/** The row's third line: the one thing worth knowing about it right now, then today's
 *  daily-limit tally if the limit turned runs away ("Next run … · Skipped today: 2 — daily limit 5"). */
export function describeState(a: StateInput, now: Date, t: Translate, locale: string): string {
  if (!a.enabled) return t("state.paused");
  const limited = a.maxRunsPerDay != null && (a.skippedToday ?? 0) > 0
    ? t("state.dailyLimit", { skipped: a.skippedToday ?? 0, max: a.maxRunsPerDay })
    : null;
  const primary = stateOf(a, now, t, locale, limited !== null);
  return limited ? `${primary} · ${limited}` : primary;
}

function stateOf(a: StateInput, now: Date, t: Translate, locale: string, tallied: boolean): string {
  const moment = (iso: string) => describeMoment(iso, a.trigger.timezone, now, t, locale);
  if (a.consecutiveFailures > 0 && a.lastRunAt) return t("state.failed", { when: moment(a.lastRunAt) });
  // A skip newer than the last run is why it has been quiet — say so before the next time.
  // A daily-limit skip the tally already states is not said twice.
  if (a.lastSkip && (!a.lastRunAt || a.lastSkip.at > a.lastRunAt) && !(tallied && a.lastSkip.reason === "daily_limit")) {
    return t("state.skipped", { when: moment(a.lastSkip.at), reason: t(`skipReason.${a.lastSkip.reason}`) });
  }
  if (a.nextRunAt) return a.lastRunAt ? t("state.next", { when: moment(a.nextRunAt) }) : t("state.first", { when: moment(a.nextRunAt) });
  if (a.lastRunAt) return t("state.last", { when: moment(a.lastRunAt) });
  return t("state.never");
}
