import { createHash } from "node:crypto";
import { tool } from "ai";
import { z } from "zod";
import { nanoid } from "nanoid";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { chats, messages } from "@/lib/db/schema";
import { enqueueTask, notifyTaskEnqueued } from "@/lib/tasks/queue";
import { publishTaskEvent } from "@/lib/tasks/events";
import type { TaskOrigin } from "@/lib/tasks/delivery";
import { reserveBudget, releaseHold } from "@/lib/billing/limits";
import { resolveUserModelInfo } from "@/lib/providers/resolve";
import { take } from "@/lib/rate-limit";
import { posInt } from "@/lib/config/env";
import { log } from "@/lib/log";

/** Branches of one main conversation that may be working at once. */
export const BRANCH_MAX_OPEN = posInt(process.env.BRANCH_MAX_OPEN, 3);

/** The main conversation's paragraph about the tool. Emitted only when the tool is on
 *  the turn, like QUIET_PROMPT. */
export const BRANCH_PROMPT = `## Branches
With \`start_branch\` you can hand a separate, self-contained piece of work to a branch: it runs on its own, in its own conversation, while you keep talking here. Use it when the person asks for something to be done in a branch or in parallel, or when a long task would otherwise block this conversation. The branch cannot see this conversation, so the brief must hold everything it needs. The person reads the brief as the branch's first message: write it in their language and in plain words about what they want, name files by their names alone, and leave out paths, encodings and other technical detail the branch can work out itself. After starting one, tell the person in a sentence and carry on; do not wait for it or check on it. A notice with its result arrives here when it finishes.`;

/** A branch's own paragraph: its opening message is a brief, not the person. */
export const BRANCH_SELF_PROMPT = `## Working as a branch
The agent of the person's main conversation started this conversation; its first message is that agent's brief, not the person's words. Do the work it describes. Begin your final reply with a summary of two to four sentences of what you did and what came of it: that summary is handed back to the main conversation.`;

const DESCRIPTION = `Hand a separate, self-contained piece of work to a new branch that runs on its own while you keep talking with the person here.
Use it when the person asks for something "in a branch" or "in parallel", or when a long task would block this conversation. The branch starts from nothing: it cannot see this conversation, so the brief must say everything it needs. Do not wait for it or poll it; a notice with its result arrives here when it finishes.`;

type Ctx = {
  chatKind: string | undefined;
  chatId: string;
  userId: string;
  /** The reply this turn is writing; with the call id it names the branch, so a
   *  repeated call returns the branch the first one started. */
  messageId: string;
  requestModel?: string;
  jobChain?: number;
  /** The main turn's channel, where the main's follow-up on the report is delivered. */
  origin?: TaskOrigin;
  taint: { seen(): boolean };
};

type Started = { branchId: string; title: string };

/**
 * `start_branch`, offered ONLY in a main conversation: a branch never starts a branch.
 *
 * One transaction, opened by locking the main chat row (the order every writer of a
 * chat uses), copies `fireAutomation`'s: count the working branches, insert the
 * branch, its brief and its leaf, enqueue its turn. The budget hold is taken before
 * and released on every path that does not hand it to a created turn.
 */
export function makeBranchTool(ctx: Ctx) {
  if (ctx.chatKind !== "main") return {};
  const { chatId, userId, requestModel } = ctx;
  return {
    start_branch: tool({
      description: DESCRIPTION,
      inputSchema: z.object({
        title: z.string().min(1).max(80).describe("A short name for the branch, in the person's language."),
        brief: z.string().min(1).max(4000).describe("Everything the branch needs: goal, inputs, expected result. It cannot see this conversation. Shown to the person as the branch's first message: in their language, plain words, file names without paths."),
      }),
      execute: async ({ title, brief }, { toolCallId }): Promise<(Started & { status: "started"; note: string }) | { error: string }> => {
        if (!take(`chat:${userId}`).ok) return { error: "Too many turns were started just now; no branch was started. Tell the person and offer to try again in a minute." };
        const branchId = `br_${createHash("sha256").update(`${ctx.messageId}:${toolCallId}`).digest("hex").slice(0, 21)}`;
        const taskId = nanoid();
        const { isShared, modelId, provider, configId } = await resolveUserModelInfo(userId, requestModel);
        const reservation = await reserveBudget({ userId, taskId, onSharedKey: isShared, modelId, provider, configId });
        if (!reservation.allowed) return { error: "The person's usage limit is reached, so no branch was started. Tell them plainly." };

        let created = false;
        const outcome = await db.transaction(async (tx): Promise<Started | { error: string }> => {
          const [main] = await tx.select({ kind: chats.kind, projectId: chats.projectId, thinkAmount: chats.thinkAmount })
            .from(chats).where(and(eq(chats.id, chatId), eq(chats.userId, userId))).for("no key update");
          if (main?.kind !== "main") return { error: "This conversation can no longer start branches." };
          const [existing] = await tx.select({ title: chats.title }).from(chats)
            .where(and(eq(chats.id, branchId), eq(chats.parentChatId, chatId)));
          if (existing) return { branchId, title: existing.title ?? title };
          // Re-read under the main's lock, so two calls at once cannot both see room.
          const [{ open }] = await tx.select({ open: sql<number>`count(*)::int` }).from(chats).where(and(
            eq(chats.parentChatId, chatId),
            sql`EXISTS (SELECT 1 FROM tasks t WHERE t.chat_id = "chats"."id" AND t.status IN ('queued', 'running'))`,
          ));
          if (open >= BRANCH_MAX_OPEN) {
            return { error: `${open} branches are already working, which is the limit. Tell the person; a new one can start when one of them finishes.` };
          }
          await tx.insert(chats).values({
            id: branchId, userId, projectId: main.projectId, parentChatId: chatId, title,
            model: requestModel ?? null, thinkAmount: main.thinkAmount,
          });
          const briefId = nanoid();
          // `platform: "branch"`: a user-role row nobody typed, so nothing reads it as
          // the person's words. Tainted when the turn that wrote it had read untrusted text.
          await tx.insert(messages).values({
            id: briefId, chatId: branchId, role: "user", content: brief, platform: "branch", untrustedIngress: ctx.taint.seen(),
          });
          await tx.update(chats).set({ activeLeafId: briefId }).where(eq(chats.id, branchId));
          ({ created } = await enqueueTask({
            id: taskId, chatId: branchId, userId,
            // A prompts-only origin is resolved per run, never carried (see dispatchChat).
            payload: {
              requestModel, projectId: main.projectId ?? undefined, replyParentId: briefId, jobChain: ctx.jobChain ?? 0,
              reportOrigin: ctx.origin?.promptsOnly ? undefined : ctx.origin,
            },
          }, tx));
          return { branchId, title };
        }).catch(async (e) => {
          await releaseHold(taskId);
          throw e;
        });
        if (!created) await releaseHold(taskId);
        if ("error" in outcome) return outcome;
        // After the commit, best-effort: the worker polls and the list refetches anyway.
        if (created) {
          await publishTaskEvent(userId, { type: "new_message", chatId: branchId })
            .catch((e) => log.warn("branch started; new_message event failed", { branchId, err: String(e) }));
          await notifyTaskEnqueued(taskId)
            .catch((e) => log.warn("branch started; worker wake-up failed", { branchId, err: String(e) }));
        }
        return { ...outcome, status: "started", note: "Runs on its own; a notice with its result will arrive here. Tell the person it started; don't wait." };
      },
    }),
  };
}
