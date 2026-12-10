"use client"

import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { useTranslations } from "next-intl"

import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  Hint,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { PanelLeftIcon, XIcon } from "lucide-react"

// The layout a person chose on this device, in cookies so the server renders it
// on the first paint (the dashboard layout reads them): the nav open or not, its
// width, and the branches panel beside a main conversation open or not.
const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_WIDTH_COOKIE_NAME = "sidebar_width"
const BRANCHES_COOKIE_NAME = "branches_state"
const remember = (name: string, value: string | null) => {
  document.cookie = value === null ? `${name}=; path=/; max-age=0` : `${name}=${value}; path=/; max-age=${60 * 60 * 24 * 365}`
}
// A 248px glass panel inside a 12px margin.
const SIDEBAR_WIDTH = "17rem"
// A glass panel floating 8px off the phone's edges, the page dimmed behind it.
const SIDEBAR_WIDTH_MOBILE = "min(20rem, calc(100dvw - 1rem))"
// 60px: a 44px nav row plus the header/footer's 8px padding each side.
const SIDEBAR_WIDTH_ICON = "3.75rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"

type SidebarContextProps = {
  state: "expanded" | "collapsed"
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
  /** The nav's width as last chosen, in px; null for the default. */
  storedWidth: number | null
  saveWidth: (width: number | null) => void
  /** The branches panel beside a main conversation. Closed unless opened. */
  branchesOpen: boolean
  setBranchesOpen: (open: boolean) => void
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.")
  }

  return context
}

