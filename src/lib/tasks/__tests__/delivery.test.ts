import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GrammyError, HttpError } from "grammy";
import { channelText, chunk, composeConfirmPreview, composeDraft, composeError, composeFinal, composeSources, draftIdFrom, gatedApproval, makeDeliverySink, mayStreamDraft, refusedDelivery, taskForDraft, weaveCitations } from "../delivery";
import { getTranslator } from "@/lib/i18n/translator";

const uk = getTranslator("uk", "telegram");
const en = getTranslator("en", "telegram");

describe("composeDraft", () => {
  it("uses a native <tg-thinking> block while reasoning with no answer yet", () => {
    // No reasoning text yet → localized placeholder.
    expect(composeDraft("", "", { kind: "thinking" }, en)).toEqual({ html: "<tg-thinking>thinking…</tg-thinking>" });
    // Live reasoning text fills the block.
    expect(composeDraft("", "Weighing the options", { kind: "thinking" }, en)).toEqual({
      html: "<tg-thinking>Weighing the options</tg-thinking>",
    });
    // HTML-significant chars in reasoning are escaped (markdown isn't parsed in tg-thinking).
    expect(composeDraft("", "a < b & c", { kind: "thinking" }, en)).toEqual({
      html: "<tg-thinking>a &lt; b &amp; c</tg-thinking>",
    });
  });
  it("shows the friendly tool label (and detail) in the thinking block when nothing is written yet", () => {
    expect(composeDraft("", "", { kind: "tool", label: "Running a command…", detail: "ls -la" }, en)).toEqual({
      html: "<tg-thinking>🔧 Running a command… — ls -la</tg-thinking>",
    });
    expect(composeDraft("", "", { kind: "tool", label: "Creating logo.svg…" }, en)).toEqual({
      html: "<tg-thinking>🔧 Creating logo.svg…</tg-thinking>",
    });
  });
  it("content wins once any answer text exists — no thinking/tool block jumps in above it", () => {
    // Reasoning continues (thinking-again after a tool) but the live view stays
    // the clean answer — mid-answer reasoning is dropped, never shown.
    expect(composeDraft("Hello", "Weighing the options", undefined, en)).toEqual({ markdown: "Hello" });
    // A tool running mid-answer doesn't float a `> 🔧` line above the streamed text.
    expect(composeDraft("partial", "", { kind: "tool", label: "Running a command…" }, en)).toEqual({
      markdown: "partial",
    });
    // Plain answer, no reasoning, no step.
    expect(composeDraft("the answer", "", undefined, en)).toEqual({ markdown: "the answer" });
  });
});

describe("composeSources", () => {
  it("renders one quoted [N] line per source, flattening a hostile title", () => {
    const { markdown, plain } = composeSources(
      [
        { n: 1, title: "Kyiv - Wikipedia", url: "https://en.wikipedia.org/wiki/Kyiv" },
        { n: 2, title: "spoof](https://evil.example) *bold*\nnewline", url: "https://real.example/page" },
      ],
      en,
    );
    const lines = markdown.split("\n");
    expect(lines[0]).toBe("> Sources:");
    expect(lines[1]).toBe("> [1] Kyiv - Wikipedia — https://en.wikipedia.org/wiki/Kyiv");
    // The title lost its brackets, link syntax, emphasis, and newline — one plain
    // line (the [2] prefix is ours; everything after it must be markup-free).
    expect(lines[2].startsWith("> [2] spoof")).toBe(true);
    expect(lines[2].slice("> [2] ".length)).not.toMatch(/[[\]()*]/);
    expect(lines[2]).toContain("https://real.example/page");
    expect(lines).toHaveLength(3);
    // The plain fallback carries the same flat lines, unquoted.
    expect(plain).toContain("[1] Kyiv - Wikipedia — https://en.wikipedia.org/wiki/Kyiv");
    expect(plain).not.toContain("> ");
  });

  it("collapses past five sources behind an expandable details block", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, title: `T${i + 1}`, url: `https://s.example/${i + 1}` }));
    const { markdown, plain } = composeSources(many, en);
    expect(markdown.startsWith("<details><summary>Sources: (6)</summary>")).toBe(true);
    expect(markdown).toContain("[6] T6 — https://s.example/6");
    // Plain fallback never hides anything behind markup it can't express.
    expect(plain).not.toContain("<details>");
    expect(plain).toContain("[6] T6 — https://s.example/6");
  });
});

