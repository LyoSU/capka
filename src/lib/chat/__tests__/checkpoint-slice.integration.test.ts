import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { pool } from "@/lib/db";
import { loadActivePath, type PathRow } from "@/lib/chat/tree";
import { buildModelContext, type ContextRow } from "@/lib/chat/context/build";
import { contextIsDeep, thinkingIsDeep } from "@/lib/chat/context/provider-edits";
import { expandSteers, toUIMessages } from "@/lib/chat/presenter";
import { foldAssembledRows } from "@/lib/tasks/turn-taint";
import { sourcesFromOutput } from "@/lib/mcp/search-normalize";
import type { MessageMeta } from "@/lib/chat/contracts";

/**
 * The runner reads a conversation from its newest compaction checkpoint on. Everything it
 * derives from the path must come out the same as from the whole path: the model's view
 * (with and without cleared tool bodies), the taint fold, the depth gates, the head a late
 * checkpoint re-parents, and the source numbering — against a real Postgres, with 0, 1 and
 * 2 checkpoints, a regenerate and a continuation.
 */
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "cps-user";
const src = (n: number) => ({ n, title: `S${n}`, url: `https://s${n}.example` });
const reply = (text: string, n: number, extra: Partial<MessageMeta> = {}) => ({
  status: "completed",
  parts: [
    { type: "tool-call", id: `c${n}`, name: "web_search", input: { q: text } },
    { type: "tool-result", id: `c${n}`, output: { capkaSources: [src(n)], text: "x".repeat(200) } },
    { type: "text", text },
  ],
  ...extra,
});
const checkpoint = (summary: string, upTo: string, sources: number[]) =>
  ({ status: "completed", compaction: { summary, summarizedUpTo: upTo, sources: sources.map(src) } });

type Row = { id: string; parent: string | null; role: string; content: string; meta: unknown; taint?: boolean };
const C = "cps-chat";
const rows: Row[] = [
  { id: "u0", parent: null, role: "user", content: "find A", meta: null },
  { id: "a0", parent: "u0", role: "assistant", content: "A [1]", meta: reply("A [1]", 1, { contextTokens: 900_000 }), taint: true },
  { id: "cp1", parent: "a0", role: "assistant", content: "", meta: checkpoint("summary one [1]", "a0", [1]), taint: true },
  { id: "u1", parent: "cp1", role: "user", content: "find B", meta: null },
  { id: "a1", parent: "u1", role: "assistant", content: "B [2]", meta: reply("B [2]", 2, { contextDeep: true }) },
  { id: "cp2", parent: "a1", role: "assistant", content: "", meta: checkpoint("summary two [1] [2]", "a1", [1, 2]), taint: true },
  { id: "u2", parent: "cp2", role: "user", content: "find C", meta: null },
  { id: "a2", parent: "u2", role: "assistant", content: "C [3]", meta: reply("C [3]", 3, { contextTokens: 1_000 }) },
  { id: "u3", parent: "a2", role: "user", content: "and D?", meta: null },
  { id: "a3old", parent: "u3", role: "assistant", content: "D [4]", meta: reply("D [4]", 4) },
  { id: "a3", parent: "u3", role: "assistant", content: "", meta: { status: "running", parts: reply("half", 5).parts } },
].map((r) => ({ ...r, id: `cps-${r.id}`, parent: r.parent && `cps-${r.parent}` }));

// No checkpoint at all, and an assistant row that names a compaction but has text: not one.
const C0 = "cps-plain";
const plain: Row[] = [
  { id: "p-u0", parent: null, role: "user", content: "hi", meta: null },
  { id: "p-a0", parent: "p-u0", role: "assistant", content: "hello", meta: { status: "completed", compaction: { summary: "x", summarizedUpTo: "p-u0" } } },
  { id: "p-u1", parent: "p-a0", role: "user", content: "again", meta: null },
];

const id = (s: string) => `cps-${s}`;

// What the runner computes from a loaded path (runner.ts, the `replyParentId` block).
function derive(path: PathRow[], msgId: string) {
  const nodes = path.map((p) => p.node);
  const own = nodes.at(-1)?.id === msgId ? nodes.slice(0, -1) : nodes;
  const head = own[own.findLastIndex((n) => n.role !== "user") + 1]?.id;
  const sources: number[] = [];
  for (const n of nodes) {
    const meta = n.metadata as MessageMeta | null;
    sources.push(...(meta?.compaction?.sources ?? []).map((s) => s.n));
    for (const p of meta?.parts ?? []) if (p.type === "tool-result") sources.push(...(sourcesFromOutput(p.output) ?? []).map((s) => s.n));
  }
  const assembled = buildModelContext(nodes as ContextRow[], {});
  const cleared = buildModelContext(nodes as ContextRow[], { clearToolsKeepLast: 1 });
  return {
    view: toUIMessages(expandSteers(assembled) as never),
    clearedView: toUIMessages(expandSteers(cleared) as never),
    taint: foldAssembledRows(assembled),
    thinkingDeep: thinkingIsDeep(nodes, 200_000),
    toolsDeep: contextIsDeep(nodes, 200_000),
    head,
    maxSource: Math.max(0, ...sources),
  };
}

