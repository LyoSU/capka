import { describe, expect, it } from "vitest";
import { convState } from "../conv-state";

const reply = (...parts: { type: string; state?: string; toolName?: string; askForm?: unknown }[]) => ({ role: "assistant", parts });

describe("convState", () => {
  it("says nothing when idle", () => {
    expect(convState(undefined, false)).toBeNull();
    expect(convState(reply({ type: "text" }), false)).toBeNull();
  });

  it("says working while a turn runs", () => {
    expect(convState(reply({ type: "text" }), true)).toBe("work");
    expect(convState({ role: "user", parts: [] }, true)).toBe("work");
  });

  it("names what a waiting card asks of the person, over working", () => {
    expect(convState(reply({ type: "dynamic-tool", state: "approval-requested", toolName: "manage" }), true)).toBe("approval");
    expect(convState(reply({ type: "dynamic-tool", state: "input-available", toolName: "ask", askForm: {} }), false)).toBe("ask");
  });

  it("is idle again once the card is answered", () => {
    expect(convState(reply({ type: "dynamic-tool", state: "output-available", toolName: "ask", askForm: {} }), false)).toBeNull();
    expect(convState(reply({ type: "dynamic-tool", state: "approval-responded", toolName: "manage" }), false)).toBeNull();
  });

  it("does not read a card on the person's row", () => {
    expect(convState({ role: "user", parts: [{ type: "dynamic-tool", state: "approval-requested" }] }, false)).toBeNull();
  });
});
