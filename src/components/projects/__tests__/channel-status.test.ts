import { describe, expect, it } from "vitest";
import { channelStatus } from "../channel-status";
import type { BranchItem } from "@/hooks/use-branch-list";

const row = (over: Partial<BranchItem>): BranchItem => ({
  id: "b", title: "t", projectId: "p", pinned: false, archived: false, updatedAt: null,
  source: null, visibility: null, shareToken: null, ...over,
});
const since = "2026-01-01T00:00:00Z";
const main = (over: Partial<BranchItem> = {}) => row({ id: "m", kind: "main", title: null, lastReply: "**Report** ready: [file](/workspace/out/a.xlsx)", ...over });

describe("channelStatus", () => {
  it("an empty channel says nothing", () => {
    expect(channelStatus(undefined, [])).toBeNull();
    expect(channelStatus(main({ lastReply: null }), [])).toBeNull();
  });
  it("otherwise the last reply, as plain text", () => {
    expect(channelStatus(main(), [])).toEqual({ kind: "reply", text: "Report ready: file" });
  });
  it("the quick-replies line is never part of it, even cut in half", () => {
    expect(channelStatus(main({ lastReply: "Send it?\n<replies>Yes|No</replies>" }), [])).toEqual({ kind: "reply", text: "Send it?" });
    expect(channelStatus(main({ lastReply: "Send it?\n<replies>Yes|N" }), [])).toEqual({ kind: "reply", text: "Send it?" });
  });
  it("approval outranks an answer, which outranks work", () => {
    const ask = row({ id: "a", attention: { kind: "ask", since } });
    const approve = row({ id: "b", attention: { kind: "approval", since } });
    const busy = row({ id: "c", running: true, title: "Report" });
    expect(channelStatus(main(), [busy, ask, approve])).toEqual({ kind: "approval" });
    expect(channelStatus(main(), [busy, ask])).toEqual({ kind: "ask" });
    expect(channelStatus(main({ attention: { kind: "approval", since } }), [busy])).toEqual({ kind: "approval" });
  });
  it("work is named after the running branch, else unnamed for the main itself", () => {
    expect(channelStatus(main(), [row({ running: true, title: "Quarter report" })])).toEqual({ kind: "working", title: "Quarter report" });
    expect(channelStatus(main({ running: true }), [])).toEqual({ kind: "working", title: null });
  });
  it("a question already answered and running reads as work", () => {
    expect(channelStatus(main({ running: true, attention: { kind: "ask", since } }), [])).toEqual({ kind: "working", title: null });
  });
  it("work outranks a failure; an unseen branch failure or the main's own last failure shows", () => {
    const failed = row({ attention: { kind: "failed", since }, failed: true });
    expect(channelStatus(main({ running: true }), [failed])).toEqual({ kind: "working", title: null });
    expect(channelStatus(main(), [failed])).toEqual({ kind: "failed" });
    expect(channelStatus(main({ failed: true }), [])).toEqual({ kind: "failed" });
  });
  it("a branch failure already seen, or an archived branch, falls back to the reply", () => {
    expect(channelStatus(main(), [row({ failed: true })])).toEqual({ kind: "reply", text: "Report ready: file" });
    expect(channelStatus(main(), [row({ archived: true, attention: { kind: "ask", since } })])).toEqual({ kind: "reply", text: "Report ready: file" });
  });
});
