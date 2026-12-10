import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { ChatMessage } from "../message";
import { toUIMessages } from "@/lib/chat/presenter";
import en from "../../../../messages/en.json";

/**
 * What the person sent while a reply ran is their own bubble, in its place inside
 * that reply: after the step it was taken in at (read), and the ones still waiting
 * (inbox, or only on this side) at the tail.
 */
const render = (props: Record<string, unknown>, main = false) => {
  const [message] = toUIMessages([{
    id: "r1", role: "assistant", content: "", createdAt: null, platform: null,
    metadata: {
      status: "completed",
      parts: [
        { type: "text", text: "First part." },
        { type: "tool-call", id: "t1", name: "bash", input: { command: "ls" } },
        { type: "tool-result", id: "t1", output: "ok" },
        { type: "text", text: "Second part." },
      ],
      steers: [{ id: "s1", text: "Also check B", at: "2026-12-10T00:00:00Z", afterToolCallId: "t1" }],
    },
  }]);
  // eslint-disable-next-line react/no-children-prop
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale: "en", messages: en,
    // Not streaming: a live tail is revealed by the pacer, frame by frame, not in one render.
    children: createElement(ChatMessage, { message, main, ...props } as never),
  }));
};

describe("a message sent into a running reply", () => {
  it("stands after the step it was taken in at, read, above the reply's words", () => {
    const html = render({}, true);
    const s = html.indexOf("Also check B"), b = html.indexOf("Second part.");
    // Words before a step are the agent on its way: the typing line carried them.
    expect(html).not.toContain("First part.");
    expect(s).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(s);
    expect(html).toContain(`aria-label="${en.chat.message.delivery.read}"`);
  });

  it("one still on its way waits at the tail with one clock; a failed one offers a retry", () => {
    const html = render({
      pendingSteers: [
        { id: "p1", text: "On its way", state: "sending" },
        { id: "p2", text: "Lost", state: "failed" },
      ],
      onRetrySend: () => {},
    });
    expect(html.indexOf("On its way")).toBeGreaterThan(html.indexOf("Second part."));
    expect(html).toContain(`aria-label="${en.chat.message.delivery.sending}"`);
    expect(html).toContain(en.chat.message.delivery.failed);
    expect(html).toContain(en.chat.message.delivery.retry);
  });

  it("shows the quote it answers", () => {
    const html = render({ pendingSteers: [{ id: "p1", text: "Why?", state: "saved", replyTo: { messageId: "r0", quote: "the earlier line" } }] });
    expect(html.indexOf("the earlier line")).toBeLessThan(html.indexOf("Why?"));
    expect(html).toContain(`aria-label="${en.chat.message.delivery.saved}"`);
  });
});

describe("a reply that thought first", () => {
  it("draws its text, with the reasoning hidden and a message sent into it", () => {
    const [message] = toUIMessages([{
      id: "r2", role: "assistant", content: "", createdAt: null, platform: null,
      metadata: { status: "completed", parts: [{ type: "reasoning", text: "" }, { type: "text", text: "Words after thinking." }] },
    }]);
    // eslint-disable-next-line react/no-children-prop
    const html = renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en,
      children: createElement(ChatMessage, { message, main: true, pendingSteers: [{ id: "p", text: "Also", state: "saved" }] } as never),
    }));
    expect(html).toContain("Words after thinking.");
    expect(html.indexOf("Also")).toBeGreaterThan(html.indexOf("Words after thinking."));
  });
});
