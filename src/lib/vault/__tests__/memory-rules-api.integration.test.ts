import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";

/**
 * Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run -c vitest.integration.db.config.ts
 *
 * The memory page's rules, its stale facts, and the chat notice's undo of a REPLACED fact:
 * `POST /api/memory` (add a rule), `PATCH /api/memory/claims/[id]` (revert / reword a rule /
 * "Still true"), and the two readers that feed them (`readMemoryPage`, `readTurnWrites`).
 * Against the real database, because every property here is an ownership filter or a CAS.
 */
import { pool } from "@/lib/db";
import { ForbiddenError } from "@/lib/errors";
import { createClaim, updateClaim, type SourceClass } from "../claims";
import { testServerClass } from "./fixtures";
import { readMemoryPage } from "../memory-page";
import { getOrCreateSpace } from "../spaces";
import { DEFAULT_TOPIC_KEY, getOrCreateTopicNote } from "../topics";
import { readTurnWrites } from "../turn-writes";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;

const P = "memrules-";
const OWNER = `${P}owner`;
const STRANGER = `${P}stranger`;

const { requireWriter } = vi.hoisted(() => ({ requireWriter: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireWriter };
});

const q = (text: string, params: unknown[] = []) => pool.query(text, params);
const mkUser = (id: string) =>
  q(
    `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, 'memory rules test', $2, true, now(), now()) ON CONFLICT DO NOTHING`,
    [id, `${id}@test.local`],
  );
const row = async (id: string) =>
  (await q(`SELECT kind, source_class, expires_at, superseded_at, sensitive, statement FROM vault_claims WHERE id = $1`, [id]))
    .rows[0] as { kind: string; source_class: string; expires_at: Date | null; superseded_at: Date | null; sensitive: boolean; statement: string };
const headOf = async (spaceId: string, statementLike: string) =>
  (await q(`SELECT id, revision FROM vault_claims WHERE space_id = $1 AND superseded_at IS NULL AND statement LIKE $2`, [spaceId, statementLike]))
    .rows[0] as { id: string; revision: number } | undefined;

const post = async (body: unknown) => {
  const { POST } = await import("@/app/api/memory/route");
  return POST(new Request("http://t", { method: "POST", body: JSON.stringify(body) }));
};
const patch = async (claimId: string, body: unknown) => {
  const { PATCH } = await import("@/app/api/memory/claims/[claimId]/route");
  return PATCH(new Request("http://t", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ claimId }) });
};

const agent = { kind: "agent" } as const;
const mkFact = async (spaceId: string, statement: string, sourceClass: SourceClass = "agent_inferred", messageId = "m-1") =>
  createClaim(
    {
      spaceId,
      statement,
      origin: { kind: "agent_inferred", messageId },
      topicNoteId: await getOrCreateTopicNote(spaceId, DEFAULT_TOPIC_KEY),
      sourceClass: testServerClass(sourceClass),
    },
    agent,
  );

const cleanup = () => q(`DELETE FROM spaces WHERE owner_user_id LIKE $1`, [`${P}%`]);

