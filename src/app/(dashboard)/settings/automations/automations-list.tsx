"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, CalendarClock, ExternalLink, MoreVertical, Pencil, Play, Plus, Trash2, Webhook } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ActionMenu } from "@/components/ui/action-menu";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SettingsError } from "@/components/settings/shell";
import { EmptyState } from "@/components/ui/empty-state";
import { Group } from "@/components/ui/group";
import type { AutomationTrigger } from "@/lib/automations/schedule";
import { Skeleton } from "@/components/ui/skeleton";
import { relTime } from "../users/format";
import { cn } from "@/lib/utils";
import { AutomationEditor } from "./automation-editor";

interface Automation {
  id: string;
  title: string;
  prompt: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  consecutiveFailures: number;
  /** In `single` thread mode this is the ongoing thread; otherwise the chat the
   *  last run opened. Resolved server-side — see the list route. */
  lastChatId: string | null;
  webhookUrl: string | null;
  maxRunsPerDay: number | null;
  /** Both counters are already scoped to the owner's local TODAY by the list
   *  route; a stamped day in the past arrives here as zero. */
  runsToday: number;
  skippedToday: number;
  /** Runs that happened today and deliberately said nothing (notify mode
   *  "when_needed"). Day-scoped by the list route, like the two above. */
  quietToday: number;
  threadMode: string;
  /** "always" or "when_needed" — whether every run reports, or only the ones
   *  that found something. */
  notifyMode: string;
  /** Whether runs are pushed to Telegram at all. */
  deliverTelegram: boolean;
  /** The condition checked before each run, or null when every firing runs. */
  runWhen: string | null;
  /** The LAST skip and why — not scoped to today, on purpose: "why has this been
   *  quiet" is asked exactly when the answer is older than today. */
  lastSkip: { reason: "daily_limit" | "busy" | "condition"; at: string; note?: string } | null;
}

type Status = "active" | "paused" | "autoPaused";

const AUTO_PAUSE_THRESHOLD = 3;

function statusOf(a: Automation): Status {
  if (a.enabled) return "active";
  return a.consecutiveFailures >= AUTO_PAUSE_THRESHOLD ? "autoPaused" : "paused";
}

