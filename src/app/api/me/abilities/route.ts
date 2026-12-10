import { apiHandler, requireActive } from "@/lib/auth";
import { abilitiesFor } from "@/lib/governance/abilities";

/** What the agent may do for the caller, in plain verbs — read-only. Taking back one's
 *  own "don't ask again" goes through DELETE /api/me/allowed; nothing here writes, so
 *  no admin rule can be loosened from this page. */
export const GET = apiHandler(async () => {
  const { userId } = await requireActive();
  return Response.json(await abilitiesFor(userId));
});