describe("weaveCitations", () => {
  const S = [
    { n: 1, title: "A", url: "https://a.example" },
    { n: 2, title: "B", url: "https://b.example" },
    { n: 3, title: "C", url: "https://c.example" },
  ];

  it("rewrites [N] and comma groups into native footnote refs with definitions", () => {
    const { markdown, plain } = weaveCitations("Kyiv [1] wins [2, 3].", S, en);
    expect(markdown).toContain("Kyiv [^1] wins [^2][^3].");
    expect(markdown).toContain("[^1]: A — https://a.example");
    expect(markdown).toContain("[^3]: C — https://c.example");
    expect(markdown).not.toContain("Sources:"); // the native section replaces the quoted block
    // The plain fallback has no footnotes — literal body + the flat lines.
    expect(plain).toContain("Kyiv [1] wins [2, 3].");
    expect(plain).toContain("Sources:");
    expect(plain).toContain("[1] A — https://a.example");
  });

  it("leaves an unknown number and a mixed group literal — visibly inert, like the web", () => {
    const one = [S[0]];
    const { markdown } = weaveCitations("ok [1] bogus [9] mixed [1, 9]", one, en);
    expect(markdown).toContain("ok [^1]");
    expect(markdown).toContain("bogus [9]");
    expect(markdown).toContain("mixed [1, 9]");
    expect(markdown).toContain("[^1]: A — https://a.example");
  });

  it("never rewrites inside code, and falls back to the quoted block when a source ends up unreferenced", () => {
    // The only [1] lives in code — weaving it would corrupt the snippet, and an
    // unreferenced definition is dropped by clients, silently losing the source.
    const { markdown } = weaveCitations("run `x [1]` then check ```\narr[1]\n```", [S[0]], en);
    expect(markdown).toContain("`x [1]`");
    expect(markdown).not.toContain("[^1]");
    expect(markdown).toContain("> Sources:");
    expect(markdown).toContain("[1] A — https://a.example");
  });

  it("keeps a markdown link label and a line-start reference definition intact", () => {
    const { markdown } = weaveCitations("see [1](https://x.example)\n[1]: https://y.example", [S[0]], en);
    expect(markdown).toContain("[1](https://x.example)");
    expect(markdown).toContain("\n[1]: https://y.example");
    expect(markdown).toContain("> Sources:"); // nothing woven → fallback block
  });

  it("weaves a [N]: mid-sentence (prose colon, not a reference definition)", () => {
    const { markdown } = weaveCitations("Gemma 4 from Google [1]: small models", [S[0]], en);
    expect(markdown).toContain("Google [^1]: small models");
  });
});

describe("composeConfirmPreview", () => {
  // The confirm preview is part of the security-boundary contract: whatever the
  // user must SEE before approving (the diff, the impact warning, a skill's full
  // body) must survive into BOTH the rich markdown and the plain-text fallback —
  // a channel that drops the impact line lets someone approve a change blind.
  it("carries the before→after diff into both markdown and plain", () => {
    const { markdown, plain } = composeConfirmPreview(
      { title: "Sandbox network", before: "Isolated", after: "Network access" },
      en,
    );
    expect(markdown).toContain("Isolated → Network access");
    expect(plain).toContain("Isolated → Network access");
  });

  it("composes the localized title for a gated tool call (governance \"ask\" — no staged diff)", () => {
    const { markdown, plain } = composeConfirmPreview(
      { title: "", tool: "tavily: search", before: "", after: "", body: "{\n  \"query\": \"weather kyiv\"\n}" },
      en,
    );
    expect(markdown).toContain("Allow this action?");
    expect(markdown).toContain("tavily: search");
    expect(plain).toContain("tavily: search");
    expect(plain).toContain("weather kyiv"); // the arguments survive into the fallback too
  });

  it("a truncated gated call points at the web card in both markdown and plain (its buttons are withheld)", () => {
    const { markdown, plain } = composeConfirmPreview(
      { title: "", tool: "crm: bulk_update", before: "", after: "", body: "{ \"ids\": [1,2,3 …", truncated: true },
      en,
    );
    for (const out of [markdown, plain]) {
      expect(out).toContain("open Capka in the browser");
    }
  });

  it("shows only the new value when there is no meaningful 'before'", () => {
    const { markdown, plain } = composeConfirmPreview(
      { title: "Add connector", before: "", after: "Grok" },
      en,
    );
    expect(markdown).not.toContain("→");
    expect(markdown).toContain("Grok");
    expect(plain).toContain("Grok");
  });

  it("carries the impact warning into both markdown and plain (never approved blind)", () => {
    const { markdown, plain } = composeConfirmPreview(
      {
        title: "Block private provider URLs",
        before: "Enabled",
        after: "Disabled",
        impact: "Turning this off weakens SSRF protection.",
      },
      en,
    );
    expect(markdown).toContain("Turning this off weakens SSRF protection.");
    expect(plain).toContain("Turning this off weakens SSRF protection.");
  });

  it("carries a skill body (the full text being approved) into both markdown and plain", () => {
    const { markdown, plain } = composeConfirmPreview(
      { title: "Add skill", before: "", after: "pirate-mode", body: "Always answer like a pirate." },
      en,
    );
    expect(markdown).toContain("Always answer like a pirate.");
    expect(plain).toContain("Always answer like a pirate.");
  });

  it("a long new value is sent once: clamped in the diff line, whole in the body", () => {
    const before = "Відповідай коротко. ".repeat(20).trim();
    const after = "Відповідай докладно, з прикладами. ".repeat(10).trim();
    const { markdown, plain } = composeConfirmPreview({ title: "Instructions", before, after, body: after }, en);
    for (const out of [markdown, plain]) {
      expect(out.split(after).length - 1).toBe(1);
      expect(out).not.toContain(before);
      expect(out).toContain(`${before.slice(0, 119)}… → ${after.slice(0, 119)}…`);
    }
  });

  it("escapes HTML-significant characters in the markdown preview", () => {
    const { markdown } = composeConfirmPreview(
      { title: "Name <x>", before: "a", after: "b & c" },
      en,
    );
    expect(markdown).toContain("&lt;x&gt;");
    expect(markdown).toContain("b &amp; c");
  });
});

