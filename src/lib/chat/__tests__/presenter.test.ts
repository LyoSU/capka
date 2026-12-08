import { describe, it, expect } from "vitest";
import { toUIMessages, expandSteers } from "../presenter";
import type { MessageMeta } from "../contracts";

type Row = Parameters<typeof toUIMessages>[0][number];

function row(over: Partial<Row> & { metadata?: MessageMeta | null }): Row {
  return {
    id: "m1",
    role: "assistant",
    content: "",
    metadata: null,
    createdAt: new Date("2026-06-09T12:00:00.000Z"),
    platform: "web",
    ...over,
  };
}

describe("toUIMessages", () => {
  // The chat route refuses to regenerate a reply whose parent is not a user
  // message, so the transcript must not offer the button on one.
  it("marks a reply regenerable only when the message it answers is a user message", () => {
    const [u1, a1, a2] = toUIMessages([
      row({ id: "u1", role: "user", parentId: null }),
      row({ id: "a1", parentId: "u1" }),
      row({ id: "a2", parentId: "a1" }), // imported: its user turn was dropped
    ]);
    expect(u1.metadata.regenerable).toBeUndefined();
    expect(a1.metadata.regenerable).toBe(true);
    expect(a2.metadata.regenerable).toBe(false);
  });

  it("leaves regenerability unsaid when the reply's parent is not among the rows (a tail read)", () => {
    const [a2] = toUIMessages([row({ id: "a2", parentId: "a1" })]);
    expect(a2.metadata.regenerable).toBeUndefined();
  });

  // The runner persists `errorOwned` so an admin sees whose key produced the
  // failure. It was written and read but never declared or forwarded, so the flag
  // silently vanished the moment history was reloaded from the DB.
  it("forwards which key owns a failure, so it survives a history reload", () => {
    const meta: MessageMeta = {
      error: "Something went wrong",
      errorDetail: "raw provider text",
      errorCategory: "unknown",
      errorOwned: true,
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.metadata).toMatchObject({ errorOwned: true, errorCategory: "unknown" });
  });

  // The raw provider text can carry base URLs, quota wording and key fragments, and
  // this payload is served as-is — so the gate lives here, not only in the component.
  it("forwards the raw error detail only to an admin or to the owner of the failing key", () => {
    const meta: MessageMeta = { error: "Something went wrong", errorDetail: "raw provider text", errorCategory: "unknown" };
    const [shared] = toUIMessages([row({ metadata: meta })]);
    const [user] = toUIMessages([row({ metadata: meta })], {}, { isAdmin: false });
    const [admin] = toUIMessages([row({ metadata: meta })], {}, { isAdmin: true });
    const [owned] = toUIMessages([row({ metadata: { ...meta, errorOwned: true } })], {}, { isAdmin: false });
    expect(shared.metadata.errorDetail).toBeUndefined();
    expect(user.metadata.errorDetail).toBeUndefined();
    expect(user.metadata.error).toBe("Something went wrong");
    expect(admin.metadata.errorDetail).toBe("raw provider text");
    expect(owned.metadata.errorDetail).toBe("raw provider text");
  });

  it("renders the parts format preserving text → tools → text order", () => {
    const meta: MessageMeta = {
      parts: [
        { type: "text", text: "before" },
        { type: "tool-call", id: "t1", name: "execute_bash", input: { cmd: "ls" } },
        { type: "tool-result", id: "t1", name: "execute_bash", output: { stdout: "a" } },
        { type: "text", text: "after" },
      ],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts).toEqual([
      { type: "text", text: "before" },
      expect.objectContaining({
        type: "dynamic-tool",
        toolCallId: "t1",
        toolName: "execute_bash",
        state: "output-available",
        output: { stdout: "a" },
      }),
      { type: "text", text: "after" },
    ]);
  });

  it("keeps an output-less tool-call as input-available WHILE the turn is running", () => {
    const meta: MessageMeta = {
      status: "running",
      parts: [{ type: "tool-call", id: "t1", name: "write_file", input: { path: "x" } }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    // Live turn — the tool is genuinely executing, so it must keep its spinner.
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "input-available" });
  });

  it("seals an orphan tool-call (no result, turn finished) as output-error", () => {
    const meta: MessageMeta = {
      status: "failed",
      parts: [{ type: "tool-call", id: "t1", name: "write_file", input: { path: "x" } }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    // The turn died mid-tool (or this row was copied by a fork): render it as a
    // terminal error, never a forever-spinner — and crucially this makes the
    // model's history a complete call→result pair (no AI_MissingToolResultsError).
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "output-error" });
    expect((msg.parts[0] as { errorText?: string }).errorText).toBeTruthy();
  });

  it("maps an approval-pending tool-call to approval-requested (never an orphan) even on a finished turn", () => {
    const meta: MessageMeta = {
      status: "awaiting_approval",
      parts: [{ type: "tool-call", id: "t1", name: "manage", input: { action: "set" }, approval: { id: "ap1" } }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    // Awaiting the user's decision — must show the approval card, NOT seal as an
    // orphan error, so convertToModelMessages can later rebuild the tool-approval.
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "approval-requested", approval: { id: "ap1" } });
  });

  it("maps a decided-but-unexecuted approval to approval-responded (denied, or mid-resume)", () => {
    const meta: MessageMeta = {
      status: "completed",
      parts: [{ type: "tool-call", id: "t1", name: "manage", input: { action: "set" }, approval: { id: "ap1", approved: false, reason: "no" } }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "approval-responded", approval: { id: "ap1", approved: false, reason: "no" } });
  });

  it("maps an approved-AND-executed approval to output-available (its result landed)", () => {
    const meta: MessageMeta = {
      status: "completed",
      parts: [
        { type: "tool-call", id: "t1", name: "manage", input: { action: "add" }, approval: { id: "ap1", approved: true } },
        { type: "tool-result", id: "t1", name: "manage", output: { status: "ok" } },
      ],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "output-available", output: { status: "ok" }, approval: { id: "ap1", approved: true } });
  });

  it("maps an approved call that threw to output-error with its error, not a pending approval", () => {
    const meta: MessageMeta = {
      status: "completed",
      parts: [
        { type: "tool-call", id: "t1", name: "manage", input: { action: "add" }, approval: { id: "ap1", approved: true } },
        { type: "tool-error", id: "t1", name: "manage", error: "boom" },
      ],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "output-error", errorText: "boom", approval: { id: "ap1", approved: true } });
  });

  it("maps an ask tool-call awaiting an answer to input-available with askForm (not an orphan)", () => {
    const meta: MessageMeta = {
      status: "awaiting_answer",
      parts: [{ type: "tool-call", id: "c1", name: "ask", input: {}, answer: { form: { fields: [{ id: "q", label: "Q?", kind: "text" }] } } }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "input-available", askForm: { fields: [{ id: "q" }] } });
  });

  it("maps an answered ask tool-call to output-available", () => {
    const meta: MessageMeta = {
      status: "completed",
      parts: [
        { type: "tool-call", id: "c1", name: "ask", input: {}, answer: { form: { fields: [{ id: "q", label: "Q?", kind: "text" }] }, value: { action: "submit", values: { q: "hi" } } } },
        { type: "tool-result", id: "c1", name: "ask", output: { action: "submit", values: { q: "hi" } } },
      ],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "output-available", askValue: { action: "submit" } });
  });

  it("surfaces tool-error as output-error with errorText", () => {
    const meta: MessageMeta = {
      parts: [
        { type: "tool-call", id: "t1", name: "execute_bash", input: {} },
        { type: "tool-error", id: "t1", name: "execute_bash", error: "boom" },
      ],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ type: "dynamic-tool", state: "output-error", errorText: "boom" });
  });

  it("drops empty text parts", () => {
    const meta: MessageMeta = { parts: [{ type: "text", text: "" }, { type: "text", text: "hi" }] };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts).toEqual([{ type: "text", text: "hi" }]);
  });

  it("handles the legacy toolCalls/toolResults format (tools first, then content)", () => {
    const meta: MessageMeta = {
      toolCalls: [
        { id: "t1", name: "execute_bash", input: { cmd: "ls" } },
        { id: "t2", name: "write_file", input: {} },
      ],
      toolResults: [{ id: "t1", name: "execute_bash", output: { ok: true } }],
    };
    const [msg] = toUIMessages([row({ content: "done", metadata: meta })]);
    expect(msg.parts[0]).toMatchObject({ toolCallId: "t1", state: "output-available" });
    // No matching result → legacy format marks it output-error.
    expect(msg.parts[1]).toMatchObject({ toolCallId: "t2", state: "output-error" });
    expect(msg.parts[2]).toEqual({ type: "text", text: "done" });
  });

  it("falls back to plain content when there is no metadata", () => {
    const [msg] = toUIMessages([row({ content: "just text", metadata: null })]);
    expect(msg.parts).toEqual([{ type: "text", text: "just text" }]);
  });

  it("normalizes metadata: ISO createdAt, default platform, taskStatus", () => {
    const [msg] = toUIMessages([
      row({ content: "x", metadata: { status: "completed" }, platform: null, createdAt: null }),
    ]);
    expect(msg.metadata).toEqual({ createdAt: null, platform: "web", taskStatus: "completed", parentId: null, siblingIndex: 0, siblingCount: 1 });
  });

  it("surfaces attachedFiles from metadata so the bubble can show them", () => {
    const files = [
      { name: "photo.png", type: "image/png" },
      { name: "report.pdf", type: "application/pdf" },
    ];
    const [msg] = toUIMessages([row({ role: "user", content: "look", metadata: { attachedFiles: files } })]);
    expect((msg.metadata as { attachedFiles?: unknown }).attachedFiles).toEqual(files);
  });

  it("leaves attachedFiles undefined when none were stored", () => {
    const [msg] = toUIMessages([row({ role: "user", content: "hi", metadata: { status: "completed" } })]);
    expect((msg.metadata as { attachedFiles?: unknown }).attachedFiles).toBeUndefined();
  });

  it("surfaces tech details (duration/model/usage/cost) for the (i) popover", () => {
    const meta: MessageMeta = {
      status: "completed",
      durationMs: 12345,
      model: "anthropic/claude-opus-4.1",
      usage: { input: 1230, output: 456, cached: 12480 },
      costUsd: 0.0123,
    };
    const [msg] = toUIMessages([row({ content: "hi", metadata: meta })]);
    expect(msg.metadata).toMatchObject({
      durationMs: 12345,
      model: "anthropic/claude-opus-4.1",
      usage: { input: 1230, output: 456, cached: 12480 },
      costUsd: 0.0123,
    });
  });

  it("measures how long a running turn has been going, server-side", () => {
    const [msg] = toUIMessages([
      row({ metadata: { status: "running" }, createdAt: new Date(Date.now() - 42_000) }),
    ]);
    const { runningMs } = msg.metadata as { runningMs?: number };
    // A duration, not a timestamp — the client subtracts it from its own clock,
    // so a client whose clock is off can't render a wrong elapsed time.
    expect(runningMs).toBeGreaterThanOrEqual(42_000);
    expect(runningMs).toBeLessThan(45_000);
  });

  it("leaves runningMs off a turn that isn't running", () => {
    for (const status of ["completed", "failed", "cancelled", "awaiting_answer"]) {
      const [msg] = toUIMessages([row({ metadata: { status } })]);
      expect((msg.metadata as { runningMs?: number }).runningMs).toBeUndefined();
    }
  });

  it("omits tech details when the turn never recorded them", () => {
    const [msg] = toUIMessages([row({ content: "hi", metadata: { status: "completed" } })]);
    const m = msg.metadata as { durationMs?: number; usage?: unknown; costUsd?: number };
    expect(m.durationMs).toBeUndefined();
    expect(m.usage).toBeUndefined();
    expect(m.costUsd).toBeUndefined();
  });

  describe("what a turn saved to memory", () => {
    const write = {
      id: "c1", kind: "fact" as const, text: "Acme is paid monthly", sensitive: false,
      scope: "user" as const, revision: 1,
    };

    it("names the items a turn wrote, with a handle-free id the page can act on", () => {
      const [msg] = toUIMessages([row({ content: "done", metadata: { status: "completed" } })], { m1: [write] });
      const m = msg.metadata as { memoryWrites?: typeof write[] };
      expect(m.memoryWrites).toEqual([write]);
      // A PERSISTENT id, not a run-local `m1` handle: a handle is minted for a model and
      // expires with the turn, and this is the person's own browser calling a route that
      // takes the row's own id.
      expect(m.memoryWrites?.[0].id).toBe("c1");
    });

    it("says nothing at all when a turn wrote nothing", () => {
      // `undefined`, not `[]`. An empty array is a value a renderer can treat as "draw
      // the frame with no rows in it", which is the "remembered 0 things" notice this
      // rule exists to refuse.
      const [none] = toUIMessages([row({ content: "done", metadata: { status: "completed" } })]);
      expect((none.metadata as { memoryWrites?: unknown }).memoryWrites).toBeUndefined();
      const [empty] = toUIMessages([row({ content: "done", metadata: { status: "completed" } })], { m1: [] });
      expect((empty.metadata as { memoryWrites?: unknown }).memoryWrites).toBeUndefined();
    });

    it("gives a turn only its OWN writes", () => {
      // The map is keyed by message id, so a chat where one turn saved something and the
      // next did not must not put the notice on both.
      const [a, b] = toUIMessages(
        [row({ id: "m1", content: "one" }), row({ id: "m2", content: "two" })],
        { m1: [write] },
      );
      expect((a.metadata as { memoryWrites?: unknown }).memoryWrites).toBeDefined();
      expect((b.metadata as { memoryWrites?: unknown }).memoryWrites).toBeUndefined();
    });
  });
});

