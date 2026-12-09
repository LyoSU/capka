import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { clientMessages, DASHBOARD_SCOPE } from "@/i18n/messages";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { RouteTransition } from "@/components/layout/route-transition";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { CommandPalette } from "@/components/layout/command-palette";
import { OrgChangeBanner, ProviderStatusBanner, UpdateBanner } from "@/components/layout/top-banner";
import { ProjectDialogs } from "@/components/projects/project-settings";
import { TimezoneSync } from "@/components/layout/timezone-sync";
import { ConnectionStatus } from "@/components/layout/connection-status";
import { LaunchIntake } from "@/components/layout/launch-intake";
import { isSetupComplete } from "@/lib/settings";
import { currentSession } from "@/lib/auth";
import { IsAdminProvider } from "@/hooks/use-is-admin";
import { BranchListProvider } from "@/hooks/use-branch-list";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // Setup must finish before any dashboard route is usable. Guarding here (not
  // just at "/") closes the soft dead-end where a signed-in admin navigates
  // straight to /chat mid-wizard and lands on a no-provider-configured error.
  if (!(await isSetupComplete())) {
    redirect("/setup");
  }

  // Approval-gated registration: a signed-in but not-yet-approved account can't
  // reach the app (which would spend the shared key) — park it on /pending.
  const session = await currentSession().catch(() => null);
  const status = session ? (session.user as Record<string, unknown>).status : null;
  // Same session read, so role-gated UI costs nothing extra here — and arrives in
  // the first HTML instead of popping in after a client probe (see useIsAdmin).
  const isAdmin = (session?.user as Record<string, unknown> | undefined)?.role === "admin";
  if (status === "pending") {
    redirect("/pending");
  }
  // Access revoked after approval — park on its own calm screen (never a dead-end
  // app view that would spend the shared key). Server APIs already fail closed.
  if (status === "suspended") {
    redirect("/suspended");
  }

  const t = await getTranslations("common");
  // The layout this person chose on this device (written by SidebarProvider), read
  // here so the first paint already has it: the nav and the branches panel stay
  // closed until opened, and the nav keeps the width it was given.
  const jar = await cookies();
  const navWidth = Number(jar.get("sidebar_width")?.value);

  return (
    // Replaces the root scope rather than extending it — see i18n/messages.ts.
    <NextIntlClientProvider messages={await clientMessages(DASHBOARD_SCOPE)}>
      <IsAdminProvider value={isAdmin}>
        <BranchListProvider>
        <SidebarProvider
          defaultOpen={jar.get("sidebar_state")?.value === "true"}
          defaultWidth={navWidth > 0 ? navWidth : null}
          defaultBranchesOpen={jar.get("branches_state")?.value === "true"}
        >
          {/* Keyboard users skip the navigation and land on the page content. */}
          <a
            href="#main-content"
            className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:left-4 focus-visible:top-4 focus-visible:z-50 focus-visible:rounded-chip focus-visible:bg-primary focus-visible:px-4 focus-visible:py-2 focus-visible:text-meta focus-visible:font-medium focus-visible:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("skipToContent")}
          </a>
          <AppSidebar />
          <SidebarInset id="main-content" tabIndex={-1} className="focus-visible:outline-none">
            <ProviderStatusBanner />
            <UpdateBanner />
            <OrgChangeBanner />
            {/* Crossfade the pane on navigation (desktop only); the nav and the
                banners stay anchored outside it. */}
            <RouteTransition>{children}</RouteTransition>
          </SidebarInset>
          <CommandPalette />
          <ProjectDialogs />
          <TimezoneSync />
          <ConnectionStatus />
          <LaunchIntake />
        </SidebarProvider>
        </BranchListProvider>
      </IsAdminProvider>
    </NextIntlClientProvider>
  );
}
