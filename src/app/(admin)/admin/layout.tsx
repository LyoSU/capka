import { notFound, redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { clientMessages, SETTINGS_SCOPE } from "@/i18n/messages";
import { isSetupComplete } from "@/lib/settings";
import { currentSession } from "@/lib/auth";
import { IsAdminProvider } from "@/hooks/use-is-admin";

/**
 * The administration window: a screen of its own, outside the dashboard and its
 * sidebar, so it repeats the dashboard's gates here. Anyone but an active admin gets a
 * plain 404 — the window does not advertise itself to the people it is closed to.
 * The API routes behind it check the role again on every call.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (!(await isSetupComplete())) redirect("/setup");
  const session = await currentSession().catch(() => null);
  const user = session?.user as Record<string, unknown> | undefined;
  if (!user) redirect("/login");
  if (user.status === "pending") redirect("/pending");
  if (user.status === "suspended") redirect("/suspended");
  if (user.role !== "admin") notFound();
  return (
    <NextIntlClientProvider messages={await clientMessages(SETTINGS_SCOPE)}>
      <IsAdminProvider value>{children}</IsAdminProvider>
    </NextIntlClientProvider>
  );
}
