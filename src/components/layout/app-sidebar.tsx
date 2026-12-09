"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import {
  Settings,
  Archive,
  LogOut,
  Search,
  ChevronsUpDown,
  Monitor,
  Sun,
  Moon,
  MessageCircle,
  Rows2,
} from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { RESIZE_HANDLE_CLASS, shouldExpand, useResizableWidth } from "@/hooks/use-resizable-width";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { buttonVariants } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ClawMark } from "@/components/brand/claw-mark";
import { useTheme } from "@/components/providers";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { ProjectsNav } from "@/components/projects/projects-nav";
import { cn } from "@/lib/utils";
import { useShortcutLabel } from "@/hooks/use-shortcut-label";
import { branchState, useBranchList } from "@/hooks/use-branch-list";

// Up-to-two-letter monogram for the avatar fallback when a user has no photo.
const subscribeNever = () => () => {};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function AppSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("nav");
  const tTheme = useTranslations("theme");
  const { toggleSidebar, state: sidebarState, setOpen: setSidebarOpen, setOpenMobile, openMobile, isMobile } = useSidebar();
  // The nav's expanded width is the reader's to set: chat titles are the one
  // thing in here that has no natural length, and a fixed 18rem truncates most
  // of them. 14–28rem, remembered per browser. Bounds in px because the drag
  // arrives in px; they are 14rem / 18rem / 28rem at the root font size.
  const sidebarResize = useResizableWidth({
    storageKey: "capka.layout.sidebar",
    defaultWidth: 288,
    min: 224,
    maxWidth: () => 448,
    label: t("resizeSidebar"),
    direction: 1,
    // Shoving the handle well past 14rem means "get this out of my way", so it
    // collapses to the icon rail — the same state ⌘B and the header button give.
    onCollapse: () => setSidebarOpen(false),
  });
  // Where a pull on the collapsed rail's edge started, or null when none is in
  // flight. A ref, not state: nothing renders differently until it opens.
  const pullFrom = useRef<number | null>(null);
  const { theme, setTheme } = useTheme();
  const shortcut = useShortcutLabel();
  const { data: session } = authClient.useSession();
  const signOut = useCallback(async () => {
    await authClient.signOut();
    router.push("/login");
  }, [router]);
  // The only list state the nav still needs: does any branch, or the person's own
  // main conversation, wait on them.
  const { chats, mains } = useBranchList();
  const needsYou = chats.filter((c) => branchState(c) === "needs_you").length;
  const mainNeedsYou = mains.some((m) => !m.projectId && branchState(m) === "needs_you");
  const tb = useTranslations("branches");

  // On mobile the sidebar is a full-screen sheet; once the user navigates it must
  // get out of the way.
  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  // Full-screen on mobile → the Back gesture should close the nav, not navigate.
  useBackDismiss(isMobile && openMobile, () => setOpenMobile(false));

  // The session can already be cached on the client when it hydrates, while the
  // server rendered without it: read it only once hydrated, or the name and its
  // initials mismatch the server HTML.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const user = hydrated ? session?.user : undefined;
  const displayName = user?.name || user?.email || t("account");
  const avatarUrl = user?.image;

  return (
    <Sidebar variant="floating" collapsible="icon" width={`${sidebarResize.width}px`} resizing={sidebarResize.dragging}>
      {/* The handle hangs off the floating panel and sits in the middle of the
          12px gap between the panel and the page: an 8px strip 2px past the
          panel's edge, so its hairline lands 6px out. Absolute, off the panel
          itself — glass's backdrop-filter makes the panel the containing block
          even for `fixed`, so a viewport offset would not land where it says. */}
      {sidebarState === "expanded" ? (
        <div
          {...sidebarResize.handleProps}
          className={cn(RESIZE_HANDLE_CLASS, "absolute inset-y-0 -right-2.5")}
        />
      ) : (
        /* Collapsed, the same edge carries the way back. There is no width to
           drag here — the icon rail's width is a state — so this is not a
           separator but a control: pull it right and the nav returns. A drag that
           closes something the user then cannot drag open is half a gesture, and
           the pull threshold is the same overshoot that shut it. Click and Enter
           do it too, for anyone who would rather not drag at all. */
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
            // A press that went nowhere is a click, and a click on the edge of a
            // shut panel means the same thing as pulling it.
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
      <SidebarHeader className="p-2">
        <div className="flex items-center justify-between group-data-[collapsible=icon]:justify-center">
          <div className="flex items-center gap-2">
            <Hint label={sidebarState === "collapsed" && t("expandSidebar")} side="right">
              {/* A button only while it does something: expanded, it is the brand
                  mark and stays out of the tab order. */}
              <button
                type="button"
                aria-label={sidebarState === "collapsed" ? t("expandSidebar") : "Capka"}
                tabIndex={sidebarState === "collapsed" ? undefined : -1}
                onClick={sidebarState === "collapsed" ? toggleSidebar : undefined}
                className={cn("shrink-0 rounded-[9px] transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar", sidebarState === "collapsed" && "hover:opacity-70 cursor-pointer")}
              >
                <span className="flex size-8 items-center justify-center rounded-[9px] bg-primary text-primary-foreground">
                  <ClawMark className="size-4" />
                </span>
              </button>
            </Hint>
            <span className="text-base font-semibold group-data-[collapsible=icon]:hidden">Capka</span>
          </div>
          {/* Search is an icon here, where ChatGPT and Grok keep it, and it opens
              the ⌘K palette: one search, one place. The bordered field this
              replaced was the loudest thing in the panel, louder than the active
              chat, for a control most people reach by keyboard. */}
          <div className="flex items-center gap-0.5 group-data-[collapsible=icon]:hidden">
            <Hint label={`${t("search")} · ${shortcut("K")}`}>
              <button
                type="button"
                aria-label={t("search")}
                onClick={() => window.dispatchEvent(new Event("open-command-palette"))}
                className={cn(buttonVariants({ variant: "ghost", size: "icon-pill" }), "text-muted-foreground hover:bg-hover hover:text-foreground")}
              >
                <Search className="size-5" strokeWidth={1.7} />
              </button>
            </Hint>
            <SidebarTrigger className="text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:stroke-[1.7]" />
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent>
        {/* The two places a person works: their conversation, and the branches it
            spun off. Ink rather than muted, as in the design — these are the
            panel's destinations, not a list to skim. They stay in the icon rail. */}
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu className="gap-1">
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={t("conversation")}
                  className="text-foreground"
                  data-active={pathname === "/" || undefined}
                  render={<Link href="/" />}
                >
                  <MessageCircle />
                  <span className="min-w-0 flex-1 truncate">{t("conversation")}</span>
                  {mainNeedsYou && (
                    <span
                      role="img"
                      aria-label={tb("status.needsYou")}
                      className="size-2 shrink-0 rounded-full bg-state-need group-data-active/menu-button:bg-primary-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-2 group-data-[collapsible=icon]:top-2"
                    />
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={t("branches")}
                  className="text-foreground"
                  data-active={pathname.startsWith("/branches") || pathname.startsWith("/chat") || undefined}
                  render={<Link href="/branches" />}
                >
                  <Rows2 />
                  <span className="min-w-0 flex-1 truncate">{t("branches")}</span>
                  {needsYou > 0 && (
                    <span
                      role="img"
                      aria-label={t("branchesNeedYou", { count: needsYou })}
                      className="size-2 shrink-0 rounded-full bg-state-need group-data-active/menu-button:bg-primary-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:right-2 group-data-[collapsible=icon]:top-2"
                    />
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Hidden, not unmounted, in the icon rail: SidebarContent keeps its
            `flex-1` so the footer stays at the bottom. */}
        <div className="contents group-data-[collapsible=icon]:hidden">
          <ProjectsNav />
        </div>
      </SidebarContent>

      <SidebarFooter className="p-2">
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t("account")}
            className={cn(
              "flex h-11 w-full items-center gap-3 rounded-[14px] px-3 text-left outline-none transition-colors motion-reduce:transition-none",
              "hover:bg-hover focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[popup-open]:bg-hover-strong",
              "group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-11 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0"
            )}
          >
            <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sidebar-accent text-xs font-medium text-foreground">
              {avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatarUrl} alt="" className="size-full object-cover" />
              ) : (
                initials(displayName)
              )}
            </span>
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium group-data-[collapsible=icon]:hidden">
              {displayName}
            </span>
            <ChevronsUpDown className="size-5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" strokeWidth={1.7} />
          </DropdownMenuTrigger>

          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="w-56"
          >
            <DropdownMenuItem
              onClick={() => window.dispatchEvent(new Event("open-command-palette"))}
            >
              <Search />
              {t("search")}
              <DropdownMenuShortcut>{shortcut("K")}</DropdownMenuShortcut>
            </DropdownMenuItem>
            {/* No Projects link here: the sidebar has a Projects section two
                inches up, with the same "all projects" link inside it. */}
            <DropdownMenuItem render={<Link href="/chat/archived" />}>
              <Archive />
              {t("archived")}
            </DropdownMenuItem>

            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {theme === "light" ? (
                  <Sun />
                ) : theme === "dark" ? (
                  <Moon />
                ) : (
                  <Monitor />
                )}
                {t("theme")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44">
                <DropdownMenuRadioGroup
                  value={theme}
                  onValueChange={(value) => setTheme(value as "light" | "dark" | "system")}
                >
                  <DropdownMenuRadioItem value="system">
                    <Monitor />
                    {tTheme("system")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="light">
                    <Sun />
                    {tTheme("light")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">
                    <Moon />
                    {tTheme("dark")}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSeparator />

            <DropdownMenuItem render={<Link href="/settings" />}>
              <Settings />
              {t("settings")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={signOut}>
              <LogOut />
              {t("signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
