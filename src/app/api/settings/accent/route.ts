import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { requireSession, apiHandler } from "@/lib/auth";
import { isAccent } from "@/lib/accent";

/** Set the signed-in user's accent preset; read back per-request in `resolveAccent`. */
export const PUT = apiHandler(async (req: Request) => {
  const { userId } = await requireSession();
  // `?.`: a body of `null`, a number or a string is a bad request, not a crash.
  const accent = ((await req.json()) as { accent?: unknown } | null)?.accent;
  if (!isAccent(accent)) {
    return Response.json({ error: "Unknown accent" }, { status: 400 });
  }
  await db.update(users).set({ accent }).where(eq(users.id, userId));
  return Response.json({ ok: true });
});
