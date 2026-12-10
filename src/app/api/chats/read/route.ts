import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { requireRole, apiHandler } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats } from "@/lib/db/schema";

// The "ready to review" group is one list's worth: the bound of a request, not a page.
const MAX = 200;

const bodySchema = z.union([
  z.object({ ids: z.array(z.string()).min(1).max(MAX) }),
  // The undo: each chat's `lastReadAt` exactly as the mark found it (null: never opened).
  z.object({ restore: z.record(z.string(), z.iso.datetime().nullable()) }),
]);

// POST /api/chats/read — "Mark all as reviewed" on the branch lists, and its undo.
// `{ ids }` stamps lastReadAt like opening each one (/api/chats/[id]/read) and answers
// what each was before; `{ restore }` puts those back, so the dots and the "ready"
// group return exactly as they were. Scoped to the caller's own rows like the single
// mark: a foreign or unknown id writes nothing and is not reported.
export const POST = apiHandler(async (req: Request) => {
  const { userId } = await requireRole("admin", "user");
  const body = bodySchema.parse(await req.json());

  if ("restore" in body) {
    const entries = Object.entries(body.restore).slice(0, MAX);
    await db.transaction(async (tx) => {
      for (const [id, at] of entries) {
        await tx.update(chats).set({ lastReadAt: at ? new Date(at) : null }).where(and(eq(chats.id, id), eq(chats.userId, userId)));
      }
    });
    return new Response(null, { status: 204 });
  }

  const previous = await db.transaction(async (tx) => {
    const own = and(inArray(chats.id, body.ids), eq(chats.userId, userId));
    const rows = await tx.select({ id: chats.id, lastReadAt: chats.lastReadAt }).from(chats).where(own).for("update");
    await tx.update(chats).set({ lastReadAt: new Date() }).where(own);
    return rows;
  });
  return Response.json({ previous: Object.fromEntries(previous.map((r) => [r.id, r.lastReadAt?.toISOString() ?? null])) });
});