export default function AutomationsList() {
  const t = useTranslations("settings.automations");
  const locale = useLocale();
  const router = useRouter();
  const [automations, setAutomations] = useState<Automation[]>([]);
  // Handed down to the editor, which uses it to decide whether the Telegram
  // delivery switch is a real choice. Comes with the list rather than from a
  // second fetch — see the route.
  const [telegramLinked, setTelegramLinked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Automation | null>(null);
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Automation | null>(null);

  const load = useCallback(async () => {
    try {
      setError("");
      const res = await fetch("/api/automations");
      if (res.ok) {
        const body = await res.json();
        setAutomations(body.automations ?? []);
        setTelegramLinked(!!body.telegramLinked);
      } else setError(t("loadError"));
    } catch {
      setError(t("loadError"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (a: Automation, enabled: boolean) => {
    const prev = automations;
    setAutomations((list) => list.map((x) => (x.id === a.id ? { ...x, enabled } : x)));
    const res = await fetch(`/api/automations/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) {
      setAutomations(prev);
      toast.error(t("toggleFailed"));
    }
  };

  // Run once now, off-schedule. The whole point is being able to check what an
  // automation does without waiting for its next occurrence, so a successful run
  // hands the user the chat it opened rather than a toast about a chat elsewhere.
  const runNow = async (a: Automation) => {
    setRunning(a.id);
    try {
      const res = await fetch(`/api/automations/${a.id}/run`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.chatId) {
        toast.success(t("runStarted"));
        router.push(`/chat/${body.chatId}`);
        return;
      }
      // 409 means the previous run is still working or waiting on an answer, 429
      // that the user is over their spending limit — states to explain, not errors
      // to apologize for.
      toast.error(res.status === 409 ? t("runBusy") : res.status === 429 ? t("runBudget") : t("runFailed"));
    } catch {
      toast.error(t("runFailed"));
    } finally {
      setRunning(null);
    }
  };

  const remove = async (a: Automation) => {
    const prev = automations;
    setAutomations((list) => list.filter((x) => x.id !== a.id));
    const res = await fetch(`/api/automations/${a.id}`, { method: "DELETE" });
    if (res.ok) toast.success(t("deleted", { name: a.title }));
    else {
      setAutomations(prev);
      toast.error(t("deleteFailed"));
    }
  };

  // The scheduler ticks every 30s; a next_run_at more than this far in the past on
  // an ENABLED automation means the worker isn't firing (crashed / not running) —
  // surface it instead of recomputing a fake future date that hides the outage.
  const OVERDUE_GRACE_MS = 2 * 60_000;
  const isOverdue = (a: Automation) =>
    a.enabled && !!a.nextRunAt && Date.now() - Date.parse(a.nextRunAt) > OVERDUE_GRACE_MS;

  const nextRunText = (a: Automation) => {
    // A webhook has no next time at all, and saying "runs on a web address" is
    // what stops an empty line reading as a broken or paused automation.
    if (a.trigger.kind === "webhook") return a.enabled ? t("onWebhook") : null;
    // Show the ACTUAL next_run_at the scheduler stored — not a client-side cron
    // recompute, which would mask a stuck worker (and, for a one-off, silently
    // re-derive the wall time in the browser's zone instead of the trigger's).
    if (!a.enabled || !a.nextRunAt || isOverdue(a)) return null;
    const fmt = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: a.trigger.timezone,
    });
    return t("nextRun", { when: fmt.format(new Date(a.nextRunAt)) });
  };

  const lastRunText = (a: Automation) => {
    if (a.enabled || !a.lastRunAt) return null;
    const fmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    return t("lastRun", { when: fmt.format(new Date(a.lastRunAt)) });
  };

  if (loading) {
    return (
      <div className="space-y-2">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-[4.5rem] rounded-card" />
        ))}
      </div>
    );
  }

  if (error) return <SettingsError message={error} />;

  const editor = (
    // Keyed so switching between automations rebuilds the form from the new row
    // instead of carrying the previous one's draft across; "new" is its own key.
    <AutomationEditor
      key={editing?.id ?? (creating ? "new" : "closed")}
      automation={editing}
      open={creating}
      telegramLinked={telegramLinked}
      onClose={() => { setEditing(null); setCreating(false); }}
      onSaved={load}
    />
  );

  if (automations.length === 0) {
    return (
      <>
        <EmptyState card
          icon={CalendarClock}
          title={t("emptyTitle")}
          hint={t("emptyHint")}
          action={<Button size="dense" onClick={() => setCreating(true)}><Plus />{t("create")}</Button>}
        />
        {editor}
      </>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="fill" size="dense" onClick={() => setCreating(true)}>
          <Plus />{t("create")}
        </Button>
      </div>
      <Group>
      {automations.map((a) => {
        const status = statusOf(a);
        // Overdue outranks "active": a row that says Active over a stopped worker
        // is the one reading this list must not give.
        const shown = status === "active" && isOverdue(a) ? "overdue" : status;
        return (
          <div key={a.id} className="flex items-start gap-3 py-4">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-row bg-fill">
              {/* The icon carries the trigger kind, so a list of both reads at a
                  glance without every row spelling it out in words. */}
              {a.trigger.kind === "webhook"
                ? <Webhook className="size-5 text-muted-foreground" />
                : <CalendarClock className="size-5 text-muted-foreground" />}
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="break-words text-body font-medium">{a.title}</p>
              {/* Status as glyph + word, never colour alone: a check for running,
                  an amber dot for anything that needs the reader. */}
              <p
                className={cn(
                  "flex items-center gap-1.5 text-meta",
                  shown === "active" ? "text-state-done" : shown === "paused" ? "text-muted-foreground" : "text-state-need",
                )}
              >
                {shown === "active" ? (
                  <Check className="size-4 shrink-0" aria-hidden />
                ) : shown !== "paused" ? (
                  <span className="size-2 shrink-0 rounded-full bg-current" aria-hidden />
                ) : null}
                {t(`status.${shown}`)}
              </p>
              <p className="truncate text-meta text-muted-foreground">{a.prompt}</p>
              {/* The condition belongs in the subtitle, next to the instruction:
                  a row that reads "runs daily" while quietly refusing most of its
                  firings is the one thing this list must not imply. */}
              {a.runWhen && (
                <p className="truncate text-caption text-muted-foreground">{t("runWhen.rowLabel", { condition: a.runWhen })}</p>
              )}
              {isOverdue(a) ? (
                <p className="text-caption text-state-need">{t("overdueHint")}</p>
              ) : (nextRunText(a) || lastRunText(a)) ? (
                <p className="text-caption text-muted-foreground">{nextRunText(a) ?? lastRunText(a)}</p>
              ) : null}
              {/* An automation the platform switched off has to say why and what
                  to do about it — a grey badge over a dead switch leaves the user
                  guessing whether to flip it back or fix something first. */}
              {status === "autoPaused" && (
                <p className="text-caption text-state-need">{t("autoPausedHint")}</p>
              )}
              {/* A cap that refused runs today has to SAY so. Silently skipping
                  is indistinguishable from a worker that stopped firing, which is
                  the thing the "Not running" badge above exists to warn about. */}
              {a.maxRunsPerDay !== null && a.skippedToday > 0 && (
                <p className="text-caption text-muted-foreground">
                  {t("dailyLimitSkipped", { skipped: a.skippedToday, max: a.maxRunsPerDay })}
                </p>
              )}
              {/* A monitor that has been quiet all day has to say so. Without
                  this line "no messages" reads as a scheduler that stopped
                  firing — which is the one thing a monitor must never look like. */}
              {a.quietToday > 0 && (
                <p className="text-caption text-muted-foreground">{t("quietToday", { n: a.quietToday })}</p>
              )}
              {/* One calm line: WHEN it last declined to run and WHY. A counter
                  alone cannot answer "why is this quiet", and neither can an
                  empty row — which is what someone reads as a broken worker. */}
              {a.lastSkip && (
                <p className="text-caption text-muted-foreground">
                  {t("skipped", {
                    when: relTime(locale, a.lastSkip.at),
                    reason: t(`skipReason.${a.lastSkip.reason}`),
                  })}
                </p>
              )}
              {a.lastChatId && (
                <Link href={`/chat/${a.lastChatId}`} className="inline-flex items-center gap-1 text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground">
                  <ExternalLink className="size-3" /> {a.threadMode === "single" ? t("openThread") : t("openLastRun")}
                </Link>
              )}
            </div>
            {/* The switch stays on the row — it is what someone does TO an
                automation; everything else is in the menu, so the title keeps
                the width. */}
            <div className="flex shrink-0 items-center gap-1">
              <Switch checked={a.enabled} onCheckedChange={(v) => toggle(a, v)} aria-label={t("toggleAria", { name: a.title })} />
              <ActionMenu
                open={menuFor === a.id}
                onOpenChange={(o) => setMenuFor(o ? a.id : null)}
                title={a.title}
                ariaLabel={t("menuAria", { name: a.title })}
                contentProps={{ align: "end" }}
                items={[
                  { key: "run", icon: <Play />, label: t("runNow"), onSelect: () => runNow(a), disabled: running === a.id },
                  { key: "edit", icon: <Pencil />, label: t("edit"), onSelect: () => setEditing(a) },
                  { key: "delete", icon: <Trash2 />, label: t("delete"), onSelect: () => setDeleting(a), variant: "destructive" },
                ]}
              >
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon-dense" className="text-muted-foreground" aria-label={t("menuAria", { name: a.title })} />}
                >
                  <MoreVertical />
                </DropdownMenuTrigger>
              </ActionMenu>
            </div>
          </div>
        );
      })}
      </Group>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle", { name: deleting?.title ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteWarn")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="danger" onClick={() => { if (deleting) remove(deleting); setDeleting(null); }}>
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {editor}
    </div>
  );
}
