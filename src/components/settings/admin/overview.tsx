"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { Group, SettingRow, Value } from "@/components/ui/group";
import { SettingsSkeleton } from "@/components/settings/shell";
import { useJson, useMoney } from "@/components/settings/admin/use-json";
import type { UsageData } from "@/components/settings/admin/usage";

const dot = (tone: "need" | "done" | "err" | "neutral") => (
  <span
    aria-hidden
    className={
      "size-2.5 shrink-0 rounded-full " +
      { need: "bg-state-need", done: "bg-state-done", err: "bg-state-err", neutral: "bg-faint" }[tone]
    }
  />
);

/**
 * Overview: is everything working, and what wants the admin first. Every row is read
 * from an endpoint that already exists — the provider health the banner uses, the
 * key posture, the update check, the usage report's own attention triggers, the
 * sandbox controller and the bot token. Nothing here is a placeholder number.
 */
export default function Overview() {
  const t = useTranslations("settings.overview");
  const locale = useLocale();
  const money = useMoney();
  const usage = useJson<UsageData>("/api/admin/usage?days=30");
  const provider = useJson<{ status: string }>("/api/admin/status");
  const key = useJson<{ source: string }>("/api/admin/security");
  const update = useJson<{ updateAvailable: boolean; latest: string | null }>("/api/admin/updates");
  const sandbox = useJson<{ allowNetwork: boolean | null }>("/api/settings/sandbox-capabilities");
  const bot = useJson<{ value?: string | null }>("/api/settings?key=telegram_bot_token");

  if ([usage, provider, key, update, sandbox, bot].some((r) => r.data === undefined)) return <SettingsSkeleton header={false} rows={3} />;

  const pct = (n: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(n);
  const attention: { title: string; hint?: string; href: string; action: string }[] = [];
  const blocked = provider.data?.status && provider.data.status !== "ok" ? provider.data.status : null;
  if (blocked) attention.push({ title: t("providerDown"), hint: t(`providerCause.${blocked === "out_of_credits" ? "credits" : "key"}`), href: "/admin/models", action: t("fix") });
  if (key.data?.source === "db") attention.push({ title: t("keyExposed"), hint: t("keyExposedHint"), href: "/admin/security", action: t("protect") });
  if (update.data?.updateAvailable && update.data.latest) attention.push({ title: t("updateOut", { version: update.data.latest }), href: "/admin/updates", action: t("update") });
  for (const a of usage.data?.attention ?? []) {
    const title =
      a.type === "budget-overrun-projected"
        ? t("budgetOverrun", { projected: money(a.projected), budget: money(a.budget) })
        : a.type === "member-near-budget"
          ? t("memberNearBudget", { name: a.name, pct: pct(a.pct) })
          : a.type === "failure-spike"
            ? t("failureSpike", { rate: pct(a.rate) })
            : t("idleSeats", { count: a.count });
    attention.push({ title, href: a.type === "idle-seats" ? "/admin/people" : "/admin/spending", action: t("look") });
  }

  const u = usage.data;
  const budget = u?.budget.monthly ?? null;
  const spent = u?.totals.cost ?? 0;
  const reachable = sandbox.data !== null && sandbox.data?.allowNetwork !== null;

  return (
    <>
      <p className="-mt-3 text-ui text-muted-foreground" role="status">
        {blocked ? t("statusBroken") : attention.length ? t("statusAttention", { count: attention.length }) : t("statusOk")}
      </p>

      {attention.length > 0 && (
        <Group>
          {attention.map((a) => (
            <SettingRow
              key={a.title}
              title={a.title}
              hint={a.hint}
              leading={dot("need")}
              control={
                <Link href={a.href} className={buttonVariants({ size: "dense" })}>
                  {a.action}
                </Link>
              }
            />
          ))}
        </Group>
      )}

      {u && (
        <Group>
          <SettingRow title={t("people")} control={<Value>{u.withAccess}</Value>} />
          <SettingRow title={t("active")} control={<Value>{u.activeMembers}</Value>} />
          <SettingRow title={t("answers")} control={<Value>{u.turns.completed}</Value>} />
          <SettingRow
            title={t("spent")}
            control={
              <span className="flex items-center gap-4">
                {budget ? (
                  <span
                    role="meter"
                    aria-label={t("spent")}
                    aria-valuemin={0}
                    aria-valuemax={budget}
                    aria-valuenow={spent}
                    className="h-1.5 w-40 overflow-hidden rounded-full bg-fill max-sm:hidden"
                  >
                    <span
                      className={"block h-full rounded-full " + (spent > budget ? "bg-state-err" : "bg-state-work")}
                      style={{ width: `${Math.min(100, (spent / budget) * 100)}%` }}
                    />
                  </span>
                ) : null}
                <Value>{budget ? t("ofBudget", { spent: money(spent), budget: money(budget) }) : money(spent)}</Value>
              </span>
            }
          />
        </Group>
      )}

      <Group>
        <SettingRow
          title={t("sandbox")}
          leading={dot(reachable ? "done" : "err")}
          control={<Value>{t(reachable ? "running" : "unreachable")}</Value>}
        />
        <SettingRow
          title={t("bot")}
          leading={dot(bot.data?.value ? "done" : "neutral")}
          control={
            bot.data?.value ? (
              <Value>{t("configured")}</Value>
            ) : (
              <Link href="/admin/rules#telegram-bot" className={buttonVariants({ variant: "fill", size: "dense" })}>
                {t("setUp")}
              </Link>
            )
          }
        />
      </Group>
    </>
  );
}
