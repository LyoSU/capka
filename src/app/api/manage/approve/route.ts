import { z } from "zod";
import { apiHandler, requireActive } from "@/lib/auth";
import { approveManageForUser } from "@/lib/manage/authed";
import { rememberApproval, rememberTarget } from "@/lib/governance/remember";

const bodySchema = z.object({
  messageId: z.string().min(1),
  toolCallId: z.string().min(1),
  approved: z.boolean(),
  reason: z.string().max(500).optional(),
  /** "Don't ask me again" ticked. Names nothing: what is remembered is derived from
   *  the stored call and re-checked server-side (governance/remember.ts). */
  remember: z.boolean().optional(),
});

/**
 * Resolve the user's decision on a `manage` tool call the AI SDK suspended for
 * native human-in-the-loop approval — the human-controlled half of the boundary.
 * Authorization is the session cookie (which the model cannot forge), so a
 * prompt-injected agent that staged the call can never approve it. Records the
 * decision on the suspended message and enqueues the turn's continuation, which
 * re-runs the tool (approved) or lets the model acknowledge the denial.
 */
export const POST = apiHandler(async (req: Request) => {
  // requireActive, not requireWriter: /api/chat already refuses a viewer a new
  // turn, so the suspended turns a viewer owns are their automations' runs. A
  // writer gate here would leave each one awaiting forever, and the automation
  // skipped as busy on every later firing.
  const { userId } = await requireActive();
  const d = bodySchema.parse(await req.json());
  const target = d.approved && d.remember ? await rememberTarget(userId, d.messageId, d.toolCallId) : null;
  const outcome = await approveManageForUser(userId, d);
  if (outcome === "applied" && target) await rememberApproval(userId, target, d);
  // 200 even when the pending call is gone (already decided, or expired): the card
  // reconciles to its resolved state — this isn't an HTTP-level failure. `outcome`
  // rides along so the card can say WHY it refused; `ok` stays the plain gate, and
  // is false for "failed" too (recorded, but the turn could not continue), so a card
  // that predates that outcome never reads it as success.
  return Response.json({ ok: outcome === "applied", outcome });
});

/** Whether the card may offer "don't ask me again" for this call — the same check the
 *  POST re-runs before writing anything, so the box is never a promise the server breaks. */
export const GET = apiHandler(async (req: Request) => {
  const { userId } = await requireActive();
  const q = new URL(req.url).searchParams;
  const messageId = q.get("messageId");
  const toolCallId = q.get("toolCallId");
  if (!messageId || !toolCallId) return Response.json({ error: "messageId and toolCallId required" }, { status: 400 });
  return Response.json({ eligible: !!(await rememberTarget(userId, messageId, toolCallId)) });
});
