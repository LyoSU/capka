import { describe, expect, it } from "vitest";
import { DRAFT_PREFIX, MAX_DRAFTS, MAX_DRAFT_CHARS, touchDraft } from "../use-chat-draft";

/** localStorage's shape, in insertion order like the browser's. */
function store(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}
const write = (s: ReturnType<typeof store>, id: string, text: string) => {
  if (text) s.setItem(DRAFT_PREFIX + id, text);
  else s.removeItem(DRAFT_PREFIX + id);
  touchDraft(s, id, !!text);
};
const drafts = (s: ReturnType<typeof store>) => [...s.m.keys()].filter((k) => k.startsWith(DRAFT_PREFIX)).map((k) => k.slice(DRAFT_PREFIX.length));

describe("draft storage bounds", () => {
  it("keeps the most recent MAX_DRAFTS conversations, dropping the oldest", () => {
    const s = store();
    for (let i = 0; i < MAX_DRAFTS + 5; i++) write(s, `c${i}`, `text ${i}`);
    expect(drafts(s)).toHaveLength(MAX_DRAFTS);
    expect(drafts(s)).not.toContain("c0");
    expect(drafts(s)).toContain(`c${MAX_DRAFTS + 4}`);
  });

  it("rewriting a draft makes it the newest, so it outlives older ones", () => {
    const s = store();
    for (let i = 0; i < MAX_DRAFTS; i++) write(s, `c${i}`, "x");
    write(s, "c0", "still typing");
    write(s, "new", "y");
    expect(drafts(s)).toContain("c0");
    expect(drafts(s)).not.toContain("c1");
  });

  it("drops the oldest past the total size, never the one being written", () => {
    const s = store();
    write(s, "old", "a".repeat(MAX_DRAFT_CHARS / 2));
    write(s, "mid", "b".repeat(MAX_DRAFT_CHARS / 2));
    write(s, "big", "c".repeat(MAX_DRAFT_CHARS + 10));
    expect(drafts(s)).toEqual(["big"]);
    expect(s.getItem(DRAFT_PREFIX + "big")).toHaveLength(MAX_DRAFT_CHARS + 10);
  });

  it("a cleared draft leaves the index, and the last one removes it", () => {
    const s = store();
    write(s, "a", "x");
    write(s, "a", "");
    expect([...s.m.keys()]).toEqual([]);
  });

  it("drafts saved before the index count as the oldest", () => {
    const s = store({ [DRAFT_PREFIX + "legacy"]: "kept from before" });
    for (let i = 0; i < MAX_DRAFTS; i++) write(s, `c${i}`, "x");
    expect(drafts(s)).not.toContain("legacy");
    expect(drafts(s)).toHaveLength(MAX_DRAFTS);
  });

  it("the reply quote goes with its draft", () => {
    const s = store({ "capka:draft-reply:r": '{"messageId":"m","quote":"q"}' });
    touchDraft(s, "r", true);
    for (let i = 0; i < MAX_DRAFTS; i++) write(s, `c${i}`, "x");
    expect(s.getItem("capka:draft-reply:r")).toBeNull();
  });
});
