import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { resolveActiveChat } from "../bot";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run active-leaf-status.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

// Which chat a Telegram message lands in, against the real tables: the link's pinned
// chat while it exists, else the person's main conversation, pinned on first use.
const U = "tg-leaf-user";
const TG = 990_100_001;
const LINK = "tg-leaf-link";
const chat = (suffix: string) => `tg-leaf-chat-${suffix}`;

async function seedChat(suffix: string, leaf?: Record<string, unknown>) {
  await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2)`, [chat(suffix), U]);
  if (!leaf) return;
  const id = `tg-leaf-msg-${suffix}`;
  await pool.query(`INSERT INTO messages (id, chat_id, role, content, metadata) VALUES ($1,$2,'assistant','',$3::jsonb)`, [id, chat(suffix), JSON.stringify(leaf)]);
  await pool.query(`UPDATE chats SET active_leaf_id = $1 WHERE id = $2`, [id, chat(suffix)]);
}
const link = (activeChatId: string | null) => ({ id: LINK, userId: U, activeChatId });

run("resolveActiveChat", () => {
  const clean = async () => {
    await pool.query(`DELETE FROM telegram_links WHERE id = $1`, [LINK]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE user_id = $1)`, [U]);
    await pool.query(`DELETE FROM chats WHERE user_id = $1`, [U]);
  };
  beforeAll(async () => {
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'T','tg-leaf@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await clean();
    await pool.query(`INSERT INTO telegram_links (id, user_id, telegram_user_id) VALUES ($1,$2,$3)`, [LINK, U, TG]);
    await seedChat("done", { status: "completed", parts: [] });
    await seedChat("empty");
  });
  afterAll(async () => {
    await clean();
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("resolves the pinned chat while it exists", async () => {
    expect(await resolveActiveChat(link(chat("done")))).toMatchObject({ id: chat("done"), activeLeafId: "tg-leaf-msg-done" });
    expect(await resolveActiveChat(link(chat("empty")))).toMatchObject({ id: chat("empty"), activeLeafId: null });
  });

  it("falls back to the main conversation and pins it", async () => {
    const [a, b] = await Promise.all([resolveActiveChat(link(null)), resolveActiveChat(link(null))]);
    expect(a).toMatchObject({ kind: "main", title: null, projectId: null, activeLeafId: null });
    // Two back-to-back messages land on the same row, not two.
    expect(b.id).toBe(a.id);
    const [pinned] = (await pool.query(`SELECT active_chat_id FROM telegram_links WHERE id = $1`, [LINK])).rows;
    expect(pinned.active_chat_id).toBe(a.id);
    expect((await resolveActiveChat(link(a.id))).id).toBe(a.id);
  });
});
