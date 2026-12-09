"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { ConnectorsSection } from "./connectors";
import { SkillsSection } from "./skills";
import { PluginsSection } from "./plugins";
import { CatalogSection } from "./catalog";
import { useInstallCapability, usePlugins } from "./use-plugins";

/** The connector sign-in round-trip lands here with its outcome in the query; say it once
 *  and drop it from the URL, so a reload does not say it again. */
function useSignInResult() {
  const t = useTranslations("settings.connectors");
  useEffect(() => {
    const url = new URL(window.location.href);
    const connected = url.searchParams.get("connected");
    const error = url.searchParams.get("error");
    if (connected) toast.success(t("signedIn", { name: connected }));
    else if (error === "oauth") toast.error(t("signInFailed"));
    if (!connected && !error) return;
    url.searchParams.delete("connected");
    url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [t]);
}

function Plugins({ canInstall }: { canInstall: boolean }) {
  const t = useTranslations("settings.skills");
  const tm = useTranslations("settings.marketplace");
  const plugins = usePlugins();
  return (
    <>
      <PluginsSection mode="personal" title={t("tab.installed")} plugins={plugins} />
      {canInstall && <CatalogSection admin={false} title={tm("catalogTitle")} onInstalled={plugins.reload} />}
    </>
  );
}

/**
 * A person's own connections: their connectors (and the sign-in each needs), their skills,
 * and plugins — the shared ones they can hide for themselves, and the catalogue when the
 * admin lets members install. Plugins for everyone are managed in the admin window, so an
 * admin gets a way there instead of a second copy of that list.
 */
export function PersonalExtensions() {
  const t = useTranslations("settings.skills");
  const tc = useTranslations("settings.connectors");
  const isAdmin = useIsAdmin();
  const cap = useInstallCapability();
  useSignInResult();

  return (
    <>
      <ConnectorsSection mode="personal" title={tc("title")} />
      <SkillsSection mode="personal" title={t("tab.library")} />
      {isAdmin ? (
        <Section title={t("tab.installed")}>
          <Group>
            <SettingRow
              title={t("adminPlugins")}
              hint={t("adminPluginsHint")}
              control={
                <Link href="/admin/connections?tab=plugins" className={buttonVariants({ variant: "fill", size: "dense" })}>
                  {t("openAdmin")}
                </Link>
              }
            />
          </Group>
        </Section>
      ) : (
        cap && <Plugins canInstall={cap.canInstall} />
      )}
    </>
  );
}
