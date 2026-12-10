import { apiHandler, requireActive } from "@/lib/auth";
import { forgetRemembered, listRemembered } from "@/lib/governance/remember";

/** The caller's own "don't ask me again" answers — never anyone else's. */
export const GET = apiHandler(async () => {
  const { userId } = await requireActive();
  return Response.json({ allowed: await listRemembered(userId) });
});

export const DELETE = apiHandler(async (req: Request) => {
  const { userId } = await requireActive();
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return Response.json({ error: "id required" }, { status: 400 });
  if (!(await forgetRemembered(userId, id))) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ ok: true });
});
