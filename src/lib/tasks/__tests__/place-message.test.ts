import { describe, expect, it } from "vitest";
import { placeMessage, STEER_MAX_CHARS, STEER_MAX_PER_TURN, STEER_MAX_TOTAL } from "../queue";
import { clampQuote, REPLY_QUOTE_MAX, withReplyQuote, type Steer } from "@/lib/chat/contracts";
import { serverIds } from "@/components/chat/conversation/use-conv-send";

const steer = (id: string, next?: true): Steer => ({ id, text: id, at: "2026-12-10T00:00:00Z", ...(next ? { next } : {}) });
const task = (steers: Steer[] = [], cancelRequested = false) => ({ cancelRequested, steers });
const msg = (id: string, text = "hi", files = 0) => ({ id, text, files });

describe("placeMessage: where a message sent now goes", () => {
  it("no running reply: a turn of its own", () => {
    expect(placeMessage(null, msg("a"))).toBe("turn");
  });
  it("a running reply takes it at its next step", () => {
    expect(placeMessage(task(), msg("a"))).toBe("steer");
  });
  it("after Stop it is the next turn, never folded into the stopping one", () => {
    expect(placeMessage(task([], true), msg("a"))).toBe("turn");
  });
  it("files, or a message too long to fold in, wait for the next turn", () => {
    expect(placeMessage(task(), msg("a", "x", 1))).toBe("next");
    expect(placeMessage(task(), msg("a", "x".repeat(STEER_MAX_CHARS + 1)))).toBe("next");
  });
  it("once one waits for the next turn, later ones wait too (order holds)", () => {
    expect(placeMessage(task([steer("a", true)]), msg("b"))).toBe("next");
  });
  it("several in a row: steers up to the per-turn cap, then next", () => {
    const some = Array.from({ length: STEER_MAX_PER_TURN }, (_, i) => steer(`s${i}`));
    expect(placeMessage(task(some.slice(0, -1)), msg("b"))).toBe("steer");
    expect(placeMessage(task(some), msg("b"))).toBe("next");
  });
  it("a full inbox stops taking: a turn of its own", () => {
    const all = Array.from({ length: STEER_MAX_TOTAL }, (_, i) => steer(`s${i}`));
    expect(placeMessage(task(all), msg("b"))).toBe("turn");
  });
  it("a resend under the same id lands where the first did, even after Stop", () => {
    expect(placeMessage(task([steer("a")], true), msg("a"))).toBe("steer");
    expect(placeMessage(task([steer("a", true)], true), msg("a"))).toBe("next");
  });
});

describe("reply quote", () => {
  it("is bounded: head and tail of a long quote", () => {
    const q = clampQuote("a".repeat(500) + "b".repeat(500));
    expect(q.length).toBeLessThanOrEqual(REPLY_QUOTE_MAX + 3);
    expect(q.startsWith("a")).toBe(true);
    expect(q.endsWith("b")).toBe(true);
    expect(clampQuote("  short  ")).toBe("short");
  });
  it("reaches the model as a quoted block before the person's words", () => {
    const out = withReplyQuote("why?", { messageId: "m", quote: "line one\nline two", from: "assistant" });
    expect(out).toBe("[Replying to this part of your earlier message:]\n> line one\n> line two\n\nwhy?");
    expect(withReplyQuote("why?", { messageId: "m", quote: "x", from: "user" })).toContain("my own earlier message");
    expect(withReplyQuote("plain", undefined)).toBe("plain");
  });
});

describe("serverIds: what retires an outbox item", () => {
  it("rows, folded steers, and a running reply's inbox", () => {
    const ids = serverIds([
      { id: "u1" },
      { id: "r1", metadata: { steers: [{ id: "s1" }], inbox: [{ id: "i1" }] } },
    ]);
    expect([...ids].sort()).toEqual(["i1", "r1", "s1", "u1"]);
  });
});
