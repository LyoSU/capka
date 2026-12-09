"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Settings, Link2, Brain, Users, BarChart3, Sparkles, Wallet, Lock, Download, CalendarClock, ScrollText, Bot } from "lucide-react";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useBilling } from "@/hooks/use-billing";

type NavItem = { key: string; href: string; icon: typeof Settings; adminOnly?: boolean };
type NavSection = { titleKey: string; items: NavItem[] };

const navSections: NavSection[] = [
  {
    titleKey: "personal",
    items: [
      { key: "general", href: "/settings", icon: Settings },
      // Connections is personal (each user's own provider keys). Visibility is
      // mode-gated below: hidden only when the instance forbids own keys.
      { key: "connections", href: "/settings/connections", icon: Link2 },
      { key: "memory", href: "/settings/memory", icon: Brain },
      { key: "skills", href: "/settings/skills", icon: Sparkles },
      { key: "automations", href: "/settings/automations", icon: CalendarClock },
    ],
  },
  {
    titleKey: "admin",
    items: [
      // Ordered by how often an admin actually goes there: what the agent is, who
      // may use it, what it costs — then the perimeter and the read-only views.
      { key: "agent", href: "/settings/agent", icon: Bot, adminOnly: true },
      // People absorbed the old Authentication page as a tab; Permissions became a
      // tab of Extensions. Both old paths still resolve, as redirects.
      { key: "people", href: "/settings/users", icon: Users, adminOnly: true },
      { key: "billing", href: "/settings/billing", icon: Wallet, adminOnly: true },
      { key: "security", href: "/settings/security", icon: Lock, adminOnly: true },
      { key: "usage", href: "/settings/usage", icon: BarChart3, adminOnly: true },
      { key: "activity", href: "/settings/activity", icon: ScrollText, adminOnly: true },
      { key: "updates", href: "/settings/updates", icon: Download, adminOnly: true },
    ],
  },
];

export function SettingsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const t = useTranslations("settings");
  const isAdmin = useIsAdmin();
  const { billing } = useBilling();
  // Non-admins see Connections only when the instance lets them bring their own
  // key; admins always need it (they configure the shared key there).
  const showConnections = isAdmin || (billing?.ownKeysAllowed ?? false);

  const isVisible = (item: NavItem) => {
    if (item.key === "connections") return showConnections;
    return !item.adminOnly || isAdmin;
  };

  const isActiveItem = (href: string) =>
    href === "/settings" ? pathname === "/settings" : pathname.startsWith(href);

  // Sections with at least one visible item. Non-admins lose the entire admin
  // section, so its header should disappear too.
  const visibleSections = navSections
    .map((section) => ({ ...section, items: section.items.filter(isVisible) }))
    .filter((section) => section.items.length > 0);

  const flatItems = visibleSections.flatMap((section) => section.items);

  return (
    <div className="flex flex-1 flex-col overflow-hidden lg:flex-row">
      {/* Phone and tablet (below lg, where the app sidebar plus a second 240px
          column would leave the page ~200px): the sidebar trigger, then flat horizontal scroll tabs (section
          headers don't fit a single row). No "Settings" title above them: each
          page's own title is the one heading. No search here: the app sidebar's
          search button opens the command palette, which indexes every setting. */}
      <div className="flex items-center gap-1 pl-[max(0.75rem,env(safe-area-inset-left))] pt-3 lg:hidden">
        <SidebarTrigger className="shrink-0 md:hidden" />
        <nav className="flex min-w-0 gap-1 overflow-x-auto px-2 py-2">
          {flatItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-[15px] font-medium transition-micro",
                isActiveItem(item.href)
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-hover hover:text-foreground"
              )}
            >
              <item.icon className="size-5 stroke-[1.7]" />
              {t(`nav.${item.key}`)}
            </Link>
          ))}
        </nav>
      </div>
      {/* Desktop: vertical list, grouped by section. Same row height, radius, type
          size and solid active fill as the app sidebar's menu buttons — it IS a
          sidebar, one level in, and two navigation scales side by side read as two
          different products. */}
      <nav className="hidden w-60 shrink-0 flex-col gap-5 overflow-y-auto p-3 pt-8 lg:flex">
        {visibleSections.map((section) => (
          <div key={section.titleKey} className="flex flex-col gap-0.5">
            <p className="px-3 pb-1.5 text-sm font-medium text-muted-foreground">
              {t(`nav.sections.${section.titleKey}`)}
            </p>
            {section.items.map((item) => {
              const active = isActiveItem(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-11 items-center gap-3 rounded-[14px] px-3 text-[15px] font-medium transition-micro active:scale-[0.99]",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-hover hover:text-foreground"
                  )}
                >
                  <item.icon className="size-5 shrink-0 stroke-[1.7]" />
                  {t(`nav.${item.key}`)}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="flex-1 overflow-y-auto p-4 md:px-10 md:py-8 [scrollbar-gutter:stable]">{children}</div>
    </div>
  );
}
