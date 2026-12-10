import { describe, expect, it } from "vitest";
import { convNeed, convState } from "../conv-state";

const reply = (...parts: { type: string; state?: string; toolName?: string; askForm?: unknown; input?: unknown }[]) => ({ role: "assistant", parts });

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

describe("convNeed", () => {
  it("is the waiting question, in the card's own words", () => {
    const form = { title: "Звіт", fields: [{ id: "a", label: "Який формат?", kind: "text" }] };
    expect(convNeed(reply({ type: "dynamic-tool", state: "input-available", toolName: "ask", askForm: form }))).toEqual({ ask: "Який формат?" });
    expect(convNeed(reply({ type: "dynamic-tool", state: "input-available", toolName: "ask", askForm: { title: "Звіт", fields: [] } }))).toEqual({ ask: "Звіт" });
  });

  it("names what an approval would do and where, as its card does", () => {
    expect(convNeed(reply({ type: "dynamic-tool", state: "approval-requested", toolName: "mcp__gmail__send_email" }))).toEqual({ verb: "send", app: "gmail" });
    expect(convNeed(reply({ type: "dynamic-tool", state: "approval-requested", toolName: "skill", input: { name: "pdf" } }))).toEqual({ skill: "pdf" });
    // A settings change lends its action and target from its own input, no fetch;
    // without them it has nothing to lend and the header keeps its plain state.
    expect(convNeed(reply({ type: "dynamic-tool", state: "approval-requested", toolName: "manage", input: { action: "set", target: "org.agent_instructions", value: "x" } })))
      .toEqual({ manage: { action: "set", target: "org.agent_instructions" } });
    expect(convNeed(reply({ type: "dynamic-tool", state: "approval-requested", toolName: "manage" }))).toBeNull();
  });

  it("says nothing once answered, or on the person's row", () => {
    expect(convNeed(reply({ type: "dynamic-tool", state: "output-available", toolName: "ask", askForm: { fields: [{ label: "Q" }] } }))).toBeNull();
    expect(convNeed({ role: "user", parts: [{ type: "dynamic-tool", state: "approval-requested", toolName: "mcp__a__b" }] })).toBeNull();
    expect(convNeed(undefined)).toBeNull();
  });
});
