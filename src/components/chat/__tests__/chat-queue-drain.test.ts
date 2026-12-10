import { describe, expect, it } from "vitest";
import { mergeQueue, type QueuedMessage } from "../use-chat-queue";

const msg = (id: string): QueuedMessage => ({ id, text: id, refs: [] });

describe("mergeQueue", () => {
  it("is the computed queue itself when nothing else wrote", () => {
    const next = [msg("a")];
    // Same reference, not merely equal: the snapshot feeds useSyncExternalStore.
    expect(mergeQueue([msg("a"), msg("b")], [msg("a"), msg("b")], next)).toBe(next);
  });

  // The defect: `setItem` writes the whole array, so the second tab's message was
  // erased by the first tab's next dequeue — and localStorage held the only copy.
  it("keeps a message a second tab enqueued while this tab was dequeuing", () => {
    const base = [msg("a"), msg("b")];
    const stored = [msg("a"), msg("b"), msg("fromOtherTab")];
    const out = mergeQueue(stored, base, [msg("b")]);
    expect(out.map((m) => m.id)).toEqual(["b", "fromOtherTab"]);
  });

  it("still drops what this tab removed", () => {
    const out = mergeQueue([msg("a"), msg("b")], [msg("a"), msg("b")], [msg("b")]);
    expect(out.map((m) => m.id)).toEqual(["b"]);
  });

  // Asymmetric on purpose: a re-send is deduped by the shared message id, a lost
  // message is not recoverable at all.
  it("keeps an item this tab still wants even after another tab dequeued it", () => {
    const out = mergeQueue([], [msg("a")], [msg("a")]);
    expect(out.map((m) => m.id)).toEqual(["a"]);
  });

  // The accepted limit, pinned so it is a decision rather than an oversight: the
  // merge can only preserve what it OBSERVES. Two tabs that both read an empty
  // queue inside the read-write window still end with one item, because neither
  // read ever saw the other's. Closing that needs a key per item — see the note on
  // mergeQueue for why that trade was declined.
  it("cannot recover an item it never observed (no CAS across tabs)", () => {
    expect(mergeQueue([], [], [msg("mine")]).map((m) => m.id)).toEqual(["mine"]);
  });
});
