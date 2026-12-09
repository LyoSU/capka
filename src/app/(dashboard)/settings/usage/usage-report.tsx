"use client";

// The usage report's building blocks (filters, KPI tiles, breakdowns, the daily
// chart), split out of page.tsx, which keeps the data flow and the layout.

import { useMemo, useState } from "react";
import type { useTranslations } from "next-intl";
import Link from "next/link";
import {
  TrendingDown, TrendingUp, X, SlidersHorizontal, AlertTriangle,
  BarChart3, ArrowUpRight,
} from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ChartTooltip } from "@/components/shared/chart-tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface Totals {
  cost: number;
  inputTokens: string | number;
  cachedInputTokens: string | number;
  outputTokens: string | number;
  calls: number;
}
interface ModelRow {
  model: string;
  cost: number;
  calls: number;
  inputTokens: string | number;
  cachedInputTokens: string | number;
  outputTokens: string | number;
}
interface UserRow {
  userId: string;
  name: string | null;
  email: string | null;
  cost: number;
  calls: number;
}
interface SeriesPoint {
  day: string;
  cost: number;
  calls: number;
}
interface RecentRow {
  id: string;
  createdAt: string;
  model: string;
  cost: number;
  inputTokens: string | number;
  outputTokens: string | number;
  userId: string;
  userName: string | null;
  userEmail: string | null;
}
interface ProjectRow {
  projectId: string | null;
  name: string | null;
  cost: number;
  calls: number;
}
interface ChannelRow {
  channel: string;
  cost: number;
  calls: number;
}
interface ConnectionRow {
  /** Null once the connection is deleted, and on every row written before spend
   *  was attributed at all — both read as "unattributed", never as a real key. */
  configId: string | null;
  label: string | null;
  provider: string | null;
  cost: number;
  calls: number;
}
interface TurnCounts {
  completed: number;
  failed: number;
  cancelled: number;
}
interface MemberTurn {
  userId: string;
  turns: number;
  lastAt: string | null;
}
type AttentionTrigger =
  | { type: "budget-overrun-projected"; projected: number; budget: number }
  | { type: "member-near-budget"; userId: string; name: string; used: number; cap: number; pct: number }
  | { type: "failure-spike"; rate: number; prevRate: number; turns: number }
  | { type: "idle-seats"; count: number; names: string[] };

export interface UsageData {
  days: number;
  scope: Scope;
  filters: Filters;
  totals: Totals;
  prev: { cost: number; calls: number };
  series: SeriesPoint[];
  byModel: ModelRow[];
  byUser: UserRow[];
  recent: RecentRow[];
  byProject: ProjectRow[];
  byConnection: ConnectionRow[];
  byChannel: ChannelRow[];
  turns: TurnCounts;
  prevTurns: TurnCounts;
  activeMembers: number;
  withAccess: number;
  memberTurns: MemberTurn[];
  budget: { monthly: number | null };
  attention: AttentionTrigger[];
  options: {
    members: { id: string; name: string | null }[];
    projects: { id: string; name: string | null }[];
    models: string[];
    connections: { id: string; label: string | null; provider: string | null }[];
  };
}

type T = ReturnType<typeof useTranslations>;
export type Scope = "shared" | "own";
export type Filters = { userId: string | null; model: string | null; projectId: string | null; channel: string | null; configId: string | null };

const CHANNELS = ["web", "telegram", "automation"] as const;

// Channel truth is the parent user message's `platform`; usually one of the three
// known channels, but imported chats carry "import:<source>". Fall back to the raw
// value so an unknown platform renders as itself, never a missing-key error.
export function channelLabel(t: T, ch: string) {
  return (CHANNELS as readonly string[]).includes(ch) ? t(`channel.${ch}`) : ch;
}
export function labelForMember(data: UsageData, id: string) {
  const m = data.options.members.find((x) => x.id === id);
  return m?.name || id;
}
export function labelForProject(data: UsageData, id: string) {
  const p = data.options.projects.find((x) => x.id === id);
  return p?.name || id;
}
/** A connection's name: the label its owner gave it, else the provider it speaks
 *  to. A null id is spend whose connection is gone (or predates attribution) —
 *  never blamed on a surviving key. */
export function connectionLabel(t: T, c: { configId: string | null; label: string | null; provider: string | null }) {
  if (!c.configId) return t("noConnection");
  return c.label || c.provider || c.configId;
}
export function labelForConnection(data: UsageData, id: string) {
  const c = data.options.connections.find((x) => x.id === id);
  return c?.label || c?.provider || id;
}

/** The "Filters" popover: member / model / project / channel selects. Options are
 *  server-provided and stable across the dimension filters (they ignore them), so
 *  the popover always offers the full set. */