describe("composeFinal", () => {
  // The turn summary is a FOOTER, not a header: the streamed draft (the bare
  // answer) must remain a strict text PREFIX of the final message, so clients
  // adopt the draft with an append-only "typing out" animation instead of
  // repainting the whole bubble from scratch.
  it("appends a collapsed tool log with correct plural grammar", () => {
    expect(composeFinal("Done.", 1, 3000, en)).toBe("Done.\n\n> ✅ 1 tool · 3s");
    expect(composeFinal("Done.", 2, 12_000, en)).toBe("Done.\n\n> ✅ 2 tools · 12s");
  });
  it("keeps every plural category a language declares", () => {
    // English has two forms, so it cannot catch a catalog that lost a category.
    // Ukrainian has one/few/many: if `doneLog` drops one, 1, 2 and 5 collapse onto
    // the same word — grammatical nonsense to a native reader, and invisible to
    // any assertion written against English.
    const forms = new Set([1, 2, 5].map((n) => composeFinal("x", n, 3000, uk)));
    expect(forms.size).toBe(3);
  });
  it("returns the bare answer when no tools ran", () => {
    expect(composeFinal("Just chatting.", 0, 4000, en)).toBe("Just chatting.");
  });
  it("never folds reasoning into the final message — thinking is draft-only", () => {
    // Even when the turn reasoned, the final carries only the answer (+ tool log).
    expect(composeFinal("Hi.", 0, 1000, en)).toBe("Hi.");
    expect(composeFinal("Done.", 2, 6000, en)).toBe("Done.\n\n> ✅ 2 tools · 6s");
  });
  it("keeps the streamed draft a strict prefix of the final (append-only convergence)", () => {
    const body = "A streamed answer.";
    expect(composeFinal(body, 3, 9000, en).startsWith(body)).toBe(true);
  });
});

describe("composeError", () => {
  it("shows only the calm notice to non-admins", () => {
    expect(composeError("The assistant is busy. Try again soon.", "429 rate limited", false, en)).toBe(
      "⚠️ The assistant is busy. Try again soon.",
    );
  });
  it("adds a collapsed, escaped technical detail for admins", () => {
    expect(composeError("Couldn't reach the AI service.", "fetch failed <host> & port", true, en)).toBe(
      "⚠️ Couldn't reach the AI service.\n\n<details><summary>Technical details</summary>\n\n```\nfetch failed &lt;host&gt; &amp; port\n```\n\n</details>",
    );
  });
  it("omits the detail block when there's nothing extra to show", () => {
    expect(composeError("Same thing", "Same thing", true, en)).toBe("⚠️ Same thing");
    expect(composeError("No detail", undefined, true, en)).toBe("⚠️ No detail");
  });
});

describe("draftIdFrom", () => {
  it("is deterministic and never zero", () => {
    expect(draftIdFrom("tg:1:1000")).toBe(draftIdFrom("tg:1:1000"));
    expect(draftIdFrom("tg:1:1000")).toBeGreaterThan(0);
    expect(draftIdFrom("")).toBeGreaterThan(0);
  });
  it("differs for different seeds", () => {
    expect(draftIdFrom("a")).not.toBe(draftIdFrom("b"));
  });
});

// The streaming sink throttles + coalesces draft updates and persists the final
// message via the rich API. We mock the bot module the sink dynamically imports.
const api = {
  sendRichMessageDraft: vi.fn().mockResolvedValue(true),
  sendRichMessage: vi.fn().mockResolvedValue({}),
  sendMessage: vi.fn().mockResolvedValue({}),
};
vi.mock("@/lib/telegram/bot", () => ({
  getBot: vi.fn().mockResolvedValue({ api }),
}));
const startAskCollection = vi.fn(async () => {});
vi.mock("@/lib/telegram/ask-collect", () => ({ startAskCollection: (...a: unknown[]) => startAskCollection(...(a as [])) }));

