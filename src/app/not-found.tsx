import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Compass } from "lucide-react";
import { AuthShell } from "@/components/auth/auth-shell";
import { buttonVariants } from "@/components/ui/button-variants";

/** Root 404: every `notFound()` and any unmatched URL. Inside the root layout, so
 *  theme and i18n apply; the same sheet as the other stops outside the app. */
export default async function NotFound() {
  const t = await getTranslations("errors.notFound");
  return (
    <AuthShell icon={Compass} title={t("title")} description={t("message")}>
      <Link href="/" className={buttonVariants({ className: "w-full" })}>
        {t("home")}
      </Link>
    </AuthShell>
  );
}
