import { eq, and, sql, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { requireSession, requireActive, requireRole, apiHandler } from "@/lib/auth";
import { db } from "@/lib/db";
import { chats, messages, projects, users } from "@/lib/db/schema";
import { matchAcceptLanguage } from "@/i18n/config";
import { findOwned, requireOwned } from "@/lib/db/ownership";
import { projectNotDeleted } from "@/lib/projects/live";
import { resolveUserModelInfo } from "@/lib/providers/resolve";
import { reserveBudget, releaseHold } from "@/lib/billing/limits";
import { BudgetExceededError, isAppError } from "@/lib/errors";
import { enqueueTask, notifyTaskEnqueued, settleMovedPast, placeInRunningTurn, type QueueTx } from "@/lib/tasks/queue";
import { publishTaskEvent } from "@/lib/tasks/events";
import type { TaskPayload } from "@/lib/tasks/runner";
import type { FileRef } from "@/lib/constants";
import { loadTranscript } from "@/lib/chat/transcript";
import { showsReasoning } from "@/lib/chat/reasoning-visibility";
import { switchSibling } from "@/lib/chat/tree";
import { chatRequestSchema } from "@/lib/chat/contracts";
import { take } from "@/lib/rate-limit";

export const POST = apiHandler(async (req: Request) => {
  // A pending (awaiting-approval) account must never reach the model — this is the request
  // that spends the shared key. That gate is requireSession's now: it refuses every
  // non-active status, so the check that used to stand here could no longer be reached.
  const { userId, role } = await requireRole("admin", "user");

  // Cheap per-user flood guard (single-instance, in-memory). The client maps the
  // 429 to a friendly, localized message.
  const rl = take(`chat:${userId}`);
  if (!rl.ok) {
    return Response.json(
      { error: "Too many messages — please slow down.", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  // Someone who never picked a language sees the one their browser asks for, but the
  // worker has no request to ask: approval cards, manage replies and automations read
  // `users.locale`, and fell back to English. Record what the page is showing them.
  const browserLocale = matchAcceptLanguage(req.headers.get("accept-language"));
  if (browserLocale) await db.update(users).set({ locale: browserLocale }).where(and(eq(users.id, userId), isNull(users.locale)));

  const parsed = chatRequestSchema.safeParse(await req.json());
  if (!parsed.success) {
    // The one malformed body a person can produce by typing — coded so the client
    // shows it in the user's language rather than this English line.
    if (parsed.error.issues.some((i) => i.code === "too_big" && i.path[0] === "userMessage")) {
      return Response.json({ error: "This message is too long.", code: "MESSAGE_TOO_LONG" }, { status: 400 });
    }
    throw parsed.error;
  }
  const body = parsed.data;
  const { chatId: requestChatId, model: requestModel, thinkAmount, projectId, userMessage, userMessageId, attachedFiles } = body;
  const chatId = requestChatId || nanoid();

  const [chatRow, project] = await Promise.all([
    requestChatId
      ? db
          .select({
            id: chats.id,
            userId: chats.userId,
            title: chats.title,
            model: chats.model,
            thinkAmount: chats.thinkAmount,
            projectId: chats.projectId,
            projectDeletedAt: projects.deletedAt,
            activeLeafId: chats.activeLeafId,
          })
          .from(chats)
          .leftJoin(projects, eq(chats.projectId, projects.id))
          .where(eq(chats.id, chatId))
          .limit(1)
          .then((r) => r[0])
      : undefined,
    // Resolved whenever the body carries one — NOT gated on the absence of
    // `requestChatId`. A new chat in a project is opened at a client-allocated id
    // (/chat?projectId=… → /chat/<nanoid>) and writes no row until this very
    // request, so gating on the id meant the lookup was skipped exactly when it
    // was needed and every first send 404'd. Retargeting an existing chat is
    // already refused below, by comparing against the chat's persisted project.
    projectId
      ? db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId), projectNotDeleted)).limit(1).then((r) => r[0])
      : Promise.resolve(undefined),
  ]);

  // IDOR: chat exists but belongs to another user
  if (chatRow && chatRow.userId !== userId) {
    return Response.json({ error: "Chat not found", code: "CHAT_NOT_FOUND" }, { status: 404 });
  }
  const existingChat = chatRow?.userId === userId ? chatRow : undefined;

  // A persisted chat owns its project scope. Never let a request body retarget
  // an existing chat's task to another owned project: the worker would otherwise
  // run this chat's history against the wrong workspace, skills, and connectors.
  const persistedProjectId = existingChat?.projectId ?? undefined;
  if (existingChat && projectId !== undefined && projectId !== persistedProjectId) {
    return Response.json({ error: "Chat project does not match. Reload and try again.", code: "CHAT_PROJECT_MISMATCH" }, { status: 409 });
  }
  if (existingChat?.projectId && existingChat.projectDeletedAt) {
    return Response.json({ error: "This project is being deleted.", code: "PROJECT_DELETING" }, { status: 409 });
  }
  if (!existingChat && projectId && !project) {
    return Response.json({ error: "Project not found", code: "PROJECT_NOT_FOUND" }, { status: 404 });
  }
  const effectiveProjectId = existingChat ? persistedProjectId : project?.id;

  // The chat's own model is the source of truth so the choice sticks across
  // reloads/turns; an explicit per-request model (user just switched) wins and
  // is persisted back onto the chat.
  const effectiveModel = requestModel ?? existingChat?.model ?? undefined;

  // Validate the provider/model up front so the user gets immediate feedback
  // instead of a task that fails in the background. The worker re-resolves it.
  // Its refusals (connection removed, no provider or default model, over the
  // shared-key price cap) are English ValidationErrors worded for whoever set the
  // connection up; to the composer they all mean "this model can't take the
  // message", so they travel as one code the client can put in the user's language.
  // `admin` lets the client point the one person who can fix it at Settings instead
  // of at "your admin"; the code stays the same for a page loaded before it existed.
  const resolved = await resolveUserModelInfo(userId, effectiveModel).catch((e: unknown) => {
    if (isAppError(e) && e.code === "VALIDATION_ERROR") return null;
    throw e;
  });
  if (!resolved) {
    return Response.json({ error: "This model isn't available right now.", code: "MODEL_UNAVAILABLE", admin: role === "admin" }, { status: 400 });
  }
  const { isShared, modelId: resolvedModelId, provider: resolvedProvider, configId: resolvedConfigId } = resolved;

  const text = userMessage;
  // An empty send is a regenerate, and a chat with no row yet has nothing to
  // re-answer — running it would bill a reply to the system prompt alone.
  if (!text && !existingChat) {
    return Response.json({ error: "Nothing to send.", code: "NOTHING_TO_SEND" }, { status: 400 });
  }
  // Parent linkage is server-authoritative — the client sends no history at all.
  // A normal send (parentId absent) anchors to the chat's own leaf, read under the
  // chat row's lock when it is saved below; an edit passes the sibling parent it
  // computed from loaded history (null = first-message edit); a regenerate names the
  // user message its new reply answers.
  let parentId: string | null = body.parentId ?? null;
  // The parent must be a real message *in this chat* — otherwise a stale or
  // tampered client would 500 on the FK, or (with a real id from another chat)
  // silently graft this turn onto a foreign branch. A regenerate that names no
  // message comes from a client too old to know it must: send it to reload too.
  // Checked before the budget hold, so a refusal has nothing to give back.
  // Whether that parent still waits on a card the user never decided or answered is
  // read in the same lookup: this message goes past it, so it is settled below.
  let parentWaits = false;
  let parentIsReply = false;
  if (parentId || !text) {
    const [parent] = parentId
      ? await db
          .select({ id: messages.id, role: messages.role, status: sql<string | null>`${messages.metadata}->>'status'` })
          .from(messages)
          .where(and(eq(messages.id, parentId), eq(messages.chatId, chatId)))
          .limit(1)
      : [];
    if (!parent) {
      return Response.json({ error: "Conversation is out of date — please reload.", code: "STALE_CONVERSATION" }, { status: 409 });
    }
    // A regenerate re-answers a USER message. An imported chat can have a reply
    // whose predecessor is another reply (its user turn was dropped on import);
    // hanging a new reply there would send the model a transcript ending on its
    // own words, so that reply can't be regenerated — and a reload won't change it.
    if (!text && parent.role !== "user") {
      return Response.json({ error: "This reply can't be regenerated.", code: "CANNOT_REGENERATE" }, { status: 422 });
    }
    parentWaits = parent.status === "awaiting_approval" || parent.status === "awaiting_answer";
    parentIsReply = parent.role === "assistant";
  }
  // A brand-new chat's first message can't reuse an id another row already holds.
  // The check after the message insert below refuses that too and stays the
  // race-free authority, but it runs after the chat row is written, so on its own it
  // would leave an empty "New Chat" behind.
  if (!existingChat && text && userMessageId) {
    const [taken] = await db.select({ id: messages.id }).from(messages).where(eq(messages.id, userMessageId)).limit(1);
    if (taken) return Response.json({ error: "Message id already in use.", code: "MESSAGE_ID_IN_USE" }, { status: 409 });
  }

  // Budget gate: reserve an estimated hold for this turn up front, atomically.
  // The turn's own cost is counted before it runs (no single-turn free pass) and
  // concurrent turns across chats reserve against each other (no TOCTOU). Own-key
  // users are never gated; a shared-key turn on an unpriceable model fails closed.
  const taskId = nanoid();
  const reservation = await reserveBudget({
    userId, taskId, onSharedKey: isShared, modelId: resolvedModelId, provider: resolvedProvider,
    configId: resolvedConfigId,
  });
  if (!reservation.allowed) {
    throw new BudgetExceededError(reservation.window ?? "m1");
  }

  // The hold reserved above must be released on EVERY path that doesn't hand it to
  // a live turn — including an exception between here and enqueue. A failed
  // insert/update/enqueue would otherwise leak a pending hold that inflates the
  // budget until the orphan-hold sweep (no task row, so only its age bound) releases it.
  let handedOff = false;
  try {
  if (!existingChat) {
    await db.insert(chats).values({
      id: chatId,
      userId,
      title: "New Chat",
      model: effectiveModel ?? null,
      thinkAmount: thinkAmount ?? null,
      projectId: effectiveProjectId ?? null,
    });
  }

  // What the user chose for THIS turn. These belong to the turn, not to the user
  // message — a regenerate sends no text (it re-runs the same prompt) and so never
  // entered the `if (text)` block below, which is where they used to be written.
  // The turn still RAN on the newly-picked model (`effectiveModel` above is
  // computed outside that gate), so the chat row was left describing a different
  // model than the reply above it: the picker snapped back to the old one on
  // reload, and "the model a new chat opens with" was whatever you last *typed*
  // to rather than what you last *ran*.
  const turnSettings = {
    // Persist an explicit model switch so it sticks to this chat.
    ...(requestModel && requestModel !== existingChat?.model ? { model: requestModel } : {}),
    // Same for thinking depth — the worker reads it off the chat row, not the
    // payload, so it must land before the task is enqueued below.
    ...(thinkAmount && thinkAmount !== existingChat?.thinkAmount ? { thinkAmount } : {}),
  };

  // What the runner's reply hangs off: the user message saved just below, or the
  // one a regenerate re-answers. Derived here, from rows this request checked, so
  // the task never needs the transcript the client happens to be showing.
  const payload: TaskPayload = {
    requestModel: effectiveModel,
    projectId: effectiveProjectId,
    replyParentId: parentId,
    attachedFiles: attachedFiles as FileRef[] | undefined,
  };
  let turn: { id: string; created: boolean } | undefined;
  let placed: Awaited<ReturnType<typeof placeInRunningTurn>> = null;

  // Save user message + update chat title
  if (text) {
    const isNewChat = !existingChat || existingChat.title === "New Chat";
    const newUserId = userMessageId || nanoid();
    payload.replyParentId = newUserId;
    // Order matters: the message row must exist before the chat's
    // active_leaf_id can reference it (FK), so these can't run in parallel.
    // False when the id is some other row's.
    const save = async (exec: QueueTx) => {
      // A plain send while a turn runs goes INTO that turn (folded at its next step, or
      // kept in its inbox for the turn after it): see placeMessage. First, so this
      // transaction takes the task row before the chat row, the order the turn's own
      // commit takes them in (keepInbox).
      if (body.parentId === undefined) {
        placed = await placeInRunningTurn(chatId, userId, {
          id: newUserId, text, at: new Date().toISOString(),
          ...(attachedFiles?.length ? { attachedFiles } : {}),
          ...(body.replyTo ? { replyTo: body.replyTo } : {}),
        }, exec);
        if (placed) return true;
      }
      // Two plain sends at once (two tabs, or the web and Telegram writing one main
      // conversation) both read the same leaf above, and chained onto it they would
      // become two versions of one parent, one of them hidden. Lock the chat row and
      // re-read its leaf, so the later send waits and chains onto the earlier one. An
      // edit names its own parent and keeps it.
      // NO KEY UPDATE still serializes two sends (it conflicts with itself) but not the
      // KEY SHARE an insert into `messages` takes on this row for its foreign key.
      if (body.parentId === undefined) {
        const [locked] = await exec.select({ leaf: chats.activeLeafId }).from(chats).where(eq(chats.id, chatId)).for("no key update");
        parentId = locked?.leaf ?? null;
        const [leaf] = parentId
          ? await exec.select({ role: messages.role, status: sql<string | null>`${messages.metadata}->>'status'` }).from(messages).where(eq(messages.id, parentId)).limit(1)
          : [];
        parentWaits = leaf?.status === "awaiting_approval" || leaf?.status === "awaiting_answer";
        parentIsReply = leaf?.role === "assistant";
      }
      const [inserted] = await exec.insert(messages).values({
        // Reuse the client's optimistic id so the rendered bubble keeps a stable
        // React key when history reloads — otherwise it remounts and flashes.
        id: newUserId,
        chatId,
        // A compacted reply's checkpoint is spliced in directly under it, and what
        // follows the reply hangs below the checkpoint. A client that has not reloaded
        // since `chat:compacted` still names the reply as the parent of an edit, and a
        // plain send whose activeLeafId was read before the checkpoint committed does too;
        // either would land beside the checkpoint: a version switcher counting the divider,
        // and a turn run at full window. Resolved in this INSERT rather than at the lookup
        // above, so a checkpoint committed in between counts too.
        parentId: parentIsReply
          ? sql<string>`coalesce((select c.id from messages c where c.parent_id = ${parentId} and c.metadata ? 'compaction' limit 1), ${parentId})`
          : parentId,
        role: "user",
        content: text,
        platform: "web",
        // Persist what was attached so the history bubble can show it (reference
        // metadata only — the bytes stay in the sandbox workspace).
        metadata: attachedFiles?.length || body.replyTo
          ? { ...(attachedFiles?.length ? { attachedFiles } : {}), ...(body.replyTo ? { replyTo: body.replyTo } : {}) }
          : null,
      }).onConflictDoNothing().returning({ id: messages.id });
      // A conflict is this same send retried (another tab, a resend) — or an id that
      // is already some other row, which must not become this chat's leaf and reply
      // parent. handedOff stays false → the finally below releases the hold. A retry
      // leaves the chat where it is: its first attempt already moved the leaf, and the
      // conversation may have gone on since.
      if (!inserted) {
        const [own] = await exec
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.id, newUserId), eq(messages.chatId, chatId), eq(messages.role, "user")))
          .limit(1);
        return Boolean(own);
      }
      await exec.update(chats).set({
        ...(isNewChat ? { title: text.trim().split("\n", 1)[0].slice(0, 100) } : {}),
        ...turnSettings,
        // Point the chat at the new message so a reload mid-flight shows this
        // branch; the worker then advances it to the assistant reply.
        activeLeafId: newUserId,
        updatedAt: new Date(),
      }).where(eq(chats.id, chatId));
      // Going past a reply that still waits on the user settles it in the same
      // transaction, so its card never outlives the message that skipped it.
      if (parentWaits) await settleMovedPast(parentId!, exec);
      // In the same commit as the message: a turn starting in between would answer
      // this message without finding a task to absorb, and the task enqueued after
      // it would then answer it a second time, as a sibling reply.
      turn = await enqueueTask({ id: taskId, chatId, userId, payload }, exec);
      return true;
    };
    const saved = await db.transaction(save);
    if (!saved) return Response.json({ error: "Message id already in use.", code: "MESSAGE_ID_IN_USE" }, { status: 409 });
    // Taken by the running turn: no turn of its own, so the hold goes back (finally).
    const into = placed as Awaited<ReturnType<typeof placeInRunningTurn>>; // set inside `save`
    if (into) return Response.json({ taskId: into.taskId, chatId, placed: into.placement });
    if (turn?.created) await notifyTaskEnqueued(turn.id).catch(() => {}); // else the poll finds it
    // Every open tab, this one included, still holds that reply with a live card, and
    // a finished turn re-reads only its own rows: reload them, as a Telegram message does.
    if (parentWaits) void publishTaskEvent(userId, { type: "new_message", chatId }).catch(() => {});
  } else if (existingChat) {
    // A regenerate. `updatedAt` is bumped unconditionally, not only when a setting
    // changed: it is what orders the sidebar and what `resolveInitialModel` reads
    // to answer "the model you last used", so a re-run that left it alone was an
    // act of work the whole app treated as if it had never happened.
    await db.update(chats).set({ ...turnSettings, updatedAt: new Date() }).where(eq(chats.id, chatId));
  }

  // Enqueue a durable task. The worker rebuilds model/tools/prompt from this
  // payload and runs it in the background — independent of this request.
  // Coalesces if the chat already has a pending turn (another tab/device, a
  // queued follow-up, a stale-after-failure resend) — the message we just
  // persisted folds into that turn instead of spawning a parallel one. The
  // returned id is the turn that will actually answer, so the client's stop
  // button targets a real, live turn rather than a phantom.
  const { id: turnId, created } = turn ?? await enqueueTask({ id: taskId, chatId, userId, payload });
  // A created turn now OWNS this hold and reconciles it to the real cost at
  // finalize. A folded/raced turn (created=false) does not — the finally releases
  // our hold; the turn that actually answers carries its own.
  if (created) handedOff = true;

  // Return immediately — client syncs via SSE. `deduped` says the message folded
  // into a turn that already existed rather than starting one of its own, so a
  // client can tell "queued behind the current reply" from "sent" without having
  // to compare the returned id against one it never knew.
  return Response.json({ taskId: turnId, chatId, deduped: !created });
  } finally {
    if (!handedOff) await releaseHold(taskId);
  }
});

