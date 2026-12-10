"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Group, Section, SettingRow } from "@/components/ui/group";

/** What the person told the assistant it may do without asking ("Don't ask me again"
 *  on an approval card), each with a way to take it back. Hidden while empty. */
export function AllowedTools() {
  const t = useTranslations("settings.allowed");
  const locale = useLocale();
  const [rows, setRows] = useState<{ id: string; key: string; createdAt: string | null }[]>([]);
  const load = useCallback(() => {
    fetch("/api/me/allowed").then((r) => (r.ok ? r.json() : null)).then((d) => d && setRows(d.allowed ?? [])).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const revoke = async (id: string) => {
    const r = await fetch(`/api/me/allowed?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) toast.success(t("revoked"));
    else toast.error(t("revokeFailed"));
    load();
  };

  if (rows.length === 0) return null;
  return (
    <Section title={t("title")} description={t("description")}>
      <Group>
        {rows.map((r) => {
          // "notes: search", the card's own wording for the same tool.
          const name = r.key.replace(/^mcp__(.+?)__(.+)$/, "$1: $2");
          return (
            <SettingRow
              key={r.id}
              title={name}
              hint={r.createdAt ? t("since", { date: new Date(r.createdAt).toLocaleDateString(locale, { dateStyle: "medium" }) }) : undefined}
              control={<Button variant="fill" size="dense" aria-label={t("revokeLabel", { name })} onClick={() => revoke(r.id)}>{t("revoke")}</Button>}
            />
          );
        })}
      </Group>
    </Section>
  );
}
