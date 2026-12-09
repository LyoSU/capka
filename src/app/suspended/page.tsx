import { getTranslations } from "next-intl/server";
import { AccountStatus } from "@/components/auth/account-status";

export async function generateMetadata() {
  const t = await getTranslations("auth.suspended");
  return { title: t("title") };
}

export default function Page() {
  return <AccountStatus kind="suspended" />;
}
