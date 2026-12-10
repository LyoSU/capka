import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { Sidebar, SidebarProvider } from "../sidebar";
import en from "../../../../messages/en.json";

const render = (open: boolean) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <SidebarProvider defaultOpen={open}>
        <Sidebar variant="floating" collapsible="offcanvas">
          <button>Search</button>
        </Sidebar>
      </SidebarProvider>
    </NextIntlClientProvider>,
  );

const container = (html: string) => html.match(/<div[^>]*data-slot="sidebar-container"[^>]*>/)![0];

describe("the desktop nav", () => {
  it("is out of the Tab order while closed off-canvas", () => {
    expect(container(render(false))).toMatch(/\sinert=""/);
  });

  it("is reachable while open", () => {
    expect(container(render(true))).not.toMatch(/\sinert/);
  });
});
