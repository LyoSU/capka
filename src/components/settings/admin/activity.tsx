"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { SettingsSkeleton } from "@/components/settings/shell";
import { useJson } from "@/components/settings/admin/use-json";

interface Entry {
  id: string;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  targetKey: string | null;
  detail: Record<string, unknown>;
  createdAt: string | null;
}
type Page = { entries: Entry[]; hasMore: boolean };

const CATEGORIES = ["all", "people", "extensions", "settings", "security"] as const;
type Category = (typeof CATEGORIES)[number];
const PAGE = 50;

const pageUrl = (cat: Category, offset: number) =>
  `/api/admin/audit?${new URLSearchParams({ limit: String(PAGE), offset: String(offset), ...(cat === "all" ? {} : { category: cat }) })}`;

/** The log: who changed what, newest first, one day per group. */
export default function Activity() {
  const t = useTranslations("settings.activity");
  const tp = useTranslations("settings.permissions");
  const locale = useLocale();
  const [category, setCategory] = useState<Category>("all");
  const first = useJson<Page>(pageUrl(category, 0));
  // Older pages appended by "Show more"; reset whenever the category changes.
  const [more, setMore] = useState<{ category: Category; entries: Entry[]; hasMore: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const extra = more?.category === category ? more : null;
  const entries = [...(first.data?.entries ?? []), ...(extra?.entries ?? [])];
  const hasMore = extra ? extra.hasMore : !!first.data?.hasMore;

  const loadMore = async () => {
    setLoadingMore(true);
    const d: Page = await fetch(pageUrl(category, entries.length))
      .then((r) => (r.ok ? r.json() : { entries: [], hasMore: false }))
      .catch(() => ({ entries: [], hasMore: false }));
    setMore({ category, entries: [...(extra?.entries ?? []), ...d.entries], hasMore: d.hasMore });
    setLoadingMore(false);
  };

  const known = (ns: string, v: unknown) =>
    typeof v === "string" ? (t.has(`${ns}.${v}` as never) ? t(`${ns}.${v}` as never) : v) : null;
  const sentence = (e: Entry) => {
    const d = e.detail || {};
    const target = (d.name as string) || (d.label as string) || (d.item as string) || (e.action.startsWith("settings.") ? "" : e.targetKey?.replace(/^mcp__(.+?)__(.+)$/, "$1: $2"));
    const label = t.has(`actions.${e.action}` as never) ? t(`actions.${e.action}` as never) : e.action;
    const extras = [
      known("role", d.role),
      known("status", d.status),
      typeof d.effect === "string" ? tp(`effect.${d.effect}` as never) : null,
      known("mode", d.mode),
      d.mode ? null : known("field", d.field),
      known("scope", d.scope),
    ].filter(Boolean);
    return [label, target].filter(Boolean).join(" ") + (extras.length ? ` · ${extras.join(", ")}` : "");
  };

  const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  const dayLabel = (iso: string | null) => {
    if (!iso) return "";
    if (day(iso) === day(today.toISOString())) return t("today");
    if (day(iso) === day(yesterday.toISOString())) return t("yesterday");
    return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));
  };
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });

  const groups: { day: string; items: Entry[] }[] = [];
  for (const e of entries) {
    const last = groups.at(-1);
    if (last && last.day === day(e.createdAt)) last.items.push(e);
    else groups.push({ day: day(e.createdAt), items: [e] });
  }

  return (
    <>
      <Segmented
        value={category}
        onChange={setCategory}
        label={t("title")}
        className="self-start"
        options={CATEGORIES.map((c) => ({ key: c, label: t(`category.${c}`) }))}
      />
      {first.data === undefined ? (
        <SettingsSkeleton header={false} rows={4} />
      ) : entries.length === 0 ? (
        <EmptyState card icon={History} title={t("empty")} hint={t("emptyHint")} />
      ) : (
        <>
          {groups.map((g) => (
            <Section key={g.day} title={dayLabel(g.items[0].createdAt)}>
              <Group>
                {g.items.map((e) => (
                  <SettingRow
                    key={e.id}
                    title={sentence(e)}
                    hint={`${e.actorName || e.actorEmail || t("systemActor")} · ${e.createdAt ? time.format(new Date(e.createdAt)) : ""}`}
                  />
                ))}
              </Group>
            </Section>
          ))}
          {hasMore && (
            <Button variant="fill" className="self-center" onClick={loadMore} disabled={loadingMore}>
              {t("loadMore")}
            </Button>
          )}
        </>
      )}
    </>
  );
}