export function FiltersControl({
  t,
  data,
  filters,
  setFilter,
  activeCount,
}: {
  t: T;
  data: UsageData | null;
  filters: Filters;
  setFilter: (patch: Partial<Filters>) => void;
  activeCount: number;
}) {
  const opts = data?.options;
  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          "flex h-9 items-center gap-1.5 rounded-full px-3.5 text-meta shadow-paper transition-micro hover:bg-fill disabled:opacity-50 pointer-coarse:h-11",
          activeCount > 0 && "bg-fill-strong",
        )}
        disabled={!opts}
      >
        <SlidersHorizontal className="size-3.5" />
        {t("filters")}
        {activeCount > 0 && (
          <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-caption font-medium text-primary-foreground tabular-nums">
            {activeCount}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-64 space-y-3">
        <FilterSelect
          label={t("filterMember")}
          value={filters.userId}
          placeholder={t("filterAll")}
          items={(opts?.members ?? []).map((m) => ({ value: m.id, label: m.name || m.id }))}
          onChange={(v) => setFilter({ userId: v })}
        />
        <FilterSelect
          label={t("filterModel")}
          value={filters.model}
          placeholder={t("filterAll")}
          items={(opts?.models ?? []).map((m) => ({ value: m, label: m }))}
          onChange={(v) => setFilter({ model: v })}
        />
        <FilterSelect
          label={t("filterProject")}
          value={filters.projectId}
          placeholder={t("filterAll")}
          items={(opts?.projects ?? []).map((p) => ({ value: p.id, label: p.name || p.id }))}
          onChange={(v) => setFilter({ projectId: v })}
        />
        <FilterSelect
          label={t("filterConnection")}
          value={filters.configId}
          placeholder={t("filterAll")}
          items={(opts?.connections ?? []).map((c) => ({ value: c.id, label: c.label || c.provider || c.id }))}
          onChange={(v) => setFilter({ configId: v })}
        />
        <FilterSelect
          label={t("filterChannel")}
          value={filters.channel}
          placeholder={t("filterAll")}
          items={CHANNELS.map((c) => ({ value: c, label: t(`channel.${c}`) }))}
          onChange={(v) => setFilter({ channel: v })}
        />
      </PopoverContent>
    </Popover>
  );
}

/** One labeled select in the filters popover. Value "" clears the filter (null).
 *  `items` is passed to the base-ui Select root so the trigger shows the chosen
 *  label, not the raw value. */
function FilterSelect({
  label,
  value,
  placeholder,
  items,
  onChange,
}: {
  label: string;
  value: string | null;
  placeholder: string;
  items: { value: string; label: string }[];
  onChange: (v: string | null) => void;
}) {
  const all = [{ value: "", label: placeholder }, ...items];
  return (
    <div className="space-y-1.5">
      <label className="text-caption font-medium text-muted-foreground">{label}</label>
      <Select value={value ?? ""} onValueChange={(v) => onChange((v as string) || null)} items={all}>
        <SelectTrigger className="w-full" size="dense">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {all.map((it) => (
            <SelectItem key={it.value || "__all__"} value={it.value}>
              {it.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A removable active-filter chip. */
export function Chip({ label, onClear, t }: { label: string; onClear: () => void; t: T }) {
  return (
    <span className="flex items-center gap-1 rounded-full border bg-fill/40 py-0.5 pl-2.5 pr-1 text-caption">
      <span className="max-w-[12rem] truncate">{label}</span>
      <button onClick={onClear} className="rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground" aria-label={t("removeFilter")}>
        <X className="size-3" />
      </button>
    </span>
  );
}

/** "Needs attention": one calm sentence per fired trigger on a warning surface. */
export function AttentionBlock({
  t,
  triggers,
  money,
  moneyPrecise,
  pct,
}: {
  t: T;
  triggers: AttentionTrigger[];
  money: (n: number) => string;
  moneyPrecise: (n: number) => string;
  pct: (n: number) => string;
}) {
  const sentence = (a: AttentionTrigger): string => {
    switch (a.type) {
      case "budget-overrun-projected":
        return t("attn.budgetOverrun", { projected: money(a.projected), budget: money(a.budget) });
      case "member-near-budget":
        return t("attn.memberNearBudget", { name: a.name, used: moneyPrecise(a.used), cap: money(a.cap), pct: pct(a.pct) });
      case "failure-spike":
        return t("attn.failureSpike", { rate: pct(a.rate), prev: pct(a.prevRate), turns: a.turns });
      case "idle-seats":
        return t("attn.idleSeats", { count: a.count, names: a.names.join(", ") });
    }
  };
  return (
    <section
      className="space-y-1.5 rounded-card bg-state-need-surface p-4"
      role="status"
    >
      <div className="flex items-center gap-1.5 text-meta font-medium text-state-need">
        <AlertTriangle className="size-3.5" />
        {t("attn.title")}
      </div>
      <ul className="space-y-1 text-meta text-foreground">
        {triggers.map((a, i) => (
          <li key={i}>{sentence(a)}</li>
        ))}
      </ul>
    </section>
  );
}

/** Loading shell shaped like the loaded report: KPI grid, section switch, chart, breakdowns. */
export function UsageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[68px] rounded-inner" />
        ))}
      </div>
      <Skeleton className="h-8 w-full rounded-inner" />
      <Skeleton className="h-[164px] w-full rounded-inner" />
      {Array.from({ length: 2 }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-[120px] w-full rounded-inner" />
        </div>
      ))}
    </div>
  );
}