describe("TelegramSink streaming", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.sendRichMessageDraft.mockClear();
    api.sendRichMessage.mockClear();
    api.sendMessage.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("coalesces a burst of pushes into a single draft with the latest text", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 42, locale: "en" });
    sink.push("a", "", { kind: "thinking" });
    sink.push("ab", "", { kind: "thinking" });
    sink.push("abc", "", undefined);

    await vi.advanceTimersByTimeAsync(900);

    expect(api.sendRichMessageDraft).toHaveBeenCalledTimes(1);
    const [chatId, , richMessage] = api.sendRichMessageDraft.mock.calls[0];
    expect(chatId).toBe(42);
    expect(richMessage.markdown).toBe("abc"); // latest, no reasoning, status cleared
  });

  it("persists the final answer via sendRichMessage and cancels pending drafts", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 7, locale: "en" });
    sink.push("draft text", "", { kind: "thinking" });
    await sink.finish({ status: "completed", text: "final answer", toolCount: 1, elapsedMs: 3000 });

    // The pending draft timer must not fire after finish.
    await vi.advanceTimersByTimeAsync(2000);

    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe(
      "final answer\n\n> ✅ 1 tool · 3s",
    );
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
  });

  it("bridges the final into the draft (same id, exact final text) before persisting it", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 30, locale: "en" });
    sink.push("an answer", "", undefined);
    await vi.advanceTimersByTimeAsync(900); // the draft actually reached Telegram

    await sink.finish({ status: "completed", text: "an answer", toolCount: 1, elapsedMs: 3000 });

    // Clients adopt a streamed draft into the arriving real message by matching
    // text prefixes. The bridge re-sends the draft with the exact final
    // markdown first, so adoption is a clean full match (and covers finals
    // that DON'T extend the draft, e.g. the capability notice or an error).
    expect(api.sendRichMessageDraft).toHaveBeenCalledTimes(2);
    const [, streamedId] = api.sendRichMessageDraft.mock.calls[0];
    const [, bridgeId, bridgeBody] = api.sendRichMessageDraft.mock.calls[1];
    const finalMarkdown = api.sendRichMessage.mock.calls[0][1].markdown;
    expect(bridgeId).toBe(streamedId);
    expect(bridgeBody.markdown).toBe(finalMarkdown);
    expect(finalMarkdown).toBe("an answer\n\n> ✅ 1 tool · 3s");
    // The bridge must land strictly before the final message.
    expect(api.sendRichMessageDraft.mock.invocationCallOrder[1]).toBeLessThan(
      api.sendRichMessage.mock.invocationCallOrder[0],
    );
  });

  it("waits out an in-flight draft update so the final can never be overtaken by it", async () => {
    let release!: (v: true) => void;
    api.sendRichMessageDraft.mockImplementationOnce(
      () => new Promise<true>((r) => { release = r; }),
    );
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 31, locale: "en" });
    sink.push("partial", "", undefined);
    await vi.advanceTimersByTimeAsync(900); // dispatches the draft; it hangs on the wire

    const finishing = sink.finish({ status: "completed", text: "done", toolCount: 0, elapsedMs: 100 });
    for (let i = 0; i < 5; i++) await Promise.resolve(); // let finish() reach its await
    // A draft processed by Telegram AFTER the final re-creates the streaming
    // bubble client-side for ~30s — the final must wait for the straggler.
    expect(api.sendRichMessage).not.toHaveBeenCalled();

    release(true);
    await finishing;
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
  });

  it("kills the draft keepalive permanently once finished (no orphaned re-sends)", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 21, locale: "en" });
    sink.push("partial", "", { kind: "thinking" });
    await vi.advanceTimersByTimeAsync(900); // first draft flushes → arms the keepalive
    expect(api.sendRichMessageDraft).toHaveBeenCalledTimes(1);

    await sink.finish({ status: "completed", text: "done", toolCount: 0, elapsedMs: 100 });
    api.sendRichMessageDraft.mockClear();

    // Long past the keepalive interval: the loop must be dead, not re-pushing the
    // (already-answered) draft — the orphaned-keepalive duplication bug.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
  });

  it("dispose without finish (a turn that lost its lease) stops the keepalive and frees the draft", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 23, locale: "en" }, "task-lost");
    sink.push("partial", "", { kind: "thinking" });
    await vi.advanceTimersByTimeAsync(900);
    const draftId = api.sendRichMessageDraft.mock.calls[0][1];
    expect(taskForDraft(23, draftId)).toBe("task-lost");

    sink.dispose?.();
    api.sendRichMessageDraft.mockClear();
    sink.push("late", "", undefined);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
    expect(taskForDraft(23, draftId)).toBeUndefined();
  });

  it("dispose after finish changes nothing", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 24, locale: "en" });
    await sink.finish({ status: "completed", text: "once", toolCount: 0, elapsedMs: 100 });
    sink.dispose?.();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
  });

  it("finish is idempotent — a second call delivers nothing", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 22, locale: "en" });
    await sink.finish({ status: "completed", text: "only once", toolCount: 0, elapsedMs: 100 });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
    await sink.finish({ status: "completed", text: "only once", toolCount: 0, elapsedMs: 100 });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1); // no duplicate delivery
  });

  it("falls back to plain chunks when rich send is rejected", async () => {
    // A real API refusal (`ok: false`), not any thrown error: see refusedDelivery —
    // a bare Error proves nothing about whether the message was posted.
    api.sendRichMessage.mockRejectedValueOnce(apiError(400, "can't parse rich message"));
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 9, locale: "en" });
    await sink.finish({ status: "completed", text: "hello", toolCount: 0, elapsedMs: 100 });

    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls[0][1]).toBe("hello");
  });

  it("persists nothing when the task was cancelled", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 5, locale: "en" });
    await sink.finish({ status: "cancelled", text: "", toolCount: 0, elapsedMs: 50 });
    expect(api.sendRichMessage).not.toHaveBeenCalled();
  });

  it("finish caps a tools-only reply with a notifying footer", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 12, locale: "en" });
    await sink.finish({ status: "completed", text: "", toolCount: 3, elapsedMs: 5000 });
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe("> ✅ 3 tools · 5s");
    expect(api.sendRichMessage.mock.calls[0][2]).toBeUndefined(); // final pings
  });

  it("attaches Approve/Reject buttons (keyed to the messageId) when the turn suspended for approval", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 77, locale: "en" });
    await sink.finish({
      status: "completed", text: "", toolCount: 1, elapsedMs: 1000,
      approval: { messageId: "msg123", title: "Sandbox network", before: "Isolated", after: "Network access" },
    });
    const opts = api.sendRichMessage.mock.calls[0][2];
    const rows = opts.reply_markup.inline_keyboard;
    expect(rows[0][0].callback_data).toBe("ma:msg123"); // approve → resume this turn
    expect(rows[0][1].callback_data).toBe("mr:msg123"); // reject → resume with a denial
    // The before→after preview rides along so the Telegram user sees what they approve.
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toContain("Isolated → Network access");
  });

  it("pins the exact call with a #sha256 prefix that always fits 64 bytes", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 78, locale: "en" });
    // A raw provider id this long can never ride the callback — the digest must.
    const longId = "toolu_01A09q90qw90lq917835lq9X".repeat(3);
    await sink.finish({
      status: "completed", text: "", toolCount: 1, elapsedMs: 1000,
      approval: { messageId: "msg123", toolCallId: longId, title: "", tool: "tavily: search", before: "", after: "" },
    });
    const rows = api.sendRichMessage.mock.calls[0][2].reply_markup.inline_keyboard;
    expect(rows[0][0].callback_data).toMatch(/^ma:msg123:#[0-9a-f]{12}$/);
    expect(rows[0][1].callback_data).toMatch(/^mr:msg123:#[0-9a-f]{12}$/);
    expect(Buffer.byteLength(rows[0][0].callback_data, "utf8")).toBeLessThanOrEqual(64);
  });

  it("keeps woven citations on a stopped partial", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 79, locale: "en" });
    await sink.finish({
      status: "cancelled", text: "The policy changed [1]", toolCount: 1, elapsedMs: 50,
      sources: [{ n: 1, title: "T", url: "https://t.example" }],
    });
    const md = api.sendRichMessage.mock.calls[0][1].markdown;
    expect(md).toContain("The policy changed [^1]");
    expect(md).toContain("[^1]: T — https://t.example");
    // Definitions sit under the text they annotate, above the stopped footer.
    expect(md.indexOf("[^1]:")).toBeLessThan(md.indexOf("Stopped"));
  });

  it("registers the streaming draft for the stop button and clears it on finish", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 80, locale: "en" }, "task-x");
    sink.push("hi", "", { kind: "thinking" });
    await vi.advanceTimersByTimeAsync(900);
    const draftId = api.sendRichMessageDraft.mock.calls[0][1];
    expect(taskForDraft(80, draftId)).toBe("task-x");
    await sink.finish({ status: "completed", text: "hi", toolCount: 0, elapsedMs: 10 });
    expect(taskForDraft(80, draftId)).toBeUndefined();
  });

  it("persists the whole answer as one final message, dropping the reasoning", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 13, locale: "en" });
    sink.push("Done.", "Weighing the options", undefined);
    await sink.finish({
      status: "completed", text: "Done.", reasoning: "Weighing the options",
      toolCount: 0, elapsedMs: 6000, reasoningMs: 6000,
    });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe("Done.");
  });

  it("finish falls back to a no-text note when nothing was produced", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 14, locale: "en" });
    await sink.finish({ status: "completed", text: "", toolCount: 0, elapsedMs: 1000 });
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe("_(the assistant returned no text)_");
  });

  it("delivers a failure in-chat, with admin detail collapsed", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 16, locale: "en" });
    await sink.finish({
      status: "failed", text: "", toolCount: 0, elapsedMs: 0,
      error: "Couldn't reach the AI service. Please try again in a moment.",
      errorDetail: "fetch failed: ECONNREFUSED", isAdmin: true,
    });
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe(
      "⚠️ Couldn't reach the AI service. Please try again in a moment.\n\n<details><summary>Technical details</summary>\n\n```\nfetch failed: ECONNREFUSED\n```\n\n</details>",
    );
  });
});

