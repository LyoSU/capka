import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run pins.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "pins-test-user";
const OTHER = "pins-test-other";
const CHAT = "pins-chat";
const OTHER_CHAT = "pins-other-chat";

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession: session, requireActive: session };
});

const as = (userId: string) => session.mockResolvedValue({ userId, role: "user", status: "active" });
const ctx = (id = CHAT) => ({ params: Promise.resolve({ id }) });
async function patch(body: unknown, id = CHAT) {
  const { PATCH } = await import("../[id]/pins/route");
  return PATCH(new Request("http://x", { method: "PATCH", body: typeof body === "string" ? body : JSON.stringify(body) }), ctx(id));
}
async function ids(res: Response) {
  return ((await res.json()) as { pins: { id: string }[] }).pins.map((p) => p.id);
}

run("pinned messages", () => {
  beforeAll(async () => {
    const { pool } = await import("@/lib/db");
    for (const u of [U, OTHER]) {
      await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'P',$2) ON CONFLICT (id) DO NOTHING`, [u, `${u}@test.local`]);
    }
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2), ($3,$4)`, [CHAT, U, OTHER_CHAT, OTHER]);
    // m1 → m2 → m3 is the shown branch; m2b is m2's other version; then 25 rows for the bound.
    const rows: [string, string | null, string, string][] = [
      ["m1", null, "user", "Що в **звіті**?"],
      ["m2", "m1", "assistant", "```py\nprint(1)\n```"],
      ["m2b", "m1", "assistant", "Інша версія"],
      ["m3", "m2", "user", "Дякую"],
    ];
    for (let i = 0; i < 25; i++) rows.push([`b${i}`, i ? `b${i - 1}` : "m3", "user", `row ${i}`]);
    let t = Date.parse("2026-01-01T00:00:00Z");
    for (const [id, parent, role, content] of rows) {
      await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, created_at) VALUES ($1,$2,$3,$4,$5,$6)`, [id, CHAT, parent, role, content, new Date(t += 1000)]);
    }
    await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('x1',$1,'user','theirs')`, [OTHER_CHAT]);
    await pool.query(`UPDATE chats SET active_leaf_id = 'b24' WHERE id = $1`, [CHAT]);
  });
  afterAll(async () => {
    const { pool } = await import("@/lib/db");
    await pool.query(`DELETE FROM chats WHERE user_id = ANY($1)`, [[U, OTHER]]);
    await pool.query(`DELETE FROM "user" WHERE id = ANY($1)`, [[U, OTHER]]);
  });

  it("pins and unpins, listing the shown branch oldest first with plain snippets", async () => {
    as(U);
    expect(await ids(await patch({ messageId: "m2", pinned: true }))).toEqual(["m2"]);
    const res = await patch({ messageId: "m1", pinned: true });
    expect(res.status).toBe(200);
    expect((await res.json()).pins).toEqual([{ id: "m1", text: "Що в звіті?" }, { id: "m2", text: "", kind: "code" }]);
    // Pinning again changes nothing.
    expect(await ids(await patch({ messageId: "m1", pinned: true }))).toEqual(["m1", "m2"]);
    expect(await ids(await patch({ messageId: "m2", pinned: false }))).toEqual(["m1"]);
    const { GET } = await import("../[id]/pins/route");
    expect(await ids(await GET(new Request("http://x"), ctx()))).toEqual(["m1"]);
  });

  it("keeps a pin on a version that is not shown out of the bar", async () => {
    as(U);
    const res = await patch({ messageId: "m2b", pinned: true });
    expect(res.status).toBe(200);
    expect(await ids(res)).not.toContain("m2b");
    await patch({ messageId: "m2b", pinned: false });
  });

  it("refuses bad bodies with 400", async () => {
    as(U);
    for (const body of [{}, { messageId: "m1" }, { messageId: "m1", pinned: "yes" }, { messageId: "", pinned: true }, { messageId: "m1", pinned: true, extra: 1 }, "not json", "null"]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("lets only the chat's owner read or pin, and only that chat's messages", async () => {
    as(OTHER);
    const { GET } = await import("../[id]/pins/route");
    expect((await GET(new Request("http://x"), ctx())).status).toBe(404);
    expect((await patch({ messageId: "m3", pinned: true })).status).toBe(404);
    as(U);
    expect((await patch({ messageId: "x1", pinned: true })).status).toBe(404);
    expect((await patch({ messageId: "x1", pinned: true }, OTHER_CHAT)).status).toBe(404);
  });

  it("holds at most 20 pins per chat", async () => {
    as(U);
    // m1 is pinned; 19 more reach the bound.
    for (let i = 0; i < 19; i++) expect((await patch({ messageId: `b${i}`, pinned: true })).status).toBe(200);
    const over = await patch({ messageId: "b19", pinned: true });
    expect(over.status).toBe(409);
    expect((await over.json()).code).toBe("PIN_LIMIT");
    // At the bound, re-pinning one already pinned and unpinning still work.
    expect((await patch({ messageId: "b0", pinned: true })).status).toBe(200);
    expect((await patch({ messageId: "b0", pinned: false })).status).toBe(200);
    expect((await patch({ messageId: "b19", pinned: true })).status).toBe(200);
  });

  it("goes with its row", async () => {
    const { pool } = await import("@/lib/db");
    await pool.query(`DELETE FROM messages WHERE id = 'b23'`);
    await pool.query(`UPDATE chats SET active_leaf_id = 'b22' WHERE id = $1`, [CHAT]);
    await pool.query(`UPDATE messages SET pinned_at = now() WHERE id = 'b22'`);
    as(U);
    const { GET } = await import("../[id]/pins/route");
    const list = await ids(await GET(new Request("http://x"), ctx()));
    expect(list.at(-1)).toBe("b22");
    await pool.query(`DELETE FROM messages WHERE id = 'b22'`);
    expect(await ids(await GET(new Request("http://x"), ctx()))).not.toContain("b22");
  });
});
