"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import {
  Loader2, UserCog, Puzzle, SlidersHorizontal, ShieldAlert, Dot, History, Lock,
} from "lucide-react";
import { Segmented } from "@/components/ui/segmented";
import { SettingsPage } from "@/components/settings/shell";
import { EmptyState } from "@/components/ui/empty-state";
import { Group } from "@/components/ui/group";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useIsAdmin } from "@/hooks/use-is-admin";

interface Entry {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetKey: string | null;
  detail: Record<string, unknown>;
  createdAt: string | null;
}

type Category = "all" | "people" | "extensions" | "settings" | "security";
const CATEGORIES: Category[] = ["all", "people", "extensions", "settings", "security"];
const PAGE = 50;

// Which coarse group an action belongs to — drives its icon/tint. Mirrors the
// server-side CATEGORY_PREFIXES, but here it's purely presentational.
function groupOf(action: string): Exclude<Category, "all"> {
  if (action.startsWith("user.")) return "people";
  if (action.startsWith("master_key.") || action.startsWith("auth_config.") || action.startsWith("policy.")) return "security";
  if (action.startsWith("settings.") || action.startsWith("billing.")) return "settings";
  return "extensions";
}

const GROUP_ICON: Record<Exclude<Category, "all">, typeof UserCog> = {
  people: UserCog,
  extensions: Puzzle,
  settings: SlidersHorizontal,
  security: ShieldAlert,
};
/* One tint, not four hues. The palette spends colour ONLY on the three things
   that carry a state — error, warning, success — and an audit category is not a
   state: nothing is wrong with a `people` entry. Four categorical hues also made
   this the one screen in the app with a rainbow on it. The categories are already
   distinguished by GROUP_ICON above and by their label, so the badge just needs a
   surface. Kept as a map rather than collapsed to a constant: the shape is what
   lets a future category that IS a state (a blocked action, say) take
   `text-state-err` without unpicking the call site. */
const GROUP_TINT: Record<Exclude<Category, "all">, string> = {
  people: "bg-fill text-muted-foreground",
  extensions: "bg-fill text-muted-foreground",
  settings: "bg-fill text-muted-foreground",
  security: "bg-fill text-muted-foreground",
};