// The full-row read is the one selecting every column (the skeleton never names
// `untrusted_ingress`); return the ids it asked for.
async function fullReadIds(fn: () => Promise<unknown>) {
  const spy = vi.spyOn(pool, "query");
  try {
    await fn();
    const reads = spy.mock.calls
      .map((c) => c[0] as unknown as string | { text: string; values?: unknown[] })
      .map((q) => (typeof q === "string" ? { text: q, values: [] as unknown[] } : { text: q.text, values: q.values ?? [] }))
      .filter((q) => /from "messages"/.test(q.text) && /"untrusted_ingress"/.test(q.text));
    return reads.flatMap((q) => (q.values.find(Array.isArray) as string[]) ?? []).sort();
  } finally {
    spy.mockRestore();
  }
}

run("loading from the last checkpoint", () => {
  const clear = async () => {
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = ANY($1)`, [[C, C0]]);
    await pool.query(`DELETE FROM messages WHERE chat_id = ANY($1)`, [[C, C0]]);
    await pool.query(`DELETE FROM chats WHERE id = ANY($1)`, [[C, C0]]);
  };
  const insert = async (chatId: string, list: Row[]) => {
    const base = Date.UTC(2026, 0, 1);
    for (const [i, r] of list.entries()) {
      await pool.query(
        `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata, untrusted_ingress, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7, to_timestamp($8 / 1000.0) AT TIME ZONE 'UTC')`,
        [r.id, chatId, r.parent, r.role, r.content, r.meta === null ? null : JSON.stringify(r.meta), !!r.taint, base + i * 1000],
      );
    }
  };

  beforeAll(async () => {
    await clear();
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','cps@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$3), ($2,$3)`, [C, C0, U]);
    await insert(C, rows);
    await insert(C0, plain);
  });
  afterAll(clear);

  // replyParentId → this turn's msgId, as the runner would see them.
  const cases: [string, string, string, number][] = [
    ["no checkpoint on the path yet", id("a0"), "next", 0],
    ["one checkpoint", id("u1"), "next", 1],
    ["two checkpoints, a fresh turn", id("u3"), "next", 2],
    ["two checkpoints, regenerate beside an older reply", id("u3"), "regen", 2],
    ["two checkpoints, a continuation ending at its own row", id("a3"), id("a3"), 2],
  ];
  for (const [name, leaf, msgId, cps] of cases) {
    it(`${name}: the runner derives the same from the slice as from the whole path`, async () => {
      const whole = await loadActivePath(C, leaf);
      const sliced = await loadActivePath(C, leaf, undefined, undefined, { fromLastCheckpoint: true });
      const cpIds = whole.filter((p) => (p.node.metadata as MessageMeta | null)?.compaction).map((p) => p.node.id);
      expect(cpIds).toHaveLength(cps);
      expect(sliced[0].node.id).toBe(cps ? cpIds.at(-1) : whole[0].node.id);
      expect(sliced.map((p) => p.node.id)).toEqual(whole.slice(whole.length - sliced.length).map((p) => p.node.id));
      // Byte-identical, not merely equivalent — on one clock: a running row's `runningMs` is
      // `Date.now()` minus its start, and two reads a millisecond apart differ in it.
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 2));
      try {
        expect(JSON.stringify(derive(sliced, msgId))).toBe(JSON.stringify(derive(whole, msgId)));
      } finally {
        now.mockRestore();
      }
    });
  }

  it("the checkpoint's own mark keeps a sliced prompt tainted", async () => {
    const sliced = await loadActivePath(C, id("u3"), undefined, undefined, { fromLastCheckpoint: true });
    expect(sliced.every((p) => !p.node.untrustedIngress || p.node.id === id("cp2"))).toBe(true);
    expect(derive(sliced, "next").taint).toBe(true);
  });

  it("reads nothing above the newest checkpoint in full", async () => {
    const ids = await fullReadIds(() => loadActivePath(C, id("u3"), undefined, undefined, { fromLastCheckpoint: true }));
    expect(ids).toEqual([id("cp2"), id("u2"), id("a2"), id("u3")].sort());
  });

  it("keeps sibling info from the whole skeleton", async () => {
    const sliced = await loadActivePath(C, id("a3"), undefined, undefined, { fromLastCheckpoint: true });
    expect(sliced.at(-1)).toMatchObject({ siblingIndex: 1, siblingCount: 2 });
  });

  it("a window without the flag still opens above a checkpoint (the transcript keeps every row)", async () => {
    const windowed = await loadActivePath(C, id("u3"), undefined, { limit: 6 });
    expect(windowed.map((p) => p.node.id)).toContain(id("cp2"));
    expect(windowed.map((p) => p.node.id)).toContain(id("a1"));
    const both = await loadActivePath(C, id("u3"), undefined, { limit: 100 }, { fromLastCheckpoint: true });
    expect(both[0].node.id).toBe(id("cp2"));
  });

  it("with no checkpoint, or an assistant row with text that names one, the whole path comes back", async () => {
    const whole = await loadActivePath(C0, "p-u1");
    const sliced = await loadActivePath(C0, "p-u1", undefined, undefined, { fromLastCheckpoint: true });
    expect(sliced.map((p) => p.node.id)).toEqual(["p-u0", "p-a0", "p-u1"]);
    expect(sliced.map((p) => p.node.id)).toEqual(whole.map((p) => p.node.id));
  });
});
