import { getTranslations } from "next-intl/server";
import { BranchList } from "@/components/branches/branch-list";

export async function generateMetadata() {
  const t = await getTranslations("branches");
  return { title: t("title") };
}

export default function BranchesPage() {
  return <BranchList />;
}
