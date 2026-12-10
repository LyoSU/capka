import { describe, it, expect } from "vitest";
import { toUIMessages } from "@/lib/chat/presenter";
import type { StoredPart } from "@/lib/chat/contracts";
import { isApprovalPart, ErrorNotice, ChatMessage } from "../message";
import { UNDECIDED_APPROVAL_REASON } from "@/lib/chat/tool-results";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../messages/en.json";
import { readDecisionReply, ApprovalCard } from "../manage-cards";
import { AskCard } from "../ask-card";

/**
 * An approval whose turn can no longer run (its model connection was removed) is
 * settled on the spot: an approved call gets a `NOT_RUN` result, the turn fails.
 * For a gated connector/skill call that result used to take the part out of its
 * card and into the activity rail, where a call that never ran showed the "done"
 * glyph under an English "Not run." line.
 */
describe("isApprovalPart — a gated call that was approved but never ran", () => {
  const settled = (name: string) => {
    const parts: StoredPart[] = [
      { type: "tool-call", id: "c1", name, input: { to: "a@b.c" }, approval: { id: "a1", approved: true } },
      { type: "tool-result", id: "c1", name, output: { status: "error", code: "NOT_RUN", error: "Not run. The model isn't available right now." } },
    ] as StoredPart[];
    const [reply] = toUIMessages([{ id: "m1", role: "assistant", content: "", metadata: { parts }, createdAt: null, platform: null }]);
    return reply.parts[0] as Parameters<typeof isApprovalPart>[0];
  };

  it("keeps its card, which says it did not run, instead of a finished step in the rail", () => {
    expect(isApprovalPart(settled("mcp__gmail__send"))).toBe(true);
  });

  it("still returns a gated call that ran to the rail — with its result, or as a failed step", () => {
    const ran = { ...settled("mcp__notes__export"), input: {}, output: { id: "msg-1" } };
    expect(isApprovalPart(ran)).toBe(false);
    // An approved call that threw: a real step, whose error the rail shows in full.
    const threw = { ...ran, state: "output-error", output: undefined, errorText: "SMTP refused" };
    expect(isApprovalPart(threw)).toBe(false);
  });

  it("keeps an approved OUTGOING call in its card once it ran, settled to one line", () => {
    const ran = { ...settled("mcp__gmail__send"), output: { id: "msg-1" } };
    expect(isApprovalPart(ran)).toBe(true);
    expect(isApprovalPart({ ...ran, state: "output-error", output: undefined, errorText: "SMTP refused" })).toBe(true);
  });

  it("keeps a manage call in its card whatever its outcome", () => {
    expect(isApprovalPart(settled("manage"))).toBe(true);
  });
});

/**
 * The approve/answer endpoints answer 200 with an `outcome`; the cards used to read
 * only `ok`, so "busy" silently re-enabled the buttons and a decision that was kept
 * but whose turn could not continue gave no sign of it.
 */
describe("readDecisionReply", () => {
  it("a decision that landed: success, buttons stay down", () => {
    expect(readDecisionReply(200, { ok: true, outcome: "applied" })).toEqual({ landed: true, retry: false, note: null });
  });

  it("busy: says so, and the buttons come back", () => {
    expect(readDecisionReply(200, { ok: false, outcome: "busy" })).toEqual({ landed: false, retry: true, note: "busy" });
  });

  it("kept but its turn could not continue: says so, no success, no second tap", () => {
    expect(readDecisionReply(200, { ok: false, outcome: "failed" })).toEqual({ landed: false, retry: false, note: "stopped" });
  });

  it("the spending limit and the flood guard are told apart by code", () => {
    expect(readDecisionReply(429, { code: "BUDGET_EXCEEDED" }).note).toBe("budgetReached");
    expect(readDecisionReply(429, { code: "RATE_LIMITED" }).note).toBe("rateLimited");
    expect(readDecisionReply(429, { code: "RATE_LIMITED" }).retry).toBe(true);
  });

  it("no longer current: says so, no second tap — the card reloads the chat instead", () => {
    expect(readDecisionReply(200, { ok: false, outcome: "gone" })).toEqual({ landed: false, retry: false, note: "gone" });
  });

  it("an outcome this build does not know, or a server error, is never success and can be retried", () => {
    for (const [status, body] of [[200, { ok: false, outcome: "later-outcome" }], [500, { ok: true }]] as const) {
      expect(readDecisionReply(status, body)).toEqual({ landed: false, retry: true, note: null });
    }
  });
});

