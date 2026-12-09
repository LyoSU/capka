import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ADMIN, resolveSection } from "@/components/settings/sections";
import { AdminWindow } from "@/components/settings/admin-window";

type Props = { params: Promise<{ section?: string[] }> };

export async function generateMetadata({ params }: Props) {
  const section = resolveSection(ADMIN, (await params).section);
  if (!section) return {};
  const t = await getTranslations("settings.shell.admin.nav");
  return { title: t(section) };
}

export default async function AdminPage({ params }: Props) {
  const slug = (await params).section;
  const section = resolveSection(ADMIN, slug);
  if (!section) notFound();
  return <AdminWindow section={section} root={!slug?.length} />;
}
