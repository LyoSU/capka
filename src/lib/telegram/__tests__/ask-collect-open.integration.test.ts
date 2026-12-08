import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { Bot } from "grammy";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run ask-collect-open.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({ isShared: false, modelId: "m", provider: "openai", configId: "cfg" }),
}));
vi.mock("@/lib/billing/limits", () => ({ reserveBudget: async () => ({ allowed: true }), releaseHold: async () => {} }));
vi.mock("@/lib/rate-limit", () => ({ take: () => ({ ok: true }) }));
vi.mock("@/lib/tasks/events", () => ({ publishTaskEvent: async () => {} }));
// No task row is written: a live worker on the same database would claim it.
vi.mock("@/lib/tasks/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks/queue")>()),
  enqueueTask: async (t: { id: string }) => ({ id: t.id, created: true }),
  notifyTaskEnqueued: async () => {},
}));

import { pool } from "@/lib/db";
import { answerAskForUser, answerElicitationForUser } from "@/lib/ask/authed";
import { startAskCollection, onAskText } from "../ask-collect";

const U = "aco-user";
const C = "aco-chat";
const TG = 990_300_001;
const form = { fields: [{ id: "q", label: "Your name?", kind: "text" as const }] };
const bot = { api: { sendMessage: vi.fn(async () => {}) } } as unknown as Bot;

/**
 * A question raised in a main conversation can be answered from the web while the
 * Telegram DM still collects it. The answer lands at once; the row's `status` flips only
 * when the continuation writes its first snapshot. Text typed in Telegram in between is
 * a new message, not a late answer that would be refused as "expired".
 */
run("telegram ask-collect: a question answered in the other window", () => {
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  beforeAll(async () => {
    await q(`INSERT INTO "user" (id, name, email) VALUES ($1,'A','aco@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await q(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING`, [C, U]);
  });
  beforeEach(async () => {
    await q(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await q(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await q(`DELETE FROM pending_elicitation WHERE chat_id = $1`, [C]);
    await q(`INSERT INTO messages (id, chat_id, role, content, metadata) VALUES ('aco-a1', $1, 'assistant', '', $2::jsonb)`, [
      C, JSON.stringify({ status: "awaiting_answer", parts: [{ type: "tool-call", id: "q1", name: "ask", input: {}, answer: { form } }] }),
    ]);
    await q(`UPDATE chats SET active_leaf_id = 'aco-a1' WHERE id = $1`, [C]);
  });
  afterAll(async () => {
    await q(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await q(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await q(`DELETE FROM pending_elicitation WHERE chat_id = $1`, [C]);
    await q(`DELETE FROM chats WHERE id = $1`, [C]);
    await q(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("an ask: captured while open, a new message once the web answered it", async () => {
    await startAskCollection(bot, TG, { userId: U, messageId: "aco-a1", form, kind: "ask" });
    expect(await answerAskForUser(U, { messageId: "aco-a1", action: "submit", values: { q: "web" } })).toBe("applied");
    // The precondition the old check missed: the status still says it waits.
    expect((await q(`SELECT metadata->>'status' AS s FROM messages WHERE id = 'aco-a1'`))[0].s).toBe("awaiting_answer");
    expect(await onAskText(bot, TG, U, "a new message")).toBe(false);
  });

  it("an ask still open is answered from Telegram", async () => {
    await startAskCollection(bot, TG, { userId: U, messageId: "aco-a1", form, kind: "ask" });
    expect(await onAskText(bot, TG, U, "phone")).toBe(true);
    const meta = (await q(`SELECT metadata FROM messages WHERE id = 'aco-a1'`))[0].metadata;
    expect(meta.parts[0].answer.value).toEqual({ action: "submit", values: { q: "phone" } });
  });

  it("an elicitation: a new message once the web answered it", async () => {
    await q(`INSERT INTO pending_elicitation (id, chat_id, message_id, user_id, form) VALUES ('aco-e1', $1, 'aco-a1', $2, $3::jsonb)`, [C, U, JSON.stringify(form)]);
    await startAskCollection(bot, TG, { userId: U, messageId: "aco-a1", form, kind: "elicitation", ttlMs: 60_000 });
    expect(await answerElicitationForUser(U, { messageId: "aco-a1", action: "submit", values: { q: "web" } })).toBe(true);
    expect(await onAskText(bot, TG, U, "a new message")).toBe(false);
  });
});
