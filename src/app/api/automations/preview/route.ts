import { z } from "zod";
import { eq } from "drizzle-orm";
import { apiHandler, requireActive } from "@/lib/auth";
import { db } from "@/lib/db";
import { telegramLinks } from "@/lib/db/schema";
import { previewManageForUser } from "@/lib/manage/authed";
import { parseTriggerArgs } from "@/lib/manage/controls/automations";
import { nextOccurrenceAfter } from "@/lib/automations/schedule";

const bodySchema = z.object({ args: z.record(z.string(), z.unknown()), messageId: z.string().optional() });

/**
 * The three facts the chat's schedule card cannot know by itself: when the first
 * run is (the cron engine stays on the server), whether a result would also go to
 * Telegram (only if this person linked it), and whether the platform would refuse
 * it (the same rules the apply re-checks, via the collection's own preview).
 */
export const POST = apiHandler(async (req: Request) => {
  const { userId } = await requireActive();
  const { args, messageId } = bodySchema.parse(await req.json());
  let firstRun: string | null = null;
  try {
    firstRun = nextOccurrenceAfter(parseTriggerArgs(args), new Date())?.toISOString() ?? null;
  } catch {
    // A malformed trigger is the model's to fix; the apply reports it.
  }
  const [link] = args.telegram === false ? [] : await db.select({ userId: telegramLinks.userId }).from(telegramLinks).where(eq(telegramLinks.userId, userId)).limit(1);
  const preview = await previewManageForUser(userId, { action: "add", target: "automations", args }, { messageId }).catch(() => null);
  return Response.json({ firstRun, telegram: !!link, blocker: preview?.impact ?? null });
});
