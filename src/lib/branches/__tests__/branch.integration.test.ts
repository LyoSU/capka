import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";

/**
 * A branch the main conversation's agent starts, and the report it sends back, against
 * the real tables: the start transaction (start_branch), the report written inside
 * commitTurnOutcome's transaction, and its delivery through the job-notice pipeline.
 *
 * Stubbed: the model (resolved, never called), the sandbox and the vault, so nothing
 * leaves the database; and the flood bucket, which is per process and would refuse the
 * tenth call of this file rather than anything under test.
 */
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({ model: new MockLanguageModelV3(), provider: "mock", modelId: "mock-model", isShared: false }),
}));
vi.mock("@/lib/sandbox/tools", () => ({ loadSandboxTools: async () => ({ tools: {}, close: async () => {} }) }));
vi.mock("@/lib/sandbox/client", () => ({ createSession: async () => ({}), listFiles: async () => ({ entries: [] }) }));
vi.mock("@/lib/vault/spaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vault/spaces")>()),
  getOrCreateSpace: async () => "branch-space",
}));
vi.mock("@/lib/vault/manifest", () => ({ buildMemoryManifest: async () => "" }));
vi.mock("@/lib/vault/tools", () => ({ makeVaultMemoryTools: async () => ({}) }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  take: () => ({ ok: true }),
}));

import { pool } from "@/lib/db";
import { makeBranchTool, BRANCH_MAX_OPEN } from "../tool";
import { prepareRun } from "@/lib/tasks/run-context";
import { commitTurnOutcome, reconcileZombies } from "@/lib/tasks/queue";
import { mainConversationOrigin } from "@/lib/tasks/runner";
import { answerAskForUser } from "@/lib/ask/authed";
import { claimFinishedJobs, dispatchChat, JOB_FOLLOWUP_CHAIN_MAX } from "@/lib/tasks/background-jobs";
import { retireProjectMain } from "@/lib/conversations/main";
import { workspaceSessionKey } from "@/lib/sandbox/workspace";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "brt-user";
const P = "brt-project";
const M = "brt-main"; // the person's own main
const PM = "brt-pmain"; // the project's main

type Out = { branchId?: string; title?: string; status?: string; error?: string };
const start = async (chatId: string, toolCallId: string, opts: { title?: string; seen?: boolean; messageId?: string } = {}) => {
  const t = makeBranchTool({
    chatKind: "main", chatId, userId: U, messageId: opts.messageId ?? "brt-turn", requestModel: "mock/model", jobChain: 1,
    taint: { seen: () => opts.seen ?? false },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await (t.start_branch as any).execute({ title: opts.title ?? "Compare suppliers", brief: "Compare the three supplier offers in offers.xlsx." }, { toolCallId, messages: [] })) as Out;
};
const q = async <T = Record<string, unknown>>(text: string, args: unknown[] = []) => (await pool.query(text, args)).rows as T[];

/** A branch of `main` whose brief has been answered by a running task: what a finished
 *  branch turn looks like the moment before it commits. */
async function answeredBranch(id: string, main: string, opts: { parentPlatform?: string; projectId?: string } = {}) {
  await pool.query(`INSERT INTO chats (id, user_id, project_id, parent_chat_id, title) VALUES ($1,$2,$3,$4,'Compare suppliers')`,
    [id, U, opts.projectId ?? null, main]);
  await pool.query(`INSERT INTO messages (id, chat_id, role, content, platform) VALUES ($1,$2,'user','brief',$3)`,
    [`${id}-u`, id, opts.parentPlatform ?? "branch"]);
  await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ($1,$2,$3,'assistant','','{"status":"running"}')`,
    [`${id}-a`, id, `${id}-u`]);
  await pool.query(`UPDATE chats SET active_leaf_id = $2 WHERE id = $1`, [id, `${id}-a`]);
  await pool.query(`INSERT INTO tasks (id, chat_id, user_id, status, worker_id, lease_expires_at) VALUES ($1,$2,$3,'running','w',now() + interval '5 minutes')`,
    [`${id}-t`, id, U]);
}
const commit = (id: string, opts: { taskId?: string; status?: "completed" | "failed"; summary?: string; insert?: boolean } = {}) =>
  commitTurnOutcome({
    taskId: opts.taskId ?? `${id}-t`, workerId: "w", status: opts.status ?? "completed",
    message: opts.insert
      ? { id: `${id}-a2`, content: "", metadata: { status: "failed" }, insert: { chatId: id, parentId: `${id}-u`, platform: "web" } }
      : { id: `${id}-a`, content: "Done.", metadata: { status: opts.status ?? "completed" } },
    report: { state: opts.status === "failed" ? "failed" : "done", summary: opts.summary ?? "B is cheapest.", chain: 0, requestModel: "mock/model" },
  });
const reports = (main: string) => q<{ job_id: string; command: string; status: string; session_key: string; chain: number; turn: Record<string, unknown>; result: Record<string, unknown> }>(
  `SELECT job_id, command, status, session_key, chain, turn, result FROM background_jobs WHERE chat_id = $1 ORDER BY created_at`, [main]);

async function wipe() {
  await pool.query(`DELETE FROM background_jobs WHERE user_id = $1`, [U]);
  await pool.query(`DELETE FROM tasks WHERE user_id = $1`, [U]);
  await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE user_id = $1`, [U]);
  await pool.query(`DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE user_id = $1)`, [U]);
  await pool.query(`DELETE FROM chats WHERE user_id = $1 AND id NOT IN ($2, $3)`, [U, M, PM]);
  await pool.query(`UPDATE chats SET kind = 'main', title = NULL, archived = false WHERE id IN ($1, $2)`, [M, PM]);
}

