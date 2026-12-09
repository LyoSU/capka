import { NextIntlClientProvider } from "next-intl";
import { clientMessages, SETTINGS_SCOPE } from "@/i18n/messages";

// The `settings` namespace is half the catalog, and only the settings surfaces read
// it — so it enters here and not in the dashboard layout every chat pays for.
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <NextIntlClientProvider messages={await clientMessages(SETTINGS_SCOPE)}>{children}</NextIntlClientProvider>;
}
