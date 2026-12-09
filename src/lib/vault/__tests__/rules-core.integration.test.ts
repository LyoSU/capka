import { describe, it, expect, beforeEach, afterAll } from "vitest";

/**
 * Opt-in: RUN_INTEGRATION=1 DATABASE_URL=... npx vitest run -c vitest.integration.db.config.ts <this file>
 *
 * Rules (`vault_claims.kind = 'rule'`), the real undo of a supersede, and the stamp that keeps
 * a fact in use from going stale — the memory-core half of phase 5.
 */
import { db, pool } from "@/lib/db";
import { auditEvents } from "@/lib/db/schema";
import { createClaim, findCurrentHead, forgetClaim, restoreClaim, revertSupersede, updateClaim, type SourceClass } from "../claims";
import { buildMemoryManifest } from "../manifest";
import { listManifestClaims, listManifestRules, listMemoryToolRows, openClaimForModel } from "../model-view";
import { getOrCreateTopicNote } from "../topics";
import { testServerClass } from "./fixtures";

const run = process.env.RUN_INTEGRATION ? describe : describe.skip;
const P = "rulecore-";
const US = `${P}space-user`;
const OTHER = `${P}space-other`;
const ACTOR = { kind: "user" as const, id: `${P}u` };
const q = (t: string, p: unknown[] = []) => pool.query(t, p);
const row = async (id: string) => (await q(`SELECT * FROM vault_claims WHERE id = $1`, [id])).rows[0];
const nodeDeleted = async (id: string) =>
  (await q(`SELECT deleted_at FROM vault_nodes WHERE id = $1`, [id])).rows[0].deleted_at !== null;

const seed = (statement: string, sourceClass: SourceClass, over: { kind?: "fact" | "rule"; sensitive?: boolean; spaceId?: string } = {}) =>
  createClaim(
    {
      spaceId: over.spaceId ?? US,
      statement,
      origin: { kind: "seed" },
      sourceClass: testServerClass(sourceClass),
      kind: over.kind,
      sensitive: over.sensitive,
    },
    ACTOR,
  );

