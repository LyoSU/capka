import { and, eq, isNull } from "drizzle-orm";
import { apiHandler, requireActive, requireWriter } from "@/lib/auth";
import { db } from "@/lib/db";
import { projects, spaces, vaultNodes, vaultNotes } from "@/lib/db/schema";
import { projectNotDeleted } from "@/lib/projects/live";
import { rejectAllCandidates } from "@/lib/vault/candidates";
import { createClaim, forgetAllClaims } from "@/lib/vault/claims";
import { ownerAuthored } from "@/lib/vault/grounding";
import { readMemoryPage } from "@/lib/vault/memory-page";
import { forgetNote } from "@/lib/vault/notes";
import { getOrCreateSpace } from "@/lib/vault/spaces";

/**
 * The memory page's own endpoint. It replaces `/api/memory-docs`, which served a
 * markdown projection of the same data — a shape that could carry no provenance, no
 * version history, no waiting list and no controls, because a string has nowhere to put
 * them. That is why there is no interim version of this: changing the response shape and
 * the component that renders it is the same change.
 *
 * `requireActive` and self-scoped: there is no user parameter anywhere here, and an
 * admin reading somebody else's memory is not a thing this route can express. A later
 * task adds PATCH (consent) beside this.
 *
 * `?q=` IS GONE with the search box it served — see `readMemoryPage` for why a page whose
 * top level is four headings over a list of topic files has no question for one.
 */
export const GET = apiHandler(async () => {
  const { userId } = await requireActive();
  return Response.json(await readMemoryPage(userId));
});

/**
 * "Forget everything", across every live space this user owns — their own and each of
 * their projects'.
 *
 * WHAT GOES, stated here because the dialog in front of it makes a promise a reader has
 * to be able to check: every live claim head in those spaces, confirmed or not, every
 * unresolved candidate, and every live note (topic files included). WHAT STAYS: the rows themselves (a forget ends a chain, it does
 * not delete — see `forgetAllClaims`), their evidence, their topic attachments, and above
 * all `audit_events`, which is the only record that this reset ever happened. Sweeping
 * the trail in the same act would erase the evidence of the act, which is the one thing a
 * destructive control must not do.
 *
 * Goes through `forgetAllClaims`, `rejectAllCandidates` and `forgetNote`, never a bare delete: each
 * inverse lives with the writer it undoes, and this route only decides WHICH spaces. One
 * transaction per space, so a scope is never left half-forgotten — memory emptied while
 * the review queue still offers the same facts back.
 *
 * Retired spaces are excluded because their content is already gone; including them would
 * write forget events into a tombstone that Task 11's GC then collects.
 *
 * `forgotten` counts ROWS, which is not the number of facts the page was showing —
 * unverified heads never appear there. Nothing renders it; it is here for the caller that
 * wants to know whether anything happened at all.
 */
export const DELETE = apiHandler(async () => {
  const { userId } = await requireWriter();
  const actor = { kind: "user", id: userId } as const;

  const mine = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.ownerUserId, userId), isNull(spaces.retiredAt)));

  let forgotten = 0;
  for (const space of mine) {
    forgotten += await db.transaction(async (tx) => {
      const { forgotten: n } = await forgetAllClaims(space.id, actor, tx);
      await rejectAllCandidates(space.id, actor, tx);
      // The files too, or `memory_search`/`memory_open` keep reading what the dialog said
      // was cleared. A deleted "General" is revived by the next write that needs it.
      const notes = await tx
        .select({ id: vaultNotes.id, revision: vaultNotes.currentRevision })
        .from(vaultNotes)
        .innerJoin(vaultNodes, and(eq(vaultNodes.id, vaultNotes.id), eq(vaultNodes.spaceId, vaultNotes.spaceId)))
        .where(and(eq(vaultNotes.spaceId, space.id), isNull(vaultNodes.deletedAt)));
      for (const note of notes) {
        await forgetNote({ noteId: note.id, spaceId: space.id, expectedRevision: note.revision, actor }, tx);
      }
      return n;
    });
  }
  return Response.json({ forgotten });
});

/**
 * ADD A RULE, typed on the memory page — `{ statement, projectId? }`.
 *
 * Stored `owner_authored` with the person as actor: these are their own words on their own
 * page, so a rule (which reaches every prompt in the space) is exactly what they may write.
 * Length and secret handling are `createClaim`'s, as for every writer — a secret-shaped rule
 * is stored sensitive and so never reaches the model. The space is created on first use; a
 * project must be the caller's and not deleted, and anything else is the same 404.
 */
export const POST = apiHandler(async (req: Request) => {
  const { userId } = await requireWriter();
  const body = (await req.json().catch(() => null)) as { statement?: unknown; projectId?: unknown } | null;
  const statement = typeof body?.statement === "string" ? body.statement.trim() : "";
  const projectId = body?.projectId;
  if (!statement || (projectId !== undefined && typeof projectId !== "string")) {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  if (projectId) {
    const [own] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId), projectNotDeleted));
    if (!own) return Response.json({ error: "not_found" }, { status: 404 });
  }
  const spaceId = await getOrCreateSpace(
    projectId ? { type: "project", refId: projectId, ownerUserId: userId } : { type: "user", refId: userId },
  );
  const claim = await createClaim(
    { spaceId, statement, kind: "rule", origin: { kind: "memory_page" }, sourceClass: ownerAuthored() },
    { kind: "user", id: userId },
  );
  return Response.json({ ok: true, id: claim.id, revision: claim.revision });
});
