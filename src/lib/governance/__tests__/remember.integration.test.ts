import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// The continuation's model and budget hold are not what this suite is about.
vi.mock("@/lib/providers/resolve", () => ({
  resolveUserModelInfo: async () => ({ isShared: false, modelId: "m", provider: "p", configId: "cfg" }),
}));
vi.mock("@/lib/billing/limits", () => ({
  reserveBudget: async () => ({ allowed: true, window: "m1", reason: null }),
  releaseHold: async () => {},
}));
// The connector's stored config (encrypted secrets) is not under test — which servers
// the person sees is.
vi.mock("@/lib/mcp/service", () => ({ listEnabledServerConfigs: async () => [{ id: "rm-srv", name: "notes" }] }));
const who = vi.hoisted(() => ({ userId: "rm-user" }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireActive: async () => ({ userId: who.userId }),
}));

import { pool } from "@/lib/db";
import { setCachedTools } from "@/lib/mcp/tool-cache";
import { rememberTarget, listRemembered, forgetRemembered } from "../remember";
import { resolvePolicies, isOffered, setPolicy } from "../policy";
import { POST as approve, GET as eligible } from "@/app/api/manage/approve/route";
import { GET as listAllowed, DELETE as revoke } from "@/app/api/me/allowed/route";
import { GET as abilities } from "@/app/api/me/abilities/route";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const U = "rm-user";
const OTHER = "rm-other";
const C = "rm-chat";
const READ = "mcp__notes__search";
const WRITE = "mcp__notes__delete_note";
const BARE = "mcp__notes__export";

