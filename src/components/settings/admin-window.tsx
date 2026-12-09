"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ShellNav, ShellNavItem, WindowShell } from "@/components/ui/shell";
import { SettingsSkeleton } from "@/components/settings/shell";
import { SectionList } from "@/components/settings/section-list";
import { ADMIN, adminHref, type AdminSection } from "@/components/settings/sections";

const loading = () => <SettingsSkeleton header={false} />;
const SECTIONS: Record<AdminSection, React.ComponentType> = {
  overview: dynamic(() => import("@/components/settings/admin/overview"), { loading }),
  models: dynamic(() => import("@/components/settings/admin/models"), { loading }),
  people: dynamic(() => import("@/components/settings/admin/people"), { loading }),
  rules: dynamic(() => import("@/components/settings/admin/rules"), { loading }),
  connections: dynamic(() => import("@/components/settings/admin/connections"), { loading }),
  spending: dynamic(() => import("@/components/settings/admin/spending"), { loading }),
  activity: dynamic(() => import("@/components/settings/admin/activity"), { loading }),
  security: dynamic(() => import("@/components/settings/admin/security"), { loading }),
  updates: dynamic(() => import("@/components/settings/admin/updates"), { loading }),
};

/** Updates lives in the column's footer, as the version line, not as a section row. */
const NAV = ADMIN.filter((s) => s !== "updates");

/** The running version and whether it is the newest, for the column's foot. Same cached
 *  check the update banner reads. */
function useVersionLine() {
  const t = useTranslations("settings.shell.admin");
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/admin/updates")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { current?: string; latest?: string | null; updateAvailable?: boolean } | null) => {
        if (!d?.current) return;
        const version = d.current.replace(/^v/, "");
        setLine(d.updateAvailable && d.latest ? t("versionBehind", { version, latest: d.latest.replace(/^v/, "") }) : t("versionCurrent", { version }));
      })
      .catch(() => {});
  }, [t]);
  return line;
}

/**
 * "Capka administration": a window of its own with a way back to the conversation.
 * On a phone the bare `/admin` is the list of sections and each section links back
 * to it; from `md` up the glass column is always there and `/admin` is the overview.
 */
export function AdminWindow({ section, root }: { section: AdminSection; root: boolean }) {
  const t = useTranslations("settings.shell.admin");
  const version = useVersionLine();
  const Section = SECTIONS[section];
  const name = t(`nav.${section}`);

  return (
    <WindowShell
      backHref="/"
      backLabel={t("back")}
      name={t("name")}
      badge={<Badge variant="solid" className="max-md:hidden">{t("role")}</Badge>}
      title={
        root ? (
          <>
            <span className="md:hidden">{t("name")}</span>
            <span className="max-md:hidden">{name}</span>
          </>
        ) : (
          name
        )
      }
      nav={
        <ShellNav
          label={t("name")}
          className="max-md:hidden"
          footer={
            <Link href={adminHref("updates")} aria-current={section === "updates" ? "page" : undefined} className="hover:text-foreground aria-[current=page]:text-foreground">
              {version ?? t("nav.updates")}
            </Link>
          }
        >
          {NAV.map((s) => (
            <ShellNavItem key={s} href={adminHref(s)} active={s === section}>
              {t(`nav.${s}`)}
            </ShellNavItem>
          ))}
        </ShellNav>
      }
    >
      {root && <SectionList label={t("name")} items={ADMIN.map((s) => ({ href: `/admin/${s}`, label: t(`nav.${s}`) }))} />}
      {!root && (
        <Link href="/admin" className={buttonVariants({ variant: "fill", size: "dense", className: "self-start md:hidden" })}>
          <ChevronLeft />
          {t("sections")}
        </Link>
      )}
      <div className={root ? "flex flex-col gap-4 max-md:hidden" : "flex flex-col gap-4"}>
        <Section />
      </div>
    </WindowShell>
  );
}
