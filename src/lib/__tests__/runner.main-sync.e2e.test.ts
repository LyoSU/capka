import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

// One main conversation, two windows (the web page and the Telegram DM), answered by
// the real runner against a real database. See runner.e2e.test.ts for the mock set.
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({
    model: new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "Hello" }, { type: "text-end", id: "1" },
            { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ] as any,
        }),
      }),
    }),
    provider: "mock",
    modelId: "mock-model",
  }),
}));
vi.mock("@/lib/sandbox/tools", () => ({ loadSandboxTools: async () => ({ tools: {}, close: async () => {} }) }));
vi.mock("@/lib/vault/spaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vault/spaces")>()),
  getOrCreateSpace: async () => "e2e-space",
}));
vi.mock("@/lib/vault/manifest", () => ({ buildMemoryManifest: async () => "" }));
vi.mock("@/lib/vault/tools", () => ({ makeVaultMemoryTools: async () => ({}) }));
vi.mock("@/lib/vault/extract", () => ({ extractFacts: async () => {} }));
// Every sink the run makes, and what it was finally asked to deliver.
const { sinks } = vi.hoisted(() => ({ sinks: [] as { origin: unknown; finish: ReturnType<typeof vi.fn> }[] }));
vi.mock("@/lib/tasks/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tasks/delivery")>()),
  makeDeliverySink: (origin: unknown) => {
    const s = { origin, finish: vi.fn(async () => {}) };
    sinks.push(s);
    return { push: () => {}, finish: s.finish, sendFiles: async () => {}, dispose: () => {} };
  },
}));

import { pool } from "../db";
import type { TaskRow } from "../tasks/queue";
import { runAgentTask } from "../tasks/runner";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;
const U = "e2e-msync-user";
const C = "e2e-msync-main";
const TG = 990_400_001;

run("runAgentTask in a main conversation reached from Telegram", () => {
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const clean = async () => {
    await q(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await q(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await q(`DELETE FROM usage WHERE user_id = $1`, [U]);
    await q(`DELETE FROM tasks WHERE user_id = $1`, [U]);
  };
  beforeAll(async () => {
    await q(`INSERT INTO "user" (id, name, email) VALUES ($1,'E','e2e-msync@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await q(`INSERT INTO chats (id, user_id, kind) VALUES ($1, $2, 'main') ON CONFLICT (id) DO NOTHING`, [C, U]);
    await q(`INSERT INTO telegram_links (id, user_id, telegram_user_id, active_chat_id) VALUES ('e2e-msync-link', $1, $2, $3) ON CONFLICT (id) DO NOTHING`, [U, TG, C]);
  });
  afterAll(async () => {
    await clean();
    await q(`DELETE FROM telegram_links WHERE user_id = $1`, [U]);
    await q(`DELETE FROM chats WHERE id = $1`, [C]);
    await q(`DELETE FROM "user" WHERE id = $1`, [U]);
  });
  // A web send u1 waits for its reply; `second` is the next message, from `platform`.
  beforeEach(async () => {
    await clean();
    sinks.length = 0;
    await q(`INSERT INTO messages (id, chat_id, parent_id, role, content, platform) VALUES ('ems-u1', $1, NULL, 'user', 'from the web', 'web')`, [C]);
    await q(`UPDATE chats SET active_leaf_id = 'ems-u1' WHERE id = $1`, [C]);
  });
  const follow = async (platform: string) => {
    await q(`INSERT INTO messages (id, chat_id, parent_id, role, content, platform) VALUES ('ems-u2', $1, 'ems-u1', 'user', 'and more', $2)`, [C, platform]);
    await q(`UPDATE chats SET active_leaf_id = 'ems-u2' WHERE id = $1`, [C]);
  };
  // The web send's own task: no origin of its own. Inserted already claimed, as in
  // runner.e2e.test.ts, so a worker on the same database cannot take it first.
  const runWebTurn = async () => {
    const [task] = await q(
      `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts)
       VALUES ('ems-t1', $1, $2, 'running', $3::jsonb, 'w-ems', now() + interval '5 minutes', now(), 1) RETURNING *`,
      [C, U, JSON.stringify({ replyParentId: "ems-u1" })],
    );
    await runAgentTask(task as TaskRow, "w-ems");
    return (await q(`SELECT id, parent_id FROM messages WHERE chat_id = $1 AND role = 'assistant'`, [C]))[0] as { id: string; parent_id: string };
  };
  const promptsOnly = { platform: "telegram", telegramChatId: TG, locale: undefined, promptsOnly: true };
  const full = { ...promptsOnly, promptsOnly: false };

  it("a web turn alone reaches Telegram with prompts only", async () => {
    await follow("web");
    await runWebTurn();
    expect(sinks.map((s) => s.origin)).toEqual([promptsOnly]);
  }, 30_000);

  it("a Telegram message folded into the web turn gets the whole reply in Telegram", async () => {
    await follow("telegram"); // its enqueue folded into ems-t1: no task of its own
    const reply = await runWebTurn();
    expect(reply.parent_id).toBe("ems-u2");
    expect(sinks.map((s) => s.origin)).toEqual([promptsOnly, full]);
    expect(sinks[1].finish).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", text: "Hello" }));
  }, 30_000);

  it("a Telegram message whose queued task the web turn absorbs gets the whole reply in Telegram", async () => {
    await follow("telegram");
    await q(`INSERT INTO tasks (id, chat_id, user_id, status, payload) VALUES ('ems-t2', $1, $2, 'queued', $3::jsonb)`, [
      C, U, JSON.stringify({ origin: { platform: "telegram", telegramChatId: TG } }),
    ]);
    await runWebTurn();
    expect(await q(`SELECT id FROM tasks WHERE id = 'ems-t2'`)).toEqual([]);
    expect(sinks.map((s) => s.origin)).toEqual([promptsOnly, full]);
    expect(sinks[1].finish).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", text: "Hello" }));
  }, 30_000);

  it("a send committed while the turn places its reply chains onto it, not beside it", async () => {
    // A send (route.ts) holding the chat row: its message is saved and the leaf moved,
    // not yet committed, when the turn reaches the point of hanging its reply.
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM chats WHERE id = $1 FOR NO KEY UPDATE", [C]);
      await holder.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, platform) VALUES ('ems-u3', $1, 'ems-u1', 'user', 'meanwhile', 'web')`, [C]);
      await holder.query(`UPDATE chats SET active_leaf_id = 'ems-u3' WHERE id = $1`, [C]);
      const [{ pid }] = (await holder.query("SELECT pg_backend_pid() AS pid")).rows;
      const turn = runWebTurn();
      await vi.waitFor(async () => {
        const [{ n }] = await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pg_blocking_pids(pid) @> ARRAY[$1::int]`, [pid]);
        expect(n).toBe(1);
      }, { timeout: 20_000, interval: 20 });
      await holder.query("COMMIT");
      const reply = await turn;
      expect(reply.parent_id).toBe("ems-u3");
      expect((await q(`SELECT active_leaf_id FROM chats WHERE id = $1`, [C]))[0].active_leaf_id).toBe(reply.id);
    } finally {
      holder.release();
    }
  }, 40_000);
});