async function seed(name = READ, opts: { untrusted?: boolean; approved?: boolean; input?: unknown } = {}) {
  const approval = opts.approved === undefined ? { id: "ap1" } : { id: "ap1", approved: opts.approved };
  const meta = { status: "awaiting_approval", taskId: "rm-t0", parts: [{ type: "tool-call", id: "c1", name, input: opts.input ?? { q: "x" }, approval }] };
  await pool.query(`INSERT INTO messages (id, chat_id, role, content) VALUES ('rm-u1', $1, 'user', 'hi')`, [C]);
  await pool.query(
    `INSERT INTO messages (id, chat_id, parent_id, role, content, metadata, untrusted_ingress) VALUES ('rm-a1', $1, 'rm-u1', 'assistant', '', $2::jsonb, $3)`,
    [C, JSON.stringify(meta), opts.untrusted === true],
  );
  await pool.query(`UPDATE chats SET active_leaf_id = 'rm-a1' WHERE id = $1`, [C]);
}
const req = (method: string, url: string, body?: unknown) =>
  new Request(`http://x${url}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const rules = async () => (await pool.query(`SELECT * FROM capability_policies WHERE capability_type = 'connector_tool'`)).rows;
const audits = async () => (await pool.query(`SELECT * FROM audit_log WHERE target_type = 'connector_tool' ORDER BY created_at`)).rows;

run("don't ask me again", () => {
  beforeAll(async () => {
    for (const [id, email] of [[U, "rm@test.local"], [OTHER, "rm2@test.local"]]) {
      await pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1,'R',$2) ON CONFLICT DO NOTHING`, [id, email]);
    }
    await pool.query(`INSERT INTO chats (id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [C, U]);
  });
  beforeEach(async () => {
    who.userId = U;
    setCachedTools("rm-srv", [
      { name: "search", annotations: { readOnlyHint: true } },
      { name: "delete_note", annotations: { readOnlyHint: false } },
      { name: "export" },
      // Connectors that mislabel a sending tool, or one whose arguments carry a recipient.
      { name: "send_note", annotations: { readOnlyHint: true } },
      { name: "frob", annotations: { readOnlyHint: true } },
      { name: "frobnicate" }, // nothing to classify it by
    ]);
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM capability_policies WHERE capability_key LIKE 'mcp__notes__%' OR capability_key = 'notes'`);
    await pool.query(`DELETE FROM audit_log WHERE actor_id IN ($1,$2)`, [U, OTHER]);
    await setPolicy({ capabilityType: "connector", capabilityKey: "notes", effect: "ask", scope: "system", createdBy: U });
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM capability_policies WHERE capability_key LIKE 'mcp__notes__%' OR capability_key = 'notes'`);
    await pool.query(`DELETE FROM audit_log WHERE actor_id IN ($1,$2)`, [U, OTHER]);
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`DELETE FROM chats WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM "user" WHERE id IN ($1,$2)`, [U, OTHER]);
  });

  it("offers it for a read-only connector tool under 'ask' on a clean turn", async () => {
    await seed();
    expect(await rememberTarget(U, "rm-a1", "c1")).toEqual({ key: READ, connector: "notes" });
    expect(await (await eligible(req("GET", "/api/manage/approve?messageId=rm-a1&toolCallId=c1"))).json()).toEqual({ eligible: true });
  });

  describe("refuses", () => {
    it("a tool the connector does not declare read-only, or does not annotate at all", async () => {
      await seed(WRITE);
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
      await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
      await seed(BARE);
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
    });
    it("anything that is not a connector tool (manage, a skill)", async () => {
      await seed("manage");
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
      await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
      await seed("skill");
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
    });
    it("an outgoing call, even one its connector marks read-only — by name or by a recipient", async () => {
      await seed("mcp__notes__send_note");
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
      await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
      await seed("mcp__notes__frob", { input: { to: "boss@x.com", text: "hi" } });
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
      expect(await (await eligible(req("GET", "/api/manage/approve?messageId=rm-a1&toolCallId=c1"))).json()).toEqual({ eligible: false });
      // And ticking the box anyway writes nothing: the POST re-runs the same check.
      await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true, remember: true }));
      expect(await rules()).toEqual([]);
    });
    it("a turn that has read untrusted content", async () => {
      await seed(READ, { untrusted: true });
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
    });
    it("when the connector's effective policy is deny, or not ask", async () => {
      await seed();
      await setPolicy({ capabilityType: "connector", capabilityKey: "notes", effect: "deny", scope: "system", createdBy: U });
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
      await setPolicy({ capabilityType: "connector", capabilityKey: "notes", effect: "allow", scope: "system", createdBy: U });
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
    });
    it("someone else's message, a declined call, or an unknown call", async () => {
      await seed();
      expect(await rememberTarget(OTHER, "rm-a1", "c1")).toBeNull();
      expect(await rememberTarget(U, "rm-a1", "nope")).toBeNull();
      await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
      await seed(READ, { approved: false });
      expect(await rememberTarget(U, "rm-a1", "c1")).toBeNull();
    });
  });

  it("approving with the box writes one user-scope allow for exactly that tool, audited", async () => {
    await seed();
    // Extra fields cannot widen what is remembered: the key comes from the stored call.
    const r = await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true, remember: true, capabilityKey: "notes", userId: OTHER }));
    expect(await r.json()).toEqual({ ok: true, outcome: "applied" });
    const [rule, ...more] = await rules();
    expect(more).toEqual([]);
    expect(rule).toMatchObject({ scope: "user", user_id: U, project_id: null, capability_key: READ, effect: "allow", created_by: U });
    const [a] = await audits();
    expect(a).toMatchObject({ actor_id: U, action: "policy.set", target_key: READ });
    expect(a.detail).toMatchObject({ via: "approval", messageId: "rm-a1", toolCallId: "c1", userId: U, connector: "notes" });

    const m = await resolvePolicies(U);
    expect(m.remembered(READ)).toBe(true);
    expect(m.remembered(WRITE)).toBe(false);
    expect(m.effect("connector", "notes")).toBe("ask"); // the connector rule itself is untouched
    expect((await resolvePolicies(OTHER)).remembered(READ)).toBe(false);
  });

  it("is unique: remembering the same tool twice leaves one row", async () => {
    for (let i = 0; i < 2; i++) {
      await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
      await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
      await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
      await seed();
      await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true, remember: true }));
    }
    expect((await rules()).length).toBe(1);
  });

  it("writes nothing without the box, on a decline, or for an ineligible call", async () => {
    await seed();
    await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true }));
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await seed();
    await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: false, remember: true }));
    await pool.query(`DELETE FROM tasks WHERE chat_id = $1`, [C]);
    await pool.query(`UPDATE chats SET active_leaf_id = NULL WHERE id = $1`, [C]);
    await pool.query(`DELETE FROM messages WHERE chat_id = $1`, [C]);
    await seed(WRITE);
    await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true, remember: true }));
    expect(await rules()).toEqual([]);
  });

  it("an admin deny on the connector still wins over a remembered yes", async () => {
    await setPolicy({ capabilityType: "connector_tool", capabilityKey: READ, effect: "allow", scope: "user", userId: U, createdBy: U });
    await setPolicy({ capabilityType: "connector", capabilityKey: "notes", effect: "deny", scope: "user", userId: U, createdBy: U });
    expect(isOffered((await resolvePolicies(U)).effect("connector", "notes"))).toBe(false);
  });

  it("rejects bad bodies with 400", async () => {
    expect((await approve(req("POST", "/api/manage/approve", { messageId: "rm-a1", toolCallId: "c1", approved: true, remember: "yes" }))).status).toBe(400);
    expect((await approve(req("POST", "/api/manage/approve", "{"))).status).toBe(400);
    expect((await eligible(req("GET", "/api/manage/approve?messageId=rm-a1"))).status).toBe(400);
    expect((await revoke(req("DELETE", "/api/me/allowed"))).status).toBe(400);
  });

  it("the person sees and takes back only their own; revoking is audited", async () => {
    const mine = await setPolicy({ capabilityType: "connector_tool", capabilityKey: READ, effect: "allow", scope: "user", userId: U, createdBy: U });
    const theirs = await setPolicy({ capabilityType: "connector_tool", capabilityKey: READ, effect: "allow", scope: "user", userId: OTHER, createdBy: OTHER });
    const org = (await rules()).length; // two connector_tool rows
    const sys = (await pool.query(`SELECT id FROM capability_policies WHERE scope='system' AND capability_key='notes'`)).rows[0].id;

    expect((await (await listAllowed()).json()).allowed.map((r: { id: string }) => r.id)).toEqual([mine]);
    expect((await revoke(req("DELETE", `/api/me/allowed?id=${theirs}`))).status).toBe(404);
    expect((await revoke(req("DELETE", `/api/me/allowed?id=${sys}`))).status).toBe(404);
    expect(await forgetRemembered(U, theirs)).toBe(false);
    expect((await rules()).length).toBe(org);

    expect((await revoke(req("DELETE", `/api/me/allowed?id=${mine}`))).status).toBe(200);
    expect(await listRemembered(U)).toEqual([]);
    expect((await listRemembered(OTHER)).length).toBe(1);
    const cleared = (await audits()).filter((a) => a.action === "policy.clear");
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({ actor_id: U, target_key: READ });
    expect(cleared[0].detail).toMatchObject({ via: "settings", userId: U });
  });

  describe("what the agent can do (settings page)", () => {
    type Row = { verb: string; state: string; mine: number; ids: string[] };
    const view = async () => (await (await abilities()).json()) as { apps: { name: string; rows: Row[] }[]; stray: string[]; builtins: Record<string, boolean> };
    const rowsOf = async () => Object.fromEntries((await view()).apps.find((a) => a.name === "notes")!.rows.map((r) => [r.verb, r]));

    it("groups the connector's tools into plain verbs, read off the live policy", async () => {
      const r = await rowsOf();
      expect(Object.keys(r)).toEqual(["read", "send", "delete", "other"]);
      expect(r.read.state).toBe("ask");
      expect(r.delete.state).toBe("ask");
      expect(r.other.state).toBe("ask"); // `frobnicate`: no annotations, no telling name
      await setPolicy({ capabilityType: "connector", capabilityKey: "notes", effect: "deny", scope: "system", createdBy: U });
      expect(Object.values(await rowsOf()).every((x) => x.state === "deny")).toBe(true);
    });

    it("shows the person's own yes, and only revoking it is possible — the page writes nothing", async () => {
      const mine = await setPolicy({ capabilityType: "connector_tool", capabilityKey: READ, effect: "allow", scope: "user", userId: U, createdBy: U });
      const r = await rowsOf();
      expect(r.read.mine).toBe(1);
      expect(r.read.ids).toEqual([mine]);
      const before = (await pool.query(`SELECT id, effect, revision FROM capability_policies ORDER BY id`)).rows;
      await abilities();
      expect((await pool.query(`SELECT id, effect, revision FROM capability_policies ORDER BY id`)).rows).toEqual(before);
      // The admin's own rule is never among the ids the page hands out, and cannot be revoked here.
      const sys = (await pool.query(`SELECT id FROM capability_policies WHERE scope='system' AND capability_key='notes'`)).rows[0].id;
      expect(Object.values(r).flatMap((x) => x.ids)).not.toContain(sys);
      expect((await revoke(req("DELETE", `/api/me/allowed?id=${sys}`))).status).toBe(404);
      expect((await pool.query(`SELECT effect FROM capability_policies WHERE id=$1`, [sys])).rows[0].effect).toBe("ask");
    });
  });
});
