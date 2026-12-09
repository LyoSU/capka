"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, LogIn, Package, RefreshCw, RotateCw, Trash2 } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  ConfirmDialog,
} from "@/components/ui/alert-dialog";
import { phoneSheet } from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import { SettingsSkeleton } from "@/components/settings/shell";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginReviewPanel } from "@/components/settings/plugin-review";
import { RowMenu } from "./row-menu";
import { startSignIn } from "./connector-form";
import { usePlugins, type InstalledPlugin } from "./use-plugins";
import type { Mode } from "./use-connectors";

type Plugins = ReturnType<typeof usePlugins>;

/**
 * Installed plugins, each one row: what it is, how much it adds, and one switch. Managing
 * it (switch, update, remove) is an admin's for an org-wide install and the owner's for a
 * personal one; anyone else may only hide a shared plugin for themselves.
 */
export function PluginsSection({ mode, title, plugins: p }: { mode: Mode; title?: string; plugins: Plugins }) {
  const t = useTranslations("settings.skills.installed");
  const tState = useTranslations("settings.skills.installed.state");
  const tReach = useTranslations("settings.skills");
  const [removing, setRemoving] = useState<InstalledPlugin | null>(null);

  // Exhaustive on purpose: a fourth state cannot join the union without a label here.
  const stateLabel: Record<InstalledPlugin["enabledState"], string> = { on: tState("on"), off: tState("off"), mixed: tState("mixed") };

  return (
    <Section title={title}>
      {p.loading ? (
        <SettingsSkeleton rows={2} header={false} />
      ) : p.plugins.length === 0 ? (
        <EmptyState card icon={Package} title={t("empty")} hint={t("emptyHint")} />
      ) : (
        <Group>
          {p.plugins.map((pl) => {
            const name = pl.displayName || pl.pluginName;
            const manage = mode === "admin" || pl.mine;
            const failed = pl.applyState?.status === "failed";
            const applying = pl.applyState?.status === "applying";
            const busy = p.busy === pl.id || applying;
            const logins = pl.connectors.filter((c) => c.enabled && p.health[c.id]?.status === "needs_login");
            return (
              <SettingRow
                key={pl.id}
                title={name}
                leading={<PluginIcon name={name} size={40} />}
                hint={[
                  pl.version && `v${pl.version}`,
                  pl.author && t("by", { author: pl.author }),
                  t("counts", { skills: pl.skills.length, connectors: pl.connectors.length }),
                  pl.scope === "system" ? tReach("reach.shared") : tReach("reach.personal"),
                  pl.enabledState === "mixed" && stateLabel.mixed,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                // Before anything else, because it explains why the rest of the row is inert: an
                // install that did not finish is hidden from every run.
                warning={
                  failed
                    ? tState("needsAttentionBody")
                    : applying
                      ? tState("applyingBody")
                      : logins.length
                        ? `${t("status.needsLogin")}: ${logins.map((c) => c.name).join(", ")}`
                        : pl.notes.join(" ") || undefined
                }
                control={
                  <div className="flex items-center gap-1">
                    {manage ? (
                      <Switch checked={pl.enabledState !== "off"} disabled={busy} onCheckedChange={(v) => p.setEnabled(pl, v)} aria-label={tReach("toggleAria", { name })} />
                    ) : (
                      pl.scope === "system" && <Switch checked={!pl.mutedByMe} disabled={busy} onCheckedChange={(v) => p.setMuted(pl, !v)} aria-label={t("hideForMe")} />
                    )}
                    <RowMenu
                      label={tReach("rowMenu", { name })}
                      title={name}
                      items={[
                        ...logins.map((c) => ({ key: `in-${c.id}`, icon: <LogIn />, label: `${t("signIn")}: ${c.name}`, onSelect: () => startSignIn(c.id) })),
                        { key: "retry", icon: <RotateCw />, label: tState("reviewAndRetry"), onSelect: () => p.checkUpdate(pl), hidden: !manage || !failed, disabled: busy },
                        { key: "update", icon: <RefreshCw />, label: t("update"), onSelect: () => p.checkUpdate(pl), hidden: !manage || failed, disabled: busy },
                        { key: "del", icon: <Trash2 />, label: t("uninstall"), variant: "destructive" as const, onSelect: () => setRemoving(pl), hidden: !manage, disabled: busy },
                      ]}
                    />
                  </div>
                }
              />
            );
          })}
        </Group>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => removing && p.uninstall(removing)}
        title={t("uninstall")}
        description={t("uninstallConfirm", { name: removing ? removing.displayName || removing.pluginName : "" })}
        confirmLabel={t("uninstall")}
      />
      <UpgradeDialog plugins={p} />
    </Section>
  );
}

/**
 * The update review. What the update will be able to REACH comes first, because it is the
 * thing consented to; the author's files sit folded underneath as provenance. Apply stays
 * disabled until that review is loaded and applicable — an Apply that can fire before the
 * panel renders is not a gate.
 */
function UpgradeDialog({ plugins: p }: { plugins: Plugins }) {
  const t = useTranslations("settings.skills.installed");
  const u = p.upgrade;
  return (
    <AlertDialog open={!!u} onOpenChange={(o) => !o && p.closeUpgrade()}>
      <AlertDialogContent className={phoneSheet}>
        {u && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("reviewTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("reviewDesc", {
                  name: u.plugin.displayName || u.plugin.pluginName,
                  from: u.preview.fromSha ? `#${u.preview.fromSha.slice(0, 7)}` : "—",
                  to: `#${u.preview.to.sha.slice(0, 7)}`,
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {u.derived ? (
              <PluginReviewPanel review={u.derived.review} policies={u.derived.policies} dispositions={u.dispositions} onDisposition={p.setDisposition} />
            ) : (
              <p className={u.preview.touchesConnectors ? "text-meta text-state-need" : "text-meta text-muted-foreground"}>
                {u.preview.touchesConnectors ? t("reviewConnectorsWarning") : t("reviewLoading")}
              </p>
            )}
            {(u.preview.diff || u.preview.to.message) && (
              <Collapsible>
                <CollapsibleTrigger className="flex min-h-control w-full items-center gap-2 text-left text-meta text-muted-foreground hover:text-foreground [&[data-panel-open]>svg]:rotate-180">
                  <ChevronDown className="size-4 shrink-0 transition-transform" />
                  <span className="flex-1">{t("diffTitle")}</span>
                  {u.preview.diff && (
                    <span className="tabular-nums">
                      {t("reviewChanges", { added: u.preview.diff.added.length, removed: u.preview.diff.removed.length, modified: u.preview.diff.modified.length })}
                    </span>
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="flex max-h-56 flex-col gap-2 overflow-y-auto pt-1">
                  {u.preview.to.message && <p className="text-caption text-muted-foreground">{u.preview.to.message}</p>}
                  {u.preview.diff && (
                    <>
                      <FileList label={t("diffAdded")} paths={u.preview.diff.added} />
                      <FileList label={t("diffModified")} paths={u.preview.diff.modified} />
                      <FileList label={t("diffRemoved")} paths={u.preview.diff.removed} />
                    </>
                  )}
                </CollapsibleContent>
              </Collapsible>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
              <AlertDialogAction disabled={!u.derived || u.derived.review.gate === "cannot_apply"} onClick={p.applyUpdate}>
                {t("reviewApply")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One group of the author's file changes. Paths, not a patch; capped, because a plugin
 *  that restructured its tree can return thousands and the count already stands above. */
function FileList({ label, paths }: { label: string; paths: string[] }) {
  const t = useTranslations("settings.skills.installed");
  if (!paths.length) return null;
  return (
    <div>
      <p className="text-caption font-medium text-muted-foreground">{label}</p>
      <ul>
        {paths.slice(0, 50).map((path) => (
          <li key={path} className="font-mono text-caption break-all text-muted-foreground">
            {path}
          </li>
        ))}
      </ul>
      {paths.length > 50 && <p className="text-caption text-muted-foreground">{t("diffMore", { count: paths.length - 50 })}</p>}
    </div>
  );
}
