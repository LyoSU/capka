"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, CalendarClock, Check, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { haptic } from "@/lib/haptics";
import { UNDECIDED_APPROVAL_REASON } from "@/lib/chat/tool-results";
import { readDecisionReply } from "./manage-cards";
import { describeMoment, describeWhen, lowerFirst } from "@/lib/automations/describe";
import type { AutomationTrigger } from "@/lib/automations/schedule";

/** "Change" on the card: a decline the model reads as "ask what to change", and the
 *  card reads back (exact text) to say so instead of "Not scheduled". */
export const SCHEDULE_CHANGE_REASON =
  "The user wants to change this schedule before it is set up, so nothing was scheduled. Ask in one short sentence what to change, then propose the new version. Do not set up the old one.";

type Args = { title?: unknown; prompt?: unknown; cron?: unknown; once_at?: unknown; webhook?: unknown; timezone?: unknown; thread_mode?: unknown; notify_mode?: unknown; telegram?: unknown };

/** The trigger a proposal would store, read from the call's own args — or null when
 *  they are not one clean trigger (the apply then reports it; the plain card shows it). */
function triggerOf(a: Args): AutomationTrigger | null {
  const tz = typeof a.timezone === "string" ? a.timezone : "";
  if (!tz) return null;
  const forms = [typeof a.cron === "string", typeof a.once_at === "string", a.webhook === true].filter(Boolean).length;
  if (forms !== 1) return null;
  if (typeof a.cron === "string") return { kind: "schedule", cron: a.cron, timezone: tz };
  if (typeof a.once_at === "string") return { kind: "once", at: a.once_at, timezone: tz };
  return { kind: "webhook", timezone: tz };
}

const argsOf = (input: unknown): Args | null => {
  const i = input as { action?: unknown; target?: unknown; args?: unknown } | null;
  return i?.action === "add" && i.target === "automations" && i.args && typeof i.args === "object" ? (i.args as Args) : null;
};

/** A `manage` call proposing a new automation — drawn as the schedule card, not the
 *  generic approval card. */
export function isScheduleProposal(toolName: string, input: unknown): boolean {
  const a = toolName === "manage" ? argsOf(input) : null;
  return !!a && typeof a.title === "string" && typeof a.prompt === "string" && !!triggerOf(a);
}

/** One quiet line a settled card becomes — the same 44px whatever it says, so the
 *  step from "scheduling" to "scheduled" (and a reload) moves nothing. */
function Line({ icon, tone, children }: { icon: React.ReactNode; tone: string; children: React.ReactNode }) {
  return <div data-schedule-line="" className={`my-2 flex min-h-11 items-center gap-1.5 text-meta ${tone}`}>{icon}<span className="min-w-0 break-words">{children}</span></div>;
}

/**
 * The agent's proposal to schedule something, and the person's Schedule / Change /
 * Cancel. It is the existing native approval of `manage add automations` — the turn is
 * suspended, the decision goes through `/api/manage/approve` (session-authed; the model
 * cannot press it) — only drawn in the person's terms: what, when ("around 9:00", the
 * scheduler's real resolution), where the result goes, and the first run. Once decided
 * it settles to one line, which is also what a reload draws.
 */
