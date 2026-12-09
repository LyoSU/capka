import { describe, it, expect } from "vitest";
import { applyCompaction, type CtxMessage } from "@/lib/chat/context/compaction";
import type { StoredPart } from "@/lib/chat/contracts";

const text = (t: string): StoredPart[] => [{ type: "text", text: t }];

const msg = (id: string, role: string, t: string): CtxMessage => ({ id, role, parts: text(t) });
const checkpoint = (id: string, summary: string, upTo: string): CtxMessage => ({
  id,
  role: "assistant",
  compaction: { summary, summarizedUpTo: upTo },
});

describe("applyCompaction", () => {
  it("returns the input unchanged when there is no checkpoint", () => {
    const msgs = [msg("a", "user", "hi"), msg("b", "assistant", "hello")];
    expect(applyCompaction(msgs)).toBe(msgs);
  });

  it("replaces everything up to and including the checkpoint with one summary message", () => {
    const msgs = [
      msg("a", "user", "old 1"),
      msg("b", "assistant", "old 2"),
      checkpoint("cp", "User is building a Next.js app; bug in auth unresolved.", "b"),
      msg("c", "user", "new question"),
      msg("d", "assistant", "new answer"),
    ];

    const out = applyCompaction(msgs);

    expect(out).toHaveLength(3); // summary + c + d
    expect(out[0].role).toBe("user");
    const summaryText = out[0].parts?.find((p) => p.type === "text") as { text: string } | undefined;
    expect(summaryText?.text).toContain("building a Next.js app");
    expect(out[1].id).toBe("c");
    expect(out[2].id).toBe("d");
    // The old turns are gone for the model.
    expect(out.some((m) => m.id === "a" || m.id === "b")).toBe(false);
  });

  it("uses the newest checkpoint when several exist, folding the older one into the summarized zone", () => {
    const msgs = [
      msg("a", "user", "ancient"),
      checkpoint("cp1", "first summary", "a"),
      msg("b", "user", "middle"),
      checkpoint("cp2", "second summary (includes first)", "b"),
      msg("c", "user", "recent"),
    ];

    const out = applyCompaction(msgs);

    expect(out).toHaveLength(2); // newest summary + c
    const summaryText = out[0].parts?.find((p) => p.type === "text") as { text: string } | undefined;
    expect(summaryText?.text).toContain("second summary");
    expect(out[1].id).toBe("c");
  });

  it("keeps the recent turns verbatim after the summary, from keepFrom, with their tool bodies cleared", () => {
    const msgs: CtxMessage[] = [
      msg("a", "user", "old"),
      msg("b", "assistant", "old answer"),
      msg("c", "user", "recent question"),
      { id: "d", role: "assistant", parts: [
        { type: "tool-call", id: "t1", name: "read_file", input: { path: "/workspace/q3.xlsx" } },
        { type: "tool-result", id: "t1", name: "read_file", output: "BIG BODY" },
        { type: "text", text: "recent answer" },
      ] },
      { ...checkpoint("cp", "summary", "d"), compaction: { summary: "summary", summarizedUpTo: "d", keepFrom: "c" } },
      msg("e", "user", "next"),
    ];
    const out = applyCompaction(msgs);
    expect(out.map((m) => m.id)).toEqual(["cp", "c", "d", "e"]);
    const d = JSON.stringify(out[2].parts);
    expect(d).toContain("recent answer");
    // The call stays, so the timeline reads; its body is the summary's job now.
    expect(d).toContain('"t1"');
    expect(d).not.toContain("BIG BODY");
  });

  it("skips an older checkpoint inside the kept stretch, and keeps nothing for a keepFrom off the path", () => {
    const older = checkpoint("cp1", "first", "b");
    const kept = applyCompaction([
      msg("b", "assistant", "x"), msg("c", "user", "q"), older, msg("d", "assistant", "a"),
      { ...checkpoint("cp2", "second", "d"), compaction: { summary: "second", summarizedUpTo: "d", keepFrom: "c" } },
    ]);
    expect(kept.map((m) => m.id)).toEqual(["cp2", "c", "d"]);
    const gone = applyCompaction([
      msg("c", "user", "q"), msg("d", "assistant", "a"),
      { ...checkpoint("cp", "s", "d"), compaction: { summary: "s", summarizedUpTo: "d", keepFrom: "edited-away" } },
    ]);
    expect(gone.map((m) => m.id)).toEqual(["cp"]);
  });
});

