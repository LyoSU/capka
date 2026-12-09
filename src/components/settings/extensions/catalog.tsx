"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download, RefreshCw, Search, Store, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { SettingsSkeleton } from "@/components/settings/shell";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginInstallDialog, type InstallTargetRef } from "@/components/settings/plugin-install-dialog";
import { useSetting } from "@/hooks/use-setting";
import { RowMenu } from "./row-menu";
import { useCatalog, useGithubToken, type CatalogItem, type Marketplace } from "./use-plugins";

/**
 * Where plugins come from. Each connected marketplace is a row; its catalogue opens in a
 * side sheet rather than a second tab level. `admin` adds, refreshes and removes
 * marketplaces and installs for everyone; a member browses and installs for themselves.
 */
export function CatalogSection({ admin, title, onInstalled }: { admin: boolean; title: string; onInstalled: () => void }) {
  const t = useTranslations("settings.marketplace");
  const tRow = useTranslations("settings.skills");
  const c = useCatalog(admin);
  const [url, setUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Marketplace | null>(null);
  const open = c.markets.find((m) => m.id === c.selected) ?? null;

  const add = async () => {
    setAdding(true);
    if (await c.add(url)) setUrl("");
    setAdding(false);
  };

  return (
    <Section title={title}>
      {c.loading ? (
        <SettingsSkeleton rows={1} header={false} />
      ) : (
        <>
          {c.markets.length === 0 && !admin && <EmptyState card icon={Store} title={t("empty")} hint={t("emptyHint")} />}
          {(c.markets.length > 0 || admin) && (
            <Group>
              {c.markets.map((m) => (
                <SettingRow
                  key={m.id}
                  title={m.name}
                  hint={[m.owner, m.pluginCount !== undefined && t("count", { count: m.pluginCount })].filter(Boolean).join(" · ")}
                  control={
                    <div className="flex items-center gap-1">
                      <Button variant="fill" size="dense" onClick={() => c.open(m.id)}>
                        {t("browse")}
                      </Button>
                      {admin && (
                        <RowMenu
                          label={tRow("rowMenu", { name: m.name })}
                          title={m.name}
                          items={[
                            { key: "refresh", icon: <RefreshCw />, label: t("refresh"), onSelect: () => c.refresh(m.id) },
                            { key: "del", icon: <Trash2 />, label: t("remove"), variant: "destructive", onSelect: () => setRemoving(m) },
                          ]}
                        />
                      )}
                    </div>
                  }
                />
              ))}
              {admin && (
                <SettingRow title={t("addTitle")} hint={c.markets.length === 0 ? t("emptyHint") : undefined}>
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void add();
                    }}
                  >
                    <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t("urlPlaceholder")} aria-label={t("addTitle")} />
                    <Button type="submit" variant="fill" disabled={adding || !url.trim()}>
                      {t("add")}
                    </Button>
                  </form>
                </SettingRow>
              )}
            </Group>
          )}
        </>
      )}
      <CatalogSheet market={open} catalog={c} admin={admin} onInstalled={onInstalled} />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => removing && c.remove(removing.id)}
        title={t("removeTitle", { name: removing?.name ?? "" })}
        description={t("removeConfirm")}
        confirmLabel={t("remove")}
      />
    </Section>
  );
}