/**
 * Sending is an emission: once it leaves, this process can't undo it and can't
 * always tell whether it arrived. So the plain-text fallback may only run when
 * Telegram's own answer proves nothing was posted — otherwise one turn becomes two
 * messages in the user's chat.
 */
const apiError = (code: number, description: string) =>
  new GrammyError(`Call to 'sendRichMessage' failed! (${code}: ${description})`, { ok: false, error_code: code, description }, "sendRichMessage", {});

describe("refusedDelivery", () => {
  it("is true for an API answer that rejected the message", () => {
    expect(refusedDelivery(apiError(400, "can't parse entities"))).toBe(true);
    expect(refusedDelivery(apiError(404, "Not Found: method not found"))).toBe(true); // no rich messages on this Bot API
    expect(refusedDelivery(apiError(429, "Too Many Requests"))).toBe(true);
  });

  it("is false when the outcome is unknown", () => {
    // No answer arrived: Telegram may have posted the message and lost the response.
    expect(refusedDelivery(new HttpError("network error", new Error("ECONNRESET")))).toBe(false);
    // Same ambiguity from the far side.
    expect(refusedDelivery(apiError(500, "Internal Server Error"))).toBe(false);
    expect(refusedDelivery(new Error("something else"))).toBe(false);
  });
});

describe("TelegramSink emission safety", () => {
  beforeEach(() => {
    api.sendRichMessageDraft.mockClear();
    api.sendRichMessage.mockClear();
    api.sendMessage.mockClear();
    api.sendRichMessage.mockResolvedValue({});
  });
  afterEach(() => api.sendRichMessage.mockResolvedValue({}));

  it("falls back to plain text when Telegram rejected the markup", async () => {
    api.sendRichMessage.mockRejectedValueOnce(apiError(400, "can't parse entities"));
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 21, locale: "en" });

    await sink.finish({ status: "completed", text: "answer", toolCount: 0, elapsedMs: 1000 });

    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls[0][1]).toContain("answer");
  });

  it("does NOT re-send when the response was lost — the message may already be there", async () => {
    api.sendRichMessage.mockRejectedValueOnce(new HttpError("network error", new Error("ECONNRESET")));
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 22, locale: "en" });

    await sink.finish({ status: "completed", text: "answer", toolCount: 0, elapsedMs: 1000 });

    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("does NOT re-send on a 5xx, which is the same ambiguity from the far side", async () => {
    api.sendRichMessage.mockRejectedValueOnce(apiError(500, "Internal Server Error"));
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 23, locale: "en" });

    await sink.finish({ status: "completed", text: "answer", toolCount: 0, elapsedMs: 1000 });

    expect(api.sendMessage).not.toHaveBeenCalled();
  });
});

