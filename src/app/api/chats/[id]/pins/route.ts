import { z } from "zod";
import { requireActive, requireSession, apiHandler } from "@/lib/auth";
import { chats } from "@/lib/db/schema";
import { requireOwned } from "@/lib/db/ownership";
import { listPins, setPin } from "@/lib/chat/pins";

/** The pinned messages of the shown branch. Only the chat's owner — the one person who
 *  reads it — sees or changes them; in a project channel that is the project's owner. */
export const GET = apiHandler(async (_req, { params }) => {
  const { userId } = await requireSession();
  const { id } = await params;
  const chat = await requireOwned(chats, id, userId, "Chat");
  return Response.json({ pins: await listPins(id, (chat.activeLeafId as string | null) ?? null) });
});

/** `{ messageId, pinned }` → the pins after the change. */
export const PATCH = apiHandler(async (req, { params }) => {
  const { userId } = await requireActive();
  const { id } = await params;
  const chat = await requireOwned(chats, id, userId, "Chat");
  const { messageId, pinned } = z.object({ messageId: z.string().min(1).max(100), pinned: z.boolean() }).strict().parse(await req.json());
  await setPin(id, messageId, pinned);
  return Response.json({ pins: await listPins(id, (chat.activeLeafId as string | null) ?? null) });
});
