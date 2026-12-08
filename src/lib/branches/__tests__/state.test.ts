import { describe, expect, it } from "vitest";
import { resolveBranchState } from "../state";

describe("resolveBranchState", () => {
  it("a running continuation is working even while its row still reads awaiting", () => {
    expect(resolveBranchState({ attention: { kind: "approval" }, running: true })).toBe("working");
    expect(resolveBranchState({ attention: { kind: "failed" }, running: false })).toBe("needs_you");
  });
  it("working when nothing waits for a person and a task is in flight", () => {
    expect(resolveBranchState({ attention: null, running: true })).toBe("working");
  });
  it("done otherwise", () => {
    expect(resolveBranchState({ attention: null, running: false })).toBe("done");
  });
});