run("memory page: rules, stale facts and the owner's PATCH", () => {
  let spaceId = "";

  beforeAll(async () => {
    await mkUser(OWNER);
    await mkUser(STRANGER);
  });
  afterAll(async () => {
    await cleanup();
    await q(`DELETE FROM "user" WHERE id IN ($1, $2)`, [OWNER, STRANGER]);
  });
  beforeEach(async () => {
    await cleanup();
    requireWriter.mockReset().mockResolvedValue({ userId: OWNER, role: "user", status: "active" });
    spaceId = await getOrCreateSpace({ type: "user", refId: OWNER });
  });

  it("adds a rule as the person's own words, and lists it under rules, not topics", async () => {
    const res = await post({ statement: "  Reports go to Olena  " });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(await row(id)).toMatchObject({ kind: "rule", source_class: "owner_authored", expires_at: null, statement: "Reports go to Olena" });

    await mkFact(spaceId, "works in procurement");
    const page = await readMemoryPage(OWNER);
    const own = page.scopes.find((s) => s.scope === "user")!;
    expect(own.rules.map((r) => r.id)).toEqual([id]);
    const filed = [...own.topics.flatMap((t) => t.facts), ...own.unfiled].map((f) => f.id);
    expect(filed).not.toContain(id);
    expect(filed).toHaveLength(1);
  });

  it("clamps a long rule and marks a secret-shaped one sensitive, through the claim path", async () => {
    const long = await (await post({ statement: "x".repeat(900) })).json();
    expect((await row(long.id)).statement).toHaveLength(500);
    const secret = await (await post({ statement: "Use the key sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 for billing" })).json();
    expect((await row(secret.id)).sensitive).toBe(true);
  });

  it("refuses a rule from a read-only account, an empty one, and a project that is not theirs", async () => {
    requireWriter.mockRejectedValueOnce(new ForbiddenError("read-only"));
    expect((await post({ statement: "Always CC me" })).status).toBe(403);
    expect((await post({ statement: "   " })).status).toBe(400);
    expect((await post({ statement: "Always CC me", projectId: `${P}nope` })).status).toBe(404);
  });

  it("rewords a rule, refuses to reword a fact, and answers a moved revision with 409", async () => {
    const { id } = await (await post({ statement: "Reports go to Olena" })).json();
    expect((await patch(id, { statement: "Reports go to Petro", expectedRevision: 2 })).status).toBe(409);
    const ok = await patch(id, { statement: "Reports go to Petro", expectedRevision: 1 });
    expect(ok.status).toBe(200);
    const { id: next } = await ok.json();
    expect(await row(next)).toMatchObject({ kind: "rule", statement: "Reports go to Petro", source_class: "owner_authored" });
    // The old id is no longer the head.
    expect((await patch(id, { statement: "again", expectedRevision: 1 })).status).toBe(409);

    const fact = await mkFact(spaceId, "works in procurement");
    expect((await patch(fact.id, { statement: "works in sales" })).status).toBe(400);
    expect((await row(fact.id)).superseded_at).toBeNull();
  });

  it("answers somebody else's row exactly like a missing one, on every PATCH shape", async () => {
    const theirs = await mkFact(await getOrCreateSpace({ type: "user", refId: STRANGER }), "lives in Lviv");
    for (const body of [{ keep: true }, { statement: "x" }, { revertTo: 1, expectedRevision: 2 }]) {
      const a = await patch(theirs.id, body);
      const b = await patch(`${P}missing`, body);
      expect([a.status, b.status], JSON.stringify(body)).toEqual([404, 404]);
      expect(await a.json()).toEqual(await b.json());
    }
    expect((await row(theirs.id)).superseded_at).toBeNull();
  });

  it("shows a stale fact, and Still true makes it the person's own with no horizon", async () => {
    const fact = await mkFact(spaceId, "prefers morning meetings");
    await q(`UPDATE vault_claims SET expires_at = now() - interval '1 day' WHERE id = $1`, [fact.id]);
    let own = (await readMemoryPage(OWNER)).scopes[0];
    expect(own.topics.flatMap((t) => t.facts).find((f) => f.id === fact.id)?.stale).toBe(true);

    const res = await patch(fact.id, { keep: true, expectedRevision: 1 });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(await row(id)).toMatchObject({ kind: "fact", source_class: "owner_authored", expires_at: null });

    own = (await readMemoryPage(OWNER)).scopes[0];
    const kept = own.topics.flatMap((t) => t.facts).find((f) => f.id === id)!;
    // Same words: not stale, and no "what this replaced" over an identical sentence.
    expect(kept).toMatchObject({ stale: false, previous: null });
  });

  it("puts the previous version back when the notice undoes a replaced fact", async () => {
    const first = await mkFact(spaceId, "the office is on floor 3", "agent_inferred", "m-1");
    const upd = await updateClaim({
      claimId: first.id,
      expectedRevision: 1,
      patch: { statement: "the office is on floor 5", origin: { kind: "agent_inferred", messageId: "m-2" } },
      sourceClass: testServerClass("agent_inferred"),
      allowedSpaceIds: [spaceId],
      actor: agent,
    });
    if (!upd.ok) throw new Error("fixture supersede failed");

    // The notice for the turn that replaced it names the successor at revision 2…
    const writes = await readTurnWrites(["m-2"], OWNER);
    expect(writes["m-2"]).toEqual([expect.objectContaining({ id: upd.id, kind: "fact", revision: 2 })]);

    // …and its Undo is a revert: a stale revision is refused, the right one restores.
    expect((await patch(upd.id, { revertTo: 1, expectedRevision: 3 })).status).toBe(409);
    expect((await patch(upd.id, { revertTo: 1, expectedRevision: 2 })).status).toBe(200);
    expect(await headOf(spaceId, "the office is on floor%")).toEqual({ id: first.id, revision: 1 });
    // A second click changes nothing: 404, which the notice reads as "already gone".
    expect((await patch(upd.id, { revertTo: 1, expectedRevision: 2 })).status).toBe(404);
    expect(await headOf(spaceId, "the office is on floor%")).toEqual({ id: first.id, revision: 1 });
    // …and the restored fact is an ordinary head again: "Still true" works on it.
    expect((await patch(first.id, { keep: true, expectedRevision: 1 })).status).toBe(200);
  });

  it("does not turn a turn's notice into 'updated' when the PERSON keeps the fact", async () => {
    const fact = await mkFact(spaceId, "prefers morning meetings", "agent_inferred", "m-7");
    expect((await readTurnWrites(["m-7"], OWNER))["m-7"]).toHaveLength(1);
    expect((await patch(fact.id, { keep: true })).status).toBe(200);
    expect(await readTurnWrites(["m-7"], OWNER)).toEqual({});
  });

  it("marks a rule on the notice", async () => {
    await createClaim(
      { spaceId, statement: "Always reply in Ukrainian", kind: "rule", origin: { kind: "user_direct", messageId: "m-9" }, sourceClass: testServerClass("user_direct") },
      agent,
    );
    expect((await readTurnWrites(["m-9"], OWNER))["m-9"]).toEqual([expect.objectContaining({ kind: "fact", rule: true, revision: 1 })]);
  });
});
