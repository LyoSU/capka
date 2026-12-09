import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentSession } from "@/lib/auth";
import { legacyTarget, PERSONAL, resolveSection } from "@/components/settings/sections";
import { SettingsSheet } from "@/components/settings/settings-sheet";

export type SettingsRouteProps = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function settingsMetadata({ params }: SettingsRouteProps) {
  const section = resolveSection(PERSONAL, (await params).section);
  if (!section) return {};
  const t = await getTranslations("settings.shell.nav");
  return { title: t(section) };
}

/** A personal section, or the new home of an old `/settings/*` URL, or a 404. */
export async function SettingsRoute({ params, searchParams }: SettingsRouteProps) {
  const slug = (await params).section;
  const section = resolveSection(PERSONAL, slug);
  if (section) return <SettingsSheet section={section} root={!slug?.length} />;
  if (slug?.length === 1) {
    const session = await currentSession().catch(() => null);
    const isAdmin = (session?.user as Record<string, unknown> | undefined)?.role === "admin";
    const target = legacyTarget(slug[0], isAdmin, await searchParams);
    if (target) redirect(target);
  }
  notFound();
}
