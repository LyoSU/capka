import { getTranslations } from "next-intl/server";
import { BranchList } from "@/components/branches/branch-list";

export async function generateMetadata() {
  const t = await getTranslations("branches");
  return { title: t("title") };
}

/** `?project=<id>` narrows the list to one channel; `?view=archive` shows the archive. */
export default async function BranchesPage({ searchParams }: { searchParams: Promise<{ project?: string; view?: string }> }) {
  const { project, view } = await searchParams;
  return <BranchList key={`${project}-${view}`} project={project} archive={view === "archive"} />;
}
