"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { File, LogOut, Monitor, Moon, MoreHorizontal, MessageCircle, Rows2, Search, Settings, ShieldCheck, Sun } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { RESIZE_HANDLE_CLASS, shouldExpand, useResizableWidth } from "@/hooks/use-resizable-width";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { IconButton } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ClawMark } from "@/components/brand/claw-mark";
import { useTheme } from "@/components/providers";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { Hint } from "@/components/ui/tooltip";
import { branchState, useBranchList } from "@/hooks/use-branch-list";
import { NavMark, ProjectsNav } from "@/components/projects/projects-nav";
import { cn } from "@/lib/utils";

const subscribeNever = () => () => {};
const openPalette = () => window.dispatchEvent(new Event("open-command-palette"));
const openFiles = () => window.dispatchEvent(new Event("open-files"));
const THEMES = [["system", Monitor], ["light", Sun], ["dark", Moon]] as const;

/** Up to two letters for the avatar when a person has no photo. */
function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length ? (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase() : "?";
}

/** The person's own menu at the foot of the nav: settings, the admin window for
 *  admins, theme, sign out. */
function AccountMenu() {
  const t = useTranslations("nav");
  const tTheme = useTranslations("theme");
  const router = useRouter();
  const isAdmin = useIsAdmin();
  const { theme, setTheme } = useTheme();
  const { data: session } = authClient.useSession();
  // The session can be cached on the client before the server knew it: read it
  // only once hydrated, or the name mismatches the server HTML.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const user = hydrated ? session?.user : undefined;
  const name = user?.name || user?.email || t("account");
  const ThemeIcon = THEMES.find(([k]) => k === theme)?.[1] ?? Monitor;

  return (
    <DropdownMenu>
      <SidebarMenuButton render={<DropdownMenuTrigger />} aria-label={t("account")} tooltip={name} className="data-popup-open:bg-fill-strong">
        <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-full bg-fill text-caption font-semibold text-foreground group-data-[collapsible=icon]:-m-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {user?.image ? <img src={user.image} alt="" className="size-full object-cover" /> : initials(name)}
        </span>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <MoreHorizontal className="text-faint" />
      </SidebarMenuButton>
      {/* As wide as the row it opens from, so it never overhangs the sidebar's edge. */}
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-(--anchor-width) min-w-56">
        <DropdownMenuItem render={<Link href="/settings" />}>
          <Settings />
          {t("settings")}
        </DropdownMenuItem>
        {isAdmin && (
          <DropdownMenuItem render={<Link href="/admin" />}>
            <ShieldCheck />
            {t("admin")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ThemeIcon />
            {t("theme")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-44">
            <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as (typeof THEMES)[number][0])}>
              {THEMES.map(([key, Icon]) => (
                <DropdownMenuRadioItem key={key} value={key}>
                  <Icon />
                  {tTheme(key)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onClick={async () => {
            await authClient.signOut();
            router.push("/login");
          }}
        >
          <LogOut />
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The app's navigation (Main): one glass panel — the conversation and its
 *  branches on top, projects as channels below, the person at the foot. Collapses
 *  to an icon rail (⌘B); on a phone it is a glass sheet. */
export function AppSidebar() {
  const pathname = usePathname();
  const t = useTranslations("nav");
  const { toggleSidebar, state, setOpen: setSidebarOpen, setOpenMobile, openMobile, isMobile } = useSidebar();
  const collapsed = state === "collapsed";
  // The nav's width is the reader's to set (long channel names): 14–28rem,
  // remembered per browser. Shoving it well past the minimum collapses it.
  const sidebarResize = useResizableWidth({
    storageKey: "capka.layout.sidebar",
    defaultWidth: 272,
    min: 224,
    maxWidth: () => 448,
    label: t("resizeSidebar"),
    direction: 1,
    onCollapse: () => setSidebarOpen(false),
  });
  // Where a pull on the collapsed rail's edge started, or null.
  const pullFrom = useRef<number | null>(null);
  const { chats, mains } = useBranchList();
  const needsYou = chats.filter((c) => branchState(c) === "needs_you").length;
  const mainNeedsYou = mains.some((m) => !m.projectId && branchState(m) === "needs_you");
  const tb = useTranslations("branches.status");
  const tf = useTranslations("conversation.header");

  // On a phone the nav is a sheet: navigating, or Back, puts it away.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  useBackDismiss(isMobile && openMobile, () => setOpenMobile(false));

  return (
    <Sidebar variant="floating" collapsible="icon" width={`${sidebarResize.width}px`} resizing={sidebarResize.dragging}>
      {/* The handle hangs off the panel into the 12px gap beside it. Absolute on
          the panel: glass's backdrop-filter makes the panel the containing block. */}
      {!collapsed ? (
        <div {...sidebarResize.handleProps} className={cn(RESIZE_HANDLE_CLASS, "absolute inset-y-0 -right-2.5")} />
      ) : (
        /* Collapsed, the same edge brings the nav back: pull it, click it, or press
           Enter on it. */
        <div
          role="button"
          tabIndex={0}
          aria-label={t("expandSidebar")}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            pullFrom.current = e.clientX;
          }}
          onPointerMove={(e) => {
            if (pullFrom.current !== null && shouldExpand(e.clientX - pullFrom.current)) {
              pullFrom.current = null;
              setSidebarOpen(true);
            }
          }}
          onPointerUp={(e) => {
            const from = pullFrom.current;
            pullFrom.current = null;
            e.currentTarget.releasePointerCapture?.(e.pointerId);
            if (from !== null && Math.abs(e.clientX - from) < 4) setSidebarOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
              e.preventDefault();
              setSidebarOpen(true);
            }
          }}
          className={cn(RESIZE_HANDLE_CLASS, "absolute inset-y-0 -right-2.5")}
        />
      )}

      <SidebarHeader className={cn("flex-row items-center gap-2.5 pt-3 pr-2 pl-3.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2", isMobile && "pr-14")}>
        {/* The mark is the way back open from the rail; expanded it is only the brand.
            On a phone the sheet's own close sits top-right, so search moves in. */}
        {collapsed ? (
          <IconButton label={t("expandSidebar")} onClick={toggleSidebar} className="bg-primary text-primary-foreground hover:bg-primary">
            <ClawMark className="size-4" />
          </IconButton>
        ) : (
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-chip bg-primary text-primary-foreground">
            <ClawMark className="size-4" />
          </span>
        )}
        <span className="flex-1 text-read font-semibold group-data-[collapsible=icon]:hidden">Capka</span>
        <div className="flex items-center group-data-[collapsible=icon]:hidden">
          <Hint label={t("search")} keys={["mod", "K"]}>
            <IconButton label={t("search")} hint={false} onClick={openPalette}>
              <Search />
            </IconButton>
          </Hint>
          {!isMobile && <SidebarTrigger className="size-control" />}
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="pb-0">
          <SidebarMenu className="gap-1">
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={t("conversation")} data-active={pathname === "/" || undefined} render={<Link href="/" />}>
                <MessageCircle />
                <span className="min-w-0 flex-1 truncate">{t("conversation")}</span>
                <NavMark need={mainNeedsYou} label={tb("needsYou")} />
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={t("branches")}
                // A branch's own page is inside "Branches".
                data-active={pathname.startsWith("/branches") || pathname.startsWith("/chat/") || undefined}
                render={<Link href="/branches" />}
              >
                <Rows2 />
                <span className="min-w-0 flex-1 truncate">{t("branches")}</span>
                <NavMark need={needsYou > 0} label={t("branchesNeedYou", { count: needsYou })} />
              </SidebarMenuButton>
            </SidebarMenuItem>
            {/* A phone's bar has no room for a conversation's files (Phone mockup):
                they open from here, over the conversation the drawer came from. */}
            {isMobile && (pathname === "/" || /^\/projects\/[^/]+$/.test(pathname)) && (
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => { setOpenMobile(false); openFiles(); }} aria-haspopup="dialog">
                  <File />
                  <span className="min-w-0 flex-1 truncate">{tf("files")}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
        <ProjectsNav />
      </SidebarContent>

      <SidebarFooter className="p-2.5">
        <SidebarMenu>
          <SidebarMenuItem>
            <AccountMenu />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
