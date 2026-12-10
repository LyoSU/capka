import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import en from "../../../../messages/en.json";
import uk from "../../../../messages/uk.json";
import { describeState, describeWhen, describeWhenLine, lowerFirst, type StateInput, type Translate } from "../describe";
import type { AutomationTrigger } from "../schedule";

const tr = (locale: "en" | "uk"): Translate =>
  createTranslator({ locale, messages: locale === "en" ? en : uk, namespace: "settings.automations" }) as unknown as Translate;
const tz = "Europe/Kyiv";
const sched = (cron: string): AutomationTrigger => ({ kind: "schedule", cron, timezone: tz });

describe("describeWhen", () => {
  const cases: [AutomationTrigger, string, string][] = [
    [sched("0 9 * * *"), "Every day around 9:00 AM", "Щодня близько 9:00"],
    [sched("30 9 * * 1"), "Every Monday around 9:30 AM", "Щопонеділка близько 9:30"],
    [sched("0 8 * * 1,2,3,4,5"), "Weekdays around 8:00 AM", "По буднях близько 8:00"],
    [sched("0 18 * * 1,3"), "Every week (Mon, Wed) around 6:00 PM", "Щотижня (Пн, Ср) близько 18:00"],
    [sched("0 9 1 * *"), "Every month on day 1, around 9:00 AM", "Щомісяця 1-го числа близько 9:00"],
    [{ kind: "once", at: "2026-12-12T14:15:00", timezone: tz }, "Once, December 12, around 2:15 PM", "Один раз, 12 грудня, близько 14:15"],
    [{ kind: "webhook", timezone: tz }, "Whenever its web address is called", "Щоразу, коли звертаються до її веб-адреси"],
    [sched("*/90 * * * *"), "On a custom schedule", "За особливим розкладом"],
  ];
  it.each(cases)("%o", (trigger, enText, ukText) => {
    expect(describeWhen(trigger, tr("en"), "en")).toBe(enText);
    expect(describeWhen(trigger, tr("uk"), "uk")).toBe(ukText);
  });
  it("the run condition rides on the when line", () => {
    const a = { trigger: sched("0 9 * * *"), runWhen: "  there are new invoices " };
    expect(describeWhenLine(a, tr("en"), "en")).toBe("Every day around 9:00 AM · only when: there are new invoices");
    expect(describeWhenLine(a, tr("uk"), "uk")).toBe("Щодня близько 9:00 · лише коли: there are new invoices");
    expect(describeWhenLine({ ...a, runWhen: null }, tr("uk"), "uk")).toBe("Щодня близько 9:00");
    expect(describeWhenLine({ ...a, runWhen: "   " }, tr("en"), "en")).toBe("Every day around 9:00 AM");
  });
  it("lowers only the first letter mid-sentence", () => {
    expect(lowerFirst("Щотижня (Пн, Ср) близько 18:00", "uk")).toBe("щотижня (Пн, Ср) близько 18:00");
  });
});

describe("describeState", () => {
  // 2026-12-10 12:00 Kyiv (UTC+2).
  const now = new Date("2026-12-10T10:00:00Z");
  const base: StateInput = { trigger: sched("30 9 * * *"), enabled: true, nextRunAt: "2026-12-11T07:30:00Z", lastRunAt: "2026-12-10T07:30:00Z", consecutiveFailures: 0, lastSkip: null };
  const both = (a: StateInput) => [describeState(a, now, tr("en"), "en"), describeState(a, now, tr("uk"), "uk")];

  it("next run", () => expect(both(base)).toEqual(["Next run tomorrow at 9:30 AM", "Наступний запуск завтра о 9:30"]));
  it("paused wins", () => expect(both({ ...base, enabled: false })).toEqual(["Paused", "Призупинено"]));
  it("last attempt failed", () => expect(both({ ...base, consecutiveFailures: 1, lastRunAt: "2026-12-09T07:31:00Z" }))
    .toEqual(["Last attempt failed · yesterday at 9:31 AM", "Остання спроба не вдалася · вчора о 9:31"]));
  it("never run, with a first run", () => expect(both({ ...base, lastRunAt: null }))
    .toEqual(["First run tomorrow at 9:30 AM", "Перший запуск завтра о 9:30"]));
  it("never run, no clock", () => expect(both({ ...base, trigger: { kind: "webhook", timezone: tz }, nextRunAt: null, lastRunAt: null }))
    .toEqual(["Not run yet", "Ще не запускалась"]));
  it("a skip newer than the last run explains the quiet", () => expect(both({ ...base, lastSkip: { reason: "daily_limit", at: "2026-12-10T08:00:00Z" } }))
    .toEqual(["Skipped today at 10:00 AM: the daily run limit was reached", "Пропущено сьогодні о 10:00: досягнуто денний ліміт запусків"]));
  it("today's daily-limit tally joins the state line", () => expect(both({ ...base, maxRunsPerDay: 5, skippedToday: 2 }))
    .toEqual(["Next run tomorrow at 9:30 AM · Skipped today: 2 — daily limit 5", "Наступний запуск завтра о 9:30 · Пропущено сьогодні: 2 — денний ліміт 5"]));
  it("the tally replaces a daily-limit skip line instead of repeating it", () => expect(both({ ...base, maxRunsPerDay: 3, skippedToday: 1, lastSkip: { reason: "daily_limit", at: "2026-12-10T08:00:00Z" } }))
    .toEqual(["Next run tomorrow at 9:30 AM · Skipped today: 1 — daily limit 3", "Наступний запуск завтра о 9:30 · Пропущено сьогодні: 1 — денний ліміт 3"]));
  it("a condition skip still shows, with the tally after it", () => expect(both({ ...base, maxRunsPerDay: 3, skippedToday: 1, lastSkip: { reason: "condition", at: "2026-12-10T08:00:00Z" } })[0])
    .toBe("Skipped today at 10:00 AM: the condition was not met · Skipped today: 1 — daily limit 3"));
  it("no tally without a limit or without skips; none when paused", () => {
    expect(both({ ...base, maxRunsPerDay: null, skippedToday: 4 })[0]).toBe("Next run tomorrow at 9:30 AM");
    expect(both({ ...base, maxRunsPerDay: 5, skippedToday: 0 })[0]).toBe("Next run tomorrow at 9:30 AM");
    expect(both({ ...base, enabled: false, maxRunsPerDay: 5, skippedToday: 2 })[0]).toBe("Paused");
  });
  it("a date further out", () => expect(both({ ...base, nextRunAt: "2026-12-15T07:30:00Z" })[1]).toMatch(/^Наступний запуск вт, 15 груд\.? о 9:30$/));
});