export function Stat({ label, value, sub, delta }: { label: string; value: string; sub?: string; delta?: React.ReactNode }) {
  return (
    <div className="border-t py-3">
      <p className="text-meta text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <p className="text-title font-semibold tabular-nums">{value}</p>
        {delta}
      </div>
      {sub ? <p className="mt-1 text-caption text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

/** Percent change vs the previous equal-length window, as a small colored badge. */
export function Trend({
  cur,
  prev,
  tone,
  t,
  pct,
}: {
  cur: number;
  prev: number;
  tone: "cost" | "neutral";
  t: T;
  pct: (n: number) => string;
}) {
  if (!prev) return null;
  const change = (cur - prev) / prev;
  if (Math.abs(change) < 0.005) return null;
  const up = change > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  // For cost, more spend is "bad"; for neutral counts, just hint direction.
  const color = tone === "cost" ? (up ? "text-state-err" : "text-state-done") : "text-muted-foreground";
  return (
    <span className={cn("flex items-center gap-0.5 text-caption font-medium tabular-nums", color)} title={t("vsPrevious")}>
      <Icon className="size-3" />
      {pct(Math.abs(change))}
    </span>
  );
}

/** A list of cost rows, each with a proportional bar showing its share of total. */
export function Breakdown({
  rows,
  total,
  money,
  pct,
  t,
  onSelect,
  selectedKey,
  openHref,
  openLabel,
}: {
  rows: { key: string; label: React.ReactNode; meta?: string; calls: number; cost: number }[];
  total: number;
  money: (n: number) => string;
  pct: (n: number) => string;
  t: T;
  onSelect?: (key: string) => void;
  selectedKey?: string;
  /** Where a row leads beyond this page. Rendered as a link BESIDE the row's
   *  button, never inside it — an anchor nested in a button is neither valid
   *  markup nor reachable by keyboard as its own thing. */
  openHref?: (key: string) => string;
  openLabel?: (key: string) => string;
}) {
  const max = Math.max(...rows.map((r) => r.cost), 0);
  if (rows.length === 0) {
    // Its own sentence: this used to borrow the people-search "Nobody found /
    // try another name", under a heading about projects, on a page with no
    // search box in sight.
    return <EmptyState card icon={BarChart3} title={t("emptyBreakdown")} hint={t("emptyBreakdownHint")} />;
  }
  return (
    <div>
      {rows.map((r, i) => {
        const share = total > 0 ? r.cost / total : 0;
        const selected = selectedKey === r.key;
        const Tag = onSelect ? "button" : "div";
        return (
          <div key={r.key} className={cn("group relative flex items-stretch", i > 0 && "border-t")}>
            <Tag
              {...(onSelect ? { onClick: () => onSelect(r.key), type: "button" as const } : {})}
              className={cn(
                "relative block min-w-0 flex-1 px-3.5 py-2.5 text-left",
                onSelect && "transition-colors hover:bg-fill",
                selected && "bg-fill-strong",
                openHref && "pr-1",
              )}
            >
              {/* Proportional fill behind the row, scaled to the largest spender. */}
              <div
                className="absolute inset-y-0 left-0 bg-primary/[0.07]"
                style={{ width: `${max > 0 ? (r.cost / max) * 100 : 0}%` }}
                aria-hidden
              />
              <div className="relative flex items-center justify-between gap-3 text-meta">
                <div className="flex min-w-0 items-center gap-2">
                  {r.label}
                  {r.meta ? <span className="shrink-0 text-caption text-muted-foreground">· {r.meta}</span> : null}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="hidden text-muted-foreground sm:inline">{t("callsN", { count: r.calls })}</span>
                  <span className="w-10 text-right text-caption tabular-nums text-muted-foreground">{pct(share)}</span>
                  <span className="w-20 text-right font-medium tabular-nums">{money(r.cost)}</span>
                </div>
              </div>
            </Tag>
            {openHref && (
              <Link
                href={openHref(r.key)}
                aria-label={openLabel?.(r.key)}
                title={openLabel?.(r.key)}
                // Dimmed but always present, rather than appearing on hover: an
                // action nobody can see until they happen to point at it is an
                // action most people never find (and no action at all on touch).
                className="flex shrink-0 items-center px-2.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground"
              >
                <ArrowUpRight className="size-4" />
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Inline SVG bar chart of daily cost over the window, with an average reference line. */
export function DailyChart({
  series,
  days,
  dailyAvg,
  money,
  locale,
  t,
}: {
  series: SeriesPoint[];
  days: number;
  dailyAvg: number;
  money: (n: number) => string;
  locale: string;
  t: T;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const buckets = useMemo(() => {
    const byDay = new Map(series.map((s) => [s.day, s]));
    const out: { day: string; cost: number; calls: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const found = byDay.get(key);
      // Cost alone can't separate a quiet day from a cheap one — the call count
      // rides along in the readout.
      out.push({ day: key, cost: Number(found?.cost ?? 0), calls: Number(found?.calls ?? 0) });
    }
    return out;
  }, [series, days]);

  const max = Math.max(...buckets.map((b) => b.cost), 0);
  const active = hover != null ? buckets[hover] : null;
  if (max <= 0) return null;

  const W = 720;
  const H = 120;
  const n = buckets.length;
  const slot = W / n;
  const barW = Math.max(1, slot * 0.62);
  const avgY = H - (dailyAvg / max) * (H - 4);
  const dateFmt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });

  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between">
        <h3 className="text-body font-semibold">{t("dailyTrend")}</h3>
        <span className="text-caption text-muted-foreground">{t("peakDay", { cost: money(max) })}</span>
      </div>
      {/* Pointer x decides the day, so the whole strip is a target — bar-by-bar
          hover meant aiming at a 4px column on a 90-day window, and the browser's
          own <title> tooltip took a second to appear and could not be styled. */}
      <div
        className="relative rounded-card bg-card p-3 shadow-paper"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const ratio = (e.clientX - box.left - 12) / (box.width - 24);
          setHover(Math.max(0, Math.min(n - 1, Math.floor(ratio * n))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" preserveAspectRatio="none" role="img">
          {buckets.map((b, i) => {
            const h = (b.cost / max) * (H - 4);
            return (
              <rect
                key={b.day}
                x={i * slot + (slot - barW) / 2}
                y={H - h}
                width={barW}
                height={h}
                rx={Math.min(2, barW / 2)}
                className={cn("fill-current transition-colors", hover === i ? "text-primary" : "text-primary/70")}
              />
            );
          })}
          {dailyAvg > 0 ? (
            <line
              x1={0}
              x2={W}
              y1={avgY}
              y2={avgY}
              className="stroke-muted-foreground/50"
              strokeWidth={1}
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
        {active && (
          <ChartTooltip pos={n > 1 ? hover! / (n - 1) : 0}>
            <span className="tabular-nums">{money(active.cost)}</span>
            <span className="ml-1.5 tabular-nums text-muted-foreground">{t("callsN", { count: active.calls })}</span>
            <span className="ml-1.5 text-muted-foreground">{dateFmt.format(new Date(active.day))}</span>
          </ChartTooltip>
        )}
        <div className="mt-1.5 flex justify-between text-caption text-muted-foreground">
          <span>{dateFmt.format(new Date(buckets[0].day))}</span>
          <span>{t("avgLine", { cost: money(dailyAvg) })}</span>
          <span>{dateFmt.format(new Date(buckets[buckets.length - 1].day))}</span>
        </div>
      </div>
    </section>
  );
}

/** Format an absolute timestamp as a short relative phrase ("3h ago"). */
export function relativeTime(iso: string, locale: string) {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (Math.abs(min) < 60) return rtf.format(-min, "minute");
  const hr = Math.round(min / 60);
  if (Math.abs(hr) < 24) return rtf.format(-hr, "hour");
  return rtf.format(-Math.round(hr / 24), "day");
}

/** One spend event: who, which model, how many tokens, what it cost, when. */
export function RecentItem({
  row,
  money,
  compact,
  locale,
  t,
  border,
}: {
  row: RecentRow;
  money: (n: number) => string;
  compact: (n: string | number) => string;
  locale: string;
  t: T;
  border: boolean;
}) {
  const who = row.userName || row.userEmail || t("unknownUser");
  const tokens = Number(row.inputTokens) + Number(row.outputTokens);
  return (
    <div className={cn("flex items-center justify-between gap-3 px-3.5 py-2.5 text-meta", border && "border-t")}>
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{who}</span>
        <span className="truncate text-caption text-muted-foreground">
          <span className="font-mono">{row.model}</span> · {t("tokensN", { tokens: compact(tokens) })}
        </span>
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <span className="font-medium tabular-nums">{money(row.cost)}</span>
        <span className="text-caption text-muted-foreground">{relativeTime(row.createdAt, locale)}</span>
      </div>
    </div>
  );
}