export function ScheduleCard({
  messageId, toolCallId, input, state, approval, output, onReload,
}: {
  messageId: string; toolCallId: string; input: unknown; state: string;
  approval?: { id: string; approved?: boolean; reason?: string }; output?: unknown; onReload?: () => void;
}) {
  const t = useTranslations("settings.automations");
  const ta = useTranslations("chat.approval");
  const tHook = useTranslations("chat.hook");
  const locale = useLocale();
  const a = argsOf(input)!;
  const trigger = triggerOf(a)!;
  const title = String(a.title);
  const prompt = String(a.prompt);
  let when: string;
  try { when = describeWhen(trigger, t, locale); } catch { when = t("when.custom"); }
  const awaiting = state === "approval-requested";
  // The press settles the card at once; the turn's own update confirms it.
  const [pressed, setPressed] = useState<"confirm" | "change" | "cancel" | null>(null);
  const [note, setNote] = useState<ReturnType<typeof readDecisionReply>["note"]>(null);
  const [facts, setFacts] = useState<{ firstRun: string | null; telegram: boolean; blocker: string | null } | null>(null);

  useEffect(() => {
    if (!awaiting) return;
    let alive = true;
    fetch("/api/automations/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ args: a, messageId }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => { if (alive && b) setFacts(b); })
      .catch(() => {});
    return () => { alive = false; };
    // `input` is the stored call: stable for the card's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaiting, messageId]);

  const decide = async (kind: "confirm" | "change" | "cancel") => {
    if (pressed) return;
    setPressed(kind);
    setNote(null);
    haptic("tap");
    try {
      const r = await fetch("/api/manage/approve", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, toolCallId, approved: kind === "confirm", ...(kind === "change" ? { reason: SCHEDULE_CHANGE_REASON } : {}) }),
      });
      const reply = readDecisionReply(r.status, await r.json().catch(() => ({ ok: r.ok })));
      setNote(reply.note);
      if (reply.note === "gone") onReload?.();
      if (reply.landed) { if (kind === "confirm") haptic("success"); }
      else if (reply.retry) { haptic("error"); setPressed(null); }
    } catch {
      haptic("error");
      setPressed(null);
    }
  };

  const oo = output as { status?: string; data?: { itemId?: string } } | undefined;
  const lower = lowerFirst(when, locale);

  if (awaiting && !pressed) {
    const where = a.thread_mode === "single" ? t("card.single") : t("card.fresh");
    const refusal = note && (note === "busy" || note === "stopped" || note === "gone" ? ta(note) : tHook(note));
    const pending = <span className="text-faint">…</span>;
    return (
      <Card data-edge="" className="animate-blur-rise my-2 flex w-md max-w-full flex-col gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-inner bg-state-work-surface text-state-work">
            <CalendarClock className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 break-words text-ui font-semibold text-foreground">{t("card.title", { name: title })}</span>
        </div>
        {/* The instruction is what will run unattended, so it is shown, not summarized. */}
        {prompt.length <= 300 ? (
          <p className="whitespace-pre-wrap break-words text-meta text-foreground">{prompt}</p>
        ) : (
          <details className="text-meta">
            <summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground hover:text-foreground">{t("card.showInstruction")}</summary>
            <p className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-inner bg-fill p-3">{prompt}</p>
          </details>
        )}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-meta">
          <dt className="text-muted-foreground">{t("card.whenLabel")}</dt>
          <dd>{when}</dd>
          {trigger.kind !== "webhook" && (
            <>
              <dt className="text-muted-foreground">{t("card.firstLabel")}</dt>
              <dd>{facts ? (facts.firstRun ? describeMoment(facts.firstRun, trigger.timezone, new Date(), t, locale, true) : "—") : pending}</dd>
            </>
          )}
          <dt className="text-muted-foreground">{t("card.whereLabel")}</dt>
          {/* Known from the call itself, so it is drawn on the first frame; only a linked
              Telegram (rare) is added once the server answers. */}
          <dd>{facts?.telegram ? t("card.telegram", { where }) : where}</dd>
          {/* Only when the run really can stay silent: `when_needed` gives it the
              `nothing_to_report` tool. */}
          {a.notify_mode === "when_needed" && <dd className="col-span-2 text-muted-foreground">{t("card.quiet")}</dd>}
        </dl>
        {facts?.blocker && (
          <div className="flex items-start gap-2 rounded-row bg-state-need-surface p-3 text-meta text-state-need">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{facts.blocker}</span>
          </div>
        )}
        <div>
          <div className="grid grid-cols-3 gap-2">
            <Button variant="fill" onClick={() => decide("cancel")}>{t("card.cancel")}</Button>
            <Button variant="fill" onClick={() => decide("change")}>{t("card.change")}</Button>
            <Button onClick={() => decide("confirm")} disabled={!!facts?.blocker}>{t("card.confirm")}</Button>
          </div>
          <div role="status" className={note === "gone" ? "mt-1.5 text-caption text-muted-foreground" : undefined}>{note === "gone" ? refusal : null}</div>
          {refusal && note !== "gone" && <div role="alert" className="mt-1.5 text-caption text-state-err">{refusal}</div>}
        </div>
      </Card>
    );
  }

  const failed = state === "output-error" || oo?.status === "error";
  if (state === "output-available" && !failed) {
    const id = oo?.data?.itemId;
    return (
      <Line icon={<Check className="size-4 shrink-0" aria-hidden />} tone="text-state-done">
        {t("card.scheduled", { when: lower })}
        {" · "}
        <Link href={id ? `/settings/automations?open=${encodeURIComponent(id)}` : "/settings/automations"} className="inline-flex min-h-11 items-center text-foreground underline-offset-4 hover:underline">{t("card.view")}</Link>
      </Line>
    );
  }
  if (failed) return <Line icon={<AlertTriangle className="size-4 shrink-0" aria-hidden />} tone="text-state-err">{t("card.failed")}</Line>;
  const declined = approval?.approved === false || pressed === "change" || pressed === "cancel";
  if (declined) {
    const text = approval?.reason === UNDECIDED_APPROVAL_REASON ? t("card.notDecided")
      : approval?.reason === SCHEDULE_CHANGE_REASON || pressed === "change" ? t("card.changing")
      : t("card.cancelled");
    return <Line icon={<Undo2 className="size-4 shrink-0" aria-hidden />} tone="text-muted-foreground">{text}</Line>;
  }
  return <Line icon={<Loader2 className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />} tone="text-muted-foreground">{t("card.scheduling", { when: lower })}</Line>;
}

/**
 * What a scheduled run's opening row is drawn as: not the instruction in the person's
 * own bubble (they did not say it), but "<name> · on schedule · 9:02", linking back to
 * the automation — so nobody wonders why the assistant spoke.
 */
export function RunHeader({ automation, createdAt }: { automation: { id: string; title: string; via?: string }; createdAt?: string | null }) {
  const t = useTranslations("settings.automations");
  const locale = useLocale();
  const via = automation.via === "manual" ? t("run.manual") : automation.via === "webhook" ? t("run.webhook") : t("run.schedule");
  const at = createdAt ? new Date(createdAt) : null;
  const sameDay = at && at.toDateString() === new Date().toDateString();
  const time = at && new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", sameDay
    ? { hour: "numeric", minute: "2-digit" }
    : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(at);
  return (
    <div className="flex justify-center px-4 pt-3 md:px-6">
      <Link
        href={`/settings/automations?open=${encodeURIComponent(automation.id)}`}
        className="inline-flex min-h-11 max-w-full items-center gap-1.5 text-caption text-muted-foreground hover:text-foreground"
      >
        <CalendarClock className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          <span className="font-medium">{automation.title}</span> · {via}{time && <> · <time dateTime={createdAt!} suppressHydrationWarning>{time}</time></>}
        </span>
      </Link>
    </div>
  );
}
