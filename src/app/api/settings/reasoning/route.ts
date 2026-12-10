import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { requireSession, apiHandler } from "@/lib/auth";
import { showsReasoning } from "@/lib/chat/reasoning-visibility";

/** Whether the signed-in person sees the model's thinking: their own choice, else the
 *  admin default — what their personal switch starts at. */
export const GET = apiHandler(async () => {
  const { userId } = await requireSession();
  return Response.json({ show: await showsReasoning(userId) });
});

/** Their own choice, from then on above the admin default. */
export const PUT = apiHandler(async (req: Request) => {
  const { userId } = await requireSession();
  // `?.`: a body of `null`, a number or a string is a bad request, not a crash.
  const show = ((await req.json()) as { show?: unknown } | null)?.show;
  if (typeof show !== "boolean") {
    return Response.json({ error: "Expected { show: boolean }" }, { status: 400 });
  }
  await db.update(users).set({ showReasoning: show }).where(eq(users.id, userId));
  return Response.json({ ok: true });
});
