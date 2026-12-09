import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { clientMessages, SETUP_SCOPE } from "@/i18n/messages";

// Named here rather than on the page below because this group holds exactly one
// route, and the wizard's own page has no title of its own to state.
export async function generateMetadata() {
  const t = await getTranslations("setup");
  return { title: t("title") };
}

// Adds the one namespace the wizard needs to the signed-out scope; the sheet itself
// (AuthShell) owns the viewport.
export default async function SetupLayout({ children }: { children: React.ReactNode }) {
  return <NextIntlClientProvider messages={await clientMessages(SETUP_SCOPE)}>{children}</NextIntlClientProvider>;
}
