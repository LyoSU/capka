import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { pool } from "@/lib/db";
import { loadActivePath } from "@/lib/chat/tree";
import { loadTranscript, TRANSCRIPT_WINDOW } from "@/lib/chat/transcript";

/**
 * A long main conversation opens on its last stretch, against a real Postgres: the
 * full-row read asks for that stretch's ids and no others, while the skeleton still
 * spans the whole branch — and the model's loader, called without a window, still
 * gets every row.
 */
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "twin-user";
const C = "twin-chat";
const TURNS = 120;

// u0 a0 … u119 a119, with a compaction checkpoint below a60.
const path: { id: string; role: string }[] = [];
for (let i = 0; i < TURNS; i++) {
  path.push({ id: `twin-u${i}`, role: "user" }, { id: `twin-a${i}`, role: "assistant" });
  if (i === 60) path.push({ id: "twin-cp", role: "assistant" });
}
const leaf = path[path.length - 1].id;

// Every statement the pool runs while `fn` does, with its parameters.
async function capture<T>(fn: () => Promise<T>) {
  const spy = vi.spyOn(pool, "query");
  try {
    const out = await fn();
    const calls = spy.mock.calls.map((c) => {
      const q = c[0] as unknown as string | { text: string; values?: unknown[] };
      return typeof q === "string" ? { text: q, values: (c[1] ?? []) as unknown[] } : { text: q.text, values: q.values ?? [] };
    });
    return { out, calls };
  } finally {
    spy.mockRestore();
  }
}
// The full-row read is the one selecting every column; the skeleton never names `untrusted_ingress`.
const fullReadIds = (calls: { text: string; values: unknown[] }[]) => {
  const reads = calls.filter((c) => /from "messages"/.test(c.text) && /"untrusted_ingress"/.test(c.text));
  expect(reads).toHaveLength(1);
  return (reads[0].values.find(Array.isArray) as string[]).slice().sort();
};

run("transcript window", () => {
  const clear = async () => {
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C]);
  };

  beforeAll(async () => {
    await clear();
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','twin@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id, kind) VALUES ($1,$2,'main')`, [C, U]);
    const base = Date.UTC(2026, 0, 1);
    await pool.query(
      `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata, created_at)
       SELECT id, $1, parent, role, 'text of ' || id, $2::jsonb, to_timestamp(($3 + ord * 1000) / 1000.0) AT TIME ZONE 'UTC'
       FROM unnest($4::text[], $5::text[], $6::text[]) WITH ORDINALITY AS t(id, parent, role, ord)`,
      [C, JSON.stringify({ status: "completed" }), base,
        path.map((p) => p.id), path.map((_, i) => (i === 0 ? null : path[i - 1].id)), path.map((p) => p.role)],
    );
    await pool.query(`UPDATE chats SET active_leaf_id = $2 WHERE id = $1`, [C, leaf]);
    const [{ n }] = (await pool.query(`SELECT count(*)::int AS n FROM messages WHERE chat_id = $1`, [C])).rows;
    expect(n).toBe(path.length);
  });

  afterAll(clear);

  it("opens on the last stretch, reading only its rows in full", async () => {
    const { out, calls } = await capture(() => loadTranscript(C, U, false, leaf));
    const ids = out.map((m) => m.id);
    expect(ids).toEqual(path.slice(path.length - TRANSCRIPT_WINDOW).map((p) => p.id));
    expect(ids[0]).toMatch(/^twin-u/);
    expect(out[0].metadata.parentId).not.toBeNull();
    expect(fullReadIds(calls)).toEqual(ids.slice().sort());
  });

  it("Show earlier reads the stretch above, and only it", async () => {
    const first = path[path.length - TRANSCRIPT_WINDOW].id;
    const { out, calls } = await capture(() => loadTranscript(C, U, false, leaf, undefined, { before: first }));
    const ids = out.map((m) => m.id);
    const end = path.length - TRANSCRIPT_WINDOW;
    expect(ids.at(-1)).toBe(path[end - 1].id);
    expect(ids[0]).toMatch(/^twin-u/);
    expect(ids.length).toBeGreaterThanOrEqual(TRANSCRIPT_WINDOW);
    expect(fullReadIds(calls)).toEqual(ids.slice().sort());
  });

  it("walks up past the compaction checkpoint and ends at the root", async () => {
    let first = path[path.length - TRANSCRIPT_WINDOW].id;
    const seen: string[] = [];
    for (let guard = 0; guard < 20; guard++) {
      const earlier = await loadTranscript(C, U, false, leaf, undefined, { before: first });
      if (earlier.length === 0) break;
      seen.unshift(...earlier.map((m) => m.id));
      first = earlier[0].id;
    }
    expect(seen).toEqual(path.slice(0, path.length - TRANSCRIPT_WINDOW).map((p) => p.id));
    expect(seen).toContain("twin-cp");
  });

  it("reaches back to a deep-linked old message, running to the leaf", async () => {
    const { out, calls } = await capture(() => loadTranscript(C, U, false, leaf, undefined, { around: "twin-a3" }));
    const ids = out.map((m) => m.id);
    expect(ids[0]).toBe("twin-u3");
    expect(ids.at(-1)).toBe(leaf);
    expect(fullReadIds(calls)).toEqual(ids.slice().sort());
  });

  it("leaves the model's loader whole", async () => {
    expect((await loadActivePath(C, leaf)).map((p) => p.node.id)).toEqual(path.map((p) => p.id));
  });
});
