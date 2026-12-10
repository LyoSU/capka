import { describe, expect, it } from "vitest";
import { LIST_GROUPS, branchGroup, listGroup } from "../state";
import type { BranchItem } from "@/hooks/use-branch-list";

const row = (over: Partial<BranchItem>): BranchItem => ({
  id: "b", title: "t", projectId: null, pinned: false, archived: false, updatedAt: null,
  source: null, visibility: null, shareToken: null, ...over,
});
const since = "2026-01-01T00:00:00Z";

describe("branchGroup", () => {
  it("an unseen failure is failed, never needs-you", () => {
    expect(branchGroup(row({ attention: { kind: "failed", since } }))).toBe("failed");
  });
  it("a seen failure is failed, not done", () => {
    expect(branchGroup(row({ failed: true }))).toBe("failed");
  });
  it("a question or approval needs you", () => {
    expect(branchGroup(row({ attention: { kind: "ask", since } }))).toBe("needs_you");
    expect(branchGroup(row({ attention: { kind: "approval", since } }))).toBe("needs_you");
  });
  it("running wins over a stale attention", () => {
    expect(branchGroup(row({ running: true, attention: { kind: "ask", since } }))).toBe("working");
  });
  it("a reply the person stopped is stopped, never done; a new turn is working again", () => {
    expect(branchGroup(row({ stopped: true }))).toBe("stopped");
    expect(branchGroup(row({ stopped: true, running: true }))).toBe("working");
  });
  it("otherwise done", () => {
    expect(branchGroup(row({}))).toBe("done");
  });
});

describe("listGroup", () => {
  it("orders by what each asks of the person", () => {
    expect(LIST_GROUPS).toEqual(["needs_you", "ready", "working", "failed", "stopped", "seen"]);
  });
  it("a finished reply not opened yet is ready to review; an opened one is seen", () => {
    expect(listGroup(row({ unread: true }))).toBe("ready");
    expect(listGroup(row({ unread: false }))).toBe("seen");
    expect(listGroup(row({}))).toBe("seen");
  });
  it("unread never pulls a waiting, working, failed or stopped branch into ready", () => {
    expect(listGroup(row({ unread: true, attention: { kind: "approval", since } }))).toBe("needs_you");
    expect(listGroup(row({ unread: true, running: true }))).toBe("working");
    expect(listGroup(row({ unread: true, failed: true }))).toBe("failed");
    expect(listGroup(row({ unread: true, stopped: true }))).toBe("stopped");
  });
});
