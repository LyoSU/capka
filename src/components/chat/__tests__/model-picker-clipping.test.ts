import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The model list must never be clipped by an overflow ancestor.
 *
 * The `field` picker sits inside a settings group whose `overflow-hidden` once
 * chopped a 480px panel down to a 66px sliver. The fix is invisible to types and
 * lint: the list has to leave its ancestors through a portal. It now does so
 * through the primitives (Popover / Sheet), never a hand-rolled portal or an
 * in-flow `absolute` panel — so that is what is checked here.
 */
const read = (p: string) => readFileSync(`src/components/${p}`, "utf8");

describe("model list surface", () => {
  it("the picker renders its list through the shared floating panel, with no surface of its own", () => {
    const src = read("chat/model-picker.tsx");
    expect(src).toContain("<FloatingPanel");
    expect(src).not.toMatch(/createPortal|bg-popover/);
  });

  it("the floating panel is a Popover or a Sheet, and both primitives portal out", () => {
    const panel = read("chat/composer/floating-panel.tsx");
    expect(panel).toContain("<PopoverContent");
    expect(panel).toContain("<SheetContent");
    expect(panel).not.toMatch(/createPortal|\babsolute\b/);
    expect(read("ui/popover.tsx")).toContain("<PopoverPrimitive.Portal>");
    expect(read("ui/sheet.tsx")).toContain("<SheetPrimitive.Portal>");
  });
});