function SidebarProvider({
  defaultOpen = false,
  defaultWidth = null,
  defaultBranchesOpen = false,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  defaultOpen?: boolean
  defaultWidth?: number | null
  defaultBranchesOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobile] = React.useState(false)

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  const [_open, _setOpen] = React.useState(defaultOpen)
  const open = openProp ?? _open
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === "function" ? value(open) : value
      if (setOpenProp) {
        setOpenProp(openState)
      } else {
        _setOpen(openState)
      }

      remember(SIDEBAR_COOKIE_NAME, String(openState))
    },
    [setOpenProp, open]
  )
  const saveWidth = React.useCallback((w: number | null) => remember(SIDEBAR_WIDTH_COOKIE_NAME, w === null ? null : String(Math.round(w))), [])
  const [branchesOpen, _setBranchesOpen] = React.useState(defaultBranchesOpen)
  const setBranchesOpen = React.useCallback((value: boolean) => {
    _setBranchesOpen(value)
    remember(BRANCHES_COOKIE_NAME, String(value))
  }, [])

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open)
  }, [isMobile, setOpen, setOpenMobile])

  // Adds a keyboard shortcut to toggle the sidebar.
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault()
        toggleSidebar()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [toggleSidebar])

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = open ? "expanded" : "collapsed"

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      storedWidth: defaultWidth,
      saveWidth,
      branchesOpen,
      setBranchesOpen,
    }),
    [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar, defaultWidth, saveWidth, branchesOpen, setBranchesOpen]
  )

  return (
    <SidebarContext.Provider value={contextValue}>
      <div
        data-slot="sidebar-wrapper"
        // Closed, the nav leaves a floating button at the top left; a bar that
        // starts there steps right of it (group-data-[nav=collapsed]/sidebar-wrapper).
        data-nav={state}
        style={
          {
            "--sidebar-width": SIDEBAR_WIDTH,
            "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
            ...style,
          } as React.CSSProperties
        }
        className={cn(
          "group/sidebar-wrapper flex h-dvh w-full",
          className
        )}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  className,
  children,
  dir,
  width,
  resizing,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right"
  variant?: "sidebar" | "floating"
  collapsible?: "offcanvas" | "icon" | "none"
  /** The expanded width, when the host lets the user drag it (e.g. "312px").
   *  Overrides the default for this subtree only, so the gap and the fixed
   *  container move together — setting it on the container alone would leave the
   *  gap at the old width and the content would slide under the nav. The icon and
   *  offcanvas widths are untouched: those are states, not preferences. */
  width?: string
  /** True while the user is dragging that width. The open/close width animation
   *  has to stand down for the duration, or every pointer move is chased 200ms
   *  late and the edge rubber-bands behind the cursor. */
  resizing?: boolean
}) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  const t = useTranslations("nav")
  const tc = useTranslations("common")

  if (collapsible === "none") {
    return (
      <div
        data-slot="sidebar"
        className={cn(
          "flex h-full w-(--sidebar-width) flex-col",
          className
        )}
        {...props}
      >
        {children}
      </div>
    )
  }

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          dir={dir}
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          glass
          className="p-0"
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
              width: SIDEBAR_WIDTH_MOBILE,
              maxWidth: "none",
            } as React.CSSProperties
          }
          side={side}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t("sidebarTitle")}</SheetTitle>
            <SheetDescription>{t("sidebarDescription")}</SheetDescription>
          </SheetHeader>
          <SheetClose
            render={
              <Button
                variant="ghost"
                size="icon"
                className="absolute top-2.5 right-2.5 z-10"
              />
            }
          >
            <XIcon />
            <span className="sr-only">{tc("close")}</span>
          </SheetClose>
          <div className="flex h-full w-full flex-col">{children}</div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <div
      className="group peer hidden md:block"
      style={width ? ({ "--sidebar-width": width } as React.CSSProperties) : undefined}
      data-resizing={resizing ? "true" : undefined}
      data-state={state}
      data-collapsible={state === "collapsed" ? collapsible : ""}
      data-variant={variant}
      data-side={side}
      data-slot="sidebar"
    >
      {/* This is what handles the sidebar gap on desktop */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-strong",
          "group-data-[resizing=true]:transition-none",
          "group-data-[collapsible=offcanvas]:w-0",
          "group-data-[side=right]:rotate-180",
          variant === "floating"
            ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(6))+2px)]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)"
        )}
      />
      <div
        data-slot="sidebar-container"
        data-side={side}
        className={cn(
          "group-data-[resizing=true]:transition-none",
          "fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-strong data-[side=left]:left-0 data-[side=left]:group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)] data-[side=right]:right-0 data-[side=right]:group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)] md:flex",
          // Floating stands 12px off the window edge. Collapsed, the
          // panel is the icon width plus 2px, because the glass's 1px edge sits
          // INSIDE its box and the 44px rows need the full icon width within it;
          // the gap above reserves the same sum, so the page also starts 12px
          // past the panel.
          variant === "floating"
            ? "p-3 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(6))+2px)]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
          className
        )}
        // Offcanvas and closed, the panel is off-screen: keep Tab out of it.
        inert={state === "collapsed" && collapsible === "offcanvas"}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          // Floating is navigation over the page, so it is glass. `relative` lets a
          // host hang an edge control (the resize handle) off the panel: glass's
          // backdrop-filter makes this box the containing block for `fixed`
          // descendants anyway, so viewport-relative positioning would be wrong.
          className={cn(
            "relative flex size-full flex-col",
            variant === "floating" ? "glass rounded-panel" : "bg-card"
          )}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

