import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// The continuation's model and budget hold are not what this suite is about.
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({ isShared: false, modelId: "m", provider: "p", configId: "cfg" }),
}));
vi.mock("@/lib/billing/limits", () => ({
  reserveBudget: async () => ({ allowed: true, window: "m1", reason: null }),
  releaseHold: async () => {},
}));

import { pool } from "@/lib/db";
import { setSetting } from "@/lib/settings";
import { makeManageTool } from "@/lib/manage/tool";
import { approveManageForUser, previewManageForUser } from "@/lib/manage/authed";

// Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run chat-create.integration
const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "cc-user";
const C = "cc-chat";
const args = { title: "New files digest", prompt: "List the files added since yesterday.", cron: "0 9 * * *", timezone: "Europe/Kyiv" };
const call = { action: "add" as const, target: "automations", args };
const count = async () => Number((await pool.query(`SELECT count(*) FROM automations WHERE user_id = $1`, [U])).rows[0].count);

/** A turn suspended on the schedule proposal, as the runner leaves it. */
async function seedSuspended(untrusted: boolean) {
  const meta = { status: "awaiting_approval", taskId: "cc-t0", parts: [{ type: "tool-call", id: "c1", name: "manage", input: call, approval: { id: "ap1" } }] };
  await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('cc-u1', $1, 'user', 'every morning at 9 send me new files')`, [C]);
  await pool.query(
    `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata, untrusted_ingress) VALUES ('cc-a1', $1, 'cc-u1', 'assistant', '', $2::jsonb, $3)`,
    [C, JSON.stringify(meta), untrusted],
  );
  await pool.query(`UPDATE chats SET active_leaf_id = 'cc-a1' WHERE id = $1`, [C]);
}
const stored = async () => (await pool.query(`SELECT metadata FROM messages WHERE id = 'cc-a1'`)).rows[0].metadata;

run("scheduling from the conversation", () => {
  const tool = makeManageTool({ userId: U, isAdmin: false, projectId: null, locale: "uk" }).manage as unknown as {
    needsApproval: (a: unknown) => Promise<boolean>;
    execute: (a: unknown, o: { toolCallId: string }) => Promise<{ status: string; data?: { itemId?: string }; summary?: string }>;
  };

  beforeAll(async () => {
    await pool.query(`INSERT INTO "user" (id, name, email, locale) VALUES ($1,'C','cc@test.local','uk') ON CONFLICT DO NOTHING`, [U]);
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [C, U]);
  });
  beforeEach(async () => {
    await setSetting("agent_autonomy", "supervised");
    await setSetting("automations_per_user", "10");
    await pool.query(`DELETE FROM automations WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM automations WHERE user_id = $1`, [U]);
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM "user" WHERE id = $1`, [U]);
  });

  it("the proposal waits for the person, and the press creates exactly the shown automation", async () => {
    expect(await tool.needsApproval(call)).toBe(true);
    expect(await count()).toBe(0);
    await seedSuspended(false);
    expect(await approveManageForUser(U, { messageId: "cc-a1", toolCallId: "c1", approved: true })).toBe("applied");
    // The continuation re-runs the approved call; the SDK does that through execute.
    const res = await tool.execute(call, { toolCallId: "c1" });
    expect(res.status).toBe("ok");
    const { rows } = await pool.query(`SELECT id, title, prompt, trigger, next_run_at FROM automations WHERE user_id = $1`, [U]);
    expect(rows).toHaveLength(1);
    expect(res.data?.itemId).toBe(rows[0].id);
    expect(rows[0]).toMatchObject({ title: args.title, prompt: args.prompt, trigger: { kind: "schedule", cron: "0 9 * * *", timezone: "Europe/Kyiv" } });
    expect(rows[0].next_run_at).toBeInstanceOf(Date);
  });

  it("Cancel and Change create nothing; Change tells the agent to ask what to change", async () => {
    await seedSuspended(false);
    const reason = "The user wants to change this schedule before it is set up, so nothing was scheduled.";
    expect(await approveManageForUser(U, { messageId: "cc-a1", toolCallId: "c1", approved: false, reason })).toBe("applied");
    expect((await stored()).parts[0].approval).toEqual({ id: "ap1", approved: false, reason });
    expect(await count()).toBe(0);
  });

  it("a turn that read outside content still cannot create one without the press — not even in autonomous mode", async () => {
    await setSetting("agent_autonomy", "autonomous");
    await seedSuspended(true);
    expect(await tool.needsApproval(call)).toBe(true);
    expect(await count()).toBe(0);
    // A decline from the person leaves it that way.
    expect(await approveManageForUser(U, { messageId: "cc-a1", toolCallId: "c1", approved: false })).toBe("applied");
    expect(await count()).toBe(0);
  });

  it("the per-person cap holds for a chat-made automation: the card says so, and the apply refuses", async () => {
    await setSetting("automations_per_user", "1");
    await pool.query(
      `INSERT INTO automations (id, user_id, title, prompt, trigger, enabled) VALUES ('cc-a', $1, 'Existing', 'x', $2::jsonb, true)`,
      [U, JSON.stringify({ kind: "schedule", cron: "0 8 * * *", timezone: "Europe/Kyiv" })],
    );
    const pv = await previewManageForUser(U, call);
    expect(pv?.impact).toBe("У вас уже 1 активна автоматизація — спершу призупиніть або видаліть одну.");
    const res = await tool.execute(call, { toolCallId: "c2" });
    expect(res.status).toBe("error");
    expect(await count()).toBe(1);
  });

  it("the minimum interval holds as well", async () => {
    const res = await tool.execute({ ...call, args: { ...args, cron: "*/5 * * * *" } }, { toolCallId: "c3" });
    expect(res.status).toBe("error");
    expect(await count()).toBe(0);
  });
});
