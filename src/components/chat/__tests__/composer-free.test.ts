import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

/**
 * Components: the composer is "always free and always sends". A waiting ask or
 * approval must not lock it. A message sent past the card is the person's answer in
 * their own words: the server settles the card in the same commit as the message
 * (an ask as skipped, an approval as undecided, never approved; `settleMovedPast`),
 * so nothing is corrupted. Only messages queued BEFORE the card appeared stay parked
 * behind it, because nobody had seen the card when they were written.
 */
describe("the composer while a card waits", () => {
  const panel = read("../chat-panel.tsx");
  const send = read("../conversation/use-conv-send.ts");

  it("is never disabled by a waiting card", () => {
    expect(panel).toContain("awaitingInput={false}");
    expect(panel).toContain('awaitingInput ? t("panel.orWriteOwn")');
  });

  // There is no queue to hold back: a send while a card waits goes straight to the
  // server, which places it (and settles the card it went past, below).
  it("a send while a card waits is never held on this side", () => {
    expect(send).not.toContain("awaitingInput");
    expect(send).toContain("anchor !== null ? sendInto({ ...item, anchor }) : send(item.text, item.refs, item.id, item.replyTo)");
  });

  it("the server settles a card a message went past, in the same commit", () => {
    const route = read("../../../app/api/chat/route.ts");
    expect(route).toContain("if (parentWaits) await settleMovedPast(parentId!, exec);");
    const queue = read("../../../lib/tasks/queue.ts");
    expect(queue).toContain("p.approval = { id: p.approval.id, approved: false, reason: UNDECIDED_APPROVAL_REASON };");
    expect(queue).toContain('const value = { action: "skip" as const, values: {} };');
  });
});
