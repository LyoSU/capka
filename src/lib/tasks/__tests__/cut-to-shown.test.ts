import { describe, it, expect, vi } from "vitest";
import type { StoredPart } from "@/lib/chat/contracts";

vi.mock("@/lib/db", () => ({ pool: { query: vi.fn(), connect: vi.fn() }, db: {} }));
vi.mock("@/lib/realtime", () => ({ realtime: { publish: vi.fn(), subscribe: vi.fn() } }));

import { cutToShown } from "../queue";

/**
 * A stopped reply is kept at what the person's screen held (the client's counts), not
 * at what the runner had emitted: with a real model several hundred characters sit in
 * the client's pacer at the click, and a reload used to show them.
 */
const at = (text: number, reasoning = 0) => ({ messageId: "m", text, reasoning });
const call: StoredPart = { type: "tool-call", id: "c1", name: "run", input: {} };
const result: StoredPart = { type: "tool-result", id: "c1", name: "run", output: { ok: true } };

describe("cutToShown", () => {
  it("keeps the emitted parts when no screen was reported", () => {
    const parts: StoredPart[] = [{ type: "text", text: "abc" }];
    expect(cutToShown(parts, undefined)).toBe(parts);
  });

  it("cuts one text part at the shown offset", () => {
    expect(cutToShown([{ type: "text", text: "1. one\n2. two\n3. three" }], at(14))).toEqual([{ type: "text", text: "1. one\n2. two\n" }]);
  });

  it("counts text across parts in order, and drops text past the count", () => {
    const parts: StoredPart[] = [{ type: "text", text: "first " }, call, result, { type: "text", text: "second part" }, { type: "text", text: "third" }];
    expect(cutToShown(parts, at(9))).toEqual([{ type: "text", text: "first " }, call, result, { type: "text", text: "sec" }]);
  });

  // A call that ran had its effect whether or not its card was drawn: it stays on record,
  // the words after it that the person never saw do not.
  it("keeps tool parts past the cut", () => {
    const parts: StoredPart[] = [{ type: "text", text: "before" }, call, result, { type: "text", text: "after" }];
    expect(cutToShown(parts, at(3))).toEqual([{ type: "text", text: "bef" }, call, result]);
  });

  it("counts reasoning on its own, apart from the text", () => {
    const parts: StoredPart[] = [{ type: "reasoning", text: "thinking hard" }, { type: "text", text: "answer" }, { type: "reasoning", text: "more" }];
    expect(cutToShown(parts, at(3, 8))).toEqual([{ type: "reasoning", text: "thinking" }, { type: "text", text: "ans" }]);
  });

  it("never grows past what was emitted, and a zero count leaves no empty part", () => {
    const parts: StoredPart[] = [{ type: "reasoning", text: "r" }, { type: "text", text: "abc" }];
    expect(cutToShown(parts, at(1_000, 1_000))).toEqual(parts);
    expect(cutToShown(parts, at(0, 0))).toEqual([]);
  });
});
