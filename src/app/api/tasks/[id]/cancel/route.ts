import { z } from "zod";
import { requireRole, apiHandler } from "@/lib/auth";
import { tasks } from "@/lib/db/schema";
import { requireOwned } from "@/lib/db/ownership";
import { requestCancel, cancelQueuedTurn } from "@/lib/tasks/queue";

/**
 * POST /api/tasks/[id]/cancel — stop a turn, whether it has started or not.
 *
 * The two statuses need different inverses. A RUNNING turn can only be asked to
 * stop (the cooperative flag its worker polls). A QUEUED turn has no worker to ask
 * — the flag would sit unread until the chat's current reply finished and a worker
 * finally claimed the row just to finalize it as cancelled, which is minutes of a
 * follow-up the user already dismissed still showing as waiting. So a queued row is
 * removed outright; `cancelQueuedTurn` owns that, including the budget hold the row
 * carries and the finish event open clients need.
 *
 * The user MESSAGE the queued turn was going to answer stays in the transcript. It
 * is already persisted and the next turn rebuilds its context from the live tree, so
 * dismissing the turn drops the reply, never the words — deleting them here would be
 * a silent edit of the conversation nobody asked for.
 */
// What the stopping tab had drawn of each reply it froze (see ShownAt). Bounded here,
// and again by the runner, which only ever shortens what it emitted. Anything else is
// read as no position: the Stop itself must still go through.
const shownSchema = z.array(z.object({
  messageId: z.string().max(64),
  text: z.number().int().min(0).max(10_000_000),
  reasoning: z.number().int().min(0).max(10_000_000),
})).max(8);

export const POST = apiHandler(async (req, { params }) => {
  const { userId } = await requireRole("admin", "user");
  const { id } = await params;

  const task = await requireOwned(tasks, id, userId, "Task");
  // Already finished — nothing to interrupt.
  if (task.status !== "running" && task.status !== "queued") {
    return Response.json({ ok: true, status: task.status });
  }

  const parsed = shownSchema.safeParse((await req.json().catch(() => null))?.shown);
  const shown = parsed.success ? parsed.data : undefined;
  if (task.status === "queued") {
    // Falls back to the flag on its own when a worker claimed the row in between.
    const outcome = await cancelQueuedTurn({ id, userId, chatId: task.chatId as string, shown });
    return Response.json({ ok: true, outcome });
  }

  // Cross-process cooperative cancel: flip a DB flag the running worker polls.
  await requestCancel(id, shown);

  return Response.json({ ok: true });
});
