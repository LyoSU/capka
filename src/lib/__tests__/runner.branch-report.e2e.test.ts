import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

// A branch's turn through the real runner: a completed one reports to its main and is
// not re-titled; a stopped one reports nothing. Same stubs as runner.e2e.test.ts.
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({
    model: new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: "Compared all three; B is cheapest." },
            { type: "text-end", id: "1" },
            { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5 } } },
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

import { pool } from "../db";
import type { TaskRow } from "../tasks/queue";
import { runAgentTask } from "../tasks/runner";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;
const U = "e2e-branch-user";
const M = "e2e-branch-main";
const B = "e2e-branch-b";

const claimed = async (id: string, cancel = false) => (await pool.query<TaskRow>(
  `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts, cancel_requested)
   VALUES ($1, $2, $3, 'running', $4::jsonb, 'w-e2e-branch', now() + interval '5 minutes', now(), 1, $5) RETURNING *`,
  [id, B, U, JSON.stringify({ replyParentId: "e2e-brief" }), cancel],
)).rows[0];
const reports = async () => (await pool.query(`SELECT result FROM background_jobs WHERE chat_id = $1`, [M])).rows;

run("runAgentTask in a branch the main started", () => {
  beforeAll(async () => {
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'E','e2e-branch@test.local')`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id, kind) VALUES ($1,$2,'main')`, [M, U]);
    await pool.query(`INSERT INTO chats (id, user_id, parent_chat_id, title) VALUES ($1,$2,$3,'Compare suppliers')`, [B, U, M]);
  });
  beforeEach(async () => {
    await pool.query(`DELETE FROM background_jobs WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE user_id = $1`, [U]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM messages WHERE chat_id IN ($1,$2)`, [M, B]);
    await pool.query(`INSERT INTO messages (id, chat_id, role, content, platform) VALUES ('e2e-brief',$1,'user','Compare the offers.','branch')`, [B]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM background_jobs WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM usage WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("a completed turn answering the brief reports its reply to the main, and keeps the branch's title", async () => {
    await runAgentTask(await claimed("e2e-branch-1"), "w-e2e-branch");
    await new Promise((r) => setTimeout(r, 500)); // the dispatch and the aux passes are fire-and-forget
    const rows = await reports();
    expect(rows).toHaveLength(1);
    expect(rows[0].result).toEqual({ outcome: "branch", state: "done", summary: "Compared all three; B is cheapest." });
    const [{ title }] = (await pool.query(`SELECT title FROM chats WHERE id = $1`, [B])).rows;
    expect(title).toBe("Compare suppliers");
    // The main was idle, so the report was delivered there straight away.
    const notice = (await pool.query(`SELECT metadata FROM messages WHERE chat_id = $1 AND platform = 'job'`, [M])).rows;
    expect(notice.map((n) => n.metadata.jobNotice.outcome)).toEqual(["branch"]);
  });

  it("a stopped turn reports nothing", async () => {
    await runAgentTask(await claimed("e2e-branch-2", true), "w-e2e-branch");
    await new Promise((r) => setTimeout(r, 300));
    expect((await pool.query(`SELECT status FROM tasks WHERE id = 'e2e-branch-2'`)).rows[0].status).toBe("cancelled");
    expect(await reports()).toHaveLength(0);
  });
});