export const GET = apiHandler(async (req: Request) => {
  const { userId, role } = await requireSession();
  const { searchParams } = new URL(req.url);
  const chatId = searchParams.get("chatId");
  if (!chatId) return Response.json({ error: "Missing chatId" }, { status: 400 });

  // A branch page opens before its first send creates the row: no history yet is
  // an empty transcript, not an error. Someone else's chat reads the same way.
  const chat = await findOwned(chats, chatId, userId);
  if (!chat) return Response.json([]);

  // The visible conversation is the active branch (root → active leaf), with
  // each node carrying its "‹ i/N ›" sibling position for the version switcher —
  // its latest stretch, reaching back to `around`, or the stretch above `before`
  // (see loadTranscript).
  // `messageId` asks for one finished turn onward instead of the whole branch — what
  // a client already holding the rest needs after `task:finish`. An empty answer
  // means that message is not on the active branch, and the client reloads in full.
  return Response.json(await loadTranscript(
    chatId,
    userId,
    role === "admin",
    (chat.activeLeafId as string | null) ?? null,
    searchParams.get("messageId") ?? undefined,
    { before: searchParams.get("before") ?? undefined, around: searchParams.get("around") ?? undefined },
    await showsReasoning(userId),
  ));
});

// PATCH /api/chat — flip the visible branch to the prev/next version of a
// message (the "‹ i/N ›" switcher), then descend to that branch's leaf.
export const PATCH = apiHandler(async (req: Request) => {
  // requireActive: block pending/rejected from mutating chat state (branch switch);
  // navigation of one's own chat stays open to viewers.
  const { userId } = await requireActive();
  const { chatId, messageId, direction } = (await req.json()) as {
    chatId?: string;
    messageId?: string;
    direction?: "prev" | "next";
  };
  if (!chatId || !messageId || (direction !== "prev" && direction !== "next")) {
    return Response.json({ error: "Missing chatId, messageId, or direction" }, { status: 400 });
  }

  await requireOwned(chats, chatId, userId, "Chat");

  const leafId = await switchSibling(chatId, messageId, direction);
  if (!leafId) return Response.json({ error: "No sibling in that direction" }, { status: 404 });
  return Response.json({ activeLeafId: leafId });
});
