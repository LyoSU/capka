import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { Sidebar, SidebarProvider, isSidebarShortcut } from "../sidebar";
import { mainPlace, scrim } from "../dialog";
import { RESIZE_HANDLE_CLASS } from "@/hooks/use-resizable-width";
import en from "../../../../messages/en.json";

const z = (cls: string) => [...cls.matchAll(/(?:^|\s)z-(\d+)/g)].map((m) => Number(m[1]));

describe("a modal over the page", () => {
  it("covers the whole window above the nav, its resize handle and the expand button", () => {
    expect(scrim).toMatch(/(^|\s)fixed inset-0(\s|$)/);
    const [scrimZ] = z(scrim);
    const nav = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en}>
        <SidebarProvider defaultOpen>
          <Sidebar variant="floating" collapsible="offcanvas">
            <button>Search</button>
          </Sidebar>
        </SidebarProvider>
      </NextIntlClientProvider>,
    );
    const expand = /data-slot="sidebar-expand"[\s\S]*?className="([^"]*)"/.exec(readFileSync("src/components/layout/app-sidebar.tsx", "utf8"))![1];
    const below = [...z(nav), ...z(RESIZE_HANDLE_CLASS), ...z(expand)];
    expect(below.length).toBeGreaterThanOrEqual(3);
    for (const n of below) expect(scrimZ).toBeGreaterThan(n);
  });

  it("beside the nav still covers it, undimmed, from the nav's live edge", () => {
    const place = mainPlace(390);
    // No `left`: the scrim spans the window, so nothing under the nav can be pressed.
    expect(place.backdrop).not.toHaveProperty("left");
    expect(place.backdrop!.background).toBe("linear-gradient(to right, transparent 390px, var(--scrim) 390px)");
    expect(place.popup).toEqual({ left: "calc(50% + 195px)", width: "calc(100% - 390px - 2rem)" });
    // Nav closed or on a phone: the plain full scrim.
    expect(mainPlace(0)).toEqual({ backdrop: undefined, popup: undefined });
    // The edge follows the gap as it changes, not a reading taken at open.
    expect(readFileSync("src/components/ui/dialog.tsx", "utf8")).toMatch(/new ResizeObserver\(measure\)[\s\S]*observer\.observe\(gap\)/);
  });

  it("leaves ⌘B to the page: pressed inside a dialog it does nothing", () => {
    const target = (inDialog: boolean) => ({ closest: (s: string) => (inDialog && s.includes("[role=dialog]") ? {} : null) }) as unknown as EventTarget;
    expect(isSidebarShortcut({ key: "b", metaKey: true, ctrlKey: false, target: target(false) })).toBe(true);
    expect(isSidebarShortcut({ key: "b", metaKey: false, ctrlKey: true, target: target(false) })).toBe(true);
    expect(isSidebarShortcut({ key: "b", metaKey: true, ctrlKey: false, target: target(true) })).toBe(false);
    expect(isSidebarShortcut({ key: "b", metaKey: false, ctrlKey: false, target: target(false) })).toBe(false);
  });
});

describe("the nav", () => {
  it("carries nothing of the removed icon rail", () => {
    for (const f of ["src/components/ui/sidebar.tsx", "src/components/projects/projects-nav.tsx", "src/components/layout/app-sidebar.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/collapsible=icon|sidebar-width-icon|"icon" \||tooltip=/);
    }
  });
});