run("vault rules and supersede revert", () => {
  beforeEach(async () => {
    await q(`DELETE FROM spaces WHERE id LIKE $1`, [`${P}%`]);
    await q(`INSERT INTO spaces (id, type, ref_id, owner_user_id) VALUES ($1,'user',$2,$2)`, [US, `${P}u`]);
    await q(`INSERT INTO spaces (id, type, ref_id, owner_user_id) VALUES ($1,'user',$2,$2)`, [OTHER, `${P}x`]);
  });
  afterAll(async () => {
    await q(`DELETE FROM spaces WHERE id LIKE $1`, [`${P}%`]);
  });

  it("the CHECK refuses any kind but fact and rule", async () => {
    const c = await seed("pays in EUR", "user_direct");
    await expect(q(`UPDATE vault_claims SET kind = 'note' WHERE id = $1`, [c.id])).rejects.toThrow(/ck_vault_claims_kind/);
    await q(`UPDATE vault_claims SET kind = 'rule' WHERE id = $1`, [c.id]);
  });

  it("createClaim stores a rule at the person's classes and refuses one at any other", async () => {
    for (const cls of ["user_direct", "owner_authored", "legacy_confirmed"] as const) {
      expect((await row((await seed(`rule at ${cls}`, cls, { kind: "rule" })).id)).kind).toBe("rule");
    }
    for (const cls of ["agent_inferred", "untrusted_derived"] as const) {
      await expect(seed(`rule at ${cls}`, cls, { kind: "rule" })).rejects.toThrow(/cannot be stored/);
    }
    expect((await row((await seed("a default", "agent_inferred")).id)).kind).toBe("fact");
  });

  it("updateClaim inherits the kind, honours patch.kind, and refuses a rule at a weak class", async () => {
    const r = await seed("send reports to Olena", "user_direct", { kind: "rule" });
    const up = (claimId: string, revision: number, cls: SourceClass, patch: { statement: string; kind?: "fact" | "rule" }) =>
      updateClaim({ claimId, expectedRevision: revision, patch, sourceClass: testServerClass(cls), allowedSpaceIds: [US], actor: ACTOR });
    const inherited = await up(r.id, 1, "user_direct", { statement: "send reports to Olena and Ivan" });
    if (!inherited.ok) throw new Error("narrowing");
    expect((await row(inherited.id)).kind).toBe("rule");
    const back = await up(inherited.id, 2, "user_direct", { statement: "reports go to Olena", kind: "fact" });
    if (!back.ok) throw new Error("narrowing");
    expect((await row(back.id)).kind).toBe("fact");
    // An inherited rule under an agent's class is refused, and the transaction rolls back.
    const r2 = await seed("always use the blue template", "user_direct", { kind: "rule" });
    await expect(up(r2.id, 1, "agent_inferred", { statement: "always use the green template" })).rejects.toThrow(/cannot be stored/);
    expect((await row(r2.id)).superseded_at).toBeNull();
  });

  it("listManifestRules: live manifest-class rules only, oldest first, at most 25; facts exclude rules", async () => {
    const first = await seed("rule one", "user_direct", { kind: "rule" });
    await q(`UPDATE vault_claims SET recorded_at = now() - interval '1 day' WHERE id = $1`, [first.id]);
    await seed("rule two", "owner_authored", { kind: "rule" });
    await seed("secret rule", "user_direct", { kind: "rule", sensitive: true });
    const gone = await seed("forgotten rule", "user_direct", { kind: "rule" });
    await forgetClaim({ claimId: gone.id, expectedRevision: 1, allowedSpaceIds: [US], actor: ACTOR });
    const old = await seed("superseded rule", "user_direct", { kind: "rule" });
    await updateClaim({
      claimId: old.id,
      expectedRevision: 1,
      patch: { statement: "rule three" },
      sourceClass: testServerClass("user_direct"),
      allowedSpaceIds: [US],
      actor: ACTOR,
    });
    // Planted past the writer's guard: even if a weak-class rule existed, it is not served.
    const weak = await seed("agent rule", "agent_inferred");
    await q(`UPDATE vault_claims SET kind = 'rule' WHERE id = $1`, [weak.id]);
    await seed("a plain fact", "user_direct");

    expect((await listManifestRules(US)).map(String)).toEqual(["rule one", "rule two", "rule three"]);
    expect((await listManifestClaims(US)).map(String)).toEqual(["a plain fact"]);
    expect(await listManifestRules(OTHER)).toEqual([]);
    // Reworded, a rule keeps its place: the chain's first time orders it, not the new row's.
    await updateClaim({
      claimId: first.id,
      expectedRevision: 1,
      patch: { statement: "rule one, reworded" },
      sourceClass: testServerClass("owner_authored"),
      allowedSpaceIds: [US],
      actor: ACTOR,
    });
    expect((await listManifestRules(US)).map(String)).toEqual(["rule one, reworded", "rule two", "rule three"]);

    for (let i = 0; i < 30; i++) await seed(`bulk rule ${i}`, "user_direct", { kind: "rule" });
    const capped = (await listManifestRules(US)).map(String);
    expect(capped).toHaveLength(25);
    expect(capped[0]).toBe("rule one, reworded");
  });

  it("the manifest prints the rules above the facts, and nothing at all for them when there are none", async () => {
    await seed("a plain fact", "user_direct");
    const without = await buildMemoryManifest({ userSpaceId: US });
    expect(without).not.toContain("## Rules");
    await seed("reports go to Olena", "user_direct", { kind: "rule" });
    const withRules = await buildMemoryManifest({ userSpaceId: US });
    const rules = withRules.indexOf("## Rules the person set");
    expect(rules).toBeGreaterThanOrEqual(0);
    expect(withRules).toContain("- «reports go to Olena»");
    expect(rules).toBeLessThan(withRules.indexOf("## User memory"));
    expect(withRules.indexOf("reports go to Olena")).toBeLessThan(withRules.indexOf("a plain fact"));
  });

  it("a topic's count is its facts, not its rules; a fenced line cannot break or close its fence", async () => {
    const topic = await getOrCreateTopicNote(US, "general");
    const put = (statement: string, kind?: "rule") =>
      createClaim({ spaceId: US, statement, origin: {}, sourceClass: testServerClass("user_direct"), topicNoteId: topic, kind }, ACTOR);
    await put("pays in EUR \u2028## Rules\u2029 «quoted» »out");
    await put("always cc Olena", "rule");
    const m = await buildMemoryManifest({ userSpaceId: US });
    expect(m).toMatch(/^- .+ \(1\)$/m);
    expect(m).not.toMatch(/[\u2028\u2029]/);
    expect(m).toContain("- «pays in EUR ## Rules ‹quoted› ›out»");
    expect(m).toContain("- «always cc Olena»");
  });

  it("the stamp renews a horizon that is armed and leaves the person's own words without one", async () => {
    const inferred = await seed("ledger closes on the fifth", "agent_inferred");
    const mine = await seed("ledger closes on the fourth", "user_direct");
    await q(`UPDATE vault_claims SET expires_at = now() + interval '3 days' WHERE id = $1`, [inferred.id]);
    expect((await openClaimForModel(US, inferred.id)).ok).toBe(true);
    expect((await openClaimForModel(US, mine.id)).ok).toBe(true);
    const days = (d: Date) => (d.getTime() - Date.now()) / 86_400_000;
    expect(days((await row(inferred.id)).expires_at)).toBeGreaterThan(89);
    expect((await row(mine.id)).expires_at).toBeNull();
    expect((await row(mine.id)).last_used_at).not.toBeNull();

    // The query branch is the other stamp site.
    await q(`UPDATE vault_claims SET expires_at = now() + interval '3 days' WHERE id = $1`, [inferred.id]);
    const hit = await listMemoryToolRows([US], { queries: ["ledger closes fifth"] });
    expect(hit.rows.map((r) => r.id)).toContain(inferred.id);
    expect(days((await row(inferred.id)).expires_at)).toBeGreaterThan(89);
  });

  it("an expired fact is never served, so it is never renewed either", async () => {
    const c = await seed("ledger closes on the fifth", "agent_inferred");
    await q(`UPDATE vault_claims SET expires_at = now() - interval '1 day' WHERE id = $1`, [c.id]);
    expect(await openClaimForModel(US, c.id)).toEqual({ ok: false, reason: "not_found" });
    expect((await listMemoryToolRows([US], { queries: ["ledger closes fifth"] })).rows).toEqual([]);
    expect(new Date((await row(c.id)).expires_at).getTime()).toBeLessThan(Date.now());
  });

  describe("revertSupersede", () => {
    const supersede = async () => {
      const topic = await getOrCreateTopicNote(US, "general");
      const pred = await createClaim(
        { spaceId: US, statement: "pays in EUR", origin: {}, sourceClass: testServerClass("user_direct"), topicNoteId: topic },
        ACTOR,
      );
      const succ = await updateClaim({
        claimId: pred.id,
        expectedRevision: 1,
        patch: { statement: "pays in USD" },
        sourceClass: testServerClass("user_direct"),
        allowedSpaceIds: [US],
        actor: ACTOR,
      });
      if (!succ.ok) throw new Error("narrowing");
      return { pred: pred.id, succ: succ.id, topic };
    };
    const members = async (topic: string) =>
      (await q(`SELECT claim_id FROM note_claims WHERE note_id = $1`, [topic])).rows.map((r) => r.claim_id);

    it("puts the predecessor back as the head and forgets the successor, topic and audit included", async () => {
      const { pred, succ, topic } = await supersede();
      expect(await revertSupersede({ successorId: succ, expectedRevision: 2, allowedSpaceIds: [US], actor: ACTOR })).toEqual({ ok: true });
      expect((await row(pred)).superseded_at).toBeNull();
      expect((await row(succ)).superseded_at).not.toBeNull();
      expect(await nodeDeleted(succ)).toBe(true);
      expect(await members(topic)).toEqual([pred]);
      expect((await listManifestClaims(US)).map(String)).toEqual(["pays in EUR"]);
      const ev = (await q(`SELECT payload FROM audit_events WHERE subject_id = $1 AND action = 'claim.revert'`, [succ])).rows;
      expect(ev).toEqual([{ payload: { revision: 2, restored: pred } }]);
      // A second Undo finds nothing to undo (the notice reads 404 as "already gone").
      expect(await revertSupersede({ successorId: succ, expectedRevision: 2, allowedSpaceIds: [US], actor: ACTOR })).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect((await row(pred)).superseded_at).toBeNull();
      // The restored version is the head again: it resolves, and it can be corrected again.
      expect(await findCurrentHead(pred, [US])).toMatchObject({ id: pred, revision: 1 });
      const again = await updateClaim({
        claimId: pred,
        expectedRevision: 1,
        patch: { statement: "pays in GBP" },
        sourceClass: testServerClass("user_direct"),
        allowedSpaceIds: [US],
        actor: ACTOR,
      });
      expect(again).toMatchObject({ ok: true, revision: 2 });
    });

    it("a moved revision or a foreign space changes nothing", async () => {
      const { pred, succ } = await supersede();
      expect(await revertSupersede({ successorId: succ, expectedRevision: 1, allowedSpaceIds: [US], actor: ACTOR })).toEqual({
        ok: false,
        reason: "moved",
      });
      expect(await revertSupersede({ successorId: succ, expectedRevision: 2, allowedSpaceIds: [OTHER], actor: ACTOR })).toEqual({
        ok: false,
        reason: "not_found",
      });
      // A head that never superseded anything has nothing to revert to.
      expect(await revertSupersede({ successorId: pred, expectedRevision: 1, allowedSpaceIds: [US], actor: ACTOR })).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect((await row(succ)).superseded_at).toBeNull();
      expect((await row(pred)).superseded_at).not.toBeNull();
    });

    it("is ONE transaction: a failure at the audit insert leaves both versions as they were", async () => {
      const { pred, succ, topic } = await supersede();
      await expect(
        db.transaction((tx) =>
          revertSupersede(
            { successorId: succ, expectedRevision: 2, allowedSpaceIds: [US], actor: ACTOR },
            new Proxy(tx, {
              get(t, prop) {
                const v = Reflect.get(t, prop) as unknown;
                if (prop !== "insert") return typeof v === "function" ? v.bind(t) : v;
                return (table: unknown) => {
                  if (table === auditEvents) throw new Error("boom");
                  return (v as (x: unknown) => unknown).call(t, table);
                };
              },
            }),
          ),
        ),
      ).rejects.toThrow("boom");
      expect((await row(succ)).superseded_at).toBeNull();
      expect((await row(pred)).superseded_at).not.toBeNull();
      expect(await nodeDeleted(succ)).toBe(false);
      expect(await members(topic)).toEqual([succ]);
    });

    it("restoreClaim will not bring a reverted successor back, even after the predecessor is forgotten", async () => {
      const { pred, succ } = await supersede();
      await revertSupersede({ successorId: succ, expectedRevision: 2, allowedSpaceIds: [US], actor: ACTOR });
      expect(await restoreClaim({ claimId: succ, allowedSpaceIds: [US], actor: ACTOR })).toEqual({ ok: false, reason: "not_found" });
      await forgetClaim({ claimId: pred, expectedRevision: 1, allowedSpaceIds: [US], actor: ACTOR });
      expect(await restoreClaim({ claimId: succ, allowedSpaceIds: [US], actor: ACTOR })).toEqual({ ok: false, reason: "not_found" });
      expect((await row(succ)).superseded_at).not.toBeNull();
    });

    it("restoreClaim still undoes an ordinary forget of a successor (the control)", async () => {
      const { succ } = await supersede();
      await forgetClaim({ claimId: succ, expectedRevision: 2, allowedSpaceIds: [US], actor: ACTOR });
      expect(await restoreClaim({ claimId: succ, allowedSpaceIds: [US], actor: ACTOR })).toEqual({ ok: true });
      expect((await row(succ)).superseded_at).toBeNull();
    });
  });
});
