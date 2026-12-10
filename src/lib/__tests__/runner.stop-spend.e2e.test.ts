import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { tool } from "ai";
import { z } from "zod";

// A Stop lands mid-step, and a step's usage arrives only with its `finish-step`: a
// stopped reply used to record no spend at all, though the provider billed the prompt
// and every token it sent. These drive real turns against the real database and check
// the ledger row and the message's (i) figures agree — and that a turn that finishes
// is billed exactly as before.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Chunk = any;
const state = vi.hoisted(() => ({
  provider: "mock",
  // One script per model call; the last repeats.
  scripts: [] as Chunk[][],
  calls: [] as { prompt: unknown; includeRawChunks?: boolean }[],
}));
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({
    model: new MockLanguageModelV3({
      doStream: async (opts) => {
        state.calls.push(opts as never);
        const chunks = state.scripts[Math.min(state.calls.length - 1, state.scripts.length - 1)];
        return { stream: simulateReadableStream({ chunkDelayInMs: 20, chunks }) };
      },
    }),
    provider: state.provider,
    modelId: "mock-model",
  }),
}));
vi.mock("@/lib/sandbox/tools", () => ({
  loadSandboxTools: async () => ({
    tools: { noop: tool({ inputSchema: z.object({}), execute: async () => "ok" }) },
    close: async () => {},
  }),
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
import { requestCancel, reconcileZombies, type TaskRow } from "../tasks/queue";
import { runAgentTask } from "../tasks/runner";
import { reconcileUsage } from "../usage";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;
const U = "e2e-spend-user";
const C = "e2e-spend-chat";

const text = (n: number): Chunk[] => [
  { type: "text-start", id: "1" },
  ...Array.from({ length: n }, (_, i) => ({ type: "text-delta", id: "1", delta: `word${i} ` })),
  { type: "text-end", id: "1" },
];
const finish = (unified: string, input: number, output: number, cacheRead = 0): Chunk => ({
  type: "finish", finishReason: { unified, raw: unified },
  usage: { inputTokens: { total: input + cacheRead, noCache: input, cacheRead }, outputTokens: { total: output } },
});

type Meta = { status: string; llmCalls?: number; usage?: { input: number; output: number; cached: number; cacheWrite?: number; estimated?: boolean } };
const start = async (id: string) => (await pool.query<TaskRow>(
  `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts)
   VALUES ($1, $2, $3, 'running', $4::jsonb, 'w-e2e-spend', now() + interval '5 minutes', now(), 1) RETURNING *`,
  [id, C, U, JSON.stringify({ replyParentId: "sp-u1" })])).rows[0];
const meta = async (id: string) => (await pool.query<{ metadata: Meta }>(
  `SELECT metadata FROM messages WHERE metadata->>'taskId' = $1`, [id])).rows[0].metadata;
const ledger = async (id: string) => (await pool.query<{ input_tokens: number | null; output_tokens: number | null; cached_input_tokens: number | null; pending: boolean; cost_usd: string | null }>(
  `SELECT input_tokens, output_tokens, cached_input_tokens, pending, cost_usd FROM usage WHERE task_id = $1`, [id])).rows;

/** Runs the task and presses Stop once `after` text deltas have been published. */
async function stopAfter(id: string, after: number) {
  let seen = 0;
  const unsub = await realtime.subscribe(`user:${U}`, (d) => {
    const e = d as { type: string; taskId?: string };
    if (e.type === "task:text-delta" && e.taskId === id && ++seen === after) void requestCancel(id);
  });
  try {
    await runAgentTask(await start(id), "w-e2e-spend");
  } finally {
    unsub();
  }
}

/** The ledger row and the message carry the same spend. */
function expectLedgerMatches(rows: Awaited<ReturnType<typeof ledger>>, m: Meta) {
  expect(rows).toHaveLength(1);
  expect(rows[0].pending).toBe(false);
  expect(rows[0].input_tokens).toBe(m.usage!.input + (m.usage!.cacheWrite ?? 0));
  expect(rows[0].output_tokens).toBe(m.usage!.output);
  expect(rows[0].cached_input_tokens).toBe(m.usage!.cached);
}

run("runAgentTask: a stopped turn records what it spent", () => {
  beforeAll(async () => {
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'E','e2e-spend@test.local') ON CONFLICT (id) DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING`, [C, U]);
  });
  beforeEach(async () => {
    Object.assign(state, { provider: "mock", scripts: [], calls: [] });
    await pool.query(`DELETE FROM background_jobs WHERE chat_id=$1`, [C]);
    await pool.query(`DELETE FROM tasks WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM usage WHERE user_id=$1`, [U]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id=$1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id=$1`, [C]);
    await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('sp-u1',$1,'user','write me a long list')`, [C]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM background_jobs WHERE chat_id=$1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id=$1`, [C]);
    await pool.query(`DELETE FROM usage WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE user_id=$1`, [U]);
    await pool.query(`DELETE FROM chats WHERE id=$1`, [C]);
    await pool.query(`DELETE FROM "user" WHERE id=$1`, [U]);
  });

  it("a Stop in the first step, before any usage arrived, bills an estimate and says so", async () => {
    state.scripts = [[{ type: "stream-start", warnings: [] }, ...text(200), finish("stop", 10, 100)]];
    await stopAfter("sp-first", 3);
    const m = await meta("sp-first");
    expect(m.status).toBe("cancelled");
    expect(m.llmCalls).toBe(1);
    expect(m.usage?.estimated).toBe(true);
    // The prompt carries at least the person's words; the output what streamed.
    expect(m.usage!.input).toBeGreaterThan(0);
    expect(m.usage!.output).toBeGreaterThan(0);
    expectLedgerMatches(await ledger("sp-first"), m);
  }, 30_000);

  it("a Stop after a finished step bills that step's real usage plus the cut step's estimate", async () => {
    state.scripts = [
      [{ type: "stream-start", warnings: [] }, { type: "tool-call", toolCallId: "t1", toolName: "noop", input: "{}" }, finish("tool-calls", 700, 9)],
      [{ type: "stream-start", warnings: [] }, ...text(200), finish("stop", 10, 100)],
    ];
    await stopAfter("sp-second", 3);
    const m = await meta("sp-second");
    expect(m.status).toBe("cancelled");
    expect(m.llmCalls).toBe(2);
    expect(m.usage?.estimated).toBe(true);
    // The cut step's prompt is at least the finished step's.
    expect(m.usage!.input).toBeGreaterThanOrEqual(700 * 2);
    expect(m.usage!.output).toBeGreaterThan(9);
    expectLedgerMatches(await ledger("sp-second"), m);
  }, 30_000);

  it("takes the cut step's input from Anthropic's message_start when it was sent", async () => {
    state.provider = "anthropic";
    state.scripts = [[
      { type: "stream-start", warnings: [] },
      { type: "raw", rawValue: { type: "message_start", message: { usage: { input_tokens: 321, cache_read_input_tokens: 4000, cache_creation_input_tokens: 50 } } } },
      ...text(200), finish("stop", 10, 100),
    ]];
    await stopAfter("sp-anthropic", 3);
    expect(state.calls[0].includeRawChunks).toBe(true);
    const m = await meta("sp-anthropic");
    expect(m.usage).toMatchObject({ input: 321, cached: 4000, cacheWrite: 50, estimated: true });
    expectLedgerMatches(await ledger("sp-anthropic"), m);
  }, 30_000);

  it("a turn that finishes is billed exactly what the provider reported, unmarked", async () => {
    state.scripts = [[{ type: "stream-start", warnings: [] }, ...text(3), finish("stop", 10, 100)]];
    await runAgentTask(await start("sp-done"), "w-e2e-spend");
    const m = await meta("sp-done");
    expect(m.status).toBe("completed");
    expect(m.usage).toEqual({ input: 10, output: 100, cached: 0 });
    expectLedgerMatches(await ledger("sp-done"), m);
  }, 30_000);

  it("a reaped Stop keeps its hold's estimate as spend, and a late finish replaces it", async () => {
    const id = "sp-reaped";
    await pool.query(
      `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at)
       VALUES ($1, $2, $3, 'running', '{}'::jsonb, 'w-gone', now() + interval '5 minutes', now(), 1, true, now() - interval '1 hour')`, [id, C, U]);
    await pool.query(`INSERT INTO usage (id, task_id, user_id, provider, model, cost_usd, on_shared_key, pending)
      VALUES ('sp-hold', $1, $2, 'mock', 'mock-model', '0.05', true, true)`, [id, U]);
    expect((await reconcileZombies()).find((d) => d.id === id)?.status).toBe("cancelled");
    expect(await ledger(id)).toEqual([{ input_tokens: null, output_tokens: null, cached_input_tokens: null, pending: false, cost_usd: "0.05000000" }]);
    // The wedged runner finishing after all: its real figures, in the same row.
    await reconcileUsage({ taskId: id, userId: U, provider: "mock", model: "mock-model", usage: { inputTokens: 40, outputTokens: 5 }, costUsd: 0.001 });
    expect(await ledger(id)).toEqual([{ input_tokens: 40, output_tokens: 5, cached_input_tokens: 0, pending: false, cost_usd: "0.00100000" }]);
  });

  it("a branch notice landing on a person's turn goes before their words, and both reach the model", async () => {
    await pool.query(`INSERT INTO background_jobs (id, chat_id, user_id, session_key, job_id, command, status, result, finished_at)
      VALUES ('sp-job', $1, $2, $1, 'br_x', 'Compare the suppliers', 'finished', $3::jsonb, now())`,
      [C, U, JSON.stringify({ outcome: "branch", state: "failed", summary: "It broke." })]);
    state.scripts = [[{ type: "stream-start", warnings: [] }, ...text(2), finish("stop", 10, 4)]];
    await runAgentTask(await start("sp-notice"), "w-e2e-spend");
    const users = (state.calls[0].prompt as { role: string; content: unknown }[])
      .filter((p) => p.role === "user").map((p) => JSON.stringify(p.content)).join("\n");
    const notice = users.indexOf("Automatic notice from Capka");
    const person = users.lastIndexOf("write me a long list");
    expect(notice).toBeGreaterThanOrEqual(0);
    expect(person).toBeGreaterThan(notice);
    expect(users.indexOf("Compare the suppliers")).toBeLessThan(person);
  }, 30_000);
});
