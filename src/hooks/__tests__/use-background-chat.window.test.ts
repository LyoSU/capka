import { describe, it, expect } from "vitest";
import { prependEarlier, spliceTail } from "@/hooks/use-background-chat";

/**
 * The transcript loads a long branch's last stretch, and "Show earlier" puts more of it
 * in front. Every later reload (a finished turn, a compaction, a switched version) reads
 * the last stretch again; these decide what happens to the rows already loaded above it.
 */
const m = (id: string, parentId: string | null, extra: Record<string, unknown> = {}) => ({ id, metadata: { parentId, ...extra } });

// u1 a1 u2 a2 u3 a3: the tab opened on [u2 a2 u3 a3] and then loaded [u1 a1] above it.
const held = [m("u1", null), m("a1", "u1"), m("u2", "a1"), m("a2", "u2"), m("u3", "a2"), m("a3", "u3")];

describe("spliceTail — a reread last stretch over what is held", () => {
  it("keeps the loaded prefix while a reply streams in below it", () => {
    const tail = [m("u3", "a2"), m("a3", "u3", { taskStatus: "running" }), m("u4", "a3")];
    const next = spliceTail(held, tail);
    expect(next.map((x) => x.id)).toEqual(["u1", "a1", "u2", "a2", "u3", "a3", "u4"]);
    expect(next[5]).toBe(tail[1]);
    // The prefix rows are the same objects: nothing above re-renders.
    expect(next[0]).toBe(held[0]);
  });

  it("replaces everything when the stretch starts on a row it does not hold (a version switched above it)", () => {
    const tail = [m("u2b", "a1"), m("a2b", "u2b")];
    expect(spliceTail(held, tail)).toBe(tail);
  });

  it("keeps the prefix when a switch is reread from the switched row's parent", () => {
    // a2 switched to a2b: the read reaches back to u2 (a2's parent), which is held.
    const tail = [m("u2", "a1"), m("a2b", "u2")];
    expect(spliceTail(held, tail).map((x) => x.id)).toEqual(["u1", "a1", "u2", "a2b"]);
  });

  it("is the answer itself on a chat shorter than the window, exactly as before", () => {
    const tail = [m("u1", null), m("a1", "u1"), m("u2", "a1")];
    expect(spliceTail(held, tail)).toBe(tail);
    expect(spliceTail([], tail)).toBe(tail);
  });
});

describe("prependEarlier — Show earlier", () => {
  const window = held.slice(2);

  it("puts rows that lead straight into the first held one in front of it", () => {
    expect(prependEarlier(window, held.slice(0, 2)).map((x) => x.id)).toEqual(held.map((x) => x.id));
  });

  it("leaves the held rows alone when the branch changed meanwhile, or nothing came back", () => {
    expect(prependEarlier(window, [m("u1", null), m("a1b", "u1")])).toBe(window);
    expect(prependEarlier(window, [])).toBe(window);
  });
});
