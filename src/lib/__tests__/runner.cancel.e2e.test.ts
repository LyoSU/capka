import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

// Stop has to stop the model, not ask it to stop at the next 5-second heartbeat:
// the person watching sees every word the turn writes in between, and the row then
// keeps words they never saw arrive. A slow mock stream (~5 s of text) is cancelled
// through the real queue and realtime, against the real database.
// The provider each test streams from: a paced one, a fast one that keeps talking
// after the abort, and one whose stream never settles once aborted (it ignores the
// signal) — the shape that wedged a stopped turn on a real provider.
const provider = vi.hoisted(() => ({ delay: 50, deltas: 100, hang: false, chunk: "" }));
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({
    model: new MockLanguageModelV3({
      doStream: async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const head: any[] = [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "1" },
          ...Array.from({ length: provider.deltas }, (_, i) => ({ type: "text-delta", id: "1", delta: provider.chunk ? `${i + 1}. ${provider.chunk}\n` : `w${i} ` })),
        ];
        return {
          stream: provider.hang
            ? new ReadableStream({ start(c) { for (const chunk of head) c.enqueue(chunk); } })
            : simulateReadableStream({
              chunkDelayInMs: provider.delay,
              chunks: [
                ...head,
                { type: "text-end", id: "1" },
                { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 100 } } },
              ],
            }),
        };
      },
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
import { requestCancel, reconcileZombies, type TaskRow } from "../tasks/queue";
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

  const start = async (id: string) => {
    const { rows } = await pool.query<TaskRow>(
      `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts)
       VALUES ($1, $2, $3, 'running', $4::jsonb, 'w-e2e', now() + interval '5 minutes', now(), 1)
       RETURNING *`,
      [id, C, U, JSON.stringify({ replyParentId: "cm1" })],
    );
    return rows[0];
  };
  const reply = async (id: string) => (await pool.query<{ content: string; metadata: { status: string } }>(
    `SELECT content, metadata FROM messages WHERE metadata->>'taskId' = $1`, [id])).rows[0];

  // The abort is delivered straight to the runner's own `task_cancel` handler, so the
  // test knows the exact moment it was honoured and what had been published by then.
  // ~25 deltas sit in the 100 ms publish buffer at that moment: flushing them after the
  // abort is how a stopped reply kept growing on screen and in the row.
  it("persists exactly what was published before the abort, however fast the provider talks", async () => {
    Object.assign(provider, { delay: 1, deltas: 3000, hang: false });
    const id = "e2e-cancel-fast";
    const published: string[] = [];
    let atAbort = -1;
    let wake: ((d: unknown) => void) | undefined;
    const subscribe = realtime.subscribe.bind(realtime);
    const publish = realtime.publish.bind(realtime);
    const subSpy = vi.spyOn(realtime, "subscribe").mockImplementation(async (ch, fn) => {
      if (ch === "task_cancel") wake = fn;
      return subscribe(ch, fn);
    });
    const pubSpy = vi.spyOn(realtime, "publish").mockImplementation((ch, e) => {
      const ev = e as { type: string; taskId?: string; delta?: string };
      if (ev.type === "task:text-delta" && ev.taskId === id) {
        published.push(ev.delta!);
        if (published.length === 3) setTimeout(() => { atAbort = published.length; wake!({ id }); }, 30);
      }
      return publish(ch, e);
    });
    try {
      await runAgentTask(await start(id), "w-e2e");
    } finally {
      subSpy.mockRestore();
      pubSpy.mockRestore();
    }
    expect(atAbort).toBe(3);
    expect(published).toHaveLength(atAbort);
    const row = await reply(id);
    expect(row.metadata.status).toBe("cancelled");
    expect(row.content).toBe(published.join("").trim());
  }, 30_000);

  // A real model sends a few deltas of hundreds of characters, and the client's pacer
  // shows them over seconds: at the click the screen holds far less than was emitted.
  // The Stop carries the screen's count, and the stored reply is cut to it.
  it("keeps a stopped reply at what the person's screen held, not at what was emitted", async () => {
    Object.assign(provider, { delay: 40, deltas: 60, hang: false, chunk: "a long list item ".repeat(20) });
    const id = "e2e-cancel-shown";
    const published: string[] = [];
    let messageId = "";
    const unsub = await realtime.subscribe(`user:${U}`, (d) => {
      const e = d as { type: string; taskId?: string; delta?: string; messageId?: string };
      if (e.type !== "task:text-delta" || e.taskId !== id) return;
      messageId = e.messageId!;
      published.push(e.delta!);
      // The screen is ~1.5 deltas behind what arrived.
      if (published.length === 4) void requestCancel(id, [{ messageId, text: Math.floor(published.join("").length * 0.6), reasoning: 0 }, { messageId: "other", text: 1, reasoning: 0 }]);
    });
    try {
      await runAgentTask(await start(id), "w-e2e");
    } finally {
      provider.chunk = "";
      await new Promise((r) => setTimeout(r, 200));
      unsub();
    }
    const emitted = published.join("");
    const shown = (await pool.query(`SELECT payload->'shownAtStop'->0->>'text' AS n FROM tasks WHERE id=$1`, [id])).rows[0].n as string;
    expect(Number(shown)).toBeLessThan(emitted.length - 300);
    const row = await reply(id);
    expect(row.metadata.status).toBe("cancelled");
    expect(row.content).toBe(emitted.slice(0, Number(shown)).trim());
    expect((row.metadata as unknown as { parts: { type: string; text: string }[] }).parts).toEqual([{ type: "text", text: emitted.slice(0, Number(shown)) }]);
  }, 30_000);

  // A Stop the runner never honoured is finished by the reaper from the last snapshot —
  // cut the same way, so the reload after it shows the frozen frame too.
  it("cuts a reaped Stop's snapshot to the screen it reported", async () => {
    const id = "e2e-cancel-reaped";
    await pool.query(
      `INSERT INTO tasks (id, chat_id, user_id, status, payload, worker_id, lease_expires_at, heartbeat_at, attempts, cancel_requested, updated_at)
       VALUES ($1, $2, $3, 'running', $4::jsonb, 'w-gone', now() + interval '5 minutes', now(), 1, true, now() - interval '1 hour')`,
      [id, C, U, JSON.stringify({ replyParentId: "cm1", shownAtStop: [{ messageId: "rm1", text: 5, reasoning: 0 }] })],
    );
    await pool.query(
      `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ('rm1', $1, 'cm1', 'assistant', '', $2::jsonb)`,
      [C, JSON.stringify({ taskId: id, status: "running", parts: [{ type: "text", text: "Hello world, more" }] })],
    );
    const dead = await reconcileZombies();
    expect(dead.find((d) => d.id === id)?.status).toBe("cancelled");
    const row = (await pool.query(`SELECT content, metadata FROM messages WHERE id='rm1'`)).rows[0];
    expect(row.metadata.status).toBe("cancelled");
    expect(row.metadata.parts).toEqual([{ type: "text", text: "Hello" }]);
    expect(row.content).toBe("Hello");
  });

  // Stopped before the runner got going: what the person sent to it meanwhile is kept
  // as their own message, as every other ending keeps it.
  it("keeps what the person sent when the turn is stopped before it starts", async () => {
    const id = "e2e-cancel-early";
    const t = await start(id);
    await pool.query(`UPDATE tasks SET cancel_requested = true, steers = $2::jsonb WHERE id = $1`,
      [id, JSON.stringify([{ id: "early-steer", text: "also this", at: new Date().toISOString() }])]);
    await runAgentTask(t, "w-e2e");
    expect((await pool.query(`SELECT status FROM tasks WHERE id=$1`, [id])).rows[0].status).toBe("cancelled");
    const kept = (await pool.query(`SELECT role, content, parent_id FROM messages WHERE id='early-steer'`)).rows[0];
    expect(kept).toEqual({ role: "user", content: "also this", parent_id: "cm1" });
  }, 30_000);

  // A provider stream that never settles once aborted kept the read pending forever:
  // the turn stayed "running", its lease renewed by the monitor, the chat blocked.
  it("ends a stopped turn whose provider stream never settles after the abort", async () => {
    Object.assign(provider, { deltas: 20, hang: true });
    const id = "e2e-cancel-hang";
    const t0 = Date.now();
    const done = runAgentTask(await start(id), "w-e2e");
    await new Promise((r) => setTimeout(r, 500));
    await requestCancel(id);
    await done;
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect((await pool.query(`SELECT status FROM tasks WHERE id=$1`, [id])).rows[0].status).toBe("cancelled");
    const row = await reply(id);
    expect(row.metadata.status).toBe("cancelled");
    expect(row.content).toBe(Array.from({ length: 20 }, (_, i) => `w${i}`).join(" "));
  }, 30_000);
});