run("branches started by the main conversation's agent", () => {
  beforeAll(async () => {
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
    await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'B','brt@test.local')`, [U]);
    await pool.query(`INSERT INTO projects (id, user_id, name) VALUES ($1,$2,'Supplies')`, [P, U]);
    await pool.query(`INSERT INTO chats (id, user_id, kind, think_amount) VALUES ($1,$2,'main','deep')`, [M, U]);
    await pool.query(`INSERT INTO chats (id, user_id, project_id, kind) VALUES ($1,$2,$3,'main')`, [PM, U, P]);
  });
  beforeEach(wipe);
  afterAll(async () => {
    await wipe();
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]); // cascades the project and the mains
  });

  describe("starting one", () => {
    it("writes the branch, its brief, its leaf and its queued turn together", async () => {
      const out = await start(M, "call-1");
      expect(out.status).toBe("started");
      const [chat] = await q<{ parent_chat_id: string; project_id: string | null; title: string; kind: string; think_amount: string; model: string; active_leaf_id: string }>(
        `SELECT parent_chat_id, project_id, title, kind, think_amount, model, active_leaf_id FROM chats WHERE id = $1`, [out.branchId]);
      expect(chat).toMatchObject({ parent_chat_id: M, project_id: null, title: "Compare suppliers", kind: "branch", think_amount: "deep", model: "mock/model" });
      const [brief] = await q<{ id: string; role: string; platform: string; untrusted_ingress: boolean }>(
        `SELECT id, role, platform, untrusted_ingress FROM messages WHERE chat_id = $1`, [out.branchId]);
      expect(brief).toMatchObject({ role: "user", platform: "branch", untrusted_ingress: false });
      expect(chat.active_leaf_id).toBe(brief.id);
      const tasks = await q<{ status: string; payload: Record<string, unknown> }>(`SELECT status, payload FROM tasks WHERE chat_id = $1`, [out.branchId]);
      expect(tasks).toHaveLength(1);
      expect(tasks[0].status).toBe("queued");
      expect(tasks[0].payload).toEqual({ requestModel: "mock/model", replyParentId: brief.id, jobChain: 1 });
      // A personal main's branch has no project, so its turn runs in a sandbox of its own.
      expect(workspaceSessionKey({ id: out.branchId!, projectId: (tasks[0].payload.projectId as string) ?? null })).toBe(out.branchId);
    });

    it("returns the same branch for a repeated call, and starts nothing twice", async () => {
      const a = await start(M, "call-2");
      const b = await start(M, "call-2");
      expect(b.branchId).toBe(a.branchId);
      expect(await q(`SELECT id FROM chats WHERE parent_chat_id = $1`, [M])).toHaveLength(1);
      expect(await q(`SELECT id FROM tasks WHERE chat_id = $1`, [a.branchId])).toHaveLength(1);
      // A different call in the same turn is a different branch.
      expect((await start(M, "call-3")).branchId).not.toBe(a.branchId);
    });

    it("starts a project main's branch inside the project, and marks a brief written after untrusted reading", async () => {
      const out = await start(PM, "call-4", { seen: true });
      const [chat] = await q<{ project_id: string }>(`SELECT project_id FROM chats WHERE id = $1`, [out.branchId]);
      expect(chat.project_id).toBe(P);
      const [task] = await q<{ payload: { projectId?: string } }>(`SELECT payload FROM tasks WHERE chat_id = $1`, [out.branchId]);
      expect(task.payload.projectId).toBe(P);
      expect(workspaceSessionKey({ id: out.branchId!, projectId: task.payload.projectId ?? null })).toBe(P);
      const [brief] = await q<{ untrusted_ingress: boolean }>(`SELECT untrusted_ingress FROM messages WHERE chat_id = $1`, [out.branchId]);
      expect(brief.untrusted_ingress).toBe(true);
    });

    it("holds the limit when two calls race for the last place", async () => {
      expect(BRANCH_MAX_OPEN).toBe(3);
      await start(M, "fill-1", { messageId: "t1" });
      await start(M, "fill-2", { messageId: "t1" });
      const results = await Promise.all([start(M, "race-a", { messageId: "t2" }), start(M, "race-b", { messageId: "t2" })]);
      expect(results.filter((r) => r.status === "started")).toHaveLength(1);
      expect(results.filter((r) => r.error)).toHaveLength(1);
      expect(await q(`SELECT id FROM chats WHERE parent_chat_id = $1`, [M])).toHaveLength(3);
      // The refused call left nothing behind: no chat, no message, no task.
      expect(await q(`SELECT id FROM tasks WHERE user_id = $1`, [U])).toHaveLength(3);
      // A branch that finished frees its place.
      await pool.query(`UPDATE tasks SET status = 'completed' WHERE id = (SELECT id FROM tasks WHERE user_id = $1 LIMIT 1)`, [U]);
      expect((await start(M, "after", { messageId: "t3" })).status).toBe("started");
    });

    it("refuses a main conversation with a parent, and a chat that is its own parent", async () => {
      await expect(pool.query(`INSERT INTO chats (id, user_id, kind, parent_chat_id) VALUES ('brt-bad-main',$1,'main',$2)`, [U, M]))
        .rejects.toThrow(/ck_chats_parent/);
      await expect(pool.query(`INSERT INTO chats (id, user_id, parent_chat_id) VALUES ('brt-self',$1,'brt-self')`, [U]))
        .rejects.toThrow(/ck_chats_parent/);
    });

    it("in the branch: the brief is not the person's words, and no start_branch is offered", async () => {
      const out = await start(M, "call-5");
      const [brief] = await q<{ id: string }>(`SELECT id FROM messages WHERE chat_id = $1`, [out.branchId]);
      const r = await prepareRun(U, out.branchId!, { replyParentId: brief.id }, out.branchId!, "brt-reply", "brt-task");
      await r.closeMcp();
      expect(r.userTurnText).toBe("");
      expect(r.tools).not.toHaveProperty("start_branch");
      expect(r.parentChatId).toBe(M);
      expect(r.prompt.volatile).toContain("## Working as a branch");
    });

    it("in the main: start_branch is offered and its prompt lists the branch and its state", async () => {
      await start(M, "call-6", { title: "Draft the letter" });
      await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('brt-m1',$1,'user','hello')`, [M]);
      const r = await prepareRun(U, M, { replyParentId: "brt-m1" }, M, "brt-reply", "brt-task");
      await r.closeMcp();
      expect(r.tools).toHaveProperty("start_branch");
      expect(r.userTurnText).toBe("hello");
      expect(r.prompt.volatile).toContain("## Branches\n");
      expect(r.prompt.volatile).toContain('- "Draft the letter": working on it');
      expect(r.prompt.stable).not.toContain("start_branch");
    });
  });

  describe("reporting back", () => {
    it("a finished branch turn writes its report on the main, in the commit", async () => {
      await answeredBranch("brt-b1", M);
      expect(await commit("brt-b1")).toBe(true);
      const rows = await reports(M);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        job_id: "brt-b1", command: "Compare suppliers", status: "finished", session_key: M, chain: 0,
        turn: { requestModel: "mock/model" },
        result: { outcome: "branch", state: "done", summary: "B is cheapest." },
      });
      // Committed together: the turn's outcome is settled too.
      expect((await q<{ status: string }>(`SELECT status FROM tasks WHERE id = 'brt-b1-t'`))[0].status).toBe("completed");
    });

    it("reports once: a second commit and a lost CAS write nothing", async () => {
      await answeredBranch("brt-b2", M);
      expect(await commit("brt-b2")).toBe(true);
      expect(await commit("brt-b2")).toBe(false);
      expect(await reports(M)).toHaveLength(1);
      await answeredBranch("brt-b3", M);
      await pool.query(`UPDATE tasks SET status = 'failed' WHERE id = 'brt-b3-t'`); // reaped first
      expect(await commit("brt-b3")).toBe(false);
      expect((await reports(M)).map((r) => r.job_id)).toEqual(["brt-b2"]);
    });

    it("does not report a turn answering what the person typed in the branch", async () => {
      await answeredBranch("brt-b4", M, { parentPlatform: "web" });
      expect(await commit("brt-b4")).toBe(true);
      expect(await reports(M)).toHaveLength(0);
    });

    it("a brief the person stopped reports with the reply to their next message, once", async () => {
      await answeredBranch("brt-b8", M);
      await pool.query(`UPDATE tasks SET status = 'cancelled' WHERE id = 'brt-b8-t'`); // stopped: no report
      await pool.query(`UPDATE messages SET metadata = '{"status":"cancelled"}' WHERE id = 'brt-b8-a'`);
      const next = async (n: number) => {
        await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, platform) VALUES ($1,'brt-b8',$2,'user','go on','web')`, [`brt-b8-u${n}`, n === 1 ? "brt-b8-a" : `brt-b8-a${n - 1}`]);
        await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ($1,'brt-b8',$2,'assistant','','{"status":"running"}')`, [`brt-b8-a${n}`, `brt-b8-u${n}`]);
        await pool.query(`INSERT INTO tasks (id, chat_id, user_id, status, worker_id, lease_expires_at) VALUES ($1,'brt-b8',$2,'running','w',now() + interval '5 minutes')`, [`brt-b8-t${n}`, U]);
        return commitTurnOutcome({ taskId: `brt-b8-t${n}`, workerId: "w", status: "completed", message: { id: `brt-b8-a${n}`, content: "Done.", metadata: { status: "completed" } }, report: { state: "done", summary: "Done.", chain: 0 } });
      };
      expect(await next(1)).toBe(true);
      expect((await reports(M)).map((r) => [r.job_id, r.result.state])).toEqual([["brt-b8", "done"]]);
      expect(await next(2)).toBe(true);
      expect(await reports(M)).toHaveLength(1);
    });

    it("does not report to a project main that was retired with its project", async () => {
      await answeredBranch("brt-b5", PM, { projectId: P });
      await retireProjectMain(P);
      expect(await commit("brt-b5")).toBe(true);
      expect(await reports(PM)).toHaveLength(0);
    });

    it("an approval continuation of the branch, writing the same reply row, does report", async () => {
      await answeredBranch("brt-b6", M);
      // The first half finished as a completed task with the row suspended; the user's
      // decision queued a second task that writes the same row.
      await pool.query(`UPDATE tasks SET status = 'completed' WHERE id = 'brt-b6-t'`);
      await pool.query(`UPDATE messages SET metadata = '{"status":"awaiting_approval"}' WHERE id = 'brt-b6-a'`);
      await pool.query(`INSERT INTO tasks (id, chat_id, user_id, status, worker_id, lease_expires_at, payload) VALUES ('brt-b6-t2','brt-b6',$1,'running','w',now() + interval '5 minutes','{"resumeMessageId":"brt-b6-a"}')`, [U]);
      expect(await commit("brt-b6", { taskId: "brt-b6-t2" })).toBe(true);
      expect((await reports(M)).map((r) => r.job_id)).toEqual(["brt-b6"]);
    });

    it("a turn that failed before its reply existed reports the failure", async () => {
      await answeredBranch("brt-b7", M);
      expect(await commit("brt-b7", { status: "failed", summary: "The model is unavailable.", insert: true })).toBe(true);
      expect((await reports(M))[0].result).toEqual({ outcome: "branch", state: "failed", summary: "The model is unavailable." });
    });
  });

  describe("delivery to the main", () => {
    const notices = () => q<{ content: string; untrusted_ingress: boolean; metadata: { jobNotice: unknown } }>(
      `SELECT content, untrusted_ingress, metadata FROM messages WHERE chat_id = $1 AND platform = 'job'`, [M]);
    const mainTasks = () => q<{ payload: { jobChain?: number; replyParentId?: string } }>(`SELECT payload FROM tasks WHERE chat_id = $1`, [M]);

    it("an idle main gets the notice and one follow-up turn", async () => {
      await answeredBranch("brt-d1", M);
      await commit("brt-d1");
      await dispatchChat(M);
      const [notice] = await notices();
      expect(notice.metadata.jobNotice).toEqual({ outcome: "branch", count: 1, branches: [{ id: "brt-d1", title: "Compare suppliers", state: "done" }] });
      expect(notice.untrusted_ingress).toBe(true);
      expect(notice.content).toContain('Branch "Compare suppliers" finished.');
      expect(notice.content).toContain("B is cheapest.");
      const tasks = await mainTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].payload.jobChain).toBe(1);
      expect(await reports(M).then((r) => r.map((x) => x.status))).toEqual(["delivered"]);
    });

    it("a busy main leaves it to its running turn, which claims it once", async () => {
      await answeredBranch("brt-d2", M);
      await commit("brt-d2");
      await pool.query(`INSERT INTO tasks (id, chat_id, user_id, status) VALUES ('brt-live',$1,$2,'running')`, [M, U]);
      await dispatchChat(M);
      expect(await notices()).toHaveLength(0);
      expect((await claimFinishedJobs(M)).map((r) => r.jobId)).toEqual(["brt-d2"]);
      expect(await claimFinishedJobs(M)).toEqual([]);
    });

    it("a main waiting on the person is not dispatched", async () => {
      await answeredBranch("brt-d3", M);
      await commit("brt-d3");
      await pool.query(`INSERT INTO messages (id, chat_id, role, content, metadata) VALUES ('brt-wait',$1,'assistant','','{"status":"awaiting_approval"}')`, [M]);
      await pool.query(`UPDATE chats SET active_leaf_id = 'brt-wait' WHERE id = $1`, [M]);
      await dispatchChat(M);
      expect(await notices()).toHaveLength(0);
      expect(await mainTasks()).toHaveLength(0);
    });

    it("a main and its branches cannot keep each other going: the chain is carried round the loop", async () => {
      // Each lap: the main's turn (its payload's jobChain) starts a branch, the branch's
      // turn reports with the chain it was queued with, the main gets a follow-up.
      let chain = 0;
      let branches = 0;
      for (let lap = 0; lap < 10; lap++) {
        const t = makeBranchTool({ chatKind: "main", chatId: M, userId: U, messageId: `loop-${lap}`, requestModel: "mock/model", jobChain: chain, taint: { seen: () => false } });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const out = (await (t.start_branch as any).execute({ title: `Lap ${lap}`, brief: "Again." }, { toolCallId: "c", messages: [] })) as Out;
        branches++;
        const [task] = await q<{ id: string; payload: { jobChain: number; replyParentId: string } }>(`SELECT id, payload FROM tasks WHERE chat_id = $1`, [out.branchId]);
        await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content, metadata) VALUES ($1,$2,$3,'assistant','','{"status":"running"}')`,
          [`${task.id}-a`, out.branchId, task.payload.replyParentId]);
        await pool.query(`UPDATE tasks SET status = 'running', worker_id = 'w' WHERE id = $1`, [task.id]);
        await commitTurnOutcome({
          taskId: task.id, workerId: "w", status: "completed",
          message: { id: `${task.id}-a`, content: "Done.", metadata: { status: "completed" } },
          report: { state: "done", summary: "Done.", chain: task.payload.jobChain },
        });
        await pool.query(`UPDATE tasks SET status = 'completed' WHERE chat_id = $1`, [M]); // the previous follow-up ended
        await dispatchChat(M);
        const [followUp] = await q<{ payload: { jobChain: number } }>(`SELECT payload FROM tasks WHERE chat_id = $1 AND status = 'queued'`, [M]);
        if (!followUp) break;
        chain = followUp.payload.jobChain;
      }
      expect(branches).toBe(JOB_FOLLOWUP_CHAIN_MAX + 1);
      // Every report was written into the main; the last one waits for the person.
      expect((await reports(M)).every((r) => r.status === "delivered")).toBe(true);
    });

    it("the main's follow-up goes back to the channel the branch was asked from, never as prompts-only", async () => {
      const tg = { platform: "telegram" as const, telegramChatId: 7, locale: "uk" };
      for (const [call, origin, expected] of [["o-1", tg, tg], ["o-2", { ...tg, promptsOnly: true }, undefined]] as const) {
        await wipe();
        const t = makeBranchTool({ chatKind: "main", chatId: M, userId: U, messageId: "o", origin, taint: { seen: () => false } });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const out = (await (t.start_branch as any).execute({ title: "T", brief: "B" }, { toolCallId: call, messages: [] })) as Out;
        const [task] = await q<{ id: string; payload: { reportOrigin?: unknown; origin?: unknown; replyParentId: string } }>(`SELECT id, payload FROM tasks WHERE chat_id = $1`, [out.branchId]);
        // The branch itself never runs as that channel.
        expect(task.payload.origin).toBeUndefined();
        expect(task.payload.reportOrigin).toEqual(expected);
        await pool.query(`INSERT INTO messages (id, chat_id, parent_id, role, content) VALUES ($1,$2,$3,'assistant','')`, [`${task.id}-a`, out.branchId, task.payload.replyParentId]);
        await pool.query(`UPDATE tasks SET status = 'running', worker_id = 'w' WHERE id = $1`, [task.id]);
        await commitTurnOutcome({
          taskId: task.id, workerId: "w", status: "completed", message: { id: `${task.id}-a`, content: "Done.", metadata: {} },
          report: { state: "done", summary: "Done.", chain: 0, origin: task.payload.reportOrigin as typeof tg | undefined },
        });
        await dispatchChat(M);
        const [followUp] = await mainTasks() as { payload: { origin?: unknown } }[];
        expect(followUp.payload.origin).toEqual(expected);
      }
    });

    it("a stored prompts-only origin is not carried onto a follow-up, which would count it as Telegram", async () => {
      await pool.query(`INSERT INTO background_jobs (id, chat_id, user_id, session_key, job_id, command, status, result, turn, finished_at)
        VALUES ('brt-po', $1, $2, $1, 'j1', 'sleep 1', 'finished', '{"outcome":"done","exitCode":0}', $3::jsonb, now())`,
        [M, U, JSON.stringify({ origin: { platform: "telegram", telegramChatId: 7, promptsOnly: true } })]);
      await dispatchChat(M);
      const [followUp] = await mainTasks() as { payload: { origin?: unknown } }[];
      expect(followUp.payload.origin).toBeUndefined();
    });

    it("past the chain bound the notice is written but no turn is spent", async () => {
      await answeredBranch("brt-d4", M);
      await commitTurnOutcome({
        taskId: "brt-d4-t", workerId: "w", status: "completed",
        message: { id: "brt-d4-a", content: "Done.", metadata: { status: "completed" } },
        report: { state: "done", summary: "s", chain: JOB_FOLLOWUP_CHAIN_MAX },
      });
      await dispatchChat(M);
      expect(await notices()).toHaveLength(1);
      expect(await mainTasks()).toHaveLength(0);
    });
  });

  describe("recovery and Telegram", () => {
    afterEach(async () => {
      await pool.query(`DELETE FROM telegram_links WHERE user_id = $1`, [U]);
    });

    it("a branch turn reaped as a zombie reports the failure once", async () => {
      await answeredBranch("brt-z1", M);
      await pool.query(`UPDATE tasks SET lease_expires_at = now() - interval '1 minute', payload = '{"jobChain":2,"requestModel":"mock/model"}' WHERE id = 'brt-z1-t'`);
      await pool.query(`UPDATE messages SET metadata = '{"status":"running","taskId":"brt-z1-t"}' WHERE id = 'brt-z1-a'`);
      // A reaped turn the person typed in a branch reports nothing.
      await answeredBranch("brt-z2", M, { parentPlatform: "web" });
      await pool.query(`UPDATE tasks SET lease_expires_at = now() - interval '1 minute' WHERE id = 'brt-z2-t'`);
      await pool.query(`UPDATE messages SET metadata = '{"status":"running","taskId":"brt-z2-t"}' WHERE id = 'brt-z2-a'`);
      await reconcileZombies();
      await reconcileZombies();
      const rows = await reports(M);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ job_id: "brt-z1", chain: 2, turn: { requestModel: "mock/model" }, result: { outcome: "branch", state: "failed" } });
    });

    it("a branch of the main Telegram is pinned to sends its prompts there, named; another branch does not", async () => {
      await pool.query(`INSERT INTO telegram_links (id, user_id, telegram_user_id, active_chat_id) VALUES ('brt-link', $1, 4242, $2)`, [U, M]);
      const out = await start(M, "tg-1", { title: "Draft the letter" });
      expect(await mainConversationOrigin(out.branchId!, U)).toEqual({ platform: "telegram", telegramChatId: 4242, locale: undefined, promptsOnly: true, branchTitle: "Draft the letter" });
      expect(await mainConversationOrigin(M, U)).toEqual({ platform: "telegram", telegramChatId: 4242, locale: undefined, promptsOnly: true });
      const other = await start(PM, "tg-2");
      expect(await mainConversationOrigin(other.branchId!, U)).toBeUndefined();
    });

    it("answering a branch's question from Telegram resumes it prompts-only, still reporting to the main's channel", async () => {
      const tg = { platform: "telegram" as const, telegramChatId: 4242 };
      await answeredBranch("brt-q1", M);
      await pool.query(`UPDATE tasks SET status = 'completed', payload = $1::jsonb WHERE id = 'brt-q1-t'`, [JSON.stringify({ requestModel: "mock/model", reportOrigin: tg })]);
      const parts = [{ type: "tool-call", id: "ask-1", name: "ask", input: {}, answer: { form: { fields: [{ id: "q", label: "Which?", kind: "text" }] } } }];
      await pool.query(`UPDATE messages SET metadata = $1::jsonb WHERE id = 'brt-q1-a'`, [JSON.stringify({ status: "awaiting_answer", taskId: "brt-q1-t", parts })]);
      expect(await answerAskForUser(U, { messageId: "brt-q1-a", toolCallId: "ask-1", action: "submit", values: { q: "B" }, origin: tg })).toBe("applied");
      const [cont] = await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM tasks WHERE chat_id = 'brt-q1' AND status = 'queued'`);
      expect(cont.payload.origin).toBeUndefined();
      expect(cont.payload.reportOrigin).toEqual(tg);
    });
  });
});
