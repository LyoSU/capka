"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { IconButton } from "@/components/ui/button";
import { SheetShell, ShellNav, ShellNavItem } from "@/components/ui/shell";
import { SettingsSkeleton } from "@/components/settings/shell";
import { SectionList } from "@/components/settings/section-list";
import { PERSONAL, personalHref, type PersonalSection } from "@/components/settings/sections";

const loading = () => <SettingsSkeleton header={false} />;
const SECTIONS: Record<PersonalSection, React.ComponentType> = {
  general: dynamic(() => import("@/components/settings/personal/general"), { loading }),
  notifications: dynamic(() => import("@/components/settings/personal/notifications"), { loading }),
  memory: dynamic(() => import("@/components/settings/personal/memory"), { loading }),
  connectors: dynamic(() => import("@/components/settings/personal/connectors"), { loading }),
  automations: dynamic(() => import("@/components/settings/personal/automations"), { loading }),
};

/** The document itself was loaded at /settings, so going back would leave the app. */
function openedCold() {
  const entry = performance.getEntriesByType("navigation")[0];
  return !entry || new URL(entry.name).pathname.startsWith("/settings");
}

/**
 * The person's own settings: a sheet over a quiet backdrop. Moving between sections
 * replaces the history entry, so closing — Escape, the round ✕, the scrim — is one step
 * back to where they were. Loaded cold (a pasted link, a reload) there is nothing in
 * the app to go back to, so closing goes to the conversation.
 *
 * Not an intercepted route over the live conversation: a parallel slot inside the
 * `(dashboard)` group is a slot of the ROOT segment, and under strict route matching
 * it 404s every route outside the group (/login, /admin, /share…).
 *
 * On a phone the bare `/settings` is the list of sections, and each section has a way
 * back to it; from `md` up the glass column is always there and `/settings` is General.
 */
export function SettingsSheet({ section, root }: { section: PersonalSection; root: boolean }) {
  const t = useTranslations("settings.shell");
  const router = useRouter();
  const Section = SECTIONS[section];
  const name = t(`nav.${section}`);

  return (
    <SheetShell
      open
      onOpenChange={(open) => {
        if (open) return;
        if (openedCold()) router.push("/");
        else router.back();
      }}
      title={
        root ? (
          <>
            <span className="md:hidden">{t("title")}</span>
            <span className="max-md:hidden">{name}</span>
          </>
        ) : (
          name
        )
      }
      focusKey={root ? undefined : section}
      back={
        !root && (
          <IconButton label={t("back")} variant="fill" className="md:hidden" onClick={() => router.replace("/settings")}>
            <ChevronLeft />
          </IconButton>
        )
      }
      nav={
        <ShellNav label={t("title")} className="max-md:hidden">
          {PERSONAL.map((s) => (
            <ShellNavItem key={s} href={personalHref(s)} replace active={s === section}>
              {t(`nav.${s}`)}
            </ShellNavItem>
          ))}
        </ShellNav>
      }
    >
      {root && (
        <SectionList replace label={t("title")} items={PERSONAL.map((s) => ({ href: `/settings/${s}`, label: t(`nav.${s}`) }))} />
      )}
      <div className={root ? "flex flex-col gap-4 max-md:hidden" : "flex flex-col gap-4"}>
        <Section />
      </div>
    </SheetShell>
  );
}
