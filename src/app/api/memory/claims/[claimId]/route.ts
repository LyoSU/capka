import { and, eq, isNull } from "drizzle-orm";
import { apiHandler, requireWriter } from "@/lib/auth";
import { db } from "@/lib/db";
import { claimEvidence, spaces, vaultClaims } from "@/lib/db/schema";
import { attachEvidence, findCurrentHead, forgetClaim, restoreClaim, revertSupersede, updateClaim } from "@/lib/vault/claims";
import { ownerAuthored } from "@/lib/vault/grounding";

/**
 * The human's delete — and the far end of the dead end recorded on `memory_forget`.
 *
 * That gate is NOT loosened here. It is about establishing that a request came from the
 * person rather than from a page the agent fetched, and here that is established by the
 * session, not by the text: no words are sent at all. The request is an id, and the id
 * came from the user's own screen. A sensitive claim is deleted exactly like any other,
 * and its text appears in neither the request nor the response.
 *
 * Goes through `forgetClaim`, never a bare delete: the inverse lives beside the writer
 * it undoes, and the audit event — actor `user`, not `agent` — is what makes the
 * deletion visible afterwards and tells the two kinds of deletion apart.
 */
export const DELETE = apiHandler(async (_req: Request, ctx: { params: Promise<{ claimId: string }> }) => {
  const { userId } = await requireWriter();
  const { claimId } = await ctx.params;

  const mine = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.ownerUserId, userId), isNull(spaces.retiredAt)));
  const allowedSpaceIds = mine.map((s) => s.id);

  // The revision is read here rather than sent by the client. A memory page is a
  // low-contention surface, and the alternative — the browser echoing a revision back —
  // buys optimistic concurrency the user cannot act on: there is no "someone else
  // changed this, look again" step for a person deleting their own fact, and a lost CAS
  // would read to them as a button that did nothing.
  const head = await findCurrentHead(claimId, allowedSpaceIds);
  // One answer for "no such fact" and "not yours", deliberately: telling them apart
  // would make another user's claim ids probeable one at a time.
  if (!head) return Response.json({ error: "not_found" }, { status: 404 });

  const res = await forgetClaim({
    claimId: head.id,
    expectedRevision: head.revision,
    allowedSpaceIds,
    // The whole point of this route. `memory_forget` acts as `{ kind: "agent" }` and has
    // to prove the user asked; this is the user asking, and the audit log records which.
    actor: { kind: "user", id: userId },
  });
  // Only reachable if the head moved between the read and the CAS — which, for a person
  // deleting their own fact, means it is already gone.
  return res.ok ? Response.json({ ok: true }) : Response.json({ error: "not_found" }, { status: 404 });
});

/**
 * PUT THE FACT BACK — what the row's Undo toast calls, and why that row no longer asks
 * first.
 *
 * A POST beside the DELETE rather than a `/restore` sub-route, exactly as the note route
 * next door does it and for the same reason: a NEW route directory is not picked up by the
 * dev watcher over this repo's bind mount, so Next answers 404 before any handler runs and
 * that reads like a logic bug. One directory, two verbs, one thing addressed.
 *
 * IT CANNOT USE `findCurrentHead`, which is the whole difference from the delete above:
 * that reader returns live heads only (by design — every model-facing caller wants exactly
 * that), and the row this restores is a tombstone. So ownership is established by handing
 * `restoreClaim` the spaces this user owns and has not retired, and the statement inside it
 * is what enforces them.
 *
 * One 404 for "no such fact", "not yours", "not deleted" and "replaced rather than
 * deleted" — see `restoreClaim` for why the four are not told apart.
 */