function SidebarTrigger({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar()
  // Primitives in ui/ are normally locale-agnostic, but a hidden name is still
  // text a screen reader reads aloud, and this one said "Toggle Sidebar" in a
  // Ukrainian app.
  const t = useTranslations("nav")

  return (
    <Hint label={t("toggleSidebar")} keys={["mod", SIDEBAR_KEYBOARD_SHORTCUT.toUpperCase()]}>
      <Button
        data-sidebar="trigger"
        data-slot="sidebar-trigger"
        variant="ghost"
        size="icon-dense"
        className={cn("text-muted-foreground [&_svg]:stroke-[1.7]", className)}
        onClick={(event) => {
          onClick?.(event)
          toggleSidebar()
        }}
        {...props}
      >
        <PanelLeftIcon />
      </Button>
    </Hint>
  )
}

function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        // A container: what sits beside a conversation docks by the room left once
        // the nav has taken its share, not by the window's width.
        "@container/inset relative flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-background",
        className
      )}
      {...props}
    />
  )
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      className={cn(
        // `scroll-fade-b` (from tw-animate-css): this pane hides its scrollbar
        // (`no-scrollbar`), so a long chat list had NO signal at all that it
        // continued — it just stopped mid-row at the pane edge. The utility is
        // scroll-timeline driven, so the fade shows only while there IS more below
        // and clears at the end; no compensating padding is needed and the last row
        // never sits permanently dimmed. Off in icon mode, where nothing scrolls.
        "no-scrollbar scroll-fade-b flex min-h-0 flex-1 flex-col gap-0 overflow-auto group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:[mask-image:none]",
        className
      )}
      {...props}
    />
  )
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col p-2", className)}
      {...props}
    />
  )
}

function SidebarGroupLabel({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div"> & React.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "flex h-dense shrink-0 items-center rounded-row px-3 text-caption font-medium text-faint outline-hidden transition-[margin,opacity] duration-200 ease-strong group-data-[collapsible=icon]:-mt-9 group-data-[collapsible=icon]:opacity-0 [&>svg]:size-4 [&>svg]:shrink-0",
          className
        ),
      },
      props
    ),
    render,
    state: {
      slot: "sidebar-group-label",
      sidebar: "group-label",
    },
  })
}

function SidebarGroupContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full text-ui", className)}
      {...props}
    />
  )
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn("flex w-full min-w-0 flex-col gap-0", className)}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  )
}

/** A nav row: 44px, 14px corner, 15px/500 ink at rest, the fill on hover, solid
 *  ink when current. The row reserves room for its ⋯ only while that can show,
 *  so at rest a long title gets the full width. */
const sidebarMenuButton =
  "peer/menu-button group/menu-button flex h-control w-full items-center gap-3 overflow-hidden rounded-row px-3 text-left text-ui font-medium text-foreground outline-offset-[-2px] transition-[width,height,padding,background-color,color] duration-150 ease-strong motion-reduce:transition-none max-sm:not-pointer-coarse:group-has-data-[sidebar=menu-action]/menu-item:pr-9 sm:group-hover/menu-item:pr-9 sm:group-focus-within/menu-item:pr-9 sm:group-has-data-[popup-open]/menu-item:pr-9 group-data-[collapsible=icon]:size-11! group-data-[collapsible=icon]:p-3! hover:bg-fill active:bg-fill-strong disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-open:hover:bg-fill data-active:bg-primary data-active:text-primary-foreground data-active:hover:bg-primary data-active:active:bg-primary data-active:[&_svg]:text-current [&_svg:not([class*='size-'])]:size-5 [&_svg]:shrink-0 [&_svg]:stroke-[1.7] [&_svg]:text-muted-foreground [&>span:last-child]:truncate"

function SidebarMenuButton({
  render,
  isActive = false,
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<"button"> &
  React.ComponentProps<"button"> & {
    isActive?: boolean
    tooltip?: string | React.ComponentProps<typeof TooltipContent>
  }) {
  const { isMobile, state } = useSidebar()
  const comp = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        className: cn(sidebarMenuButton, className),
      },
      props
    ),
    render: !tooltip ? render : <TooltipTrigger render={render} />,
    state: {
      slot: "sidebar-menu-button",
      sidebar: "menu-button",
      active: isActive,
    },
  })

  if (!tooltip) {
    return comp
  }

  if (typeof tooltip === "string") {
    tooltip = {
      children: tooltip,
    }
  }

  return (
    <Tooltip>
      {comp}
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isMobile}
        {...tooltip}
      />
    </Tooltip>
  )
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
}
