"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { AutomationTrigger } from "@/lib/automations/schedule";

export interface Automation {
  id: string;
  title: string;
  prompt: string;
  trigger: AutomationTrigger;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  consecutiveFailures: number;
  /** In `single` thread mode the ongoing thread; otherwise the chat the last run opened. */
  lastChatId: string | null;
  /** The full callable address of a webhook automation, built by the list route from
   *  the instance's public origin — never re-derived here. */
  webhookUrl: string | null;
  maxRunsPerDay: number | null;
  /** The three counters are scoped to the owner's local TODAY by the list route. */
  runsToday: number;
  skippedToday: number;
  quietToday: number;
  threadMode: string;
  /** "always" or "when_needed" (a monitor: a run with nothing to say ends silently). */
  notifyMode: string;
  deliverTelegram: boolean;
  runWhen: string | null;
  /** The LAST skip and why, not scoped to today: "why has this been quiet" is asked
   *  exactly when the answer is older than today. */
  lastSkip: { reason: "daily_limit" | "busy" | "condition"; at: string; note?: string } | null;
}

export type AutomationStatus = "active" | "paused" | "autoPaused" | "overdue";

/** The scheduler ticks every 30s; an ENABLED automation whose stored next run is
 *  further in the past than this means the worker is not firing. Shown as such rather
 *  than recomputing a fake future date that would hide the outage. */
const OVERDUE_GRACE_MS = 2 * 60_000;
const AUTO_PAUSE_THRESHOLD = 3;

export function statusOf(a: Automation, now = Date.now()): AutomationStatus {
  if (a.enabled) return a.nextRunAt && now - Date.parse(a.nextRunAt) > OVERDUE_GRACE_MS ? "overdue" : "active";
  return a.consecutiveFailures >= AUTO_PAUSE_THRESHOLD ? "autoPaused" : "paused";
}

/** The list and what is done TO an automation from it: switch, run now, delete. */
export function useAutomations() {
  const t = useTranslations("settings.automations");
  const router = useRouter();
  const [list, setList] = useState<Automation[] | null>(null);
  // Whether the delivery switch in the editor is a real choice — it comes with the list.
  const [telegramLinked, setTelegramLinked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [running, setRunning] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/automations");
      if (!res.ok) throw new Error();
      const body = await res.json();
      setList(body.automations ?? []);
      setTelegramLinked(!!body.telegramLinked);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (a: Automation, enabled: boolean) => {
    setList((l) => l?.map((x) => (x.id === a.id ? { ...x, enabled } : x)) ?? l);
    const res = await fetch(`/api/automations/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }).catch(() => null);
    if (!res?.ok) {
      setList((l) => l?.map((x) => (x.id === a.id ? { ...x, enabled: a.enabled } : x)) ?? l);
      toast.error(t("toggleFailed"));
    } else load();
  };

  // Off-schedule, to see what an automation does without waiting: a started run hands
  // over the chat it opened. 409 (still running / waiting on an answer) and 429 (over
  // the spending limit) are states to explain, not errors to apologise for.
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
      toast.error(res.status === 409 ? t("runBusy") : res.status === 429 ? t("runBudget") : t("runFailed"));
    } catch {
      toast.error(t("runFailed"));
    } finally {
      setRunning(null);
    }
  };

  const remove = async (a: Automation) => {
    setList((l) => l?.filter((x) => x.id !== a.id) ?? l);
    const res = await fetch(`/api/automations/${a.id}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) toast.success(t("deleted", { name: a.title }));
    else {
      toast.error(t("deleteFailed"));
      load();
    }
  };

  return { list, failed, telegramLinked, running, load, toggle, runNow, remove };
}