describe("a turn's steers on the way to the transcript", () => {
  // The client has no other view of the row: `toUIMessages` builds the metadata
  // object field by field, so a steer the runner persisted is simply absent from
  // the transcript unless it is forwarded here.
  it("forwards the steers a reply took, and their anchors", () => {
    const meta: MessageMeta = {
      parts: [
        { type: "tool-call", id: "c1", name: "bash", input: {} },
        { type: "tool-result", id: "c1", name: "bash", output: "ok" },
      ],
      steers: [{ id: "s1", text: "one page", at: "2026-06-09T12:00:00.000Z", atStep: 1, afterToolCallId: "c1" }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.metadata.steers).toEqual(meta.steers);
  });

  it("says nothing at all when the turn was never steered", () => {
    const [msg] = toUIMessages([row({ metadata: { parts: [] } })]);
    expect(msg.metadata.steers).toBeUndefined();
  });

  // THE reason the anchor is a tool-call id and not an index into the runner's
  // `parts`: the presenter counts in different coordinates. Two calls are four
  // stored parts and two UI parts, so an index of 4 would address nothing here
  // while the id still names the exact step the steer followed.
  it("keeps the anchor addressable after the presenter folds call+result into one part", () => {
    const meta: MessageMeta = {
      parts: [
        { type: "tool-call", id: "c1", name: "bash", input: {} },
        { type: "tool-result", id: "c1", name: "bash", output: "ok" },
        { type: "tool-call", id: "c2", name: "bash", input: {} },
        { type: "tool-result", id: "c2", name: "bash", output: "ok" },
      ],
      steers: [{ id: "s1", text: "stop there", at: "2026-06-09T12:00:00.000Z", atStep: 2, afterToolCallId: "c2" }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.parts).toHaveLength(2);
    const at = (msg.parts as { toolCallId?: string }[]).findIndex((p) => p.toolCallId === "c2");
    expect(at).toBe(1);
  });
});

describe("expandSteers", () => {
  const steer = (id: string, text: string, afterToolCallId: string | null = null) =>
    ({ id, text, at: "2026-06-09T12:00:00.000Z", atStep: 0, afterToolCallId });

  it("puts a turn's steers in front of the reply they steered", () => {
    // The next turn has to read what the user asked for mid-flight, not just the
    // answer it shaped — otherwise "do the rest the same way" refers to nothing.
    const rows = [
      row({ id: "u1", role: "user", content: "make a report" }),
      row({ id: "a1", content: "done", metadata: { parts: [], steers: [steer("s1", "keep it to one page")] } }),
    ];
    const out = expandSteers(rows);
    expect(out.map((r) => r.id)).toEqual(["u1", "a1:steer", "a1"]);
    expect(out[1].role).toBe("user");
    expect(out[1].content).toContain("keep it to one page");
  });

  it("frames the text so the model can tell it from the original request", () => {
    const [emitted] = expandSteers([row({ content: "done", metadata: { steers: [steer("s1", "add a chart")] } })]);
    expect(emitted.content).not.toBe("add a chart");
    expect(emitted.content).toContain("add a chart");
  });

  it("carries no metadata, so the reply's parts aren't replayed under a user role", () => {
    const [emitted] = expandSteers([
      row({ content: "done", metadata: { parts: [{ type: "text", text: "done" }], steers: [steer("s1", "x")] } }),
    ]);
    expect(emitted.metadata).toBeNull();
    // And it survives the presenter as one plain text part.
    const [ui] = toUIMessages([emitted]);
    expect(ui.parts).toEqual([{ type: "text", text: emitted.content }]);
  });

  it("joins several steers of one turn into a single message, in the order they landed", () => {
    const [emitted] = expandSteers([
      row({ content: "done", metadata: { steers: [steer("s1", "first"), steer("s2", "second", "call-1")] } }),
    ]);
    expect(emitted.content.indexOf("first")).toBeLessThan(emitted.content.indexOf("second"));
  });

  it("leaves an unsteered history exactly as it was", () => {
    const rows = [row({ id: "u1", role: "user", content: "hi" }), row({ id: "a1", content: "hello" })];
    expect(expandSteers(rows)).toEqual(rows);
  });
});

describe("toUIMessages — quiet runs", () => {
  // A new metadata field is DEAD until the presenter maps it: the transcript
  // renders from the UI message, not from the row, so a quiet run would come
  // back as an ordinary assistant bubble after any history reload.
  it("forwards the quiet verdict and its reason", () => {
    const meta: MessageMeta = {
      status: "completed",
      quiet: { reason: "The page has not changed since the last check." },
      parts: [{ type: "text", text: "Nothing to add." }],
    };
    const [msg] = toUIMessages([row({ metadata: meta })]);
    expect(msg.metadata).toMatchObject({ quiet: { reason: "The page has not changed since the last check." } });
    // The reply text still travels — a quiet row folds it, it does not drop it.
    expect(msg.parts).toContainEqual({ type: "text", text: "Nothing to add." });
  });

  it("leaves an ordinary reply without a quiet field", () => {
    const [msg] = toUIMessages([row({ metadata: { status: "completed", parts: [{ type: "text", text: "hi" }] } })]);
    expect((msg.metadata as { quiet?: unknown }).quiet).toBeUndefined();
  });
});
