"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Segmented } from "@/components/ui/segmented";
import { ConnectorsSection } from "@/components/settings/extensions/connectors";
import { SkillsSection } from "@/components/settings/extensions/skills";
import { PluginsSection } from "@/components/settings/extensions/plugins";
import { CatalogSection, PluginAccessSection } from "@/components/settings/extensions/catalog";
import { PermissionsSection } from "@/components/settings/extensions/permissions";
import { usePlugins } from "@/components/settings/extensions/use-plugins";

const TABS = ["skills", "connectors", "plugins", "permissions"] as const;
type Tab = (typeof TABS)[number];

function Plugins() {
  const t = useTranslations("settings.skills");
  const tm = useTranslations("settings.marketplace");
  const plugins = usePlugins();
  return (
    <>
      <PluginsSection mode="admin" title={t("installedTitle")} plugins={plugins} />
      <CatalogSection admin title={tm("catalogTitle")} onInstalled={plugins.reload} />
      <PluginAccessSection title={tm("accessTitle")} />
    </>
  );
}

/**
 * What the assistant can reach beyond itself, for the whole organisation: skills,
 * connectors, plugins and who may use which. One level of tabs, kept in `?tab=` so old
 * links (`?tab=plugins`, `?tab=permissions`) and a reload land on the same one.
 */
export default function AdminConnections() {
  const t = useTranslations("settings.skills");
  const tc = useTranslations("settings.connectors");
  const router = useRouter();
  const pathname = usePathname();
  const param = useSearchParams().get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(param ?? "") ? (param as Tab) : "skills";
  const labels: Record<Tab, string> = { skills: t("tab.library"), connectors: t("tab.connectors"), plugins: t("tab.installed"), permissions: t("tab.permissions") };

  return (
    <>
      <Segmented
        label={t("tabsLabel")}
        className="self-start"
        value={tab}
        onChange={(next) => router.replace(next === "skills" ? pathname : `${pathname}?tab=${next}`, { scroll: false })}
        options={TABS.map((key) => ({ key, label: labels[key] }))}
      />
      {tab === "skills" && <SkillsSection mode="admin" description={t("libraryHint")} />}
      {tab === "connectors" && <ConnectorsSection mode="admin" description={tc("subtitle")} />}
      {tab === "plugins" && <Plugins />}
      {tab === "permissions" && <PermissionsSection />}
      <p className="px-4 text-meta text-muted-foreground">{t("chatHint")}</p>
    </>
  );
}