// A `when_needed` automation run may end with NOTHING to say, so it must never
// put a draft on screen — the visible preview is the whole of what finding 15
// was about.
describe("mayStreamDraft", () => {
  it("withholds the live preview only for a run that may end quietly", () => {
    expect(mayStreamDraft("when_needed")).toBe(false);
    expect(mayStreamDraft("always")).toBe(true);
    // An ordinary chat turn carries no notify mode at all.
    expect(mayStreamDraft(undefined)).toBe(true);
    // Anything unrecognized streams: only the mode that ARMS the quiet tool is
    // allowed to cost the user their live preview.
    expect(mayStreamDraft("")).toBe(true);
  });
});

describe("TelegramSink for a quiet-capable run", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.sendRichMessageDraft.mockClear();
    api.sendRichMessage.mockClear();
    api.sendMessage.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("sends no draft at all while streaming, and nothing whatsoever when the run is quiet", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 31, locale: "en" }, "task-1", "when_needed");
    sink.push("", "Checking the inbox", { kind: "thinking" });
    sink.push("", "Nothing new", { kind: "tool", label: "Running a command…" });
    await vi.advanceTimersByTimeAsync(120_000); // past every throttle and keepalive

    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();

    await sink.finish({ status: "completed", text: "", quiet: true, toolCount: 2, elapsedMs: 500 });
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
    expect(api.sendRichMessage).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("still delivers the final message when that same run does have something to say", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 32, locale: "en" }, "task-2", "when_needed");
    sink.push("Two invoices are overdue", "", undefined);
    await vi.advanceTimersByTimeAsync(900);
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();

    await sink.finish({ status: "completed", text: "Two invoices are overdue", toolCount: 1, elapsedMs: 500 });
    // No draft bridge either — there was no draft on screen to adopt.
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
    expect(api.sendRichMessage).toHaveBeenCalledTimes(1);
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toContain("Two invoices are overdue");
  });

  it("an always-notify automation run keeps its live preview", async () => {
    const sink = makeDeliverySink({ platform: "telegram", telegramChatId: 33, locale: "en" }, "task-3", "always");
    sink.push("", "Working", { kind: "thinking" });
    await vi.advanceTimersByTimeAsync(900);
    expect(api.sendRichMessageDraft).toHaveBeenCalledTimes(1);
  });
});

