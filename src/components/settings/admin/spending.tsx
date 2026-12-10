"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { BarChart3, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Choice } from "@/components/ui/choice";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { NumberField } from "@/components/ui/number-field";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableCell, TableHead } from "@/components/ui/table";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { useIsMobile } from "@/hooks/use-mobile";
import { useJson, useMoney } from "@/components/settings/admin/use-json";
import { totalTokens, type UsageData } from "@/components/settings/admin/usage";

/** Spending: whose key pays, how much each person may spend, and what was spent. */
export default function Spending() {
  return (
    <>
      <KeysAndLimits />
      <Report />
    </>
  );
}

type KeyMode = "shared_plus_own" | "shared_only" | "own_only";
const MODES: KeyMode[] = ["shared_plus_own", "shared_only", "own_only"];
const LIMITS = [
  ["budgetMonthly", "budget.label", "budget.hint"],
  ["limit5h", "limits.window.h5"],
  ["limitWeek", "limits.window.d7"],
  ["limitMonth", "limits.window.m1"],
] as const;
type Limits = Record<(typeof LIMITS)[number][0], number | null>;

const num = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v));

function KeysAndLimits() {
  const t = useTranslations("settings.billing");
  const tc = useTranslations("common");
  const billing = useJson<{
    keyMode: KeyMode;
    monthlyBudget: string | null;
    defaultTier?: {
      limit5h: string | null;
      limitWeek: string | null;
      limitMonth: string | null;
    };
  }>("/api/admin/billing");
  const [mode, setMode] = useState<KeyMode | null>(null);
  const [edits, setEdits] = useState<Partial<Limits>>({});
  const [saving, setSaving] = useState(false);
  const mobile = useIsMobile();

  if (billing.data === undefined) return <SettingsSkeleton header={false} rows={3} />;
  if (billing.data === null) return <SettingsError message={t("loadError")} />;
  const d = billing.data;
  const stored: Limits = {
    budgetMonthly: num(d.monthlyBudget),
    limit5h: num(d.defaultTier?.limit5h),
    limitWeek: num(d.defaultTier?.limitWeek),
    limitMonth: num(d.defaultTier?.limitMonth),
  };
  const limits = { ...stored, ...edits };
  const dirty = (Object.keys(edits) as (keyof Limits)[]).some((k) => edits[k] !== stored[k]);
  const keyMode = mode ?? d.keyMode;

  const put = (body: object) =>
    fetch("/api/admin/billing", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(
      (r) => r.ok,
      () => false,
    );
  const saveMode = async (next: KeyMode) => {
    setMode(next);
    if (!(await put({ action: "setMode", mode: next }))) {
      setMode(null);
      toast.error(t("saveFailed"));
    }
  };
  const saveLimits = async () => {
    setSaving(true);
    const ok = await put({ action: "setLimits", ...limits });
    setSaving(false);
    if (!ok) return toast.error(t("saveFailed"));
    setEdits({});
    billing.set({
      ...d,
      monthlyBudget: limits.budgetMonthly?.toString() ?? null,
      defaultTier: {
        limit5h: limits.limit5h?.toString() ?? null,
        limitWeek: limits.limitWeek?.toString() ?? null,
        limitMonth: limits.limitMonth?.toString() ?? null,
      },
    });
    toast.success(tc("saved"));
  };

  return (
    <>
      <Group>
        <SettingRow title={t("mode.title")} hint={t("mode.desc")}>
          <Choice
            value={keyMode}
            onChange={saveMode}
            label={t("mode.title")}
            options={MODES.map((m) => ({
              key: m,
              label: t(`mode.${m}.label`),
              hint: t(`mode.${m}.desc`),
            }))}
          />
        </SettingRow>
      </Group>

      <Section
        title={t("limits.title")}
        description={t("limits.desc")}
        footnote={keyMode === "own_only" ? undefined : t("limits.hint")}
        action={
          dirty &&
          keyMode !== "own_only" && (
            <Button size="dense" onClick={saveLimits} disabled={saving}>
              {tc("save")}
            </Button>
          )
        }
      >
        {keyMode === "own_only" ? (
          <EmptyState card icon={KeyRound} title={t("limits.ownOnlyTitle")} hint={t("limits.ownOnlyNote")} />
        ) : (
          <Group>
            {LIMITS.map(([key, title, hint]) => {
              const field = (

                <NumberField
                  aria-label={t(title)}
                  placeholder={key === "budgetMonthly" ? t("budget.placeholder") : t("limits.none")}
                  value={limits[key]}
                  min={0}
                  step={1}
                  format={{ style: "currency", currency: "USD", maximumFractionDigits: 2 }}
                  onValueChange={(v) => setEdits((e) => ({ ...e, [key]: v }))}
                  className="w-56"
                />
              );
              // At the row's end on a wide screen; under the words on a phone, where the
              // stepper would squeeze the title into a column.
              return (
                <SettingRow key={key} title={t(title)} hint={hint ? t(hint) : undefined} control={mobile ? undefined : field}>
                  {mobile && field}
                </SettingRow>
              );
            })}
          </Group>
        )}
      </Section>
    </>
  );
}

const RANGES = ["7", "30", "90"] as const;
const DIMS = ["people", "models", "projects", "connections", "channels", "recent"] as const;
type Dim = (typeof DIMS)[number];
const CHANNELS = ["web", "telegram", "automation"];

/** What was spent: the window and the key as two switches, one person as a select,
 *  the headline numbers as rows, and ONE table whose rows the "Breakdown" select picks. */
function Report() {
  const t = useTranslations("settings.usage");
  const locale = useLocale();
  const money = useMoney();
  const [days, setDays] = useState<(typeof RANGES)[number]>("30");
  const [scope, setScope] = useState<"shared" | "own">("shared");
  const [dim, setDim] = useState<Dim>("people");
  // ?userId= arrives from a person's card; seeded once, then the select owns it.
  const [userId, setUserId] = useState<string | null>(useSearchParams().get("userId"));
  const { data } = useJson<UsageData>(`/api/admin/usage?${new URLSearchParams({ days, scope, ...(userId ? { userId } : {}) })}`);

  const count = (n: number) => new Intl.NumberFormat(locale).format(n || 0);
  const compact = (n: number) => new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n);
  const pct = (n: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(n);
  const unknown = t("unknownUser");
  const members = [{ value: "", label: t("allPeople") }, ...(data?.options.members ?? []).map((m) => ({ value: m.id, label: m.name || unknown }))];
  const turns = data?.turns ?? { completed: 0, failed: 0, cancelled: 0 };
  const empty = !data || (data.totals.calls === 0 && turns.completed + turns.failed + turns.cancelled === 0);

  const header = (
    <Section title={t("report")} description={t(scope === "own" ? "subtitleOwn" : "subtitleShared")}>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={scope}
          onChange={setScope}
          label={t("scopeLabel")}
          options={[
            { key: "shared", label: t("scopeShared") },
            { key: "own", label: t("scopeOwn") },
          ]}
        />
        <Segmented
          value={days}
          onChange={setDays}
          label={t("rangeLabel")}
          options={RANGES.map((r) => ({ key: r, label: t("rangeDays", { days: Number(r) }) }))}
        />
        <Select value={userId ?? ""} onValueChange={(v) => setUserId((v as string) || null)} items={members}>
          <SelectTrigger size="dense" aria-label={t("filterMember")} className="max-w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {members.map((m) => (
              <SelectItem key={m.value} value={m.value}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </Section>
  );

  if (data === undefined) {
    return (
      <>
        {header}
        <SettingsSkeleton header={false} rows={4} />
      </>
    );
  }
  if (!data || empty) {
    return (
      <>
        {header}
        <EmptyState card icon={BarChart3} title={t(userId ? "emptyFiltered" : "empty")} hint={t(userId ? "emptyFilteredHint" : "emptyHint")} />
      </>
    );
  }

  const total = data.totals.cost;
  const projected = (total / data.days) * 30;
  const budget = data.budget.monthly;
  const change = data.prev?.cost ? (total - data.prev.cost) / data.prev.cost : 0;
  const concluded = turns.completed + turns.failed;
  const tokens = totalTokens(data.totals);
  const cached = Number(data.totals.cachedInputTokens);

  const attention = data.attention.map((a) =>
    a.type === "budget-overrun-projected"
      ? t("attn.budgetOverrun", { projected: money(a.projected), budget: money(a.budget) })
      : a.type === "member-near-budget"
        ? t("attn.memberNearBudget", { name: a.name, used: money(a.used, true), cap: money(a.cap), pct: pct(a.pct) })
        : a.type === "failure-spike"
          ? t("attn.failureSpike", { rate: pct(a.rate), prev: pct(a.prevRate), turns: a.turns })
          : t("attn.idleSeats", { count: a.count, names: a.names.join(", ") }),
  );

  // One table idiom: a name column and number columns. "Latest requests" swaps the
  // share for who-and-when; every other breakdown is name / requests / share / cost.
  const share = (cost: number) => pct(total > 0 ? cost / total : 0);
  const line = (key: string, name: React.ReactNode, calls: number, cost: number) => ({
    key,
    cells: [name, count(calls), share(cost), money(cost, true)],
  });
  const table =
    dim === "recent"
      ? {
          head: [t("col.who"), t("col.model"), t("col.when"), t("col.cost")],
          rows: data.recent.map((r) => ({
            key: r.id,
            cells: [
              r.userName || r.userEmail || unknown,
              <span key="m" className="font-mono text-meta">
                {r.model}
              </span>,
              new Date(r.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
              money(r.cost, true),
            ],
          })),
        }
      : {
          head: [t(`dim.${dim}`), t("col.calls"), t("col.share"), t("col.cost")],
          rows:
            dim === "people"
              ? data.byUser.map((u) =>
                  line(
                    u.userId,
                    <Link href={`/admin/people?user=${encodeURIComponent(u.userId)}`} className="underline-offset-4 hover:underline">
                      {u.name || u.email || unknown}
                    </Link>,
                    u.calls,
                    u.cost,
                  ),
                )
              : dim === "models"
                ? data.byModel.map((m) => line(m.model, <span className="font-mono text-meta">{m.model}</span>, m.calls, m.cost))
                : dim === "projects"
                  ? data.byProject.map((p) => line(p.projectId ?? "-", p.name ?? t("noProject"), p.calls, p.cost))
                  : dim === "connections"
                    ? data.byConnection.map((c) =>
                        line(c.configId ?? "-", c.configId ? c.label || c.provider || c.configId : t("noConnection"), c.calls, c.cost),
                      )
                    : data.byChannel.map((c) =>
                        line(c.channel, CHANNELS.includes(c.channel) ? t(`channel.${c.channel}`) : c.channel, c.calls, c.cost),
                      ),
        };
  const numeric = (i: number) => i === 3 || (dim !== "recent" && i > 0);

  return (
    <>
      {header}
      {attention.length > 0 && (
        <Group role="status" aria-label={t("attn.title")}>
          {attention.map((s) => (
            <SettingRow key={s} title={s} leading={<span aria-hidden className="size-2.5 shrink-0 rounded-full bg-state-need" />} />
          ))}
        </Group>
      )}

      <Group>
        <SettingRow
          title={t("spend")}
          hint={Math.abs(change) >= 0.005 ? t(change > 0 ? "trendUp" : "trendDown", { pct: pct(Math.abs(change)) }) : undefined}
          control={<Value>{money(total)}</Value>}
        />
        <SettingRow
          title={t("projected")}
          hint={budget ? t("budgetShare", { pct: pct(projected / budget), budget: money(budget) }) : undefined}
          control={<Value>{money(projected)}</Value>}
        />
        <SettingRow
          title={t("completedTurns")}
          hint={turns.failed ? t("completedTurnsSub", { failed: count(turns.failed), rate: pct(turns.failed / concluded) }) : undefined}
          control={<Value>{count(turns.completed)}</Value>}
        />
        <SettingRow
          title={t("activeMembers")}
          hint={t("ofWithAccess", { n: data.withAccess })}
          control={<Value>{count(data.activeMembers)}</Value>}
        />
        <SettingRow
          title={t("costPerTurn")}
          hint={t("costPerTurnHint")}
          control={<Value>{turns.completed ? money(total / turns.completed, true) : "—"}</Value>}
        />
        <SettingRow
          title={t("totalTokens")}
          hint={cached ? t("cachedTokens", { tokens: compact(cached) }) : undefined}
          control={<Value>{compact(tokens)}</Value>}
        />
      </Group>

      <Section
        title={t("breakdown")}
        action={
          <Select value={dim} onValueChange={(v) => setDim(v as Dim)} items={DIMS.map((k) => ({ value: k, label: t(`dim.${k}`) }))}>
            <SelectTrigger size="dense" aria-label={t("breakdown")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIMS.map((k) => (
                <SelectItem key={k} value={k}>
                  {t(`dim.${k}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <Card className="overflow-hidden">
          {table.rows.length === 0 ? (
            <EmptyState icon={BarChart3} title={t("emptyBreakdown")} hint={t("emptyBreakdownHint")} />
          ) : (
            <Table>
              <thead>
                <tr>
                  {table.head.map((h, i) => (
                    <TableHead key={h} num={numeric(i)}>
                      {h}
                    </TableHead>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r) => (
                  <tr key={r.key}>
                    {r.cells.map((c, i) => (
                      <TableCell key={i} num={numeric(i)} className={i === 0 ? "max-w-72 truncate" : undefined}>
                        {c}
                      </TableCell>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </Section>
    </>
  );
}
