"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Search, X, BarChart3, SearchX, Clock } from "lucide-react";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { Segmented } from "@/components/settings/segmented";
import { SettingsPage, SettingsEmpty } from "@/components/settings/shell";
import { ShowMore, useShowMore } from "@/components/settings/show-more";
import { Input } from "@/components/ui/input";
import {
  type Filters, type Scope, type UsageData,
  channelLabel, labelForMember, labelForProject, connectionLabel, labelForConnection,
  FiltersControl, Chip, AttentionBlock, UsageSkeleton, Stat, Trend, Breakdown, DailyChart,
  relativeTime, RecentItem,
} from "./usage-report";

type Tab = "overview" | "models" | "people";

const RANGES = [7, 30, 90] as const;
const SCOPES: Scope[] = ["shared", "own"];
const TABS: Tab[] = ["overview", "models", "people"];
const EMPTY_FILTERS: Filters = { userId: null, model: null, projectId: null, channel: null, configId: null };

export default function UsagePage() {
  const t = useTranslations("settings.usage");
  const locale = useLocale();
  const isAdmin = useIsAdmin();
  const [days, setDays] = useState<number>(30);
  const [scope, setScope] = useState<Scope>("shared");
  // ?userId=<id> arrives from a person's card, which is the other half of the
  // link this page already offers back to it. Seeded once: the filter chip is
  // live state afterwards, and re-reading the param on every render would make
  // the chip's × impossible to honour.
  const initialUserId = useSearchParams().get("userId");
  const [filters, setFilters] = useState<Filters>(() =>
    initialUserId ? { ...EMPTY_FILTERS, userId: initialUserId } : EMPTY_FILTERS);
  const [tab, setTab] = useState<Tab>("overview");
  const [data, setData] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [userQuery, setUserQuery] = useState("");
  // Clicking a person in "People" drills the recent-activity list down to just
  // them — the answer to "who is spending, and on what?".
  const [selectedUser, setSelectedUser] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams({ days: String(days), scope });
    if (filters.userId) params.set("userId", filters.userId);
    if (filters.model) params.set("model", filters.model);
    if (filters.projectId) params.set("projectId", filters.projectId);
    if (filters.channel) params.set("channel", filters.channel);
    if (filters.configId) params.set("configId", filters.configId);
    fetch(`/api/admin/usage?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [days, scope, filters.userId, filters.model, filters.projectId, filters.channel, filters.configId]);

  const money = (n: number) =>
    new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n || 0);
  // Sub-cent costs round to $0.00; show more precision so small spend stays legible.
  const moneyPrecise = (n: number) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: n > 0 && n < 1 ? 4 : 2,
    }).format(n || 0);
  const num = (n: string | number) => new Intl.NumberFormat(locale).format(Number(n) || 0);
  const compact = (n: string | number) =>
    new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(Number(n) || 0);
  const pct = (n: number) =>
    new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(n);

  // ── Derived analytics (the numbers admins actually act on) ──
  const totalCost = data?.totals.cost || 0;
  const inTok = Number(data?.totals.inputTokens) || 0;
  const cachedTok = Number(data?.totals.cachedInputTokens) || 0;
  const outTok = Number(data?.totals.outputTokens) || 0;
  const totalTok = inTok + cachedTok + outTok;
  const promptTok = inTok + cachedTok;
  const cacheRate = promptTok > 0 ? cachedTok / promptTok : 0;
  const dailyAvg = data ? totalCost / data.days : 0;
  const projectedMonthly = dailyAvg * 30; // run-rate: spend if the current pace holds
  const blendedPerM = totalTok > 0 ? (totalCost / totalTok) * 1_000_000 : 0;

  const turns = data?.turns ?? { completed: 0, failed: 0, cancelled: 0 };
  const totalTurns = turns.completed + turns.failed + turns.cancelled;
  const concluded = turns.completed + turns.failed;
  const failRate = concluded > 0 ? turns.failed / concluded : 0;
  const costPerTurn = turns.completed > 0 ? totalCost / turns.completed : null;
  const budgetMonthly = data?.budget.monthly ?? null;
  const budgetPct = budgetMonthly && budgetMonthly > 0 ? projectedMonthly / budgetMonthly : null;

  const memberTurnMap = useMemo(
    () => new Map((data?.memberTurns ?? []).map((m) => [m.userId, m])),
    [data?.memberTurns],
  );

  // Filter first, page second, and only then build a row: mapping every member
  // into JSX and throwing away all but the first 25 is work nobody sees.
  const filteredMembers = (data?.byUser ?? []).filter((u) => {
    const q = userQuery.trim().toLowerCase();
    return !q || (u.name || u.email || "").toLowerCase().includes(q);
  });
  const memberPage = useShowMore(filteredMembers, userQuery);

  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const hasActivity = !!data && (data.totals.calls > 0 || totalTurns > 0);
  const setFilter = (patch: Partial<Filters>) => {
    setLoading(true);
    setSelectedUser(null);
    setFilters((f) => ({ ...f, ...patch }));
  };
  const resetForReload = () => {
    setLoading(true);
    setSelectedUser(null);
  };

  return (
    <SettingsPage
      title={t("title")}
      description={t(scope === "own" ? "subtitleOwn" : "subtitleShared")}
      wide
    >
      {/* One control bar: whose spend, over which window, and the rare-dimension
          filters. Two switchers of the same kind used to sit in two rows, one
          right-aligned and one stretched full width — the same control drawn
          two ways on one screen. */}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={scope}
          onChange={(v) => { resetForReload(); setScope(v); }}
          options={SCOPES.map((sc) => ({ key: sc, label: t(sc === "own" ? "scopeOwn" : "scopeShared") }))}
        />
        <Segmented
          value={String(days)}
          onChange={(v) => { resetForReload(); setDays(Number(v)); }}
          options={RANGES.map((r) => ({ key: String(r), label: t("rangeDays", { days: r }) }))}
        />
        <div className="ml-auto">
          <FiltersControl t={t} data={data} filters={filters} setFilter={setFilter} activeCount={activeFilterCount} />
        </div>
      </div>

      {/* Active filters as removable chips. */}
      {activeFilterCount > 0 && data && (
        <div className="flex flex-wrap items-center gap-1.5">
          {filters.userId && (
            <Chip label={labelForMember(data, filters.userId)} onClear={() => setFilter({ userId: null })} t={t} />
          )}
          {filters.model && <Chip label={filters.model} onClear={() => setFilter({ model: null })} t={t} />}
          {filters.projectId && (
            <Chip label={labelForProject(data, filters.projectId)} onClear={() => setFilter({ projectId: null })} t={t} />
          )}
          {filters.configId && (
            <Chip label={labelForConnection(data, filters.configId)} onClear={() => setFilter({ configId: null })} t={t} />
          )}
          {filters.channel && (
            <Chip label={t(`channel.${filters.channel}`)} onClear={() => setFilter({ channel: null })} t={t} />
          )}
          <button
            onClick={() => setFilter(EMPTY_FILTERS)}
            className="ml-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {t("clearFilters")}
          </button>
        </div>
      )}

      {loading ? (
        <UsageSkeleton />
      ) : !hasActivity ? (
        activeFilterCount > 0 ? (
          <SettingsEmpty icon={SearchX} title={t("emptyFiltered")} hint={t("emptyFilteredHint")} />
        ) : (
          <SettingsEmpty icon={BarChart3} title={t("empty")} hint={t("emptyHint")} />
        )
      ) : (
        <>
          {/* Needs attention — only when at least one trigger fires. */}
          {data.attention.length > 0 && (
            <AttentionBlock t={t} triggers={data.attention} money={money} moneyPrecise={moneyPrecise} pct={pct} />
          )}

          {/* Headline KPIs */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat
              label={t("spend")}
              value={money(totalCost)}
              delta={<Trend cur={totalCost} prev={data.prev?.cost ?? 0} tone="cost" t={t} pct={pct} />}
              sub={
                budgetPct != null
                  ? t("projectedOfBudget", { cost: money(projectedMonthly), pct: pct(budgetPct) })
                  : t("projectedMonthly", { cost: money(projectedMonthly) })
              }
            />
            <Stat
              label={t("completedTurns")}
              value={num(turns.completed)}
              sub={t("completedTurnsSub", { rate: pct(failRate) })}
            />
            <Stat label={t("activeMembers")} value={num(data.activeMembers)} sub={t("ofWithAccess", { n: data.withAccess })} />
            <Stat
              label={t("costPerTurn")}
              value={costPerTurn == null ? "—" : moneyPrecise(costPerTurn)}
              sub={t("costPerTurnHint")}
            />
          </div>

          {/* Section switch */}
          <Segmented value={tab} onChange={setTab} options={TABS.map((tb) => ({ key: tb, label: t(`tab.${tb}`) }))} />

          {tab === "overview" && (
            <>
              <DailyChart series={data.series} days={data.days} dailyAvg={dailyAvg} money={money} locale={locale} t={t} />

              <section className="space-y-2">
                <h3 className="text-base font-semibold tracking-tight">{t("byProject")}</h3>
                <p className="text-sm text-muted-foreground">{t("byProjectHint")}</p>
                <Breakdown
                  rows={data.byProject.map((p) => ({
                    key: p.projectId ?? "__none__",
                    label: <span className="truncate">{p.name ?? t("noProject")}</span>,
                    calls: p.calls,
                    cost: p.cost,
                  }))}
                  total={totalCost}
                  money={money}
                  pct={pct}
                  t={t}
                />
              </section>

              <section className="space-y-2">
                <h3 className="text-base font-semibold tracking-tight">{t("byConnection")}</h3>
                <p className="text-sm text-muted-foreground">{t("byConnectionHint")}</p>
                <Breakdown
                  rows={data.byConnection.map((c) => ({
                    key: c.configId ?? "__none__",
                    label: <span className="truncate">{connectionLabel(t, c)}</span>,
                    calls: c.calls,
                    cost: c.cost,
                  }))}
                  total={totalCost}
                  money={money}
                  pct={pct}
                  t={t}
                />
              </section>

              <section className="space-y-2">
                <h3 className="text-base font-semibold tracking-tight">{t("byChannel")}</h3>
                <Breakdown
                  rows={data.byChannel.map((c) => ({
                    key: c.channel,
                    label: <span className="truncate">{channelLabel(t, c.channel)}</span>,
                    calls: c.calls,
                    cost: c.cost,
                  }))}
                  total={totalCost}
                  money={money}
                  pct={pct}
                  t={t}
                />
              </section>

              {/* Technical detail — token counts and per-million rates. Collapsed by
                  default: engineer metrics, not what an admin acts on day to day. */}
              <details className="group rounded-[22px] bg-card shadow-hairline">
                <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-sm font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
                  {t("technicalDetails")}
                  <span className="text-xs text-muted-foreground group-open:hidden">{t("tokensSummary", { tokens: compact(totalTok) })}</span>
                </summary>
                <div className="grid grid-cols-3 gap-3 border-t p-3">
                  <Stat label={t("totalTokens")} value={compact(totalTok)} sub={t("tokenSplit", { input: compact(promptTok), output: compact(outTok) })} />
                  <Stat label={t("cacheRate")} value={pct(cacheRate)} sub={t("cachedTokens", { tokens: compact(cachedTok) })} />
                  <Stat label={t("blendedRate")} value={money(blendedPerM)} sub={t("perMillionTokens")} />
                </div>
              </details>
            </>
          )}

          {tab === "models" && (
            <section className="space-y-2">
              <h3 className="text-base font-semibold tracking-tight">{t("byModel")}</h3>
              <Breakdown
                rows={data.byModel.map((m) => {
                  const tok = Number(m.inputTokens) + Number(m.cachedInputTokens) + Number(m.outputTokens);
                  const perM = tok > 0 ? (m.cost / tok) * 1_000_000 : 0;
                  return {
                    key: m.model,
                    label: <span className="truncate font-mono text-xs">{m.model}</span>,
                    meta: t("modelMeta", { rate: money(perM), tokens: compact(tok) }),
                    calls: m.calls,
                    cost: m.cost,
                  };
                })}
                total={totalCost}
                money={money}
                pct={pct}
                t={t}
              />
            </section>
          )}

          {tab === "people" && (
            <>
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-base font-semibold tracking-tight">{t("byUser")}</h3>
                  {data.byUser.length > 5 && (
                    <div className="relative w-44">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input value={userQuery} onChange={(e) => setUserQuery(e.target.value)} placeholder={t("searchUser")} className="pl-8" />
                    </div>
                  )}
                </div>
                <Breakdown
                  rows={memberPage.visible.map((u) => {
                    const mt = memberTurnMap.get(u.userId);
                    const bits = [
                      u.calls > 0 ? t("userMeta", { cost: moneyPrecise(u.cost / u.calls) }) : null,
                      mt ? t("userTurns", { count: mt.turns }) : null,
                      mt?.lastAt ? t("lastActive", { ago: relativeTime(mt.lastAt, locale) }) : null,
                    ].filter(Boolean);
                    return {
                      key: u.userId,
                      label: <span className="truncate">{u.name || u.email || t("unknownUser")}</span>,
                      meta: bits.length ? bits.join(" · ") : undefined,
                      calls: u.calls,
                      cost: u.cost,
                    };
                  })}
                  total={totalCost}
                  money={money}
                  pct={pct}
                  t={t}
                  selectedKey={selectedUser?.id}
                  onSelect={(key) => {
                    const u = data.byUser.find((x) => x.userId === key);
                    setSelectedUser((cur) => (cur?.id === key ? null : { id: key, name: u?.name || u?.email || t("unknownUser") }));
                  }}
                  // Admins only: the member card is an admin surface (roles, tiers,
                  // sessions), and a regular user reading their own spend has no
                  // card to open — theirs is the only row here.
                  openHref={isAdmin ? (key) => `/settings/users?user=${encodeURIComponent(key)}` : undefined}
                  openLabel={isAdmin ? (key) => {
                    const u = data.byUser.find((x) => x.userId === key);
                    return t("openMemberCard", { name: u?.name || u?.email || t("unknownUser") });
                  } : undefined}
                />
                <ShowMore shown={memberPage.visible.length} total={memberPage.total} onMore={memberPage.more} />
              </section>

              {/* Recent activity (optionally filtered to the selected member) */}
              {data.recent?.length ? (
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-base font-semibold tracking-tight">{t("recentActivity")}</h3>
                    {selectedUser && (
                      <button
                        onClick={() => setSelectedUser(null)}
                        className="flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {selectedUser.name}<X className="size-3" />
                      </button>
                    )}
                  </div>
                  {(() => {
                    const rows = selectedUser ? data.recent.filter((r) => r.userId === selectedUser.id) : data.recent;
                    if (rows.length === 0) {
                      return <SettingsEmpty icon={Clock} title={t("noRecentForUser")} hint={t("noRecentForUserHint")} />;
                    }
                    return (
                      <div>
                        {rows.map((r, i) => (
                          <RecentItem key={r.id} row={r} money={moneyPrecise} compact={compact} locale={locale} t={t} border={i > 0} />
                        ))}
                      </div>
                    );
                  })()}
                </section>
              ) : null}
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}