// A web turn in a main conversation the person also reaches from Telegram: the DM
// gets what blocks the conversation (an approval or a question) and nothing else.
describe("TelegramSink for a web turn in a main conversation (promptsOnly)", () => {
  const origin = { platform: "telegram" as const, telegramChatId: 90, locale: "en", promptsOnly: true };
  beforeEach(() => {
    vi.useFakeTimers();
    api.sendRichMessageDraft.mockClear();
    api.sendRichMessage.mockClear();
    api.sendMessage.mockClear();
    startAskCollection.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("delivers nothing for a finished reply, a failure or a stop, and streams no draft", async () => {
    for (const status of ["completed", "failed", "cancelled"] as const) {
      const sink = makeDeliverySink(origin, "task-p");
      sink.push("an answer", "thinking", { kind: "thinking" });
      await vi.advanceTimersByTimeAsync(30_000);
      await sink.finish({ status, text: "an answer", error: "boom", toolCount: 2, elapsedMs: 900 });
      await sink.sendFiles([{ name: "a.txt", data: Buffer.from("x") }]);
    }
    expect(api.sendRichMessageDraft).not.toHaveBeenCalled();
    expect(api.sendRichMessage).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("delivers an approval as the preview and its buttons only, without the reply text", async () => {
    const sink = makeDeliverySink(origin, "task-p");
    await sink.finish({
      status: "completed", text: "Here is my long explanation", toolCount: 3, elapsedMs: 900,
      blindModalities: ["audio"],
      approval: { messageId: "msg9", title: "Sandbox network", before: "Isolated", after: "Network access" },
    });
    expect(api.sendRichMessage).toHaveBeenCalledOnce();
    const [chatId, { markdown }, opts] = api.sendRichMessage.mock.calls[0];
    expect(chatId).toBe(90);
    expect(markdown).toContain("Isolated → Network access");
    expect(markdown).not.toContain("long explanation");
    expect(markdown).not.toContain("✅");
    expect(opts.reply_markup.inline_keyboard[0][0].callback_data).toBe("ma:msg9");
  });

  it("starts the question on Telegram without sending the reply text", async () => {
    const sink = makeDeliverySink(origin, "task-p");
    const form = { fields: [{ id: "q", label: "Which file?", kind: "text" as const }] };
    await sink.finish({ status: "completed", text: "Before I go on:", toolCount: 1, elapsedMs: 900, ask: { messageId: "msg9", form, userId: "u1" } });
    expect(api.sendRichMessage).not.toHaveBeenCalled();
    expect(startAskCollection).toHaveBeenCalledOnce();
    expect((startAskCollection.mock.calls[0] as unknown[])[1]).toBe(90);
  });

  it("heads a branch's approval and question with the branch's name, flattened", async () => {
    const branch = { ...origin, branchTitle: "Compare *suppliers*" };
    await makeDeliverySink(branch, "task-b").finish({
      status: "completed", text: "Here is my long explanation", toolCount: 3, elapsedMs: 900,
      approval: { messageId: "msg9", title: "Sandbox network", before: "Isolated", after: "Network access" },
    });
    const { markdown } = api.sendRichMessage.mock.calls[0][1];
    expect(markdown.startsWith("In the branch “Compare suppliers”:\n\n")).toBe(true);
    expect(markdown).toContain("Isolated → Network access");
    expect(markdown).not.toContain("long explanation");
    api.sendRichMessage.mockClear();
    const form = { fields: [{ id: "q", label: "Which file?", kind: "text" as const }] };
    await makeDeliverySink({ ...branch, locale: "uk" }, "task-b").finish({ status: "completed", text: "x", toolCount: 1, elapsedMs: 1, ask: { messageId: "msg9", form, userId: "u1" } });
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe("У гілці «Compare suppliers»:");
    expect(startAskCollection).toHaveBeenCalledOnce();
    // Still nothing for a branch's finished reply.
    api.sendRichMessage.mockClear();
    await makeDeliverySink(branch, "task-b").finish({ status: "completed", text: "Done.", toolCount: 1, elapsedMs: 1 });
    expect(api.sendRichMessage).not.toHaveBeenCalled();
  });
});

describe("TelegramSink failure wording", () => {
  beforeEach(() => api.sendRichMessage.mockClear());
  const fail = (isAdmin: boolean, errorCategory: string) =>
    makeDeliverySink({ platform: "telegram", telegramChatId: 17, locale: "en" }).finish({ status: "failed", text: "", toolCount: 0, elapsedMs: 0, errorCategory, isAdmin });
  const sent = () => api.sendRichMessage.mock.calls[0][1].markdown as string;

  it("gives an admin the admin wording of a category, as the web does", async () => {
    await fail(true, "invalid_key");
    expect(sent()).toBe(`⚠️ ${getTranslator("en", "errors.llmAdmin")("invalid_key")}`);
    api.sendRichMessage.mockClear();
    await fail(false, "invalid_key");
    expect(sent()).toBe(`⚠️ ${getTranslator("en", "errors.llm")("invalid_key")}`);
    expect(sent()).not.toBe(`⚠️ ${getTranslator("en", "errors.llmAdmin")("invalid_key")}`);
  });

  it("falls back to the regular wording for a category with no admin text", async () => {
    await fail(true, "rate_limited");
    expect(sent()).toBe(`⚠️ ${getTranslator("en", "errors.llm")("rate_limited")}`);
  });
});

// ── What a person reads on Telegram matches the web ───────────────────────────

describe("channelText — the reply the web draws, not the words on the way", () => {
  const parts = [
    { type: "text", text: "Створюю файл…" },
    { type: "tool-call", name: "write_file" },
    { type: "text", text: "Ось звіт.\n<replies>Так|Ні</replies>" },
  ];
  it("a finished reply: only after the last step, without the replies line", () => {
    // Before: "Створюю файл…\n\nОсь звіт.\n<replies>Так|Ні</replies>" went to the sink.
    expect(channelText(parts, "completed")).toBe("Ось звіт.");
  });
  it("a finished reply with no words after its last step keeps its last words", () => {
    expect(channelText(parts.slice(0, 2), "completed")).toBe("Створюю файл…");
  });
  it("a turn waiting on an approval sends no preamble — the web shows only the card", () => {
    expect(channelText(parts.slice(0, 2), "awaiting_approval")).toBe("");
  });
  it("a stopped turn keeps every word (its draft is gone with the stop)", () => {
    expect(channelText(parts, "cancelled")).toBe("Створюю файл…\n\nОсь звіт.");
  });
});

describe("gatedApproval + composeConfirmPreview — the web card's words, never the raw tool name", () => {
  const ta = (l: "en" | "uk") => getTranslator(l, "chat.approval");
  const mail = gatedApproval("mcp__gmail__send_email", { to: ["ann@example.com", "bo@example.com"], subject: "Q4 [report](https://x.example)", body: "Hi,\nattached." });
  it("a sending call reads as the web card does, with who and what", () => {
    const { markdown, plain } = composeConfirmPreview(mail, uk, ta("uk"));
    expect(markdown).toContain("Помічник хоче надіслати це через «gmail».");
    expect(markdown).not.toContain("send_email");
    expect(plain).not.toContain("send_email");
    expect(plain).toContain("Кому: ann@example.com, bo@example.com");
    // A link in an untrusted subject cannot become a link.
    expect(markdown).not.toMatch(/\]\(/);
    expect(plain).toContain("Hi,\nattached.");
    const en1 = composeConfirmPreview(mail, en, ta("en"));
    expect(en1.markdown).toContain("The assistant wants to send this through “gmail”.");
    expect(en1.plain).toContain("Subject: Q4 report");
  });
  it("a reading call says its verb and app; a skill says its name", () => {
    expect(composeConfirmPreview(gatedApproval("mcp__drive__list_files", { q: "x" }), en, ta("en")).plain)
      .toMatch(/^The assistant wants to read data in “drive”\./);
    expect(composeConfirmPreview(gatedApproval("skill", { name: "pdf-tools" }), en, ta("en")).plain)
      .toMatch(/^The assistant wants to use pdf-tools\./);
  });
  it("still withholds a cut argument list", () => {
    expect(gatedApproval("mcp__crm__bulk_update", { ids: "x".repeat(2000) }).truncated).toBe(true);
  });
  it("the buttons say Send / Don't send for a sending call, Allow / Don't allow otherwise", async () => {
    api.sendRichMessage.mockClear();
    await makeDeliverySink({ platform: "telegram", telegramChatId: 61, locale: "uk" }).finish({
      status: "completed", text: "", toolCount: 1, elapsedMs: 10, approval: { messageId: "m1", toolCallId: "c1", ...mail },
    });
    await makeDeliverySink({ platform: "telegram", telegramChatId: 62, locale: "en" }).finish({
      status: "completed", text: "", toolCount: 1, elapsedMs: 10, approval: { messageId: "m2", toolCallId: "c2", ...gatedApproval("mcp__drive__list_files", {}) },
    });
    const labels = api.sendRichMessage.mock.calls.map((c) => c[2].reply_markup.inline_keyboard[0].map((b: { text: string }) => b.text));
    expect(labels).toEqual([["Надіслати", "Не надсилати"], ["Allow", "Don't allow"]]);
  });
});

describe("TelegramSink — quick replies, a stopped partial, an automation's header", () => {
  beforeEach(() => { api.sendRichMessage.mockClear(); api.sendMessage.mockClear(); api.sendRichMessageDraft.mockClear(); });

  it("a reply's options become buttons that carry an index, never the text", async () => {
    await makeDeliverySink({ platform: "telegram", telegramChatId: 70, locale: "uk" }).finish({
      status: "completed", messageId: "abcdefghijklmnopqrstu", text: "Надіслати звіт?\n<replies>Так, надішли|Ні</replies>", toolCount: 0, elapsedMs: 10,
    });
    const [, { markdown }, opts] = api.sendRichMessage.mock.calls[0];
    expect(markdown).toBe("Надіслати звіт?");
    const rows = opts.reply_markup.inline_keyboard;
    expect(rows.map((r: { text: string; callback_data: string }[]) => [r[0].text, r[0].callback_data]))
      .toEqual([["Так, надішли", "qr:abcdefghijklmnopqrstu:0"], ["Ні", "qr:abcdefghijklmnopqrstu:1"]]);
    for (const r of rows) expect(Buffer.byteLength(r[0].callback_data)).toBeLessThanOrEqual(64);
  });

  it("a stopped partial never carries the replies line", async () => {
    await makeDeliverySink({ platform: "telegram", telegramChatId: 71, locale: "en" }).finish({
      status: "cancelled", text: "Half an answer <replies>A|B</replies>", toolCount: 0, elapsedMs: 10,
    });
    expect(api.sendRichMessage.mock.calls[0][1].markdown).toBe("Half an answer\n\n> ⏹ Stopped at your request.");
  });

  it("an automation's run opens with its header, once, and offers no quick replies", async () => {
    const origin = { platform: "telegram" as const, telegramChatId: 72, locale: "uk", automation: { title: "Ранковий *звіт*", via: "schedule" as const } };
    const sink = makeDeliverySink(origin, "task-a", "always");
    sink.push("Ось", "", undefined);
    await new Promise((r) => setTimeout(r, 900));
    await sink.finish({ status: "completed", messageId: "m-auto", text: "Ось звіт.\n<replies>Так|Ні</replies>", toolCount: 0, elapsedMs: 10 });
    expect(api.sendRichMessageDraft.mock.calls[0][2].markdown).toBe("**Ранковий звіт** · за розкладом\n\nОсь");
    const [, { markdown }, opts] = api.sendRichMessage.mock.calls[0];
    expect(markdown).toBe("**Ранковий звіт** · за розкладом\n\nОсь звіт.");
    expect(opts).toBeUndefined();
  });
});

describe("chunk — a long plain fallback splits where a reader pauses", () => {
  it("at paragraph breaks, never mid-word", () => {
    const para = (c: string) => `${c.repeat(30)} ${c.repeat(30)}`;
    const text = [para("a"), para("b"), para("c")].join("\n\n");
    expect(chunk(text, 130)).toEqual([`${para("a")}\n\n${para("b")}`, para("c")]);
  });
  it("not at a blank line inside a code block", () => {
    const text = `intro\n\n\`\`\`\nline1\n\nline2\n\`\`\`\ntail`;
    const parts = chunk(text, text.length - 3);
    expect(parts[0]).toBe("intro");
  });
  it("falls back to a line break, then a space, and cuts hard only a word longer than the limit", () => {
    expect(chunk("one two three", 8)).toEqual(["one two", "three"]);
    expect(chunk("x".repeat(10), 4)).toEqual(["xxxx", "xxxx", "xx"]);
    expect(chunk("short", 4000)).toEqual(["short"]);
    expect(chunk("", 4000)).toEqual([""]);
    // Nothing lost but the whitespace at a cut.
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    expect(chunk(long, 100).join(" ")).toBe(long);
    for (const p of chunk(long, 100)) expect(p.length).toBeLessThanOrEqual(100);
  });
});
