import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { requireSession, apiHandler } from "@/lib/auth";
import { showsReasoning } from "@/lib/chat/reasoning-visibility";
import { getSetting } from "@/lib/settings";

/** Whether the signed-in person sees the model's thinking: their own choice, else the
 *  admin default — what their personal switch starts at. */
export const GET = apiHandler(async () => {
  const { userId } = await requireSession();
  return Response.json({ show: await showsReasoning(userId) });
});

/** Their own choice, from then on above the admin default. A choice equal to the admin
 *  default is stored as no choice (null): the one switch has no "follow the default"
 *  position, so setting it back to what the admin set is how a person returns to
 *  following the admin — and a later change of the default reaches them again. */
export const PUT = apiHandler(async (req: Request) => {
  const { userId } = await requireSession();
  // `?.`: a body of `null`, a number or a string is a bad request, not a crash.
  const show = ((await req.json()) as { show?: unknown } | null)?.show;
  if (typeof show !== "boolean") {
    return Response.json({ error: "Expected { show: boolean }" }, { status: 400 });
  }
  const orgDefault = (await getSetting("reasoning_visible_default")) === "true";
  await db.update(users).set({ showReasoning: show === orgDefault ? null : show }).where(eq(users.id, userId));
  return Response.json({ ok: true });
});
