import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

// Stop has to stop the model, not ask it to stop at the next 5-second heartbeat:
// the person watching sees every word the turn writes in between, and the row then
// keeps words they never saw arrive. A slow mock stream (~5 s of text) is cancelled
// through the real queue and realtime, against the real database.
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({
    model: new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunkDelayInMs: 50,
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "1" },
            ...Array.from({ length: 100 }, (_, i) => ({ type: "text-delta", id: "1", delta: `w${i} ` })),
            { type: "text-end", id: "1" },
            { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 100 } } },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ] as any,
        }),
      }),
    }),
    provider: "mock",
    modelId: "mock-model",
  }),
}));
vi.mock("@/lib/sandbox/tools", () => ({
  loadSandboxTools: async () => ({ tools: {}, close: async () => {} }),
}));
vi.mock("@/lib/vault/spaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vault/spaces")>()),
  getOrCreateSpace: async () => "e2e-space",
}));
vi.mock("@/lib/vault/manifest", () => ({ buildMemoryManifest: async () => "" }));
vi.mock("@/lib/vault/tools", () => ({ makeVaultMemoryTools: async () => ({}) }));
vi.mock("@/lib/vault/extract", () => ({ extractFacts: async () => {} }));

import { pool } from "../db";
import { realtime } from "../realtime";
import { requestCancel, type TaskRow } from "../tasks/queue";
import { runAgentTask } from "../tasks/runner";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;
const U = "e2e-cancel-user";
const C = "e2e-cancel-chat";
const T = "e2e-cancel-1";

run("Stop reaches a running turn promptly", () => {
  beforeAll(async () => {
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'E','e2e-cancel@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING`, [C, U]);
    await pool.query(`DELETE FROM tasks WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM usage WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM messages WHERE chat_id=$1`, [C]);
    await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('cm1',$1,'user','hi')`, [C]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM messages WHERE chat_id=$1`, [C]);
    await pool.query(`DELETE FROM usage WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM chats WHERE id=$1`, [C]);
    await pool.query(`DELETE FROM "user" WHERE id=$1`, [U]);
  });

  it("aborts the stream within the bound, and keeps exactly what was published", async () => {
    const events: Array<Record<string, unknown> & { at: number }> = [];
    let cancelAt = 0;
    const unsub = await realtime.subscribe(`user:${U}`, (d) => {
      const e = { ...(d as Record<string, unknown>), at: Date.now() };
      events.push(e);
      if (!cancelAt && events.filter((x) => x.type === "task:text-delta").length >= 3) {
        cancelAt = Date.now();
        void requestCancel(T);
      }
    });

    const { rows } = await pool.query<TaskRow>(
      `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts)
       VALUES ($1, $2, $3, 'running', $4::jsonb, 'w-e2e', now() + interval '5 minutes', now(), 1)
       RETURNING *`,
      [T, C, U, JSON.stringify({ replyParentId: "cm1" })],
    );
    await runAgentTask(rows[0], "w-e2e");
    await new Promise((r) => setTimeout(r, 300));
    unsub();

    expect(cancelAt).toBeGreaterThan(0);
    const deltas = events.filter((e) => e.type === "task:text-delta");
    const finish = events.find((e) => e.type === "task:finish");
    expect(finish?.status).toBe("cancelled");
    // The heartbeat alone would leave up to 5 s of text streaming after the click.
    expect(Math.max(...deltas.map((e) => e.at)) - cancelAt).toBeLessThan(300);
    expect(finish!.at - cancelAt).toBeLessThan(1500);

    // What a reload shows is what streamed — nothing the client never received
    // (the stored content is trimmed; a trailing space is not a visible word).
    const published = deltas.map((e) => e.delta).join("").trim();
    const msg = await pool.query(`SELECT content, metadata FROM messages WHERE chat_id=$1 AND role='assistant'`, [C]);
    expect(msg.rows[0].metadata.status).toBe("cancelled");
    expect(msg.rows[0].content).toBe(published);
    expect((await pool.query(`SELECT status FROM tasks WHERE id=$1`, [T])).rows[0].status).toBe("cancelled");
    // One ledger row at most for the one task — a cancel never bills twice.
    expect((await pool.query(`SELECT count(*)::int AS n FROM usage WHERE task_id=$1`, [T])).rows[0].n).toBeLessThanOrEqual(1);
  }, 30_000);
});