export default function ActivityPage() {
  const t = useTranslations("settings.activity");
  const tp = useTranslations("settings.permissions");
  const locale = useLocale();
  const isAdmin = useIsAdmin();
  const [category, setCategory] = useState<Category>("all");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(async (cat: Category, offset: number) => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (cat !== "all") q.set("category", cat);
    const res = await fetch(`/api/admin/audit?${q}`);
    if (!res.ok) return { entries: [] as Entry[], hasMore: false };
    return (await res.json()) as { entries: Entry[]; hasMore: boolean };
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    fetchPage(category, 0).then((d) => {
      if (cancelled) return;
      setEntries(d.entries);
      setHasMore(d.hasMore);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [isAdmin, category, fetchPage]);

  const loadMore = async () => {
    setLoadingMore(true);
    const d = await fetchPage(category, entries.length);
    setEntries((prev) => [...prev, ...d.entries]);
    setHasMore(d.hasMore);
    setLoadingMore(false);
  };

  if (!isAdmin) {
    return (
      <SettingsPage title={t("title")} description={t("subtitle")} wide>
        <EmptyState card icon={Lock} title={t("adminOnly")} hint={t("adminOnlyHint")} />
      </SettingsPage>
    );
  }

  // ── Human phrasing helpers ──
  const actionLabel = (action: string) =>
    t.has(`actions.${action}` as never) ? t(`actions.${action}` as never) : action;

  // The thing acted on: prefer a stored human name/label (people, collection
  // items, and the localized control title the API resolves), then the collection
  // item, and only fall back to the raw key when nothing better exists.
  const targetLabel = (e: Entry): string | null => {
    const d = e.detail || {};
    return (d.name as string) || (d.label as string) || (d.item as string) || e.targetKey || null;
  };

  // Friendly chips for the values that matter, localized. Unknown detail keys
  // are intentionally not surfaced — the sentence already carries the gist.
  const chips = (e: Entry): string[] => {
    const d = e.detail || {};
    const out: string[] = [];
    if (typeof d.role === "string") out.push(t.has(`role.${d.role}` as never) ? t(`role.${d.role}` as never) : d.role);
    if (typeof d.status === "string") out.push(t.has(`status.${d.status}` as never) ? t(`status.${d.status}` as never) : d.status);
    if (typeof d.effect === "string") out.push(tp(`effect.${d.effect}` as never));
    if (typeof d.mode === "string") out.push(t.has(`mode.${d.mode}` as never) ? t(`mode.${d.mode}` as never) : d.mode);
    if (typeof d.field === "string" && !d.mode) out.push(t.has(`field.${d.field}` as never) ? t(`field.${d.field}` as never) : d.field);
    if (typeof d.scope === "string") out.push(d.scope);
    return out;
  };

  const dayKey = (iso: string | null) => (iso ? iso.slice(0, 10) : "?");
  const dayLabel = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    const today = new Date();
    const yst = new Date(today); yst.setDate(today.getDate() - 1);
    const k = dayKey(iso);
    if (k === dayKey(today.toISOString())) return t("today");
    if (k === dayKey(yst.toISOString())) return t("yesterday");
    return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(d);
  };
  const timeOf = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "";
  const fullTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale) : "");

  // Group the flat list into day buckets, preserving newest-first order.
  const groups: { day: string; label: string; items: Entry[] }[] = [];
  for (const e of entries) {
    const k = dayKey(e.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.day === k) last.items.push(e);
    else groups.push({ day: k, label: dayLabel(e.createdAt), items: [e] });
  }

  return (
    <SettingsPage title={t("title")} description={t("subtitle")} wide>

      <Segmented
        value={category}
        onChange={(c) => { setLoading(true); setCategory(c); }}
        options={CATEGORIES.map((c) => ({ key: c, label: t(`category.${c}`) }))}
      />

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : entries.length === 0 ? (
        <EmptyState card icon={History} title={t("empty")} hint={t("emptyHint")} />
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <div key={g.day} className="space-y-1.5">
              <p className="px-1 text-meta font-medium text-muted-foreground">{g.label}</p>
              <Group>
                {g.items.map((e) => {
                  const grp = groupOf(e.action);
                  const Icon = GROUP_ICON[grp];
                  const target = targetLabel(e);
                  const cs = chips(e);
                  const actor = e.actorName || e.actorEmail || t("systemActor");
                  return (
                    <div key={e.id} className="flex items-start gap-3 py-3.5">
                      <div className={cn("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full", GROUP_TINT[grp])}>
                        <Icon className="size-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-body">
                          {actionLabel(e.action)}
                          {target ? <span className="font-medium"> {target}</span> : null}
                          {cs.map((c) => (
                            <span key={c} className="ml-1.5 rounded-chip bg-fill px-1.5 py-0.5 text-caption text-muted-foreground">{c}</span>
                          ))}
                        </p>
                        <p className="mt-0.5 flex items-center text-meta text-muted-foreground">
                          <span className="truncate">{actor}</span>
                          <Dot className="size-3 shrink-0" />
                          <Hint label={fullTime(e.createdAt)}>
                            <span className="shrink-0">{timeOf(e.createdAt)}</span>
                          </Hint>
                        </p>
                      </div>
                    </div>
                  );
                })}
              </Group>
            </div>
          ))}

          {hasMore && (
            <div className="flex justify-center">
              <Button variant="fill" size="dense" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Loader2 className="animate-spin" />}{t("loadMore")}
              </Button>
            </div>
          )}
        </div>
      )}
    </SettingsPage>
  );
}