/**
 * An approved `manage` call cut off by Stop or a failed turn is sealed as interrupted.
 * Its card used to read "Couldn't apply that — please try again", inviting a repeat of
 * a change that may already have landed.
 */
describe("ApprovalCard — an approved change that ended with no result", () => {
  const render = (part: Record<string, unknown>) =>
    // The provider's props type requires `children`, so the card cannot go in as
    // createElement's third argument from a .ts file.
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ApprovalCard, {
        messageId: "m1", toolCallId: "c1", toolName: "manage", input: part.input,
        state: part.state as string, approval: part.approval as { id: string; approved?: boolean }, output: part.output,
        errorText: part.errorText as string | undefined,
      }),
    }));
  // The markup escapes an apostrophe.
  const esc = (text: string) => text.replaceAll("'", "&#x27;");
  const reply = (status: string, result?: StoredPart) => {
    const parts = [
      { type: "tool-call", id: "c1", name: "manage", input: { action: "set", key: "locale" }, approval: { id: "a1", approved: true } },
      ...(result ? [result] : []),
    ] as StoredPart[];
    const [m] = toUIMessages([{ id: "m1", role: "assistant", content: "", metadata: { parts, status }, createdAt: null, platform: null }]);
    return m.parts[0] as Record<string, unknown>;
  };

  it("says to check before retrying, not to try again", () => {
    for (const status of ["cancelled", "failed"]) {
      const html = render(reply(status));
      expect(html, status).toContain(en.chat.manage.interrupted);
      expect(html, status).not.toContain(en.chat.manage.applyError);
    }
  });

  it("a change that threw is not mistaken for one cut off part-way", () => {
    const html = render(reply("completed", { type: "tool-error", id: "c1", name: "manage", error: "connector refused" } as StoredPart));
    expect(html).toContain(esc(en.chat.manage.applyError));
    expect(html).not.toContain(en.chat.manage.interrupted);
  });

  it("an applied change shows itself as old → new, struck and inserted", () => {
    const html = render({
      input: {}, state: "output-available", approval: { id: "a1", approved: true },
      output: { status: "ok", render: "setting", summary: "Instructions for everyone: \"Be brief...\"", data: { title: "Instructions for everyone", before: "Be formal", after: "Be brief" } },
    });
    expect(html).toContain("<del");
    expect(html).toMatch(/<ins[^>]*>Be brief<\/ins>/);
    expect(html).toContain(en.chat.manage.confirmed);
    expect(html).not.toContain("&quot;Be brief");
  });

  it("says why an approved change never ran", () => {
    const notRun = (reason?: string) => render(reply("completed", { type: "tool-result", id: "c1", name: "manage",
      output: { status: "error", code: "NOT_RUN", ...(reason ? { reason } : {}), error: "Not run." } } as StoredPart));
    expect(notRun("stopped")).toContain(esc(en.chat.approval.notRunStopped));
    expect(notRun("tool_unavailable")).toContain(esc(en.chat.approval.notRunUnavailable));
    expect(notRun("rule_changed")).toContain(esc(en.chat.approval.notRunRuleChanged));
    // A failed turn's own notice says why it could not continue; so does an older row.
    expect(notRun("model_unavailable")).toContain(esc(en.chat.approval.notRun));
    expect(notRun()).toContain(esc(en.chat.approval.notRun));
  });

  it("a change that returned its own error still shows that error", () => {
    const html = render(reply("completed", { type: "tool-result", id: "c1", name: "manage", output: { status: "error", summary: "That value isn't allowed." } } as StoredPart));
    expect(html).toContain("That value isn&#x27;t allowed.");
    expect(html).not.toContain(en.chat.manage.interrupted);
  });
});

/**
 * An answer that was kept while its turn could not continue says so under the card.
 * That note used to live only in the card's own state, so a reload dropped it and the
 * settled answer read as the turn carrying on from it.
 */
describe("AskCard — an answer its turn never went on from", () => {
  const render = (stopped: boolean) =>
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(AskCard, {
        messageId: "m1", toolCallId: "c1", state: "output-available", stopped,
        form: { fields: [{ id: "f", label: "Which file?", kind: "text" }] },
        value: { action: "submit", values: { f: "report.pdf" } },
      }),
    }));

  it("says so from the message's status, which a reload keeps", () => {
    expect(render(true)).toContain(en.chat.ask.stopped.replaceAll("'", "&#x27;"));
    expect(render(false)).not.toContain("couldn&#x27;t continue");
  });
});

