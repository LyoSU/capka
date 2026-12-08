import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The chat header's title opens the same menu as a sidebar row — and it is the only door.
 *
 * Rename used to be an INLINE field that replaced the component's whole output —
 * right on a sidebar row, broken in the header (a `w-full` input inside an
 * icon-sized span). And beside it sat a second item, "Update title", doing the
 * same job by another road. Now there is one Rename, always a dialog, and the
 * suggestion is a button inside it that only FILLS the field.
 */

const read = (p: string) => readFileSync(p, "utf8");

describe("the chat header's title menu", () => {
  it("is the one door: no second ⋯ button opens the same menu", () => {
    const btn = read("src/components/chat/chat-menu-button.tsx");
    expect(btn).not.toMatch(/MoreHorizontal/);
    expect(btn.match(/show\("menu"\)/g)).toHaveLength(1);
    expect(btn).toMatch(/aria-label=\{`\$\{name\} — \$\{t\("menu\.options"\)\}`\}/);
  });

  it("has one rename item and no inline field", () => {
    const menu = read("src/components/chat/chat-context-menu.tsx");
    expect(menu.match(/key: "rename"/g)).toHaveLength(1);
    expect(menu).not.toMatch(/regenerate-title/);
    expect(menu).toMatch(/<Dialog open=\{renaming\}/);
    // The in-place field is driven by the branch row (double-click / F2), never by a menu item.
    expect(menu).toMatch(/if \(inlineRename\) \{/);
    expect(read("src/components/branches/branch-list.tsx")).toMatch(/onDoubleClick=/);
  });

  it("the suggestion fills the field rather than saving", () => {
    const menu = read("src/components/chat/chat-context-menu.tsx");
    expect(menu).toMatch(/\/title\?suggest=1/);
    expect(menu).toMatch(/setRenameValue\(data\.title\)/);
    expect(read("src/app/api/chats/[id]/title/route.ts")).toMatch(/searchParams\.has\("suggest"\)\) return Response\.json/);
  });

  it("every route into rename commits through the same submit", () => {
    const menu = read("src/components/chat/chat-context-menu.tsx");
    // Enter and the Save button — both `submitRename`, never a second copy of
    // the patch.
    expect(menu.split("submitRename").length - 1).toBeGreaterThanOrEqual(3);
    expect(menu.match(/async function submitRename/g)).toHaveLength(1);
    // …and the dialog and the in-place field both write through the one commitTitle.
    expect(menu.match(/async function commitTitle/g)).toHaveLength(1);
    expect(menu.split("commitTitle(").length - 1).toBeGreaterThanOrEqual(3);
  });

  it("deleting the branch you are reading navigates to the branch list", () => {
    const menu = read("src/components/chat/chat-context-menu.tsx");
    const from = menu.indexOf("async function deleteChat");
    expect(from).toBeGreaterThan(-1);
    expect(menu.slice(from, menu.indexOf("function startRename"))).toMatch(/router\.push\("\/branches"\)/);
  });
});
