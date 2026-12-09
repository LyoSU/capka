import { describe, it, expect } from "vitest";
import { buildModelContext, recentWindowStart, type ContextRow } from "@/lib/chat/context/build";
import { CLEARED_TOOL_OUTPUT } from "@/lib/chat/context/tool-clearing";
import { SUMMARY_HEADING } from "@/lib/chat/context/compaction";
import type { StoredPart } from "@/lib/chat/contracts";

const row = (id: string, role: string, parts?: StoredPart[], extra?: object): ContextRow => ({
  id, role, content: "", metadata: { parts, ...extra }, createdAt: null, platform: "web",
});
const tc = (id: string): StoredPart => ({ type: "tool-call", id, name: "read_file", input: {} });
const tr = (id: string, out: unknown): StoredPart => ({ type: "tool-result", id, name: "read_file", output: out });

describe("buildModelContext", () => {
  it("collapses history at the checkpoint, then clears stale tool results in the surviving tail", () => {
    const rows: ContextRow[] = [
      row("a", "user", [{ type: "text", text: "old question" }]),
      row("b", "assistant", [tc("1"), tr("1", "OLD big output")]),
      { ...row("cp", "assistant"), metadata: { compaction: { summary: "App uses Next.js; auth bug open.", summarizedUpTo: "b" } } },
      row("c", "assistant", [tc("2"), tr("2", "r2"), tc("3"), tr("3", "r3"), tc("4"), tr("4", "r4")]),
    ];

    const out = buildModelContext(rows, { clearToolsKeepLast: 2 });

    // Compaction: only [summary, c] survive for the model.
    expect(out).toHaveLength(2);
    const meta0 = out[0].metadata as { parts?: StoredPart[] };
    const summaryText = meta0.parts?.find((p) => p.type === "text") as { text: string } | undefined;
    expect(summaryText?.text).toContain(SUMMARY_HEADING);
    expect(summaryText?.text).toContain("Next.js");

    // Clearing (global, keep last 2 of the 3 results in the tail): r2 cleared, r3/r4 kept.
    const tail = out[1].metadata as { parts?: StoredPart[] };
    const result = (id: string) =>
      tail.parts?.find((p): p is Extract<StoredPart, { type: "tool-result" }> => p.type === "tool-result" && p.id === id);
    expect(result("2")!.output).toBe(CLEARED_TOOL_OUTPUT);
    expect(result("3")!.output).toBe("r3");
    expect(result("4")!.output).toBe("r4");
  });

  it("is a no-op pass-through when there's no checkpoint and clearing is disabled", () => {
    const rows: ContextRow[] = [row("a", "user", [{ type: "text", text: "hi" }])];
    expect(buildModelContext(rows, {})).toEqual(rows);
  });
});

describe("recentWindowStart", () => {
  const user = (id: string, text: string): ContextRow => ({ id, role: "user", content: text, metadata: null, createdAt: null, platform: "web" });
  const say = (id: string, text: string, more: StoredPart[] = []) => row(id, "assistant", [...more, { type: "text", text }]);
  // ~1k tokens of prose per row at 3 bytes a token.
  const k = "x".repeat(3_000);

  it("opens on the earliest whole turn that fits, by tokens rather than by count", () => {
    const rows = [user("u1", k), say("a1", k), user("u2", k), say("a2", k), user("u3", k), say("a3", k)];
    expect(recentWindowStart(rows, 4_100)).toBe("u2");
    expect(recentWindowStart(rows, 2_100)).toBe("u3");
    // Not even the last turn fits: no window, the summary alone stands in.
    expect(recentWindowStart(rows, 1_500)).toBeUndefined();
  });

  it("never opens on the first row, so the summary always replaces something", () => {
    expect(recentWindowStart([user("u1", "hi"), say("a1", "hello")], 10_000)).toBeUndefined();
    expect(recentWindowStart([user("u1", "hi"), say("a1", "hello"), user("u2", "and?"), say("a2", "this")], 10_000)).toBe("u2");
  });

  it("weighs a tool exchange by its call, not its body: the window sends it cleared, and never splits it", () => {
    // The pair lives in one row, so a cut between rows cannot separate call and result.
    const rows = [user("u1", "hi"), say("a1", "hello"), user("u2", "read it"),
      say("a2", "done", [tc("t"), tr("t", "y".repeat(300_000))])];
    expect(recentWindowStart(rows, 1_000)).toBe("u2");
    // A burst of user rows is one turn: the window opens on its first row, not mid-burst.
    const burst = [user("u0", "start"), say("a0", "ok"), user("u1", "one"), user("u2", "two"), say("a2", "both")];
    expect(recentWindowStart(burst, 10_000)).toBe("u1");
  });

  it("keeps an ask/approval continuation whole: both halves are one row", () => {
    const rows = [user("u0", "start"), say("a0", "ok"), user("u1", "save the rows"),
      row("a1", "assistant", [tc("s1"), { type: "tool-result", id: "s1", name: "save_row", output: "saved" }, { type: "text", text: "Saved." }],
        { status: "completed" })];
    expect(recentWindowStart(rows, 10_000)).toBe("u1");
  });

  it("passes over an older checkpoint without weighing or opening on it", () => {
    const rows = [user("u0", "old"), { ...row("cp", "assistant"), metadata: { compaction: { summary: k.repeat(10), summarizedUpTo: "u0" } } },
      user("u1", "new"), say("a1", "reply")];
    expect(recentWindowStart(rows, 100)).toBe("u1");
  });
});

