"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Group, Section, SettingRow } from "@/components/ui/group";
import type { Abilities, AbilityRow } from "@/lib/governance/describe";

/** "What the agent can do": for each connected app, a few plain verbs and whether
 *  each runs, asks every time, or is off — a VIEW of the governance decision a run
 *  makes (GET /api/me/abilities), never a second copy of it. The only thing a person
 *  can change here is to take back their own "don't ask again": it can make the
 *  agent ask more, never less, and an admin rule is never in reach. */
export function AllowedTools() {
  const t = useTranslations("settings.allowed");
  const [data, setData] = useState<Abilities | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    fetch("/api/me/abilities").then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const revoke = async (ids: string[]) => {
    setBusy(true);
    const ok = (await Promise.all(ids.map((id) =>
      fetch(`/api/me/allowed?id=${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => r.ok).catch(() => false),
    ))).every(Boolean);
    if (ok) toast.success(t("revoked"));
    else toast.error(t("revokeFailed"));
    setBusy(false);
    load();
  };

  if (!data) return null;
  const state = (r: AbilityRow) =>
    r.state === "deny" ? t("state.deny")
    : r.state === "allow" ? (r.mine > 0 ? t("state.allowMine") : t("state.allow"))
    : r.mine > 0 ? t("state.askSome", { count: r.mine }) : t("state.ask");
  const on = (v: boolean) => (v ? t("state.allow") : t("state.off"));

  return (
    <>
      {data.apps.map((app, i) => (
        <Section key={app.name} title={t("appTitle", { app: app.name })} description={i === 0 ? t("description") : undefined}>
          <Group>
            {app.rows.map((r) => {
              const verb = t(`verb.${r.verb}`);
              return (
                <SettingRow
                  key={r.verb}
                  title={verb}
                  hint={state(r)}
                  control={r.mine > 0 && (
                    <Button variant="fill" size="dense" disabled={busy} aria-label={t("revokeLabel", { name: `${app.name}: ${verb}` })} onClick={() => revoke(r.ids)}>
                      {t("revoke")}
                    </Button>
                  )}
                />
              );
            })}
          </Group>
        </Section>
      ))}
      {data.stray.length > 0 && (
        <Section title={t("strayTitle")}>
          <Group>
            <SettingRow
              title={t("verb.other")}
              hint={t("state.allowMine")}
              control={<Button variant="fill" size="dense" disabled={busy} aria-label={t("revokeLabel", { name: t("verb.other") })} onClick={() => revoke(data.stray)}>{t("revoke")}</Button>}
            />
          </Group>
        </Section>
      )}
      <Section title={t("builtinTitle")}>
        <Group>
          <SettingRow title={t("builtin.files")} hint={on(data.builtins.files)} />
          <SettingRow title={t("builtin.branches")} hint={on(data.builtins.branches)} />
          <SettingRow title={t("builtin.memory")} hint={on(data.builtins.memory)} />
        </Group>
      </Section>
    </>
  );
}