function CatalogSheet({ market, catalog: c, admin, onInstalled }: { market: Marketplace | null; catalog: ReturnType<typeof useCatalog>; admin: boolean; onInstalled: () => void }) {
  const t = useTranslations("settings.marketplace");
  const [query, setQuery] = useState("");
  const [installing, setInstalling] = useState<InstallTargetRef | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const byCategory = new Map<string, CatalogItem[]>();
  for (const it of c.items) {
    if (q && !`${it.name} ${it.description} ${it.author ?? ""}`.toLowerCase().includes(q)) continue;
    const cat = it.category?.trim() || t("uncategorized");
    byCategory.set(cat, [...(byCategory.get(cat) ?? []), it]);
  }
  const groups = [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  return (
    <Sheet open={!!market} onOpenChange={(o) => !o && (c.open(null), setQuery(""))}>
      <SheetContent side="right" showCloseButton className="gap-4 pt-5">
        <SheetHeader className="pr-16">
          <SheetTitle className="truncate">{market?.name}</SheetTitle>
          <SheetDescription>{admin ? t("subtitle") : t("memberSubtitle")}</SheetDescription>
        </SheetHeader>
        <div className="relative px-4">
          <Search className="pointer-events-none absolute top-1/2 left-8 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} aria-label={t("searchPlaceholder")} className="pl-10" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-4">
          {c.itemsLoading ? (
            <SettingsSkeleton rows={4} header={false} />
          ) : groups.length === 0 ? (
            <EmptyState icon={Search} title={c.items.length ? t("noMatches", { query }) : t("emptyCatalog")} />
          ) : (
            groups.map(([cat, items]) => (
              <Section key={cat} title={groups.length > 1 ? cat : undefined}>
                <Group>
                  {items
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((it) => (
                      <SettingRow
                        key={it.name}
                        title={it.name}
                        leading={<PluginIcon name={it.name} size={36} />}
                        hint={<span className="line-clamp-2">{[it.author && t("by", { author: it.author }), it.description].filter(Boolean).join(" · ")}</span>}
                        warning={it.installable ? undefined : t("unsupportedSource")}
                        control={
                          it.installed ? (
                            admin ? (
                              // Looks like a state; removing from here asks first. Updates still go
                              // through the installed list's review, never a click here.
                              <Button variant="ghost" size="dense" onClick={() => setUninstalling(it.name)}>
                                {t("installedLabel")}
                              </Button>
                            ) : (
                              <StatusPill state="done">{t("installedLabel")}</StatusPill>
                            )
                          ) : (
                            <Button
                              variant="fill"
                              size="dense"
                              disabled={!it.installable}
                              onClick={() => market && setInstalling({ marketplaceId: market.id, pluginName: it.name })}
                            >
                              <Download />
                              {t("install")}
                            </Button>
                          )
                        }
                      />
                    ))}
                </Group>
              </Section>
            ))
          )}
        </div>
        {/* The consent screen owns the whole round trip; the server re-checks the scope. */}
        <PluginInstallDialog
          target={installing}
          scope={admin ? "system" : "user"}
          onClose={() => setInstalling(null)}
          onInstalled={async () => {
            await c.reloadItems();
            onInstalled();
          }}
        />
        <ConfirmDialog
          open={!!uninstalling}
          onOpenChange={(o) => !o && setUninstalling(null)}
          onConfirm={async () => {
            if (!uninstalling) return;
            await c.uninstall(uninstalling);
            onInstalled();
          }}
          title={t("uninstall")}
          description={t("uninstallConfirm", { name: uninstalling ?? "" })}
          confirmLabel={t("uninstall")}
        />
      </SheetContent>
    </Sheet>
  );
}

/** Who may install, and the token installs fetch with. Admin only. */
export function PluginAccessSection({ title }: { title: string }) {
  const t = useTranslations("settings.marketplace");
  const tInst = useTranslations("settings.skills.installed");
  const members = useSetting("members_can_install_plugins", "false");
  const token = useGithubToken();
  const [value, setValue] = useState("");
  const on = members.value === "true";

  const setMembers = async (v: boolean) => {
    members.setValue(v ? "true" : "false");
    if (!(await members.persist(v ? "true" : "false"))) {
      members.setValue(v ? "false" : "true");
      toast.error(tInst("actionFailed"));
    }
  };

  return (
    <Section title={title}>
      <Group>
        <SettingRow
          id="members-install"
          title={tInst("memberInstallTitle")}
          hint={tInst("memberInstallHint")}
          disabled={members.loading}
          onLabelClick={() => setMembers(!on)}
          control={<Switch checked={on} disabled={members.loading} onCheckedChange={setMembers} aria-label={tInst("memberInstallTitle")} />}
        />
        <SettingRow
          id="github-token"
          title={t("tokenTitle")}
          hint={t("tokenHint")}
          control={token.configured ? <StatusPill state="done">{t("tokenConfigured")}</StatusPill> : undefined}
        >
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (value.trim() && (await token.save(value.trim()))) setValue("");
            }}
          >
            <Input type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder={t("tokenPlaceholder")} aria-label={t("tokenTitle")} />
            <Button type="submit" variant="fill" disabled={!value.trim()}>
              {t("tokenSave")}
            </Button>
            {token.configured && (
              <Button type="button" variant="ghost" onClick={token.clear}>
                {t("tokenClear")}
              </Button>
            )}
          </form>
        </SettingRow>
      </Group>
    </Section>
  );
}