/** A card the chat moved past without a decision is settled, but the user never declined it. */
describe("ApprovalCard — moved past without a decision", () => {
  const render = (toolName: string, reason?: string) =>
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ApprovalCard, {
        messageId: "m1", toolCallId: "c1", toolName, input: {},
        state: "output-denied", approval: { id: "a1", approved: false, reason } as { id: string; approved?: boolean },
      }),
    }));

  it("says no decision was made, for a manage card and a gated tool card", () => {
    for (const tool of ["manage", "mcp__gmail__send"]) {
      const html = render(tool, UNDECIDED_APPROVAL_REASON);
      expect(html, tool).toContain("Not decided");
      expect(html, tool).not.toContain(en.chat.manage.declined);
      expect(html, tool).not.toContain(en.chat.approval.declined);
    }
  });

  it("a real decline still reads as declined", () => {
    expect(render("manage")).toContain(en.chat.manage.declined);
    expect(render("mcp__notes__export")).toContain(en.chat.approval.declined);
    expect(render("mcp__gmail__send")).toContain(en.chat.approval.notSent);
  });
});

/** An outgoing call shows what would go out, and settles to one line that names it. */
describe("ApprovalCard — outgoing content", () => {
  const input = { to: ["ann@x.com"], subject: "Q3 report", body: "Hello Ann", attachments: ["q3.xlsx"], threadId: "t-77" };
  const render = (state: string, approval: { id: string; approved?: boolean; reason?: string }, output?: unknown) =>
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ApprovalCard, { messageId: "m1", toolCallId: "c1", toolName: "mcp__gmail__send_email", input, state, approval, output }),
    }));

  it("awaiting: recipients, subject, text and attachment names, no raw tool name, Send / Change / Don't send", () => {
    const html = render("approval-requested", { id: "a1" });
    for (const s of ["ann@x.com", "Q3 report", "Hello Ann", "q3.xlsx", en.chat.approval.send, en.chat.approval.edit, en.chat.approval.titleSend]) expect(html).toContain(s);
    expect(html).toContain("Don&#x27;t send");
    expect(html).not.toContain("send_email");
    // Unrecognised arguments are not lifted, but stay behind Details.
    expect(html).not.toContain("t-77");
    expect(html).toContain(en.chat.approval.showArgs);
  });

  it("sent: one line naming who and what, the content folded under it", () => {
    const html = render("output-available", { id: "a1", approved: true }, { id: "msg-1" });
    expect(html).toContain(`${en.chat.approval.sent} · ann@x.com · Q3 report`);
    expect(html).toContain("<details");
    expect(html).not.toContain(en.chat.approval.send + "<");
  });

  it("change: reads 'not sent — you asked for changes'", async () => {
    const { REDRAFT_APPROVAL_REASON } = await import("@/lib/governance/describe");
    expect(render("approval-responded", { id: "a1", approved: false, reason: REDRAFT_APPROVAL_REASON })).toContain(en.chat.approval.redrafted);
  });
});

describe("ErrorNotice — project_deleted", () => {
  const render = (calm: boolean) =>
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ErrorNotice, { message: "Project deleted", calm }),
    }));

  it("reads as a calm notice, not the red failure badge", () => {
    expect(render(true)).not.toContain("text-state-err");
    expect(render(false)).toContain("text-state-err");
  });
});

/**
 * The same, where the message decides it: a failed turn whose project was deleted
 * gets the calm notice and no regenerate, since there is nothing to redo. Rendered
 * through the whole message rather than ErrorNotice alone, because both conditions
 * live at the call site and either could go without the notice's own test noticing.
 */
describe("ChatMessage — a turn stopped by a deleted project", () => {
  const render = (errorCategory: string) =>
    // eslint-disable-next-line react/no-children-prop
    renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ChatMessage, {
        message: { id: "m1", role: "assistant", parts: [], metadata: { taskStatus: "failed", errorCategory } } as never,
        onRegenerate: () => {},
      }),
    }));

  it("reads as a calm notice and offers no regenerate", () => {
    const html = render("project_deleted");
    expect(html).toContain("project was deleted");
    expect(html).not.toContain("text-state-err");
    expect(html).not.toContain("lucide-rotate-ccw");
  });

  it("any other failure keeps the red badge and the regenerate button", () => {
    const html = render("unknown");
    expect(html).toContain("text-state-err");
    expect(html).toContain("lucide-rotate-ccw");
  });
});