export const POST = apiHandler(async (_req: Request, ctx: { params: Promise<{ claimId: string }> }) => {
  const { userId } = await requireWriter();
  const { claimId } = await ctx.params;

  const mine = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.ownerUserId, userId), isNull(spaces.retiredAt)));

  const res = await restoreClaim({
    claimId,
    allowedSpaceIds: mine.map((s) => s.id),
    // `user`, never `agent`: there is no tool that can undo the person's delete, and the
    // audit log is where that stays true.
    actor: { kind: "user", id: userId },
  });
  return res.ok ? Response.json({ ok: true }) : Response.json({ error: "not_found" }, { status: 404 });
});

/**
 * THE OWNER'S THREE CHANGES to one row, on the verb the note route uses for its revert.
 *
 *   - `{ revertTo, expectedRevision }` — the chat notice's Undo for a fact a turn REPLACED:
 *     the previous version comes back and this one goes (`revertSupersede`). Deleting here
 *     instead would lose both versions.
 *   - `{ statement }` — the person rewords one of their RULES. A fact is refused: facts are
 *     the assistant's record of what was said, and changing one is done in a chat.
 *   - `{ keep: true }` — "Still true" on a fact the assistant stopped relying on: it becomes
 *     the person's own statement (`owner_authored`, which never expires).
 *
 * Ownership exactly as the DELETE: the spaces this person owns and has not retired, and one
 * 404 for "no such row" and "not yours". A head that moved since the page drew it is a 409,
 * which is only reachable for a row the ownership read already admitted. Length and secret
 * handling are `updateClaim`'s, as for every writer.
 */
export const PATCH = apiHandler(async (req: Request, ctx: { params: Promise<{ claimId: string }> }) => {
  const { userId } = await requireWriter();
  const { claimId } = await ctx.params;
  const actor = { kind: "user", id: userId } as const;

  const body = (await req.json().catch(() => null)) as
    | { revertTo?: unknown; expectedRevision?: unknown; statement?: unknown; keep?: unknown }
    | null;
  const isRevision = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
  const statement = typeof body?.statement === "string" ? body.statement.trim() : "";
  const expected = body?.expectedRevision;
  if (
    !body ||
    (expected !== undefined && !isRevision(expected)) ||
    !(isRevision(body.revertTo) ? expected !== undefined : statement || body.keep === true)
  ) {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }

  const mine = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.ownerUserId, userId), isNull(spaces.retiredAt)));
  const allowedSpaceIds = mine.map((s) => s.id);
  const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
  const moved = () => Response.json({ error: "revision_moved" }, { status: 409 });

  if (isRevision(body.revertTo)) {
    const res = await revertSupersede({ successorId: claimId, expectedRevision: expected as number, allowedSpaceIds, actor });
    return res.ok ? Response.json({ ok: true }) : res.reason === "moved" ? moved() : notFound();
  }

  const head = await findCurrentHead(claimId, allowedSpaceIds);
  if (!head) return notFound();
  if (expected !== undefined && (head.id !== claimId || head.revision !== expected)) return moved();
  if (statement) {
    const [row] = await db.select({ kind: vaultClaims.kind }).from(vaultClaims).where(eq(vaultClaims.id, head.id));
    if (row?.kind !== "rule") return Response.json({ error: "not_a_rule" }, { status: 400 });
  }

  const res = await db.transaction(async (tx) => {
    const upd = await updateClaim(
      {
        claimId: head.id,
        expectedRevision: head.revision,
        patch: statement ? { statement } : {},
        sourceClass: ownerAuthored(),
        allowedSpaceIds,
        actor,
      },
      tx,
    );
    // Same words, so the same conversations they came from: without this the row would
    // read "the conversation is no longer available" right after the person kept it.
    if (upd.ok && !statement) {
      const sources = await tx
        .select({ messageId: claimEvidence.messageId })
        .from(claimEvidence)
        .where(eq(claimEvidence.claimId, head.id));
      for (const { messageId } of sources) if (messageId) await attachEvidence(upd.id, { messageId }, tx);
    }
    return upd;
  });
  return res.ok ? Response.json({ ok: true, id: res.id, revision: res.revision }) : moved();
});
