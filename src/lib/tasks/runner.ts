import { streamText, convertToModelMessages, stepCountIs } from "ai";
import type { JSONValue, ModelMessage, ToolResultPart, UserModelMessage } from "ai";
import { and, asc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db";
import { chats, messages, settings, telegramLinks, users } from "@/lib/db/schema";
import { publishTaskEvent } from "./events";
import { stripNul } from "./sanitize";
import { makeDeliverySink, TELEGRAM_PROMPTS_OFF, type TaskOrigin, type StreamStatus } from "./delivery";
import { getTranslator } from "@/lib/i18n/translator";
import { describeStep } from "@/lib/chat/steps";
import { loadActivePath, replyText } from "@/lib/chat/tree";
import { toUIMessages, expandSteers } from "@/lib/chat/presenter";
import { showsReasoning } from "@/lib/chat/reasoning-visibility";
import { sealOrphanToolCalls } from "@/lib/chat/tool-results";
import { heartbeat, isCancelRequested, finalizeTask, commitTurnOutcome, absorbQueuedTasks, trackAux, readSteers, enqueueTask, sealUnrunApprovals, settleCancelledContinuation, settleMovedPast, keepInbox, cutToShown, shownAtStop, type NotRunReason } from "@/lib/tasks/queue";
import { buildRecoveryNote, effectsFromParts, mergeEffects, recordEffect, loadEffects, loadInheritedEffects, withEffectLedger, EffectLedgerError, type TurnEffect } from "@/lib/tasks/effect-ledger";
import { workspaceSessionKey } from "@/lib/sandbox/workspace";
import { telemetryFor, setTurnOutcome, type TurnStatus } from "@/lib/telemetry";
import { listFiles } from "@/lib/sandbox/client";
import { extractWorkspacePaths, MAX_TOUCHED, selectTouchedFiles, type ToolWindow } from "@/lib/chat/artifacts";
import { classifyFiles, findBlindModalities, wrapTurnContext } from "@/lib/chat/prompt";
import { mimeToModality, type Modality } from "@/lib/providers/registry";
import { buildViewFileInjection } from "@/lib/sandbox/view-file";
import { askFormSchema, type AskForm } from "@/lib/ask/types";
import { buildModelContext, recentWindowStart, RECENT_KEEP_TOKENS, trimToRecent, type ContextRow } from "@/lib/chat/context/build";
import { contextBudget, COMPACT_THRESHOLD } from "@/lib/chat/context/budget";
import { contextManagementOptions, mergeProviderOptions, shouldClearToolResults, thinkingIsDeep, markStepTail,
  mergeUserRuns, clearsToolResultsClientSide, toolClearTrigger, TOOL_CLEAR_KEEP_LAST } from "@/lib/chat/context/provider-edits";
import { wrapUpReason, appendWrapUp, planReminder, foldReasoningIntoText, pruneTurnToolTraffic, armPruneBoundary, estimatePromptTokens,
  injectSteers, MAX_STEPS, BYTES_PER_TOKEN, type PlacedSteer } from "@/lib/chat/context/step-control";
import { compactConversation, compactionInput, compactionReply } from "@/lib/chat/context/compactor";
import { recordAuxSpend } from "@/lib/tasks/aux-spend";
import { resolveAuxTarget } from "@/lib/providers/resolve";
import { auxGenerate } from "@/lib/chat/context/aux";
import { reconcileUsage } from "@/lib/usage";
import { releaseHold, reserveBudget } from "@/lib/billing/limits";
import { take } from "@/lib/rate-limit";
import { claimFinishedJobs, dispatchChat, jobNoticeText, branchSummary } from "./background-jobs";
import { costUsd, toTokenUsage, type TokenUsage } from "@/lib/pricing";
import { extractFacts } from "@/lib/vault/extract";
import { generateChatTitle } from "@/lib/chat/title";
import { classifyLLMError, isModalityUnsupportedError, isReasoningUnsupportedError, isReasoningEchoRejectedError, isStreamUsageRejectedError, parseAllowedEfforts, isContextOverflowError, parseContextWindow, isTransientError, timedOutError, providerUnresponsiveError, interruptedError, RESPONSE_TRUNCATED_ERROR, noReplyError, PROJECT_DELETED_ERROR, ProjectDeletedError } from "@/lib/errors/friendly";
import { disableStreamUsage } from "@/lib/providers/stream-usage";
import { availableAmounts, clampAmount, reasoningParams } from "@/lib/models/thinking";
import { rememberModelCannotReason, rememberModelContextLength, rememberModelEfforts } from "@/lib/models/catalog";
import { buildResumeMessages, stitchOverlap } from "./resume";
import { StallWatchdog } from "./stall-watchdog";
import { repairToolCall } from "./tool-repair";
import { errorText } from "@/lib/errors/message";
import { type FileRef } from "@/lib/constants";
import { withReplyQuote, type StoredPart, type MessageMeta, type AuxRecord, type Steer, type ConsumedSteer, type WrapUpReason } from "@/lib/chat/contracts";
import { sourcesFromOutput, type NumberedSource } from "@/lib/mcp/search-normalize";
import { citedSources } from "@/lib/chat/citations";
import { log } from "@/lib/log";
import { realtime } from "@/lib/realtime";
import { injectNativeFiles, collectReferencedFiles } from "./run-attachments";
import { foldAssembledRows, untrustedOutputOf } from "./turn-taint";
import { prepareRun, replyParentOf } from "./run-context";
import { PLAN_TOOL, planSchema, type PlanStep } from "@/lib/chat/plan";
import { foldTurnHalves, type TurnHalf } from "./turn-accounting";
import { outputChars } from "@/lib/tool-output";
import { nonNegInt, posInt } from "@/lib/config/env";
import { pseudoToolCallNames } from "@/lib/chat/pseudo-tool-call";

const errMsg = (e: unknown) => errorText(e);

/** Everything persisted on the task so any worker can run it without the
 *  originating request's memory. Model/tools/prompt are re-resolved here. */
export interface TaskPayload {
  requestModel?: string;
  projectId?: string;
  /** The message this turn's reply hangs off — the user message just sent, or the
   *  one a regenerate re-answers. Set by whoever enqueued the turn from rows it
   *  wrote or checked; the conversation itself is always rebuilt from the tree.
   *  Absent on a continuation (`resumeMessageId`) and a late-steer follow-up,
   *  which answer the chat's leaf. Read it through `replyParentOf`. */
  replyParentId?: string | null;
  /** LEGACY: the client's whole transcript, carried by tasks queued before
   *  `replyParentId` existed. Only its last id is ever read (see `replyParentOf`),
   *  and never as model context — it was client-supplied. */
  uiMessages?: { id?: string }[];
  attachedFiles?: FileRef[];
  /** Where to push the result besides the web UI (e.g. Telegram). */
  origin?: TaskOrigin;
  /** A continuation of a turn the user just approved/rejected on a `manage`
   *  approval card. When set, this task does NOT start a fresh reply: it CONTINUES
   *  the named assistant message (whose suspended tool call now carries the user's
   *  decision), so the AI SDK re-runs the tool (or sees the denial) and the model
   *  finishes the same turn — the tool-result + follow-up text append to this
   *  message. See `/api/manage/approve`. */
  resumeMessageId?: string;
  /** Set when this turn was fired by an automation — the finalize path reports
   *  the outcome back so consecutive failures can auto-disable it. */
  automationId?: string;
  /** The firing automation's `notify_mode`, carried on the payload rather than
   *  re-read at run time so a queued run keeps the setting it was fired under.
   *  "when_needed" arms the quiet path: the `nothing_to_report` tool, its prompt
   *  paragraph, and a finish that notifies nobody. */
  notifyMode?: string;
  /** Set on a follow-up turn queued because background jobs ended: how many such
   *  turns led here. Absent (0) on a turn a person sent. Bounded by
   *  JOB_FOLLOWUP_CHAIN_MAX — see src/lib/tasks/background-jobs.ts. */
  jobChain?: number;
  /** On a branch's turn (start_branch): the channel of the main turn that started
   *  it, which the main's follow-up on the branch's report delivers to. Not this
   *  turn's own `origin`: the branch's replies stay off that channel. */
  reportOrigin?: TaskOrigin;
}

export interface ClaimedTask {
  id: string;
  chat_id: string;
  user_id: string;
  payload: unknown;
}

/**
 * Cap on a tool result's serialized size when streamed over realtime. Postgres
 * NOTIFY tops out at 8 KB, and the realtime layer replaces any oversized payload
 * with a `_truncated` marker that strips the body — including the `toolCallId`
 * the client needs to flip the step from "running" to "done". A loaded skill's
 * full text easily blows that cap, which is why such steps used to spin forever.
 * So we never ship a big result live: it is persisted to the DB and the client
 * fills it in on the next history load (every `task:finish` triggers one). The
 * realtime event then carries only what flips the step's state.
 */
const MAX_REALTIME_RESULT_BYTES = 6000;

/**
 * Hard wall-clock ceiling for a single task. The lease/heartbeat only catches a
 * DEAD worker; a LIVE worker stuck on a hung tool or LLM call keeps renewing its
 * lease forever and would hold a concurrency slot indefinitely. This deadline
 * aborts such a run so the slot frees and the user gets a clear failure.
 *
 * Operator knob: the default covers ordinary turns, but it bounds the WHOLE turn
 * including every tool call, so heavy sandbox work (a batch document conversion, a
 * long Playwright scrape, video transcoding) can legitimately need more. Raise
 * TASK_TIMEOUT_MINUTES rather than letting such turns fail as timeouts.
 *
 * 20 minutes, not the 10 this started at, because 10 was smaller than the OTHER
 * ceiling on the same turn: MAX_STEPS tool calls (25 then) at the controller's
 * per-exec timeout is 12.5 minutes of sandbox time alone, before a token of model
 * latency. Since the cap went to 100 the clock is deliberately the tighter of the two
 * — it is the guard, braked by WRAP_UP_AFTER_FRACTION; the step cap is the backstop.
 * A turn doing legitimate heavy work therefore hit the clock with step budget still
 * unspent — the clock was capping work, not catching runaways. It is also no longer
 * the hang detector it once was: STREAM_IDLE_MS catches a silent provider inside a
 * minute, leaving this deadline to do the one job it is good at — bounding a slow
 * but LIVE run so it can't hold a worker slot forever.
 */
const MAX_TASK_MS = posInt(process.env.TASK_TIMEOUT_MINUTES, 20) * 60_000;

/**
 * Stream stall ceiling. A provider can accept the request and then go silent —
 * no tokens, not even reasoning — which, with only MAX_TASK_MS as a backstop,
 * left the user staring at a blank chat for 10 minutes before a generic timeout.
 * The stall watchdog aborts an attempt that produces nothing for this long while
 * we're waiting on the model (it's PAUSED during local tool execution, which is
 * legitimately quiet — see StallWatchdog). 60s is comfortably longer than any
 * real time-to-first-token, short enough that a hung gateway fails fast. This is
 * the FIRST attempt's window; every retry gets twice it (see `consume`), so the
 * knob scales the whole progression.
 */
const STREAM_IDLE_MS = posInt(process.env.STREAM_IDLE_SECONDS, 60) * 1000;
/** Max recovery attempts (stall + transient) per turn before giving up with a
 *  clear "provider didn't respond" message. A transient gateway hiccup usually
 *  clears on the first retry; past 3 the model/provider is genuinely unhealthy. */
const MAX_RECOVERIES = nonNegInt(process.env.MAX_STREAM_RECOVERIES, 3);

/** Reactive context-overflow fallback: how many of the most recent conversation
 *  messages to keep when mechanically trimming a prompt the model rejected as too
 *  long. Generous enough to preserve the live exchange, small enough to fit. */
const EMERGENCY_KEEP_RECENT = 10;

/** The compaction job running for each chat, so the next turn's job waits for it
 *  instead of paying for a second summary of the same window. One entry per chat
 *  while a job runs, deleted when that job settles; each job is bounded by
 *  AUX_TIMEOUT_MS per request. */
const compactionsInFlight = new Map<string, Promise<unknown>>();

/** How far the end-of-turn scan looks for files the turn changed but the reply
 *  never named. Three levels covers the way agents actually organise output (a
 *  folder or two deep) without walking a checked-out repo or a node_modules an
 *  agent installed; the cap then bounds the response for a workspace that is a
 *  build tree regardless. Both are ceilings on ONE listing per finished turn. */
const WORKSPACE_SCAN_DEPTH = 3;
const WORKSPACE_SCAN_LIMIT = 2000;

/**
 * What a turn owes the steers it never folded in, split into the two decisions
 * that were previously one.
 *
 * PERSIST is owed on every terminal status. The steer endpoint answered the client
 * `ok`, and `messages.metadata.steers` records only the steers that were CONSUMED —
 * so an unread one is held nowhere once the task row is done. A turn that failed or
 * was stopped was still spoken to, and losing those words is the one outcome this
 * feature cannot have.
 *
 * ANSWER is owed only by a turn that ended cleanly. A cancelled turn was stopped by
 * the user, and replying with a turn they did not ask for is the opposite of what
 * they pressed; a failed turn would send the same words straight back into whatever
 * just broke. In both cases the persisted message sits on the active path, so the
 * user's next send carries it — nothing is lost, it is merely not auto-answered.
 *
 * A SUSPENDED turn (awaiting approval or an answer) is owed NEITHER: its unread
 * steers are carried into the continuation task instead (see `carriedSteers`), and
 * persisting them here would say the same words twice.
 */
export function lateSteerPlan(input: {
  status: "completed" | "failed" | "cancelled";
  suspended: boolean;
}): { persist: boolean; answer: boolean } {
  if (input.suspended) return { persist: false, answer: false };
  return { persist: true, answer: input.status === "completed" };
}

/**
 * How long to wait after a mid-stream snapshot of `bytes` before writing the next.
 * Every snapshot rewrites the WHOLE reply (every part, tool results included), so
 * a fixed cadence makes a turn's write volume grow with the square of its length.
 * Scaling the wait with the size holds it near 64 KB/s up to 320 KB.
 * Capped at 5s because a client that mounts or reconnects mid-stream holds the
 * deltas it receives until a snapshot covers them (stream-recovery.ts): the cap is
 * how long its reply can sit frozen, and its reloads back off meanwhile so the wait
 * does not turn into a storm of full-chat re-fetches.
 */
export function snapshotIntervalMs(bytes: number): number {
  return Math.min(5000, Math.max(1000, bytes / 64));
}

/** The most a tool event (a call, a result, a step's end) waits for the snapshot
 *  that covers it — the cadence's floor rather than its size-scaled wait, since a
 *  long tool run publishes nothing after the call that would bring one sooner. */
const TOOL_SAVE_MS = 1000;

/**
 * The user's own latest message, which native attachments are put on and stripped
 * from. Not simply the last user-role message: the effect-ledger recovery note is
 * user-role too and, placed last or right after the user's message, would be the one
 * found.
 */
export function userMessage(msgs: ModelMessage[], note: ModelMessage | null): UserModelMessage | undefined {
  return msgs.findLast((m): m is UserModelMessage => m.role === "user" && m !== note);
}

/**
 * Where a turn with no origin channel still reaches Telegram: a turn in a main
 * conversation that the owner's Telegram link is pinned to ("one conversation, two
 * windows"). Only what BLOCKS the conversation is delivered there, an approval or a
 * question, so it can be answered from either side. A finished reply is not: it is
 * visible in the window it was asked in, and copying every one to the phone would
 * notify a person who is reading it on the web.
 *
 * `fromTelegram`: the reply also answers a message typed in Telegram (folded into or
 * absorbed by this turn), so it goes there in full, wherever the link points now.
 */
export async function mainConversationOrigin(chatId: string, userId: string, fromTelegram = false): Promise<TaskOrigin | undefined> {
  // A branch the main's agent started (start_branch) belongs to that conversation too:
  // its approvals and questions reach the same DM, headed by the branch's title.
  const [branch] = fromTelegram ? [] : await db.select({ parentChatId: chats.parentChatId, title: chats.title })
    .from(chats).where(and(eq(chats.id, chatId), isNotNull(chats.parentChatId)));
  const [link] = await db
    .select({ telegramChatId: telegramLinks.telegramUserId, locale: users.locale })
    .from(telegramLinks)
    .innerJoin(chats, eq(chats.id, telegramLinks.activeChatId))
    .innerJoin(users, eq(users.id, telegramLinks.userId))
    // The person's "copy to Telegram" switch (Settings › Notifications): off is a row,
    // on is its absence. A reply to a message typed in Telegram still goes back there.
    .leftJoin(settings, eq(settings.key, sql`${TELEGRAM_PROMPTS_OFF} || ${telegramLinks.userId}`))
    .where(and(eq(telegramLinks.userId, userId), fromTelegram ? undefined : and(eq(telegramLinks.activeChatId, branch?.parentChatId ?? chatId), eq(chats.kind, "main"), isNull(settings.key))))
    .limit(1);
  // A private chat's id is the person's Telegram user id.
  return link
    ? { platform: "telegram", telegramChatId: link.telegramChatId, locale: link.locale ?? undefined, promptsOnly: !fromTelegram, ...(branch ? { branchTitle: branch.title ?? "" } : {}) }
    : undefined;
}

/**
 * Run an agent task to completion. Invoked by the worker for a claimed task
 * row — independent of any HTTP request, so it keeps running with the user's
 * tab closed. Streams via Postgres realtime, renews its lease via heartbeat,
 * cancels cooperatively through a DB flag, records usage, and finalizes the
 * task in the durable queue.
 */
export async function runAgentTask(task: ClaimedTask, workerId: string): Promise<void> {
  const taskId = task.id;
  const chatId = task.chat_id;
  const userId = task.user_id;
  const payload = (task.payload ?? {}) as TaskPayload;
  // Shared project folder when the chat belongs to a project, else its own.
  const sessionKey = workspaceSessionKey({ id: chatId, projectId: payload.projectId ?? null });
  // One logger bound to this run's identity, so every line it emits carries
  // taskId/chatId/userId without each call site repeating them.
  const tlog = log.child({ taskId, chatId, userId });

  const ac = new AbortController();
  let deadlineHit = false;
  // Distinguishes an abort caused by losing our lease (crash/reconciliation —
  // finalize as "failed") from a cooperative user cancel (finalize "cancelled").
  let leaseLost = false;
  // Why the model stopped, per the provider. Only "length" is acted on (see
  // RESPONSE_TRUNCATED_ERROR); the rest are normal endings or already covered by
  // their own signals.
  let lastFinishReason: string | undefined;
  // Whether this turn ran on the user's OWN provider key (vs a shared admin key).
  // Drives error-detail visibility: an end user must see WHY their own key failed
  // (only they can fix it), while a shared-key failure's raw detail stays
  // admin-only. Set once prepareRun resolves the provider; defaults to false so a
  // failure before resolution stays admin-only.
  let ownKey = false;
  const deadline = setTimeout(() => {
    deadlineHit = true;
    ac.abort();
  }, MAX_TASK_MS);
  // When the abort above will fire. Read per step so the turn can brake into a text
  // answer before the deadline cuts it mid-tool (see wrapUpReason / WRAP_UP_AFTER_FRACTION).
  const deadlineAt = Date.now() + MAX_TASK_MS;
  // A native-approval continuation reuses the SUSPENDED assistant message (append
  // the execute-result + follow-up text to it); a normal turn mints a fresh reply.
  const resumeMessageId = payload.resumeMessageId ?? null;
  const msgId = resumeMessageId ?? nanoid();
  // Whether the assistant message row has been inserted yet. The insert happens
  // AFTER prepareRun (which resolves the model/provider). If prepareRun throws —
  // e.g. the chat's provider was disconnected or its model removed — there's no
  // row for the catch to write the failure onto, so the turn used to vanish with
  // no reply and no error (a silent dead-end that read as a hang). The catch
  // checks this flag and INSERTS a failed message instead, so the user always
  // sees what went wrong. A continuation's row always exists: inserting under its
  // id could only roll back and leave that row waiting forever.
  let messageInserted = resumeMessageId !== null;
  // Set just before the first stream starts. A continuation runs the calls the user
  // approved inside that stream, so one that fails before it has run none of them.
  let streamStarted = false;
  const parts: StoredPart[] = [];
  // `parts` as clients had been sent it when the turn's abort fired (see the listener
  // beside the delta buffers). An aborted turn persists this, never `parts`: the stream
  // and the event being handled can still add to `parts` after the abort, and none of
  // that reached the person who pressed Stop.
  let partsAtAbort: StoredPart[] | undefined;
  // How many of `parts` are the suspended half an approval/`ask` continuation loaded.
  // The history already replays that half, so a stall resume must not send it again.
  let suspendedParts = 0;
  // Every tool call this turn has actually EXECUTED. Deliberately separate from
  // `parts` because the two have opposite lifetimes: `parts` is the reply being
  // built and is thrown away by a retry, while an executed call stays executed.
  // Read only by the emergency-overflow path, which restarts the turn from settled
  // history and needs to tell the model what it already did. See effect-ledger.
  const turnEffects: TurnEffect[] = [];
  /**
   * Executed calls belonging to the PREVIOUS reply (or replies) this turn continues,
   * when that reply failed part-way. Deliberately NOT `turnEffects`: this array is
   * context — what the model must not repeat — while `turnEffects` is this reply's
   * accounting, deciding its failure verdict and owning the rows written under its own
   * message id. Folding them would make a fresh turn report partial work before it had
   * done anything, and would attribute another reply's calls to this one.
   */
  const inheritedEffects: TurnEffect[] = [];
  /**
   * Mid-turn steers, in three pieces because they have three different lifetimes.
   *
   * `consumedSteers` is the RECORD: every steer this reply folded in, persisted on
   * the message with the rest of the snapshot (it has to ride in the same metadata
   * object — a snapshot replaces the row's metadata wholesale, so anything written
   * beside it is erased by the next token).
   *
   * `steerAnchors` is the PLACEMENT for the stream currently running: the absolute
   * index each steer must be re-inserted at on every step (see injectSteers). It is
   * scoped to one stream, like `pruneBoundary`, and for the same reason — a
   * re-stream rebuilds a different list and the old indices point at nothing.
   *
   * `steersRead` is the read cursor into `tasks.steers`. The column is append-only
   * and never rewritten, so "already folded in" is a count held here rather than a
   * second write from the worker — which is also what keeps the endpoint's append
   * free of any read-modify-write to race with.
   */
  const consumedSteers: ConsumedSteer[] = [];
  let steerAnchors: PlacedSteer[] = [];
  let steersRead = 0;
  /** Steers inherited from the half of this turn that suspended for approval/answer.
   *  That half was a DIFFERENT task row, so its unfolded steers live nowhere this
   *  run would look; carried here and folded in by the first step that runs. */
  let carriedSteers: Steer[] = [];
  // Set when the AI SDK suspends a `manage` tool call for native approval: the
  // turn finalizes as "awaiting_approval" (non-terminal — no aux, no output-file
  // delivery), the suspended tool-call part is marked with its approvalId, and the
  // finished message carries Approve/Reject affordances (a card on web, inline
  // buttons on Telegram). The user's decision enqueues a resume continuation.
  let awaitingApproval: { approvalId: string; toolCallId: string } | undefined;
  // Set when the model calls the no-execute `ask` tool: the SDK ends the run
  // without a result, so the finalize path finalizes the turn as "awaiting_answer"
  // (non-terminal, like awaiting_approval — no aux, no output-file delivery) and
  // the question card / Telegram prompt can resume it with the user's answer.
  let awaitingAnswer: { toolCallId: string; form: AskForm } | undefined;
  // Per-message monotonic event counter. Stamped on every realtime event that
  // mutates/finalizes this reply (text/reasoning deltas, tool steps, reset,
  // finish). The persisted snapshot records the seq it covers (metadata.streamSeq),
  // so a client resuming mid-stream can tell covered/next/gapped deltas apart and
  // reconcile instead of appending onto a stale prefix. task:start is seq 0; the
  // first delta is seq 1. Bumped synchronously at each publish so NOTIFY order
  // (per-channel FIFO) matches seq order.
  let seq = 0;
  // Whether this person sees the model's thinking (reasoning-visibility.ts). Hidden
  // until known, so a slow or failed read never shows it to someone who turned it off.
  // Hidden, the thinking is still stored, but nothing of it leaves the server: the
  // channel gets none, and the web stream gets each delta as an empty one, which keeps
  // the seq contiguous and still says the turn is alive.
  let hideReasoning = true;
  void showsReasoning(userId).then((show) => { hideReasoning = !show; });
  // Segments joined with a blank line (see replyText); reasoning the same way.
  const getFullText = () => replyText(parts);
  const getReasoning = () => hideReasoning ? "" :
    parts.filter((p): p is { type: "reasoning"; text: string } => p.type === "reasoning")
      .map((p) => p.text.trim()).filter(Boolean).join("\n\n");
  let streamError: string | undefined;
  // The stream's error object as it came: its HTTP status (on a RetryError, the last
  // attempt's) names the cause that the flattened message loses (classifyLLMError).
  let streamErrorRaw: unknown;
  let closeMcp: (() => Promise<void>) | undefined;
  // The main conversation that started this branch (start_branch), once prepareRun has
  // read it. A finished turn answering the branch's brief reports there (see the
  // `report` handed to commitTurnOutcome). Unknown when prepareRun itself threw: that
  // failure still reports (the statement finds the parent), but the watcher delivers it.
  let branchParent: string | null = null;
  const branchReport = (state: "done" | "failed", summary: string) =>
    ({ state, summary: branchSummary(summary), chain: payload.jobChain ?? 0, requestModel: payload.requestModel, origin: payload.reportOrigin });

  // Run identity + the LIVE usage accumulator, hoisted to the outer scope so the
  // catch path can reconcile REAL spend (not just release the hold) when a turn
  // is aborted/failed mid-stream after tokens were already billed on the shared
  // key — cancel, deadline, lost lease, or a thrown provider error. Undefined
  // until prepareRun resolves; the catch reconciles only when there's real usage.
  let runProvider: string | undefined;
  let runModelId: string | undefined;
  let runConfigId: string | undefined;
  let runShared = false;
  // `cacheWrite1h` is the part of `cacheWrite` written with a 1-hour TTL: priced
  // higher (computeCost), never stored as a token bucket of its own.
  const liveUsage = { input: 0, output: 0, cached: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 };
  // The step a stream is inside. Its usage comes only with `finish-step`, so a Stop
  // mid-sentence (most Stops: one-step replies) left the turn billing nothing although
  // the provider billed the prompt and every token sent. bankOpenStep adds what is
  // known: the real input when Anthropic's message_start stated it, else the step's
  // prompt estimated; the output always estimated from the bytes it streamed.
  let openStep: { prompt: ModelMessage[]; bytes: number; input?: { fresh: number; cached: number; write: number; write1h: number } } | undefined;
  let stepPrompt: ModelMessage[] = [];
  // The last finished step's cache read + write: non-zero when the provider caches,
  // so the next step reads that step's prompt back from the cache.
  let lastStepCacheHit = 0;
  let usageEstimated = false;
  const bankOpenStep = () => {
    const s = openStep;
    openStep = undefined;
    if (!s) return;
    usageEstimated = true;
    stepCount++;
    if (s.input) {
      liveUsage.input += s.input.fresh;
      liveUsage.cached += s.input.cached;
      liveUsage.cacheWrite += s.input.write;
      liveUsage.cacheWrite1h += s.input.write1h;
    } else {
      const input = Math.max(estimatePromptTokens(s.prompt), lastStepContextTokens);
      const cached = lastStepCacheHit ? Math.min(input, lastStepContextTokens) : 0;
      liveUsage.input += input - cached;
      liveUsage.cached += cached;
    }
    liveUsage.output += Math.ceil(s.bytes / BYTES_PER_TOKEN);
  };
  // That accumulator as the message stores it; undefined while nothing was billed.
  const liveUsageMeta = (): MessageMeta["usage"] => liveUsage.input || liveUsage.output || liveUsage.cached || liveUsage.cacheWrite
    ? {
        input: liveUsage.input, output: liveUsage.output, cached: liveUsage.cached,
        // Display-only splits — omitted when zero so old/simple turns stay clean.
        ...(liveUsage.cacheWrite > 0 ? { cacheWrite: liveUsage.cacheWrite } : {}),
        ...(liveUsage.reasoning > 0 ? { reasoning: liveUsage.reasoning } : {}),
        ...(usageEstimated ? { estimated: true } : {}),
      }
    : undefined;
  // What an approval continuation's FIRST half already billed. A continuation reuses
  // the suspended message's row, so this run is the second half of one logical turn
  // and the (i) popover has to show both — read off that row below, folded in at the
  // metadata write only (foldTurnHalves explains why the ledger must not see it).
  const prior: TurnHalf = {};
  // The suspended row a continuation loaded, whole. The success path rebuilds every
  // field it needs from memory; the failure path writes far fewer, so it starts from
  // this instead of erasing the first half's steers, files and figures. Undefined
  // until read, which is how the failure path knows to read it itself.
  let firstHalf: MessageMeta | undefined;
  // The LAST step's raw prompt size (input incl. cached), overwritten (not summed)
  // on every finish-step — unlike liveUsage above, this is a snapshot of the final
  // call's context, not a running total across a multi-step tool-calling turn.
  let lastStepContextTokens = 0;
  // How many LLM round-trips this turn took. "Why did this burn 12 steps" is one
  // of the two questions asked of a slow turn (the other is retries/stalls), and
  // neither was answerable from the trace before.
  let stepCount = 0;
  const discarded = { input: 0, output: 0, cached: 0, cacheWrite: 0, cacheWrite1h: 0, cost: 0 };
  const orLive: { cost: number; upstreamProvider?: string; generationId?: string } = { cost: 0 };
  let discardedOrServed = false;
  // Set once the success path has settled the hold. reconcileUsage is not idempotent
  // — a second call finds no pending row and inserts the spend again — so a throw
  // after that point (commitTurnOutcome, say) must not settle it a second time.
  let spendSettled = false;

  // Admin role gates the raw technical detail an error shows in-chat. Looked up
  // lazily and memoized — only failures need it, so a successful task pays nothing.
  let _isAdmin: boolean | undefined;
  const resolveIsAdmin = async (): Promise<boolean> => {
    if (_isAdmin === undefined) {
      const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
      _isAdmin = u?.role === "admin";
    }
    return _isAdmin;
  };

  // Outbound channel (e.g. Telegram). No-op for web — that UI streams over
  // realtime. Created up front so the catch path can still finalize it. We track
  // the live activity + tool count so the channel can show a status header while
  // streaming and a collapsed "✅ N tools · Ts" log once done.
  // Re-chosen once the reply's parent is known: see `fromTelegram` below.
  let origin = payload.origin ?? await mainConversationOrigin(chatId, userId).catch(() => undefined);
  let sink = makeDeliverySink(origin, taskId, payload.notifyMode);
  // Same human-readable step labels the web UI uses ("Running a command…"),
  // localized to the originating channel's language.
  const stepsT = getTranslator(origin?.locale, "steps");
  const startedAt = Date.now();
  // When the first answer token lands — the reasoning/tool phase ends here, so
  // `firstTextAt - startedAt` is the "reasoned for …" duration the UI shows
  // (mirrors the web's live stopwatch, which freezes when the answer begins).
  let firstTextAt: number | null = null;
  let toolCount = 0;
  let currentStatus: StreamStatus;
  // The checklist from the latest `update_plan` call, shown in the Telegram draft
  // above the step in progress (the web reads it from the parts).
  let livePlan: PlanStep[] | undefined;
  // When each tool call ran, so the finalize path can tell which workspace files
  // THIS turn touched. Chats in a project share one folder, so "changed since the
  // turn began" would credit us with a parallel chat's output; only the moments we
  // were actually executing a tool can belong to us. Open calls live in the map,
  // completed ones move to the list — a call still open at finish (cancel, crash)
  // simply contributes no window, which errs toward showing less.
  const toolStartedAt = new Map<string, number>();
  // Calls the SDK rejected before running them (unparseable arguments, unknown
  // tool). It synthesizes a `tool-error` for these WITHOUT invoking execute, so that
  // error is not evidence anything happened — and ledgering it would tell a
  // restarted turn "this already ran, do not repeat" about work that never ran.
  // That is an omission, which is worse than the duplication the ledger prevents.
  const invalidCalls = new Set<string>();
  // Characters of tool output this turn has produced, summed across every call.
  // MAX_TOOL_OUTPUT_CHARS bounds ONE result; nothing bounded the sum, so a turn
  // making a hundred calls had no ceiling at all. Enforced by stopping (see the
  // toolChoice override in prepareStep), never by rewriting a result.
  let turnOutputChars = 0;
  // Why the step most recently prepared had its tools taken away (see wrapUpReason),
  // or undefined for an ordinary step. Re-decided on every step, so at finalize it
  // describes the step the turn ENDED on — the one fact the `wrapUp` record needs.
  let wrapUpStep: WrapUpReason | undefined;
  // What the mid-stream snapshots of this turn wrote (see saveSnapshot), for the
  // "task finished" line: the figure that says whether row rewrites need a cheaper
  // shape, measured on real traffic rather than modelled.
  let snapshotBytes = 0;
  let snapshotWrites = 0;
  let toolWindows: ToolWindow[] = [];
  // The windows of the calls a continuation's user approved, kept apart because a
  // restart keeps those calls' results (see discardPartial), so their files too.
  const approvedWindows: ToolWindow[] = [];
  const closeToolWindow = (toolCallId: string) => {
    const start = toolStartedAt.get(toolCallId);
    if (start === undefined) return;
    toolStartedAt.delete(toolCallId);
    const approved = parts.some((p) => p.type === "tool-call" && p.id === toolCallId && p.approval);
    (approved ? approvedWindows : toolWindows).push({ start, end: Date.now() });
  };

  // Renew lease + poll for cooperative cancellation cross-process.
  const monitor = setInterval(() => {
    void (async () => {
      try {
        const lease = await heartbeat(taskId, workerId);
        if (!lease) { leaseLost = true; ac.abort(); return; } // lost lease (reconciled) → stop
        if (lease.cancelRequested) ac.abort();
      } catch { /* transient DB hiccup; next tick retries */ }
    })();
  }, 5000);
  // The fast path: `requestCancel` NOTIFYs, so Stop aborts the provider stream now.
  // The heartbeat above stays the fallback for a NOTIFY that never arrives.
  const unlistenCancel = await realtime.subscribe("task_cancel", (d) => {
    if ((d as { id?: string }).id === taskId) ac.abort();
  }).catch(() => () => {});

  try {
    // Cancelled while still queued — don't spin anything up.
    if (await isCancelRequested(taskId)) {
      // Nothing was streamed yet, so there is no message to write — but the event
      // still announces an outcome, and announcing one we don't own would contradict
      // whatever the reconciler already told this user.
      // A continuation's row, though, still waits on this task with the user's
      // decision on it — settled here or its card spins on "Applying…" forever. In
      // the same transaction: once the outcome commits, nothing else would settle it.
      // What the person sent meanwhile is kept as their own rows, as on every other
      // ending (keepInbox): under the reply waiting on this turn, or under their message.
      let carried: Steer[] = [];
      if (resumeMessageId) {
        const [row] = await db.select({ metadata: messages.metadata }).from(messages).where(eq(messages.id, resumeMessageId)).limit(1);
        const meta = row?.metadata as MessageMeta | undefined;
        if (meta?.taskId) carried = (await readSteers(meta.taskId)).slice((meta.steers ?? []).length);
      }
      const under = resumeMessageId ?? replyParentOf(payload);
      const owned = await db.transaction(async (tx) => {
        if (!(await finalizeTask(taskId, "cancelled", null, workerId, tx))) return false;
        if (resumeMessageId) await settleCancelledContinuation(resumeMessageId, tx);
        // keepInbox speaks node-postgres ($1…); this transaction speaks drizzle.
        const client = { query: (text: string, params: unknown[]) => tx.execute(sql.join(text.split(/\$(\d+)/).map((s, i) => (i % 2 ? sql.param(params[Number(s) - 1]) : sql.raw(s))))) };
        if (under) await keepInbox(client, taskId, under, { chatId, platform: payload.origin?.platform ?? "web", carried, read: 0 });
        return true;
      });
      if (owned) {
        await publishTaskEvent(userId, { type: "task:finish", taskId, chatId, status: "cancelled" }).catch(() => {});
      } else {
        tlog.warn("cancellation outcome was already settled elsewhere; standing down");
      }
      return;
    }

    // `prepareRun` resolves the model and connects every tool source before the
    // first token can exist — seconds of it on a chat with remote connectors, and
    // it runs BEFORE task:start, so the client had nothing to show and no clock
    // running for the whole stretch. Name it. Not awaited on the critical path:
    // a realtime hiccup must not delay the run it is only narrating.
    void publishTaskEvent(userId, {
      type: "task:notice", taskId, chatId, messageId: msgId, notice: { kind: "phase", phase: "preparing" },
    }).catch(() => {});
    // The reply hangs off the last message of the branch we're answering (the
    // user message just sent, or the user turn being regenerated). Pointing the
    // chat at this leaf makes the new branch the active one immediately.
    let replyParentId = replyParentOf(payload);
    if (resumeMessageId) {
      // Approval continuation: the assistant message already exists (it's the chat
      // leaf) with its suspended tool call now carrying the user's decision. Load
      // its parts so this run APPENDS the execute-result + follow-up text to it,
      // and build the model context from the path ENDING at it — convertToModelMessages
      // turns that approval-responded tool part into a tool-approval-response, so
      // the SDK re-runs the tool (approved) or the model sees the denial. No new
      // row, no activeLeaf move. Loaded before prepareRun, so a failure there (a
      // deleted project, say) settles this row instead of inserting one under its id.
      const [row] = await db.select({ metadata: messages.metadata, parentId: messages.parentId })
        .from(messages).where(eq(messages.id, resumeMessageId)).limit(1);
      const meta = firstHalf = (row?.metadata ?? {}) as MessageMeta;
      for (const p of meta.parts ?? []) parts.push(p);
      suspendedParts = parts.length;
      // Rebuild the effect ledger from the row, not from this process's memory: the
      // first half of this turn ran in a DIFFERENT task (and possibly a different
      // process), so its executed tool calls exist only here. Without this, a
      // continuation that later overflows would report an empty ledger and re-run
      // the first half's writes — the exact failure the ledger exists to prevent.
      // Both sources, unioned by tool-call id with the ledger winning — not one or
      // the other. An emergency trim throws away every part this run adds past the
      // loaded half (only the approved results survive it), so the ledger is the
      // stronger record; but during a rolling upgrade the half that ran before the
      // table existed lives ONLY in `parts`, and an empty ledger is also what a failed
      // write leaves behind. Choosing a source would drop the other's entries, and a
      // dropped effect is precisely the one that gets done twice. See mergeEffects.
      turnEffects.push(...mergeEffects(await loadEffects(resumeMessageId), effectsFromParts(meta.parts ?? [])));
      seq = meta.streamSeq ?? 0;
      // (The citation counter is seeded branch-wide at the path load below —
      // the path ends at this very message, so the suspended half's numbers
      // are covered there.)
      // The suspended half's accounting, carried so the finalize below reports the
      // WHOLE turn. A suspended turn finalizes as `completed` (only its metadata
      // `status` says awaiting_*), so these were persisted; the first snapshot of
      // this run overwrites the row's metadata, which is why they're read here and
      // held in memory rather than merged at write time.
      prior.usage = meta.usage;
      prior.costUsd = meta.costUsd;
      prior.costSource = meta.costSource;
      prior.durationMs = meta.durationMs;
      prior.reasoningMs = meta.reasoningMs;
      prior.llmCalls = meta.llmCalls;
      // The first half's steers, carried for the same reason as its usage: this run
      // rewrites the row's metadata wholesale, so a steer the user gave before the
      // approval would drop off the transcript when the continuation saves.
      consumedSteers.push(...(meta.steers ?? []));
      // …and the ones it never got to fold in. They sit on the FIRST half's task row
      // (a steer is addressed to a running task, and that task is finished), so this
      // is the only place they can be picked up — `meta.taskId` is still the suspended
      // half's id at this point; our own snapshot overwrites it below.
      if (meta.taskId) {
        carriedSteers = (await readSteers(meta.taskId)).slice((meta.steers ?? []).length);
      }
      replyParentId = resumeMessageId;
    }
    const { model, provider, modelId, modelInput, isShared, configId, tools: rawTools, viewFileBridge, closeMcp: close, prompt, contextLength, adminCap, toolSearch, profile, thinkAmount, modelEfforts, modelCannotReason, sourceCounter, userSpaceId, projectSpaceId, userTurnText, taint, quiet, parentChatId, isMain } =
      // With the origin resolved above, so an MCP elicitation reaches the same window
      // an approval or a question does.
      await prepareRun(userId, sessionKey, { ...payload, origin }, chatId, msgId, taskId);
    branchParent = parentChatId;
    // `taint` — has this turn read anything it did not author? — is CONSTRUCTED in
    // prepareRun and arrives here, rather than being built here from a seed: the vault's
    // tool factory needs the same object, it runs inside prepareRun, and a turn with two
    // taints would lose half its marks. Keyed by the MESSAGE, not this task: an
    // approval/`ask` continuation is a second task writing this same row, and none of the
    // construction sites re-runs for its rehydrated input — so the first half's answer is
    // seeded from the row rather than recomputed. See turn-taint.ts.
    // Every locally-executed tool goes behind the write-ahead boundary, keyed by the
    // reply this turn is writing. Wrapped HERE and not in prepareRun because `msgId` is
    // what the row belongs to and this is the scope that owns it — and because a tool
    // set that reached streamText unwrapped would leave the whole dispatch-time half of
    // the ledger as dead code. `withEffectLedger` returns a tool without an `execute`
    // untouched, which is what keeps `ask` a suspend and provider-executed tools remote.
    const tools = withEffectLedger(rawTools, { messageId: msgId, taskId });
    closeMcp = close;
    ownKey = !isShared; // own-key failures are the user's to see + fix
    // Publish the run identity to the outer scope so the catch path can reconcile
    // real spend (H6) on an abort/throw mid-stream.
    runProvider = provider;
    runModelId = modelId;
    runConfigId = configId;
    runShared = isShared;



    // Record a background LLM call's spend against the same key and budget as the
    // main turn, AND name what it bought — on the ledger row and on the message the
    // user is looking at. These fire-and-forget calls used to go entirely unbilled
    // (cost analytics under-reported every turn); now they are also the answer to
    // "why did one message make three requests", which nothing could give before.
    //
    // A factory rather than one callback: the three passes are dispatched together
    // and each has to label its own row, so the purpose is bound at the call site
    // that knows it rather than inferred downstream.
    // Kept per purpose so a caller can WAIT for its own accounting before telling
    // the client to re-read the row (the title pass does; see below). A bare `void`
    // was the first shape here and it was wrong twice over: the write is not covered
    // by `trackAux`, so a shutdown drain reads zero in-flight work and can kill it
    // mid-insert, and nothing downstream can tell whether the row is written yet.
    const auxWrites = new Map<AuxRecord["purpose"], Promise<void>>();
    const auxUsageRecorder = (
      purpose: AuxRecord["purpose"],
      on: { provider: string; modelId: string; configId: string; isShared: boolean } =
        { provider, modelId, configId, isShared },
    ) =>
      (u: TokenUsage) => {
        auxWrites.set(purpose, trackAux(recordAuxSpend({
          taskId, messageId: msgId, userId,
          provider: on.provider, configId: on.configId, model: on.modelId,
          turnModel: modelId, onSharedKey: on.isShared, purpose, usage: u,
        })));
      };

    // Where the title and memory passes run. Resolved ONCE and lazily: most installs
    // leave it unset, and a turn that spawns no background work should not pay a
    // settings read plus a provider resolve to discover that. Compaction is absent
    // by design — it rides the turn's own cached prefix, and moving it elsewhere
    // pays full price for the whole conversation (see getAuxModelRef).
    let auxTargetMemo: Promise<Awaited<ReturnType<typeof resolveAuxTarget>>> | undefined;
    const auxTarget = () =>
      (auxTargetMemo ??= resolveAuxTarget(userId, { model, provider, modelId, configId, isShared }));

    // Prompt caching, three tiers (see buildSystemPrompt):
    //  1. stable  — persona+sandbox+project+skills, identical for everyone →
    //     first ephemeral breakpoint, reused across all users/chats.
    //  2. session — name + conversation-start date, constant for this chat. No
    //     breakpoint of its own: it is a few dozen tokens, and every turn's history
    //     breakpoints (see markCacheTail) already close a prefix that contains it.
    //     The slot goes to the previous turn's tail instead.
    //  3. volatile — memories/workspace/files, per-run. NOT a system message: it
    //     rides after the user's own words as the turn context (see
    //     turnContextMessage), so its churn never invalidates the cached history.
    // `providerOptions.anthropic` is namespaced — non-Anthropic providers ignore it.
    const ephemeral = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;
    // Every breakpoint but the moving step tail lives an HOUR. Users pause longer
    // than five minutes between messages, and after such a pause a 5-minute entry
    // is gone and the whole history is written again; a 1h write costs 2x base
    // input against 1.25x, and one avoided rewrite (reads are 0.1x or less) pays
    // for it. Anthropic requires 1h breakpoints to precede 5m ones — the system
    // prompt and both user tails all sit before the step tail, so that holds.
    // Claude only: OpenRouter reads this namespace for every model it routes, and
    // documents the 1h TTL for Claude alone.
    const ephemeralHour = provider === "anthropic" || modelId.includes("claude")
      ? { anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } } } as const
      : ephemeral;
    // Every tier is conditional, INCLUDING stable: a project in raw-prompt mode with
    // no instructions of its own legitimately produces nothing here, and shipping
    // `content: ""` would have Anthropic reject the whole request for an empty text
    // block. No stable tier simply means no breakpoint — there is nothing to cache.
    const systemMessages: ModelMessage[] = [];
    if (prompt.stable) {
      systemMessages.push({ role: "system", content: prompt.stable, providerOptions: ephemeralHour });
    }
    if (prompt.session) {
      systemMessages.push({ role: "system", content: prompt.session });
    }
    const turnContext: string[] = prompt.volatile ? [prompt.volatile] : [];

    let extraAttachedFiles: FileRef[] = [];
    if (!resumeMessageId) {
      // Batch a burst of queued follow-ups (web or Telegram) into one reply: answer
      // from the chat's CURRENT leaf — every message that piled up while we were
      // busy — and absorb the queued tasks those follow-ups created, carrying their
      // attachments along. Guarded to a USER leaf: a regenerate/edit leaves the
      // active leaf on an assistant reply, and that reply must hang off the
      // payload's user message instead, so we skip the override there.
      // Read the leaf, hang the reply on it and point the chat at the reply under the
      // chat row's lock (chat row first, then messages: the order a send takes), so a
      // send landing in between chains onto the reply instead of becoming a hidden
      // sibling of it.
      // Whether a message this reply answers was typed in Telegram: a web turn's
      // reply then goes there in full, not as prompts only (see mainConversationOrigin).
      let fromTelegram = false;
      const absorbed = await db.transaction(async (tx) => {
        const [row] = await tx.select({ leaf: chats.activeLeafId }).from(chats).where(eq(chats.id, chatId)).for("no key update");
        const leaf = row?.leaf ?? null;
        const leafRole = leaf
          ? (await tx.select({ role: messages.role }).from(messages).where(eq(messages.id, leaf)).limit(1))[0]?.role
          : undefined;
        let taken: Awaited<ReturnType<typeof absorbQueuedTasks>> = [];
        if (leaf && leafRole === "user") {
          replyParentId = leaf;
          taken = await absorbQueuedTasks(chatId, taskId, tx);
          // The user messages since the last reply on this branch.
          const { rows } = await tx.execute(sql`
            WITH RECURSIVE up AS (
              SELECT id, parent_id, role, platform FROM messages WHERE id = ${leaf}
              UNION ALL
              SELECT m.id, m.parent_id, m.role, m.platform FROM messages m JOIN up ON m.id = up.parent_id WHERE up.role = 'user'
            ) SELECT coalesce(bool_or(role = 'user' AND platform = 'telegram'), false) AS tg FROM up`);
          fromTelegram = (rows[0] as { tg: boolean }).tg;
        }
        await tx.insert(messages).values({
          id: msgId,
          chatId,
          parentId: replyParentId,
          role: "assistant",
          content: "",
          platform: payload.origin?.platform ?? "web",
          metadata: { taskId, status: "running", parts: [], streamSeq: 0 },
        });
        await tx.update(chats).set({ activeLeafId: msgId }).where(eq(chats.id, chatId));
        return taken;
      });
      messageInserted = true;
      extraAttachedFiles = absorbed.flatMap((t) => (t.payload as TaskPayload | null)?.attachedFiles ?? []);
      // Each absorbed follow-up reserved its own budget hold at enqueue; this
      // turn now answers them all and reconciles only its OWN hold to the real
      // cost, so release the absorbed ones — otherwise they leak as pending
      // holds and erode the user's budget until the 30-day window rolls.
      for (const t of absorbed) await releaseHold(t.id);
      if (fromTelegram && (!origin || origin.promptsOnly)) {
        const full = await mainConversationOrigin(chatId, userId, true).catch(() => undefined);
        if (full) {
          sink.dispose?.();
          origin = full;
          sink = makeDeliverySink(origin, taskId, payload.notifyMode);
        }
      }
      // "Continue" after a part-way failure arrives here, not on the resume path: it
      // sends an ordinary user message, so this reply is a NEW row and the ledger it
      // must not re-run belongs to the reply above it. Detected from that reply's own
      // recorded verdict rather than a flag the client sends, so it also covers the
      // user who types their own follow-up instead of pressing the button.
      if (replyParentId) inheritedEffects.push(...await loadInheritedEffects(replyParentId));
    }
    // A resume continues an existing message — seed task:start from the loaded seq
    // so the client keeps reconciling against the snapshot it already has, rather
    // than rewinding to 0 and dropping the appended deltas.
    await publishTaskEvent(userId, { type: "task:start", taskId, chatId, messageId: msgId, seq: resumeMessageId ? seq : 0 })
      .catch((e) => tlog.warn("task:start publish failed", { err: errMsg(e) }));

    // Show a "Thinking…" block immediately — before the model emits its first
    // token — so the channel reacts at once; reasoning text then streams into it.
    currentStatus = { kind: "thinking" };
    sink.push("", "", currentStatus);

    const hasTools = Object.keys(tools).length > 0;
    // Telegram chats are linear and serialized per chat, so a queued follow-up
    // runs only after the previous turn finished. Its payload was snapshotted at
    // enqueue time — when the prior reply was still empty — so rebuild the
    // conversation from the live tree here to feed the model the real history.
    // Rebuild the conversation from the live tree at run time (not the payload
    // snapshotted at enqueue): a queued/batched turn then sees the previous
    // reply's final content and every message folded into this turn. The path is
    // anchored at replyParentId, so regenerate/edit still answer their own leaf.
    // The model's real context ceiling (model window, narrowed by any admin cap).
    // Computed once here because two things downstream need it: the provider's own
    // context-management trigger below, and the tool-clearing threshold just under.
    const effectiveLimit = contextBudget({ usedTokens: 0, modelContextLength: contextLength, adminCap: adminCap || null }).effectiveLimit;
    // Empty until the tree fills it: history comes from the DB and nowhere else.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let uiMessages: any[] = [];
    // Whether this turn's context was built with tool bodies cleared — persisted
    // on the message below, because the decision for the NEXT turn depends on it
    // (see shouldClearToolResults).
    let toolsCleared = false;
    // The provider-blind half of the same decision: whether the conversation has
    // grown deep enough that shedding beats keeping. `toolsCleared` records what WE
    // did about it, which is always false on a provider that sheds server-side — so
    // the server-side edits need this one instead. Persisted for the same reason:
    // shedding shrinks the next measurement, so the answer has to be sticky.
    let contextDeep = false;
    // Every numbered source the branch has already minted (prior turns' search
    // results). Two consumers: the counter seed just below — numbers must be
    // unique across the BRANCH, not the message, because the model reads the
    // whole history and a re-minted [1] would attach an old claim to an
    // unrelated new source — and the finalize step, which resolves this turn's
    // [N] markers against branch + own sources (a follow-up may legitimately
    // cite a source the previous turn's search produced).
    const branchSources: NumberedSource[] = [];
    // The first row after the newest reply on this path, as loaded: a compaction
    // checkpoint landing above this turn re-parents exactly that row (see below).
    let loadedHead: { id: string; parentId: string | null } | undefined;
    // The stored rows on this path before this turn's own, as loaded: what compaction
    // picks the verbatim recent window from (recentWindowStart).
    let pathRows: ContextRow[] = [];
    if (replyParentId) {
      // From the newest checkpoint on: the model's view starts there (applyCompaction),
      // and every rule below that reads the path stops there too — except the source
      // numbering, which the checkpoint carries. One written before it did is read whole.
      let path = await loadActivePath(chatId, replyParentId, undefined, undefined, { fromLastCheckpoint: true });
      const cp = (path[0]?.node.metadata as MessageMeta | null)?.compaction;
      if (cp && !cp.sources) path = await loadActivePath(chatId, replyParentId);
      // Shape the path into the model's view: collapse history at the newest
      // compaction checkpoint into its summary (cache-stable — the checkpoint
      // doesn't move, so the prefix stays a cache hit between turns). The DB and
      // the UI transcript keep the full history; only the model's view is trimmed.
      // …and, on providers WITHOUT server-side tool-result clearing, shed the
      // bodies of tool results the agent already acted on. Anthropic does this
      // itself (ctxMgmt below), cache-coherently; everywhere else those bodies —
      // a whole file read, a loaded skill — were replayed in full on every turn
      // until compaction finally fired, because this option was never passed and
      // the clearing code was unreachable. Same shared policy on both paths.
      //
      // Gated on the conversation actually being deep: below the threshold the
      // prefix stays byte-stable and the prompt cache keeps hitting, which is
      // worth more than the tokens. The signal is the prompt size the previous
      // turn already measured and persisted — nothing new to compute or store.
      const nodes = path.map((p) => p.node);
      // Past this turn's own row (a continuation's path ends at it) and every user row
      // since the reply: a batched burst chains its follow-ups below that reply.
      const own = nodes.at(-1)?.id === msgId ? nodes.slice(0, -1) : nodes;
      pathRows = own as ContextRow[];
      const head = own[own.findLastIndex((n) => n.role !== "user") + 1];
      if (head) loadedHead = { id: head.id, parentId: head.parentId };
      // A reply on this path that still waits on the user is one this turn goes past —
      // a follow-up queued while it ran, or a chat that moved on before admission
      // settled such cards — so nobody will decide it now. Settled like any admission
      // past it. Best-effort: the history below already reads it that way.
      let wentPast = false;
      for (const n of own) {
        const status = (n.metadata as MessageMeta | null)?.status;
        if (status !== "awaiting_approval" && status !== "awaiting_answer") continue;
        wentPast = true;
        await settleMovedPast(n.id).catch((e) => tlog.warn("could not settle a waiting reply this turn goes past", { messageId: n.id, err: String(e) }));
      }
      // Open tabs still show that card live, and this turn's finish re-reads only its own
      // rows: have them reload.
      if (wentPast) void publishTaskEvent(userId, { type: "new_message", chatId }).catch(() => {});
      // Collect from the whole branch, not the compaction-collapsed model view:
      // the transcript still renders every old message, so uniqueness has to
      // hold against everything the user can see. What lies above the checkpoint
      // arrives as the checkpoint's own `sources`.
      for (const n of nodes) {
        branchSources.push(...((n.metadata as MessageMeta | null)?.compaction?.sources ?? []));
        for (const p of ((n.metadata as MessageMeta | null)?.parts ?? [])) {
          if (p.type === "tool-result") {
            const s = sourcesFromOutput(p.output);
            if (s) branchSources.push(...s);
          }
        }
      }
      const maxSource = Math.max(0, ...branchSources.map((s) => s.n));
      if (maxSource > 0) sourceCounter.next = maxSource + 1;
      contextDeep = thinkingIsDeep(nodes, effectiveLimit);
      toolsCleared = shouldClearToolResults(provider, nodes, effectiveLimit);
      if (path.length) {
        const assembled = buildModelContext(nodes as ContextRow[],
          toolsCleared ? { clearToolsKeepLast: TOOL_CLEAR_KEEP_LAST } : {});
        // `expandSteers` re-emits each past turn's mid-turn instructions as user
        // messages before the reply they steered — the model must read what the
        // user asked for, not only the answer it shaped. Applied HERE and not
        // inside buildModelContext so the taint fold below still runs on the real
        // rows, and so the web transcript (same presenter) never draws them twice.
        uiMessages = toUIMessages(expandSteers(assembled));
        // THE FOLD, over the ENTIRE assembled prompt — every row the model can see right
        // now, replayed history included. Not "what this turn newly constructed": poison
        // that arrives in turn 1 and acts in turn 5 is still verbatim in the prompt the
        // model is reading as it writes, and a per-turn fold would call turn 5 clean,
        // displacing the durable bound by exactly one turn.
        //
        // It reads the mark STORED AGAINST each row and nothing else — never `role`,
        // never `type`, never any text the row contains. `applyCompaction` splices a
        // summary as `role: "user"`, which is exactly the shape a naive fold would read as
        // `user_authored`; that row's own column is what this reads instead.
        //
        // A turn with no parent path folds `false` by construction — there is no history
        // to be tainted by — and that is correct rather than a hole: the first turn of a
        // chat can only be tainted by its own construction sites, which run below.
        if (foldAssembledRows(assembled)) await taint.mark("replayed_row");
      }
    }
    // Seal any tool call left dangling by an interrupted earlier turn (deadline,
    // lost worker, cancel — or a fork that COPIED such a turn). Without this the
    // SDK throws AI_MissingToolResultsError and the turn dies before it starts;
    // the orphan becomes a terminal "interrupted" result so the model can carry
    // on. Safe here — `uiMessages` is settled history, never the live reply.
    let modelMessages = await convertToModelMessages(sealOrphanToolCalls(uiMessages));

    // Cache breakpoint on the conversation tail. Providers with Anthropic-style
    // EXPLICIT caching (anthropic direct; Claude via OpenRouter, whose SDK reads
    // the same `anthropic` namespace as a fallback) otherwise cache only the
    // system prefix and re-bill the whole history at full input price on every
    // turn. The marker travels with the message OBJECT, so the compaction pass,
    // which reuses this array as its prefix, carries the same breakpoint. It sits
    // on the latest user message and the turn context goes AFTER it — folded into
    // that message as a later part, with the marker kept on the user's own part
    // (see mergeUserRuns) — so the prefix it closes is exactly what the next turn
    // replays.
    // Implicit-caching providers (OpenAI/DeepSeek/Gemini) ignore the namespace.
    // Breakpoint budget (Anthropic max 4): stable + the previous turn's tail + this
    // + the moving step tail in prepareStep = 4 — don't add a fifth.
    const markCacheTail = (msgs: ModelMessage[]) => {
      // Not on an approval continuation's last message: that is the user's decision,
      // a tool message of approval responses alone, which the SDK drops before the
      // request (the approved call's result goes in its place), taking the mark with
      // it. The call it answers is the last message the provider sees.
      const last = msgs.findLast((m) => m.role !== "tool"
        || !m.content.every((p) => p.type === "tool-approval-response" && !p.providerExecuted));
      if (last) last.providerOptions = { ...last.providerOptions, ...ephemeralHour };
      // The previous turn's tail too: the user message just before the last reply,
      // which that turn marked in this same position. It is the newest entry this
      // turn can read back — the previous turn's step-tail entries carry its turn
      // context and its in-loop message shape, and the history replays neither.
      // Anthropic only looks ~20 blocks back from a breakpoint for an older entry,
      // and a long tool loop in between is more than that, so without this mark
      // the whole history is written again after every long agent turn. (After a
      // steered reply this lands on the steer row, one block past the entry.)
      const reply = msgs.findLastIndex((m) => m.role === "assistant");
      const prev = reply > 0 ? msgs[reply - 1] : undefined;
      if (prev?.role === "user") prev.providerOptions = { ...prev.providerOptions, ...ephemeralHour };
    };
    markCacheTail(modelMessages);

    let injectedNative = false;
    const turnFiles = [...(payload.attachedFiles ?? []), ...extraAttachedFiles];
    const { nativeFiles } = classifyFiles(turnFiles, provider, modelInput);
    if (turnFiles.length) {
      // One line an operator can grep after the fact to prove whether a given
      // attachment was even considered native for this provider+model, before
      // delivery narrows it further (see "injected native files").
      const nativeNames = new Set(nativeFiles.map((f) => f.name));
      tlog.info("attachments.classified", {
        provider,
        model: modelId,
        native: nativeFiles.map((f) => ({ name: f.name, type: f.type })),
        toolOnly: turnFiles.filter((f) => !nativeNames.has(f.name)).map((f) => ({ name: f.name, type: f.type })),
      });
    }
    let injectedFiles: FileRef[] = [];
    if (nativeFiles.length) {
      // `replyParentId ?? msgId`: on a fresh turn that is the USER message the attachment
      // rides — the row that survives a regenerate — and on a continuation it is
      // `resumeMessageId`, which is `msgId` and therefore this taint's own target.
      // No effect note exists yet: the first one goes on below (carryEffectsIntoRestart).
      injectedFiles = await injectNativeFiles(userMessage(modelMessages, null), sessionKey, userId, provider, nativeFiles, replyParentId ?? msgId);
      injectedNative = injectedFiles.length > 0;
      // The row above carries the mark durably; this carries it into THIS turn's own gate,
      // which the fold above ran too early to see (the attachment is injected after it).
      if (injectedNative) await taint.mark("native_attachment");
    }
    // Ground-truth "attached files" prompt block, built HERE (not in
    // buildSystemPrompt) because delivery is only known after injection: only a
    // file whose bytes actually reached the model is announced as inline-readable.
    // A native-eligible file that couldn't be delivered (download failed, still
    // over cap after downscale, aggregate budget) is routed to the tool path
    // instead of being falsely promised visible — the root of the false-native
    // bug. Part of the turn context, so no cache-prefix cost. Each path is
    // JSON-quoted, as the workspace snapshot's are: the name is whatever the client
    // or a Telegram sender called the file, and a raw newline in it would end the
    // list and go on as prompt text.
    if (turnFiles.length) {
      const injectedNames = new Set(injectedFiles.map((f) => f.name));
      const lines = turnFiles.map(
        (f) => `  - ${JSON.stringify(`/workspace/${f.name}`)}${injectedNames.has(f.name) ? " (attached — you can see/read it directly)" : ""}`,
      );
      let block = `## User just attached these files:\n${lines.join("\n")}`;
      if (injectedFiles.length) {
        block += `\nFor files marked "attached", analyze the inline content you can already see directly — do NOT run sandbox tools to read, convert, or transcode them unless the user explicitly asks you to manipulate the file or your direct analysis fails.`;
      }
      if (turnFiles.some((f) => !injectedNames.has(f.name))) {
        // Without the sandbox group there are no file tools, so the usual "open it
        // with a tool" line would be an instruction the model cannot follow — it
        // would either apologize cryptically or invent the contents. Tell it the
        // truth instead and let it say so plainly, in the user's own language.
        // (Native attachments still arrive normally: handing the model bytes isn't
        // a tool call, so images and PDFs work in a tool-less project.)
        block += profile.capabilities.sandbox
          ? `\nOpen the files without that note using tools as needed (e.g. view_file for images and PDFs).`
          : `\nYou have NO file tools in this chat, so you cannot open the files without that note at all. Say so plainly — this project is set up without file access — instead of guessing at their contents.`;
      }
      turnContext.push(block);
    }
    // The volatile tier as ONE user message right after the latest user message,
    // which mergeUserRuns then folds into that message after the user's words: strict
    // chat templates reject two user messages in a row. Providers cache by prefix,
    // so anything that changes per run (a file written, a memory saved, this turn's
    // attachments) placed before the history re-bills the whole history on the next
    // turn; here it sits past the history-tail breakpoint, and the next turn and the
    // compaction pass replay that prefix byte for byte. A user message because a
    // system message past the start of the conversation is not portable: Anthropic
    // accepts one only under a beta header, and many chat templates allow a system
    // message only first. After the LAST user message rather than at the very end,
    // because an approval continuation must still end on its tool-approval response
    // (the SDK only executes approvals found in the final message); and before the
    // effect-ledger note (`effectNote`), which is meant to be read last.
    // Kept out of `modelMessages`, so nothing that looks up the user's last message
    // there (attachment stripping, native injection) can mistake this for it.
    const turnContextMessage: ModelMessage | null = turnContext.length
      ? { role: "user", content: wrapTurnContext(turnContext) }
      : null;
    const withTurnContext = (msgs: ModelMessage[]) => {
      if (!turnContextMessage) return msgs;
      const at = msgs.findLastIndex((m) => m.role === "user" && m !== effectNote) + 1;
      return [...msgs.slice(0, at), turnContextMessage, ...msgs.slice(at)];
    };
    // Modalities of the files we actually DELIVERED — if the provider then rejects
    // them at runtime (the catalog over-claimed for a custom backend), the soft
    // retry below strips them and folds these into the notice so the user is still
    // told. Built from `injectedFiles`, not `nativeFiles`: a file that failed to
    // download or didn't fit the budget never reached the model, so its modality
    // must not be blamed for a runtime rejection.
    const nativeModalities = Array.from(
      new Set(injectedFiles.map((f) => mimeToModality(f.type)).filter((m): m is Modality => m !== null)),
    );
    // Media the chosen model can't take natively (e.g. an audio note on a text-only
    // model) — known upfront from gating. The model would otherwise answer blind, so
    // we surface a notice telling the user to switch to a capable model instead of
    // silently pretending the attachment was understood. A runtime rejection (the
    // retry) adds to this set.
    let blindModalities = findBlindModalities(turnFiles, provider, modelInput);

    // How hard to think, as the user set it for this chat, translated to this
    // provider's wire format (an effort enum or a token budget — see
    // models/thinking.ts). `modelEfforts` is the enum this model has previously
    // told us it accepts; null until the negotiation below learns it.
    //
    // Applied optimistically ONLY while the model has not already refused: a model
    // that only accepts OTHER effort values teaches us its enum on the way
    // (retryOnCapabilityError), but one that rejects reasoning outright told us so
    // once and `modelCannotReason` remembers it — otherwise every turn paid that
    // rejection plus a full stream restart, forever.
    let reasoning = modelCannotReason ? undefined : reasoningParams(provider, thinkAmount, modelEfforts, modelId);
    let useReasoning = reasoning !== undefined;
    // Effective window (model ∩ admin cap) drives the provider-native edit's
    // trigger. Reused from the budget logic so the cap is honored here too.
    const ctxMgmt = contextManagementOptions(provider, effectiveLimit, contextDeep);
    // Intra-turn relief for providers with no server-side edit of their own. Same
    // trigger as the other two enforcement sites, measured off the live per-step
    // prompt size, and re-applied on every step once armed (see pruneTurnToolTraffic).
    const intraTurnPruneAt = clearsToolResultsClientSide(provider) ? toolClearTrigger(effectiveLimit) : 0;
    // Absolute index of the cut, 0 until the turn outgrows the trigger. Re-applied
    // every step and only ever moving forward — a `messages` value returned from
    // prepareStep is that step's prompt and nothing else (the SDK rebuilds from its
    // own `initialMessages` each step), so a one-shot prune would relieve exactly
    // one call and re-shape the prompt twice to do it. Lifetime is ONE STREAM, not
    // one turn: makeStream resets it, for the reason spelled out there.
    let pruneBoundary = 0;
    // Deliberately NOT reset by makeStream, unlike pruneBoundary. The boundary is an
    // index into one stream's list and dies with it; "this turn's tool traffic already
    // crossed the trigger" is a fact about the TURN and stays true across a re-stream.
    // Keeping them in one variable is what made a restart wait a step to re-earn relief
    // it had already earned.
    let pruneArmedEarlier = false;
    // Stall detection runs per-attempt: `ac` is the task-wide signal (deadline,
    // cancel, lost lease); `attemptAc` aborts only the CURRENT stream when the
    // provider goes silent, so a retry can re-stream without the whole task
    // reading as cancelled. The model's signal is the union of both. A stalled
    // attempt sets `stalled` and is recovered up to MAX_RECOVERIES; once
    // exhausted, `stalledOut` makes finalization surface PROVIDER_UNRESPONSIVE.
    let attemptAc = new AbortController();
    let stalled = false;
    let stalledOut = false;
    // `stalled` is per-attempt and resets on each retry; `stalledOut` means we gave
    // up. Neither answers "did this turn wait on a silent provider at any point",
    // which is the interesting one for a turn that recovered and still took 90s.
    let stalledEver = false;
    let recoveries = 0;
    // A continuation re-stream appends these to the prompt (see resume()); empty
    // on the first attempt and on clean (capability/context) restarts.
    let resumeMessages: ModelMessage[] = [];
    // One-shot seam fix applied to the first text delta after a resume.
    let stitchNextDelta = false;
    let resumeTail = "";
    const watchdog = new StallWatchdog(STREAM_IDLE_MS, () => {
      stalled = true;
      stalledEver = true;
      tlog.warn("provider.stall", { model: modelId, attempt: recoveries, idleMs: STREAM_IDLE_MS });
      attemptAc.abort();
    });
    // The pauses an attempt holds for the approved calls the SDK runs ahead of step
    // 0 (see consume), and whether that run is still going on the current stream.
    let approvedHeld = 0;
    let approvedAhead = false;

    // Set once a backend 400s on echoed `reasoning_content` (see
    // retryOnCapabilityError). Hoisted above makeStream because prepareStep reads
    // it on the very first step — declaring it later would TDZ-throw.
    let reasoningStripped = false;
    // One effort re-map per turn: the model's own enum is authoritative, so if a
    // value taken FROM it is rejected too, stop negotiating and fall through to
    // the plain drop-reasoning path instead of ping-ponging.
    let effortNegotiated = false;
    // reasoning + context-management + caching may all target the same provider
    // namespace (e.g. anthropic) — merge so none clobbers the others. A function, read
    // per stream, because a capability retry changes `reasoning`/`useReasoning`; the
    // compaction pass reads it too, after the last stream, to send what that stream sent.
    // OpenRouter's `session_id` keeps every call of this chat on the upstream provider
    // that holds its cache (openrouter.ai/docs/guides/best-practices/prompt-caching,
    // "Provider Sticky Routing"); the provider spreads its namespace into the body.
    const turnProviderOptions = () => mergeProviderOptions(
      useReasoning ? (reasoning as Record<string, Record<string, unknown>>) : undefined,
      ctxMgmt as Record<string, Record<string, unknown>> | undefined,
      provider === "openrouter" ? { openrouter: { session_id: chatId } } : undefined,
    );
    const makeStream = () => {
      // A NEW stream voids the mid-turn cut: `pruneBoundary` indexes the list the
      // SDK rebuilds from its own `responseMessages`, and a fresh streamText throws
      // those away. Every caller here is a re-stream (capability retry, overflow
      // trim, stall resume), so invalidating it belongs to the thing that creates
      // the stream — an eleventh retry path added later cannot forget to.
      //
      // A resume does NOT merely append, which is the trap: `StoredPart` carries no
      // `step-start`, so convertToModelMessages groups a whole tool loop into ONE
      // assistant + ONE tool message and buildResumeMessages returns exactly three
      // messages for any loop length (measured: 1/4/12/30 exchanges → 3, 3, 3, 3).
      // Any boundary armed past 3 therefore outruns the rebuilt list, `keepLast`
      // goes <= 0, and the brake disengages for the rest of the turn.
      //
      // Cheap, not free: those three messages still carry the whole loop's TOKENS
      // (only the count collapsed — 30 exchanges measured 12.9k chars), so the next
      // measurement is still over the trigger and the cut re-arms at step 1. One
      // unbraked step and one cache transition, not a lost turn. What the collapse
      // does cost is granularity: N calls in ONE message means the pruner, which
      // works per message, sheds the resumed loop's traffic all at once or not at
      // all. Inherent to the missing `step-start`, not to the cut. And that is why
      // `lastStepContextTokens` is deliberately NOT reset alongside it: it is the
      // (i) popover's and the context meter's figure too, so zeroing it would report
      // an empty window on a turn that died of a full one. armPruneBoundary's
      // `stepNumber === 0` guard is what keeps it from arming off that ghost.
      pruneBoundary = 0;
      // The step a stalled attempt left open was billed; the new stream opens its own.
      bankOpenStep();
      // Same invalidation, same reason: a steer's anchor is an index into the list
      // this stream is about to throw away. Dropping the indices (not the steers)
      // makes the next step re-place them at the new tail, so the instruction stays
      // in the prompt across a capability retry, an overflow trim or a stall resume.
      steerAnchors = steerAnchors.map(({ id, text, raw }) => ({ id, text, raw }));
      // The SDK numbers steps from 0 on every new stream; the step-count brake is
      // about the TURN. Offsetting by the steps already finished is what keeps a
      // re-stream from handing back a fresh budget, and keeps a stream started after
      // the brake fired (a stall resume, the continue-once below) on the wrap-up step.
      const stepsBefore = stepCount;
      // Same offset for the output budget: `turnOutputChars` is added up by the stream
      // consumer, which awaits per event and so can still be behind when the SDK asks
      // for the next step — read alone, the brake fired a step late or not at all.
      const outputBefore = turnOutputChars;
      const providerOptions = turnProviderOptions();
      approvedAhead = true;
      return streamText({
        model,
        // prepareStep forces a text answer once a turn runs out of steps, time or
        // tool-output budget, so a long tool loop wraps up instead of hitting a hard
        // ceiling mid-tool — and tells the model so, by APPENDING one instruction to
        // that step only, which leaves every cached prefix intact (see appendWrapUp).
        // Earlier messages are never rewritten for it. EXCEPTION: once a backend has
        // rejected echoed reasoning_content, we DO rewrite messages per-step to
        // fold reasoning into content — the offending echo is an intermediate
        // tool-loop message invisible to modelMessages, so this is the only place
        // to catch it. Breaking the cache is the accepted cost of not 400ing.
        ...(hasTools
          ? {
              tools: tools as never,
              // Progressive disclosure: when deferring, connector tools start
              // hidden (only the eager core + find_tool are active) and prepareStep
              // re-exposes whatever the model has discovered. `undefined` when not
              // deferring = all tools active (the SDK default).
              ...(toolSearch.defer ? { activeTools: toolSearch.activeToolNames() } : {}),
              stopWhen: stepCountIs(MAX_STEPS),
              // Salvage the one malformation that is a formatting slip rather than a wrong
              // request: several tool calls emitted as one set of arguments. Anything else
              // (and any unknown tool) is left to fail, so the model sees its own mistake.
              experimental_repairToolCall: repairToolCall as never,
              prepareStep: async ({ stepNumber, messages, steps }) => {
                // Step 0 starts only once the approved calls run ahead of it are
                // done, and one the SDK never ran (no local execute) streams nothing
                // that would end its pause: release them all here, or a model that
                // then hangs is never caught.
                if (stepNumber === 0) {
                  approvedAhead = false;
                  for (; approvedHeld > 0; approvedHeld--) watchdog.exitTool();
                }
                const base = reasoningStripped ? foldReasoningIntoText(messages) : messages;
                // STEER: instructions the user added while this turn was already
                // running. One cheap read of the task row per step; `steersRead` is
                // the cursor, so each steer is folded in exactly once and every later
                // step re-places it at the SAME absolute index (see injectSteers) —
                // which is what keeps the prompt prefix, and therefore the cache,
                // stable for the rest of the turn.
                const sent = await readSteers(taskId);
                // Folded in order, up to the first message that waits for the next turn
                // (files, too long): nothing after it may overtake it.
                const pending = [...carriedSteers, ...sent.slice(steersRead)];
                const cut = pending.findIndex((s) => s.next);
                const fresh = cut === -1 ? pending : pending.slice(0, cut);
                const fromCarried = Math.min(fresh.length, carriedSteers.length);
                carriedSteers = carriedSteers.slice(fromCarried);
                steersRead += fresh.length - fromCarried;
                if (fresh.length) {
                  // The last call the reply has recorded, which is what puts the row
                  // on the transcript's timeline: parts carry no step boundaries, and
                  // an INDEX into them would be read in the presenter's coordinates,
                  // where a call and its result are one part rather than two — see
                  // ConsumedSteer. `null` = nothing called yet, so the row opens the
                  // rail. Both are recorded; `atStep` is for the logs.
                  let afterToolCallId: string | null = null;
                  for (let i = parts.length - 1; i >= 0; i--) {
                    const p = parts[i];
                    if (p.type === "tool-call") { afterToolCallId = p.id; break; }
                  }
                  for (const f of fresh) {
                    consumedSteers.push({ ...f, atStep: stepNumber, afterToolCallId });
                    tlog.info("steer folded into the running turn", { stepNumber, steerId: f.id });
                  }
                  // "Read": the person's bubble gets its second tick, in its place.
                  void publishTaskEvent(userId, { type: "task:steer", taskId, chatId, messageId: msgId, steers: consumedSteers.slice(-fresh.length) }).catch(() => {});
                }
                if (fresh.length) steerAnchors = [...steerAnchors, ...fresh.map((f) => ({ id: f.id, text: withReplyQuote(f.text, f.replyTo) }))];
                // BACKGROUND JOBS that ended while this turn runs: claimed here (once —
                // the claim is a conditional UPDATE) and placed exactly like a steer,
                // but unframed: it is Capka's notice, not the user's words, and is not
                // recorded on the transcript rail. Never fails the step.
                const ended = await claimFinishedJobs(chatId).catch((e) => {
                  tlog.warn("could not read ended background jobs", { err: errMsg(e) });
                  return [];
                });
                if (ended.length) {
                  // A job's output or a branch's summary is text this turn did not author,
                  // exactly like the notice row dispatchChat marks untrusted.
                  await taint.mark("job_notice");
                  // Ahead of the user messages the prompt ends on, if it ends on any: a
                  // notice landing on the turn a person's message started is background
                  // to that message, and a model answers whatever comes last.
                  steerAnchors = [...steerAnchors, { id: `job:${ended[0].jobId}`, text: jobNoticeText(ended), raw: true,
                    index: base.findLastIndex((m) => m.role !== "user") + 1 }];
                  tlog.info("background job notice folded into the running turn", { stepNumber, jobs: ended.length });
                }
                const steered = injectSteers(base, steerAnchors);
                steerAnchors = steered.steers;
                let msgs = steered.messages;
                // BRIDGE: on a chat-completions transport the image can't ride the
                // view_file tool result, so append the rendered pages as a user
                // message for the one step right after the call (null otherwise, so
                // we don't override `messages` — and break the cache — on every step).
                if (viewFileBridge) {
                  const inject = await buildViewFileInjection(messages, sessionKey, userId);
                  if (inject) msgs = [...msgs, inject];
                }
                // RELIEF: shed the tool traffic this turn accumulated before the cut,
                // armed the first step whose measured prompt crossed the trigger and
                // re-applied at the same absolute index every step after. Everything
                // else in the context machinery works at a turn boundary, so without
                // this a single long tool loop has no brake at all on any provider
                // Anthropic doesn't serve directly. Deliberately before the cache
                // marker below, so the marker lands on the pruned tail.
                if (intraTurnPruneAt) {
                  const next = armPruneBoundary({
                    triggerAt: intraTurnPruneAt, boundary: pruneBoundary,
                    // `base`, not `msgs`: the boundary is an ABSOLUTE index into the
                    // list the SDK rebuilds each step, and the bridge appended above
                    // belongs to ONE step. Measuring the injected list armed the cut
                    // one message deeper than intended for the rest of the stream.
                    // Pruning still runs on `msgs` — that difference is what keeps the
                    // injection itself outside the shed zone.
                    // The measured figure when the provider reports one; a local
                    // estimate when it does not. Without the fallback an endpoint
                    // that rejects `stream_options` leaves this at 0 for the rest of
                    // the connection, so the trigger is never crossed and this whole
                    // brake stays disengaged — on exactly the providers that have no
                    // server-side edit to fall back on either.
                    // Passed SEPARATELY, not collapsed with `||` as they were: the two
                    // figures are trustworthy at different moments, and folding them
                    // hid that. `estimatedTokens` is counted only where it will be
                    // read — walking a long list every step to produce a number that
                    // the reported figure then wins over is a per-step cost for
                    // nothing.
                    lastStepContextTokens,
                    ...(stepNumber === 0 || !lastStepContextTokens
                      ? { estimatedTokens: estimatePromptTokens(base) }
                      : {}),
                    messageCount: base.length, stepNumber, armedEarlier: pruneArmedEarlier,
                  });
                  if (next !== pruneBoundary) {
                    tlog.info("pruning tool traffic mid-turn", {
                      stepNumber, contextTokens: lastStepContextTokens, triggerAt: intraTurnPruneAt,
                      boundaryFrom: pruneBoundary, boundaryTo: next, messages: msgs.length,
                    });
                    pruneBoundary = next;
                    // Only a real advance gets here: a rebuilt history too short to shed
                    // yields a cut at or behind the boundary, so `next` stays equal to it
                    // and the turn is not recorded as having armed.
                    pruneArmedEarlier = true;
                  }
                  // The boundary is an index into `base`, but the pruner takes an
                  // absolute index into the list it is handed, which is `msgs`.
                  // Injections past the cut sit after it and need no adjustment
                  // (which is why the view-file bridge never did), but each steer
                  // anchored at or before it shifts the cut one message earlier in
                  // `msgs` and would otherwise buy back one message of tool traffic.
                  const before = steerAnchors.filter((a) => (a.index ?? 0) <= pruneBoundary).length;
                  msgs = pruneTurnToolTraffic(msgs, pruneBoundary + before);
                }
                // Moving cache breakpoint on the step tail (see markStepTail for why
                // it clones): without it, everything a tool loop appends sits beyond
                // the turn's last breakpoint and is re-billed as fresh input on every
                // step. The namespace is Anthropic's, so other providers ignore this
                // marker — and on OpenAI there is nothing to add: implicit caching is on
                // by default and already places a breakpoint on the latest user or tool
                // message, which is exactly the moving tail hand-rolled here. (GPT-5.6+
                // does expose explicit `prompt_cache_breakpoint` and
                // `prompt_cache_options.ttl`, 1024-token minimum, if that stops holding.)
                msgs = markStepTail(msgs, stepNumber, ephemeral);
                // WRAP-UP: out of steps, time or tool-output budget — this step answers
                // in text, and is told why. After the cache marker, which stays on the
                // history: the instruction belongs to this one request, and nothing
                // will ever read it back from a cache.
                wrapUpStep = wrapUpReason({
                  step: stepsBefore + stepNumber,
                  elapsedFraction: 1 - (deadlineAt - Date.now()) / MAX_TASK_MS,
                  outputChars: Math.max(turnOutputChars, outputBefore
                    + steps.reduce((n, s) => n + s.toolResults.reduce((m, r) => m + outputChars(r.output), 0), 0)),
                });
                if (wrapUpStep) {
                  tlog.info("wrapping up: tools withdrawn for this step", { stepNumber, turnStep: stepsBefore + stepNumber, reason: wrapUpStep });
                  msgs = appendWrapUp(msgs);
                } else {
                  const reminder = planReminder(steps);
                  if (reminder) msgs = [...msgs, { role: "user", content: reminder }];
                }
                // A steer, the view-file bridge or the wrap-up right after another user
                // message (the turn context at step 0, a steer, a resume request) is a run.
                msgs = mergeUserRuns(msgs, provider);
                stepPrompt = msgs;
                return {
                  ...(wrapUpStep ? { toolChoice: "none" as const } : {}),
                  ...(msgs !== messages ? { messages: msgs } : {}),
                  ...(toolSearch.defer ? { activeTools: toolSearch.activeToolNames() } : {}),
                };
              },
            }
          : {}),
        messages: stepPrompt = mergeUserRuns([...systemMessages, ...withTurnContext(modelMessages), ...resumeMessages], provider),
        ...(providerOptions ? { providerOptions: providerOptions as never } : {}),
        // Anthropic states a step's input in message_start, long before the usage
        // `finish-step` carries; only the raw chunk passes it on (see openStep).
        ...(provider === "anthropic" ? { includeRawChunks: true } : {}),
        // Either signal aborts the stream; only `attemptAc` aborts are retryable.
        abortSignal: AbortSignal.any([ac.signal, attemptAc.signal]),
        // Emits ai.streamText / ai.toolCall under the active turn span. Built by
        // telemetryFor, never inline: the SDK treats an omitted recordInputs as
        // `true`, so a hand-written literal is one missing field away from
        // shipping prompts and tool results off-host.
        experimental_telemetry: telemetryFor("capka.turn.llm", { "capka.task.id": taskId }),
      });
    };

    // Results of the approved calls the SDK ran ahead of this continuation's first
    // step, in the form the model reads them — the form a settled turn's history
    // gives them (convertToModelMessages without tools).
    const approvedRuns = new Map<string, ToolResultPart>();
    const recordApprovedRun = (id: string, name: string, output: ToolResultPart["output"]) => {
      if (parts.some((p) => p.type === "tool-call" && p.id === id && p.approval)) {
        approvedRuns.set(id, { type: "tool-result", toolCallId: id, toolName: name, output });
      }
    };
    // Every restart inside a continuation, the stall resume included, re-sends a
    // history that still ends on the approval response, while the result of the call
    // it approved lived only in the attempt being thrown away. The SDK excuses approved
    // ids from its own missing-result check, so the provider got the call with no
    // result and rejected the turn after the write had landed. The recorded result
    // goes into that same tool message, and the SDK skips an approval whose result is
    // already there, so the write does not run again either.
    const settleApprovedRuns = () => {
      const tail = modelMessages.at(-1);
      if (tail?.role !== "tool") return;
      const settled = new Set(tail.content.flatMap((p) => (p.type === "tool-result" ? [p.toolCallId] : [])));
      const missing = [...approvedRuns.values()].filter((r) => !settled.has(r.toolCallId));
      if (missing.length) modelMessages[modelMessages.length - 1] = { ...tail, content: [...tail.content, ...missing] };
    };
    let effectNote: ModelMessage | null = null;
    const carryEffectsIntoRestart = () => {
      if (effectNote) {
        const i = modelMessages.indexOf(effectNote);
        if (i >= 0) modelMessages.splice(i, 1);
        effectNote = null;
      }
      settleApprovedRuns();
      const note = buildRecoveryNote([...inheritedEffects, ...turnEffects]);
      if (!note) return;
      // A user turn, not an assistant prefill: it is state the model must read, and
      // a prefill 400s on modern Anthropic anyway.
      effectNote = { role: "user", content: note };
      // Last, except ahead of an approval still to run: the SDK runs approvals only
      // when their response is the FINAL message, so a note after it left the
      // approved call unrun and its tool call without a result. There it goes right
      // after the last user message instead, before the reply holding the call. Once
      // the call has run (a restart), its result is in the tail and the note goes last.
      const tail = modelMessages.at(-1);
      const answered = new Set(tail?.role === "tool"
        ? tail.content.flatMap((p) => (p.type === "tool-approval-response" ? [p.approvalId] : [])) : []);
      const toRun = modelMessages.some((m) => m.role === "assistant" && typeof m.content !== "string"
        && m.content.some((p) => p.type === "tool-approval-request" && answered.has(p.approvalId)
          && !turnEffects.some((e) => e.id === p.toolCallId)));
      modelMessages.splice(toRun ? modelMessages.findLastIndex((m) => m.role === "user") + 1 : modelMessages.length, 0, effectNote);
      tlog.info("stating what already ran to the next stream", {
        inherited: inheritedEffects.length, effects: turnEffects.length, noteChars: note.length,
      });
    };

    // Stated to the FIRST stream too, not only from discardPartial. A continuation is a
    // fresh turn whose predecessor failed part-way: nothing has restarted, yet the calls
    // it must not repeat are already invisible in the transcript it was handed. A no-op
    // when both ledgers are empty, since buildRecoveryNote returns null. It has to sit
    // ABOVE this line because streamText is invoked eagerly inside makeStream, so an
    // injection after it would reach only the retries.
    carryEffectsIntoRestart();
    streamStarted = true;
    // The SDK runs the calls the user approved inside streamText, ahead of the first
    // step and with no `tool-call` event, so their windows open here or never.
    const pendingApproved = () => {
      const settled = new Set(parts.flatMap((p) => (p.type === "tool-result" || p.type === "tool-error" ? [p.id] : [])));
      return parts.flatMap((p) => (p.type === "tool-call" && p.approval?.approved === true && !settled.has(p.id) ? [p.id] : []));
    };
    for (const id of pendingApproved()) toolStartedAt.set(id, Date.now());
    let result = makeStream();

    // Usage accumulated LIVE from finish-step events — the source of truth.
    // `result.totalUsage` rejects on an aborted stream, so relying on it dropped
    // usage (and skipped billing) on every cancel/break. Per-step usages sum to
    // totalUsage on a clean run and survive an abort (steps emit usage before the
    // `abort` event).
    // input/output/cached drive billing; cacheWrite + reasoning are display-only
    // splits for the (i) popover (reasoning is already part of `output` for cost).
    // liveUsage / orLive / discarded are hoisted to the outer scope (so the catch
    // can reconcile real spend on an abort) — accumulated in place here.
    let hadDiscard = false;
    // Roll the current visible-answer usage into `discarded` when a retry wipes
    // `parts`. Stall/transient resumes KEEP their output, so they don't fold.
    const foldDiscarded = () => {
      bankOpenStep();
      if (liveUsage.input || liveUsage.output || liveUsage.cached || liveUsage.cacheWrite) hadDiscard = true;
      discarded.input += liveUsage.input;
      discarded.output += liveUsage.output;
      discarded.cached += liveUsage.cached;
      // Banked like the rest: the tokens a discarded attempt wrote to the cache were
      // billed, so dropping them here would under-charge the reconciliation below.
      discarded.cacheWrite += liveUsage.cacheWrite;
      discarded.cacheWrite1h += liveUsage.cacheWrite1h;
      // Capture the discarded attempt's real provider cost BEFORE the reset below
      // zeroes it — otherwise this spend is recomputed from the catalog and the
      // provider's authoritative figure is lost. Only meaningful when OpenRouter
      // actually served the attempt (orServed).
      if (orLive.generationId != null || orLive.upstreamProvider != null) {
        discarded.cost += orLive.cost;
        discardedOrServed = true;
      }
      liveUsage.input = 0;
      liveUsage.output = 0;
      liveUsage.cached = 0;
      liveUsage.cacheWrite = 0;
      liveUsage.cacheWrite1h = 0;
      liveUsage.reasoning = 0;
      // The discarded attempt's ending says nothing about the one replacing it. Left
      // standing, a discarded "length" would report the NEXT attempt as cut off even
      // when that one ended cleanly (or died before emitting any step at all).
      lastFinishReason = undefined;
      // The discarded attempt's real cost is now banked in `discarded.cost`; the
      // next attempt re-reports its own. Reset routing too so the popover reflects
      // only the final generation.
      orLive.cost = 0;
      orLive.upstreamProvider = undefined;
      orLive.generationId = undefined;
    };

    const appendText = (delta: string) => {
      const last = parts[parts.length - 1];
      if (last?.type === "text") last.text += delta;
      else parts.push({ type: "text", text: delta });
    };

    const appendReasoning = (delta: string) => {
      const last = parts[parts.length - 1];
      if (last?.type === "reasoning") last.text += delta;
      else parts.push({ type: "reasoning", text: delta });
    };

    // Batch text deltas: one NOTIFY every ~100ms instead of per token, so a
    // long response is a handful of round-trips, not hundreds. Tool events
    // (rarer) publish immediately and flush any buffered text first to keep
    // ordering correct.
    let textBuf = "";
    let reasonBuf = "";
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushReasoning = async () => {
      if (!reasonBuf) return;
      const delta = reasonBuf;
      reasonBuf = "";
      // ++seq synchronously before the await so concurrent flushes stay ordered.
      await publishTaskEvent(userId, { type: "task:reasoning-delta", taskId, chatId, messageId: msgId, delta: hideReasoning ? "" : delta, seq: ++seq });
    };
    const flushText = async () => {
      if (!textBuf) return;
      const delta = textBuf;
      textBuf = "";
      await publishTaskEvent(userId, { type: "task:text-delta", taskId, chatId, messageId: msgId, delta, seq: ++seq });
    };
    // The abort is the moment the turn ends for the person, so it is where the reply is
    // fixed: `parts` minus the deltas still buffered (appended, never published), which
    // are dropped rather than flushed after it. Synchronous, so no event lands between.
    ac.signal.addEventListener("abort", () => {
      partsAtAbort = structuredClone(parts);
      for (const [type, unsent] of [["reasoning", reasonBuf.length], ["text", textBuf.length]] as const) {
        let n = unsent;
        for (let i = partsAtAbort.length - 1; i >= 0 && n > 0; i--) {
          const p = partsAtAbort[i];
          if (p.type !== type) continue;
          const cut = Math.min(n, p.text.length);
          p.text = p.text.slice(0, p.text.length - cut);
          n -= cut;
          if (!p.text) partsAtAbort.splice(i, 1);
        }
      }
      textBuf = "";
      reasonBuf = "";
    }, { once: true });
    // Flush reasoning before text so the live stream keeps the model's order
    // (it reasons, then answers). The persisted `parts` array is the source of
    // truth, so any minor live drift self-heals on the next save.
    const doFlush = async () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      await flushReasoning();
      await flushText();
      // Mirror progress to the outbound channel (Telegram): the full answer so
      // far + the live reasoning, rendered as one animated draft preview.
      // Throttled + coalesced inside the sink, so calling it on every flush is cheap.
      sink.push(getFullText(), getReasoning(), currentStatus && livePlan ? { ...currentStatus, plan: livePlan } : currentStatus);
      // Persist progress so a client resuming mid-stream gets a fresh snapshot
      // (throttled inside saveSnapshot). Runs AFTER the flushes above, so the
      // snapshot's streamSeq covers every delta published this tick.
      await saveSnapshot();
    };
    // Serialize flushes: the timer fires while a previous flush may still be
    // awaiting Postgres, and unchained they'd stack concurrent queries on the
    // shared NOTIFY client without bound when the DB lags (each pending flush
    // pinning its deltas in memory). Chaining caps it at one running + one
    // queued: a flush that hasn't started yet will drain whatever is in the
    // buffers by the time it runs, so further callers just share its promise.
    // The chain itself swallows the failure (one lost NOTIFY must not wedge
    // every later flush); the caller-facing promise still rejects for `await`s.
    let flushChain: Promise<void> = Promise.resolve();
    let queuedFlush: Promise<void> | null = null;
    const flushBuffers = () => {
      if (queuedFlush) return queuedFlush;
      const run = flushChain.then(() => {
        queuedFlush = null; // started — the next caller must queue a fresh one
        return doFlush();
      });
      queuedFlush = run;
      flushChain = run.catch(() => {});
      return run;
    };
    const scheduleFlush = () => {
      if (flushTimer) return;
      flushTimer = setTimeout(() => { flushTimer = null; void flushBuffers(); }, 100);
    };

    // Progressive persistence. WITHOUT this the DB only saved at finish-step, so
    // a single long answer (one step, no tools) sat as `parts: []` in the DB the
    // whole time it streamed — a client resuming mid-stream loaded an empty
    // prefix and saw the reply truncated. Throttled to ~1s, longer for a large
    // snapshot (snapshotIntervalMs), and only ever called off a flush, so a quiet
    // tool run adds no writes.
    //
    // Tool events owe a save too (`owe`), and were each written at once: a call, its
    // result and the step's end were three full-row rewrites per step, the bulk of a
    // tool-heavy turn's writes. Only a suspension, which ends the stream for a human
    // to act on, still writes at once. The rest land within TOOL_SAVE_MS, so steps
    // closer together than that share one write and a reconnecting client never
    // holds a tool card longer than that. Nothing durable waits on them: an executed
    // call is in the effect ledger (recordEffect) before its result is even saved.
    //
    // `content` is NOT written here, only by the finishing write: it sits under
    // idx_messages_content_fts, so every mid-stream write of it re-TOASTed the whole
    // text, re-ran to_tsvector and ruled out a HOT update. Left out of the SET, no
    // indexed column changes. The readers that need a reply still streaming derive it
    // from `parts` instead (messageText in tree.ts: a fork, the title route), and
    // reconcileZombies rebuilds it when it fails a stranded row.
    let lastSaveAt = 0;
    let saveEveryMs = 1000;
    let owed: "soon" | "now" | undefined;
    let owedTimer: ReturnType<typeof setTimeout> | null = null;
    // The last snapshot that LANDED. Set only once the write succeeds, so a failed one
    // is retried by the next save instead of skipped.
    let saved: { json: string; seq: number; steers: number } | undefined;
    // Through the flush chain, so a tool event's save is ordered with the text
    // flushes' instead of racing them onto the row.
    const owe = (when: "soon" | "now") => {
      if (when === "now") { owed = "now"; return flushBuffers(); }
      owed ??= "soon";
      // Promoted to "now" when it fires: a timer can wake a millisecond short of the
      // interval, and a save it then declined would wait for the next event.
      owedTimer ??= setTimeout(() => {
        owedTimer = null;
        // Caught here, not left to the next await: nothing awaits a timer's flush, and
        // the unwritten save is retried by the next one (`saved` did not move).
        if (owed) { owed = "now"; flushBuffers().catch((e) => tlog.warn("owed snapshot save failed", { error: errMsg(e) })); }
      }, Math.max(0, lastSaveAt + TOOL_SAVE_MS - Date.now()));
    };
    const saveSnapshot = async () => {
      // Not on a lost lease, whichever path got here (a timer, the stream's last flush):
      // the row may be another worker's by now, and only the terminal write, which is
      // compare-and-set against the task, may still touch it.
      if (leaseLost) return;
      if (owed !== "now" && Date.now() - lastSaveAt < saveEveryMs) return;
      owed = undefined;
      if (owedTimer) { clearTimeout(owedTimer); owedTimer = null; }
      // Capture parts synchronously (a JSON round-trip, so a token appended
      // during the DB await can't mutate what we persist — and its length is the
      // snapshot size the next interval is scaled by).
      //
      // Consistency trap: `parts` is updated EAGERLY (appendText, per token)
      // while `seq` is bumped LAZILY (at publish/flush). During a flush's publish
      // await, consume can append more tokens — so `parts` here may be AHEAD of
      // `seq`, holding text that hasn't been published yet (it sits in
      // textBuf/reasonBuf). If we saved streamSeq=seq, the client would adopt
      // those un-published tokens from the snapshot AND then apply them again
      // when the next flush finally publishes them → duplicated text on resume.
      // So count the still-buffered runs that WILL publish next (reasoning then
      // text, each one ++seq) and fold them into streamSeq, so those upcoming
      // deltas land at seq <= streamSeq and the client ignores them as covered.
      const partsJson = JSON.stringify(parts);
      const snapSeq = seq + (reasonBuf ? 1 : 0) + (textBuf ? 1 : 0);
      // The row already holds exactly this, streamSeq included, so it already covers
      // every event the write would: the step's end right after a tool result, most
      // often, which changes nothing a snapshot carries.
      if (saved && saved.json === partsJson && saved.seq === snapSeq && saved.steers === consumedSteers.length) return;
      const snapParts = JSON.parse(partsJson) as typeof parts;
      lastSaveAt = Date.now();
      saveEveryMs = snapshotIntervalMs(partsJson.length);
      const steers = consumedSteers.length;
      await db.update(messages).set({
        // Steers ride INSIDE this object, never beside it: the update replaces the
        // row's whole metadata, so a separately-written steer would survive exactly
        // until the next token arrived. Copied, like `parts`, so a steer folded in
        // during the await can't mutate what we persist.
        metadata: { taskId, status: "running", parts: snapParts, streamSeq: snapSeq,
          ...(consumedSteers.length ? { steers: [...consumedSteers] } : {}) },
      }).where(eq(messages.id, msgId));
      saved = { json: partsJson, seq: snapSeq, steers };
      snapshotBytes += Buffer.byteLength(partsJson); // jsonb stores UTF-8, not UTF-16 units
      snapshotWrites += 1;
    };

    // Discard the partial reply before a retry re-streams from scratch
    // (capability/empty-response retries reset `parts`). Tells the client to drop
    // the abandoned attempt and resync, so retry deltas land on a clean slate
    // instead of being appended to the thrown-away text.
    // The ledger's other half: recording an executed call is useless if the restart
    // never reads it. Owned here rather than repeated at each retry, because there
    // are FIVE restart branches and three of them had re-derived nothing at all —
    // a turn could run a write, hit a rejected `reasoning_content` echo on the next
    // step, and start over blind to the write it had just made.
    //
    // Idempotent by identity: a second restart REPLACES its predecessor's note
    // instead of stacking another copy of a list that only grows. It survives the
    // echo branch's `foldReasoningIntoText` rewrite for free — that maps assistant
    // messages and returns every other message unchanged, so this user turn comes
    // back as the same object.

    const discardPartial = async () => {
      // NOT cleared here: `turnEffects`. Everything else in this function is about
      // the abandoned attempt's PRESENTATION — text, timings, tool counts the user
      // never saw land. Executed tool calls are not presentation: they happened,
      // and they stay happened after the attempt is thrown away. Clearing them is
      // what made a restarted turn repeat its writes.
      // Nor the suspended half a continuation loaded, nor the results of the calls it
      // approved: the history still replays that half and the retry sends those results
      // (see settleApprovedRuns), so the SDK will not produce them again. Emptying them
      // here left the stored reply without the approval card, the calls or the write.
      const approvedResults = parts.slice(suspendedParts).filter((p) => "id" in p && approvedRuns.has(p.id));
      parts.length = suspendedParts;
      parts.push(...approvedResults);
      textBuf = "";
      reasonBuf = "";
      resumeMessages = [];
      stitchNextDelta = false;
      // Reset per-attempt metadata too: the discarded attempt's first-token time
      // and tool count must NOT carry into the surviving attempt, or the final
      // "reasoned for …" duration is measured against a thrown-away stream and
      // the "N tools" footer over-counts tools the user never saw land.
      firstTextAt = null;
      toolCount = 0;
      // Same reasoning as the tool count: windows from a thrown-away attempt would
      // credit this turn with files the user never saw it produce. The approved
      // calls' windows stay, like their results.
      toolStartedAt.clear();
      toolWindows = [];
      currentStatus = { kind: "thinking" };
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      // Wiping `parts` is exactly what blinds the next stream to this turn's own
      // writes, so the statement of what already ran goes in at the same moment.
      carryEffectsIntoRestart();
      // The client keeps the kept half too, counted as the presenter draws it: a card
      // per call (its result lands on that card) and a part per non-empty text.
      const keep = parts.slice(0, suspendedParts)
        .filter((p) => p.type === "tool-call" || ((p.type === "text" || p.type === "reasoning") && p.text)).length;
      await publishTaskEvent(userId, { type: "task:reset", taskId, chatId, messageId: msgId, seq: ++seq, keep });
    };

    let retried = false;
    const consume = async () => {
      // Arm the stall watchdog for this attempt: it fires only while we're waiting
      // on the model (paused during local tool runs) and is torn down whatever way
      // the loop ends (clean finish, abort event, or throw). A retry is twice as
      // patient as the first try: the first attempt must fail FAST on a hung
      // gateway, but once we've seen one stall the likelier story is a model that
      // is alive and thinking longer than the base window (a reasoning phase the
      // provider doesn't stream looks identical to silence on the wire), and
      // retrying it with the same window just fails the same way three more times.
      // Doubling once, not per attempt, keeps the worst case (60s + 3×120s) inside
      // MAX_TASK_MS, so an exhausted turn still reports "provider unresponsive"
      // rather than being cut off as a generic timeout.
      watchdog.start(recoveries > 0 ? STREAM_IDLE_MS * 2 : STREAM_IDLE_MS);
      // An approved call the SDK runs ahead of the first step streams no `tool-call`,
      // so the pause that event starts for any other call starts here: an approved
      // write running past the window read as a hung model, and the retry ran it
      // again. Its result, error or denial ends the pause, and step 0 starting ends
      // whatever is left (see prepareStep). Not taken once step 0 has begun: those
      // calls are done.
      approvedHeld = approvedAhead ? pendingApproved().length : 0;
      for (let i = 0; i < approvedHeld; i++) watchdog.enterTool();
      // Each read races the turn's and the attempt's abort. The SDK ends its stream on an
      // abort only once the provider's own read settles, and one that never did kept a
      // stopped turn "running" for good: the read is abandoned instead, never awaited.
      const events = result.fullStream[Symbol.asyncIterator]();
      const signal = AbortSignal.any([ac.signal, attemptAc.signal]);
      const halted = new Promise<undefined>((r) => signal.aborted ? r(undefined) : signal.addEventListener("abort", () => r(undefined), { once: true }));
      try {
      for (;;) {
        const read = events.next();
        read.catch(() => {}); // an abandoned read may reject later, with nothing awaiting it
        const next = await Promise.race([read, halted]);
        if (!next || next.done) break;
        const event = next.value;
        if (ac.signal.aborted) break;
        // A stall (or any abort) ends the stream via an "abort" event — stop
        // pulling at once so the retry path can take over.
        if (attemptAc.signal.aborted) break;
        // Ahead of the idle timer: a raw chunk can be a keep-alive ping, which is no
        // sign of progress.
        if (event.type === "raw") {
          const start = event.rawValue as { type?: string; message?: { usage?: { input_tokens?: number;
            cache_read_input_tokens?: number; cache_creation_input_tokens?: number; cache_creation?: { ephemeral_1h_input_tokens?: number } } } };
          const u = start?.type === "message_start" ? start.message?.usage : undefined;
          if (u && openStep) openStep.input = { fresh: u.input_tokens ?? 0, cached: u.cache_read_input_tokens ?? 0,
            write: u.cache_creation_input_tokens ?? 0, write1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0 };
          continue;
        }
        // Any event means the provider is alive — reset the idle timer.
        watchdog.activity();
        if (event.type === "start-step") openStep = { prompt: stepPrompt, bytes: 0 };
        else if (openStep && (event.type === "text-delta" || event.type === "reasoning-delta" || event.type === "tool-input-delta")) {
          openStep.bytes += Buffer.byteLength(event.type === "tool-input-delta" ? event.delta : event.text);
        }
        switch (event.type) {
          case "reasoning-delta": {
            // Strip NUL at the single point model output enters `parts` (mirrors
            // the tool-result boundary): a NUL in reasoning/text would otherwise
            // ride into the jsonb metadata/text content write and throw
            // ("unsupported Unicode escape sequence"), losing the whole message.
            // Keeps the documented "parts never carry NUL" invariant true for
            // EVERY source, so the DB write, realtime publish, and Telegram sink
            // can all rely on it.
            const text = stripNul(event.text);
            appendReasoning(text);
            // Mark the thinking phase; the live reasoning text itself rides
            // getReasoning() into the sink's <tg-thinking> block (the web stream
            // uses reasonBuf as before).
            currentStatus = { kind: "thinking" };
            reasonBuf += text;
            scheduleFlush();
            break;
          }
          case "text-delta": {
            // First delta after a resume may re-emit the partial's tail — stitch it off.
            let text = stripNul(event.text);
            if (stitchNextDelta) { stitchNextDelta = false; text = stitchOverlap(resumeTail, text); }
            if (!text) break;
            // Answer is flowing — clear the transient "thinking/tool" header.
            if (firstTextAt == null) firstTextAt = Date.now();
            currentStatus = undefined;
            appendText(text);
            textBuf += text;
            scheduleFlush();
            break;
          }
          case "tool-input-start": {
            // The model has begun a tool call but its args haven't streamed in
            // yet. Surface the step at once (a spinner with a generic label) so
            // the user sees what's happening the moment it starts; `tool-call`
            // refines the label once the parsed args arrive. Not persisted — the
            // `tool-call` part below is the durable record.
            // `event.id` is the toolCallId on this chunk type.
            const step = describeStep(stepsT, event.toolName);
            currentStatus = { kind: "tool", label: step.activeLabel };
            await flushBuffers();
            await publishTaskEvent(userId, {
              type: "task:tool-input-start", taskId, chatId, messageId: msgId,
              toolCallId: event.id, toolName: event.toolName, seq: ++seq,
            });
            break;
          }
          case "tool-call": {
            // The plan is bookkeeping about the work, not a step of it: it is not
            // counted in the "N tools" log and does not replace the step on show.
            const isPlan = event.toolName === PLAN_TOOL;
            if (!isPlan) toolCount += 1;
            if ("invalid" in event && event.invalid) invalidCalls.add(event.toolCallId);
            // Strip NUL from the model-generated args before they enter `parts`
            // (a model can emit a literal NUL escape in a JSON string arg, which
            // is valid JSON but breaks the jsonb write). Completes the "parts never
            // carry NUL" invariant across every source.
            const input = stripNul(event.input);
            toolStartedAt.set(event.toolCallId, Date.now());
            if (isPlan) {
              const plan = planSchema.safeParse(input);
              if (plan.success) livePlan = plan.data.steps;
            } else {
              const step = describeStep(stepsT, event.toolName, input);
              currentStatus = { kind: "tool", label: step.activeLabel, detail: step.detail };
            }
            await flushBuffers();
            parts.push({ type: "tool-call", id: event.toolCallId, name: event.toolName, input });
            await publishTaskEvent(userId, {
              type: "task:tool-call", taskId, chatId, messageId: msgId,
              toolCallId: event.toolCallId, toolName: event.toolName, args: input, seq: ++seq,
            });
            // Persist the call while it runs, not only at finish-step: a tool can run
            // for a long time, and a client reconnecting mid-execution must get a
            // snapshot that already includes this step, or it reconciles in a loop
            // until the step ends. Within TOOL_SAVE_MS rather than at once, so a quick
            // call shares the write its result owes.
            owe("soon");
            if (event.toolName === "ask") {
              // No-execute tool → the SDK ends the run without a result. Mark the
              // call awaiting a human answer (mirrors tool-approval-request) so the
              // finalize path finalizes as "awaiting_answer" and the card / Telegram
              // prompt can resume it. Parse defensively — a malformed form still
              // suspends; the card just shows the raw fields.
              const parsed = askFormSchema.safeParse(input);
              const form = (parsed.success ? parsed.data : { fields: [] }) as AskForm;
              const callPart = parts.find((p) => p.type === "tool-call" && p.id === event.toolCallId);
              if (callPart?.type === "tool-call") callPart.answer = { form };
              awaitingAnswer = { toolCallId: event.toolCallId, form };
              await publishTaskEvent(userId, {
                type: "task:ask", taskId, chatId, messageId: msgId,
                toolCallId: event.toolCallId, form, seq: ++seq,
              });
              // At once: the stream ends here for a person to answer.
              await owe("now");
              break;
            }
            // The model is now waiting on OUR tool — pause the stall watchdog so a
            // legitimately slow command (a long sandbox run) isn't mistaken for a
            // hung provider. It resumes on the matching tool-result/tool-error.
            watchdog.enterTool();
            break;
          }
          case "tool-approval-request": {
            // Native human-in-the-loop: the SDK is asking the user to approve this
            // tool call before it runs (see the `manage` tool's needsApproval). The
            // stream will now END without an execute/result — mark the call
            // suspended and record the approvalId so the finalize path finalizes the
            // turn as "awaiting_approval" (not orphaned) and the user's card/button
            // can resume it. `tool-call` already pushed the part just above.
            watchdog.exitTool();
            const tc = event.toolCall;
            // `tool-call` above already pushed the part, but the approval event also
            // carries the full call — so find-or-create, then mark it suspended.
            let call = parts.find((p) => p.type === "tool-call" && p.id === tc.toolCallId);
            if (!call) {
              call = { type: "tool-call", id: tc.toolCallId, name: tc.toolName, input: stripNul(tc.input) };
              parts.push(call);
            }
            if (call.type === "tool-call") call.approval = { id: event.approvalId };
            awaitingApproval = { approvalId: event.approvalId, toolCallId: tc.toolCallId };
            await flushBuffers();
            await publishTaskEvent(userId, {
              type: "task:tool-approval", taskId, chatId, messageId: msgId,
              toolCallId: tc.toolCallId, approvalId: event.approvalId, seq: ++seq,
            });
            // At once: the stream ends here for a person to decide.
            await owe("now");
            break;
          }
          case "tool-result": {
            watchdog.exitTool(); // tool returned — back to waiting on the model
            closeToolWindow(event.toolCallId);
            await flushBuffers();
            // Trust boundary: a tool can return raw binary (e.g. a PNG dumped as
            // `output.content`) whose NUL bytes Postgres rejects in both `jsonb`
            // and `pg_notify`. Strip them once, here, so neither the DB write nor
            // the realtime publish below can choke. See stripNul.
            const output = stripNul(event.output);
            // THE TAINT MARK, and it is here rather than inside `withEffectLedger`
            // because this is the ONLY place the runner sees a result at all — the
            // ledger's wrapper never runs for a provider-executed tool, which has no
            // local `execute` and is returned untouched.
            //
            // Decided PER RESULT from the tool's own registration, not unconditionally:
            // marking everything here would make `untrustedOutput: false` dead code one
            // layer down, which is a stated exception that a second entrance walks past.
            // `rawTools` is the pre-wrap set the runner still holds, so the declaration
            // is readable by name; a tool that is absent from it (provider-executed) has
            // no local execute and is untrusted by definition — a provider-side fetch is
            // not Capka-authored. UNSET is untrusted, which is the whole fail-closed
            // property now that the fold's own predicate is not a second belt.
            if (untrustedOutputOf(rawTools, event.toolName)) await taint.mark("tool_result");
            recordApprovedRun(event.toolCallId, event.toolName,
              typeof output === "string" ? { type: "text", value: output } : { type: "json", value: (output ?? null) as JSONValue });
            parts.push({ type: "tool-result", id: event.toolCallId, name: event.toolName, output });
            turnOutputChars += outputChars(output);
            // Ledger of what this turn has actually DONE — recorded on the result,
            // so it means "ran", not "was asked for". Unlike `parts` it survives a
            // discard, because the emergency context-overflow retry re-streams from
            // settled history and would otherwise restart blind to live side
            // effects. See effect-ledger.
            turnEffects.push({ id: event.toolCallId, name: event.toolName, input: event.input });
            // In memory for a restart inside this process; in the table so a restart
            // in ANOTHER task still sees it. Awaited, because a restart that begins
            // before the write lands starts blind — the one thing this prevents.
            await recordEffect({ messageId: msgId, toolCallId: event.toolCallId, taskId, name: event.toolName, input: event.input });
            // The full output is in `parts` (saved with the snapshot it owes). Over
            // realtime we ship it only if it fits NOTIFY's budget; an oversized
            // body (e.g. a loaded skill) is dropped here so the small state-flip
            // event survives intact — the client backfills the body from the DB.
            const fits = Buffer.byteLength(JSON.stringify(output ?? null)) <= MAX_REALTIME_RESULT_BYTES;
            await publishTaskEvent(userId, {
              type: "task:tool-result", taskId, chatId, messageId: msgId,
              toolCallId: event.toolCallId, result: fits ? output : undefined, seq: ++seq,
            });
            owe("soon");
            break;
          }
          case "tool-error":
            watchdog.exitTool(); // tool failed — back to waiting on the model
            // A failed tool still had its hands on the workspace (a script can
            // write three files and then throw), so its window counts.
            closeToolWindow(event.toolCallId);
            await flushBuffers();
            // Strip NUL like every other string entering `parts`: a tool can throw
            // an error whose message embeds raw binary, which would otherwise break
            // the jsonb metadata write the same way a binary tool-result would.
            const toolErr = stripNul(errMsg(event.error));
            const neverRan = invalidCalls.has(event.toolCallId);
            recordApprovedRun(event.toolCallId, event.toolName, { type: "error-text", value: toolErr });
            parts.push({ type: "tool-error", id: event.toolCallId, name: event.toolName, error: toolErr, ...(neverRan ? { invalid: true } : {}) });
            turnOutputChars += toolErr.length;
            // Ledgered too, and marked failed. Same reason the window counts above:
            // a tool that throws may have written first, so this is the entry a
            // restarted turn most needs — "did this land?" cannot be answered from
            // the transcript and has to be verified.
            if (!invalidCalls.has(event.toolCallId)) {
              turnEffects.push({ id: event.toolCallId, name: event.toolName, input: event.input, failed: true });
              await recordEffect({ messageId: msgId, toolCallId: event.toolCallId, taskId, name: event.toolName, input: event.input, failed: true });
            }
            await publishTaskEvent(userId, {
              type: "task:tool-result", taskId, chatId, messageId: msgId,
              toolCallId: event.toolCallId, result: { error: toolErr }, isError: true, seq: ++seq,
            });
            owe("soon");
            break;
          case "tool-output-denied": {
            // The SDK re-checks each approved call before running it, and denies one
            // whose tool is gone (its connector did not connect) or no longer asks for
            // approval. It emits no result for it, so the row would keep an approved
            // call nothing ran: the card spins and later turns send a bare call. Stored
            // with the result a call that will never run gets (see approveManageForUser).
            // A declined call already has its decision and is left alone.
            const call = parts.find((p) => p.type === "tool-call" && p.id === event.toolCallId);
            if (call?.type !== "tool-call" || call.approval?.approved !== true) break;
            watchdog.exitTool();
            const present = event.toolName in rawTools;
            const reason: NotRunReason = present ? "rule_changed" : "tool_unavailable";
            const output = { status: "error", code: "NOT_RUN", reason, error: present
              ? "Not run. This tool no longer asks for approval, so the approved call was not run. Call it again if it is still needed."
              : "Not run. This tool was not available when the approved call was due to run." };
            await flushBuffers();
            recordApprovedRun(event.toolCallId, event.toolName, { type: "json", value: output });
            parts.push({ type: "tool-result", id: event.toolCallId, name: event.toolName, output });
            await publishTaskEvent(userId, {
              type: "task:tool-result", taskId, chatId, messageId: msgId,
              toolCallId: event.toolCallId, result: output, seq: ++seq,
            });
            owe("soon");
            break;
          }
          case "error":
            streamError = errMsg(event.error);
            streamErrorRaw = event.error;
            // A step refused before it streamed anything was not served.
            if (openStep && !openStep.bytes) openStep = undefined;
            break;
          case "finish-step": {
            // Accumulate this step's usage live, so a later abort/cancel still
            // reports the tokens already billed (see liveUsage).
            openStep = undefined;
            const cached = event.usage.inputTokenDetails?.cacheReadTokens ?? 0;
            lastStepCacheHit = cached + (event.usage.inputTokenDetails?.cacheWriteTokens ?? 0);
            liveUsage.input += event.usage.inputTokenDetails?.noCacheTokens ?? Math.max(0, (event.usage.inputTokens ?? 0) - cached);
            liveUsage.output += event.usage.outputTokens ?? 0;
            liveUsage.cached += cached;
            lastStepContextTokens = event.usage.inputTokens ?? 0;
            // The LAST step's reason is the turn's: intermediate steps of a tool loop
            // all finish as "tool-calls", so only the final assignment survives to say
            // how the turn actually ended.
            lastFinishReason = event.finishReason;
            stepCount++;
            // Generic splits via the AI SDK's normalized usage (every provider):
            // cache WRITE is distinct from read, reasoning is a slice of output.
            liveUsage.cacheWrite += event.usage.inputTokenDetails?.cacheWriteTokens ?? 0;
            liveUsage.reasoning += event.usage.outputTokenDetails?.reasoningTokens ?? 0;
            // Which of those writes were 1-hour ones (the TTL markCacheTail puts on
            // most breakpoints): only Anthropic's raw usage says, and the SDK passes
            // it through untyped. Elsewhere 0 — every write is priced at 5 minutes.
            const anthropicUsage = (event.providerMetadata?.anthropic as
              | { usage?: { cache_creation?: { ephemeral_1h_input_tokens?: number } } }
              | undefined)?.usage;
            liveUsage.cacheWrite1h += anthropicUsage?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
            // OpenRouter reports the REAL charge + the upstream that served this
            // step. `cost` is what OpenRouter billed; when it's 0 the request was
            // BYOK (you pay upstream directly), so fall to the upstream inference
            // cost. The SDK only types a subset of usage-accounting, so read loose.
            const or = (event.providerMetadata?.openrouter ?? undefined) as
              | { provider?: string; usage?: { cost?: number; costDetails?: { upstreamInferenceCost?: number } } }
              | undefined;
            if (or?.usage) {
              orLive.cost += or.usage.cost && or.usage.cost > 0
                ? or.usage.cost
                : or.usage.costDetails?.upstreamInferenceCost ?? 0;
              if (or.provider) orLive.upstreamProvider = or.provider;
            }
            // The OpenRouter generation id (`gen-…`) keys GET /api/v1/generation.
            if (typeof event.response?.id === "string" && event.response.id.startsWith("gen-")) {
              orLive.generationId = event.response.id;
            }
            // Renew the lease BEFORE persisting anything. The renewal is refused
            // once the lease has expired (a GC pause, a frozen event loop, a DB
            // stall longer than LEASE_SECONDS), and by then the zombie reconciler
            // has already declared this turn interrupted and another worker may own
            // the workspace. Writing the snapshot first would put this run's state
            // on a message row it no longer owns — the same two-writers hazard the
            // lease exists to prevent, just one step earlier than the CAS at the
            // end catches it. So: stand down exactly like the monitor does, and let
            // the terminal path report `leaseLost`.
            if (!(await heartbeat(taskId, workerId))) {
              leaseLost = true;
              ac.abort();
              break;
            }
            // Flush buffered text and owe a snapshot (streamSeq + parts), so each step
            // boundary is persisted within TOOL_SAVE_MS whatever the reply's size.
            await flushBuffers();
            owe("soon");
            break;
          }
        }
      }
      // A save still owed lands with this last flush, not on a timer that could fire
      // after the finishing write and put a `running` snapshot back over it.
      if (owed) owed = "now";
      await flushBuffers();
      } catch (e) {
        // A stall aborts THIS attempt's signal. Depending on the SDK that ends the
        // stream via an "abort" event (caught by the break above) OR throws an
        // AbortError here — swallow the latter so the orchestration's `stalled`
        // path can re-stream. Anything else (a real error, or the task-wide `ac`
        // aborting on deadline/cancel) propagates as before.
        if (!(stalled && !ac.signal.aborted)) throw e;
      } finally {
        watchdog.stop();
        // Release the stream however the loop ended, without waiting on it (see above).
        void events.return?.().catch(() => {});
        // Nothing may write the row once the stream is over: a timer's flush landing
        // after the finishing write would put a `running` snapshot back over it. What
        // is still owed is dropped (the finishing write or the next attempt covers
        // it), buffered deltas wait for the next flush, and one in flight finishes.
        owed = undefined;
        if (owedTimer) { clearTimeout(owedTimer); owedTimer = null; }
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        await flushChain;
      }
    };

    // Drop the native image/file parts the model rejected, but leave a text note
    // in their place — the model should KNOW the user attached something and say it
    // can't process it, not answer as if nothing was sent.
    const stripNativeFilesWithNote = () => {
      const lastUser = userMessage(modelMessages, effectNote);
      if (!lastUser || !Array.isArray(lastUser.content)) return;
      const removed = lastUser.content.filter((p) => p.type === "file" || p.type === "image").length;
      lastUser.content = lastUser.content.filter((p) => p.type !== "file" && p.type !== "image");
      if (removed > 0) {
        lastUser.content.push({
          type: "text",
          text: `[The user attached ${removed === 1 ? "a file" : `${removed} files`}, but this model can't process that attachment type. Tell the user you received the attachment but can't read its contents, and help with whatever text was provided.]`,
        });
      }
    };

    // Capability errors can arrive two ways: thrown from the stream, or as a
    // `error` part (streamError) with the iterator finishing normally. Retry the
    // same way for both. Returns true if a retry was launched; the loop below consumes
    // the new stream, so a retry that hits a second limit gets that one's retry too.
    // A new branch MUST set a once-flag before returning true, or the loop never ends.
    const retryOnCapabilityError = async (err: unknown): Promise<boolean> => {
      if (injectedNative && !retried && isModalityUnsupportedError(err)) {
        tlog.info("attachment modality unsupported — retrying with files stripped + note");
        retried = true;
        streamError = undefined;
        await discardPartial();
        stripNativeFilesWithNote();
        // The provider rejected what the catalog claimed it took — fold those
        // modalities into the notice so the user is told to switch models.
        blindModalities = Array.from(new Set([...blindModalities, ...nativeModalities]));
        foldDiscarded();
        result = makeStream();
        return true;
      }
      // MUST be tested before isReasoningUnsupportedError: some backends phrase an
      // out-of-range effort with words that classifier also matches ("Invalid
      // value: 'medium'. Supported values are …"), and dropping reasoning there
      // would silently take away the thinking the user asked for when a legal
      // value was available all along.
      const allowed = useReasoning && !effortNegotiated ? parseAllowedEfforts(err) : null;
      if (allowed) {
        // The model accepts reasoning, just not at this level, and it listed what
        // it does accept. Re-map the SAME intent onto its enum and re-stream —
        // then remember the enum so no later turn (for anyone) pays this retry.
        effortNegotiated = true;
        // Clamp the intent onto the enum first: a model with a single "on" level
        // (Groq's Qwen: none|default) has no value for "deep", and snapping to the
        // nearest level it DOES have keeps the thinking the user asked for instead
        // of dropping it. The UI narrows to these same stops from the next turn.
        const snapped = clampAmount(thinkAmount, availableAmounts(provider, allowed));
        const retryParams = reasoningParams(provider, snapped, allowed, modelId);
        tlog.info("reasoning effort rejected — retrying with the model's own enum", { allowed, thinkAmount, snapped });
        void rememberModelEfforts(modelId, provider, allowed).catch((e) =>
          tlog.warn("could not persist learned reasoning efforts", { error: errMsg(e) }),
        );
        reasoning = retryParams;
        useReasoning = retryParams !== undefined; // no legal value for this stop → think silently
        streamError = undefined;
        await discardPartial();
        foldDiscarded();
        result = makeStream();
        return true;
      }
      if (useReasoning && isReasoningUnsupportedError(err)) {
        // Model can't reason — re-stream without the reasoning knobs. Reset parts
        // defensively so a retry can't duplicate output.
        tlog.info("reasoning unsupported — retrying without it");
        // Remember it, so this costs ONE request per model rather than one per
        // turn — the same bargain the effort-enum branch above makes. Fire and
        // forget: the retry below must not wait on a write, and a failed write
        // only means the next turn re-learns it. Not on `off`: what it sent there is
        // only a low effort (reasoningParams), and a rejection of that says nothing
        // about whether the model can think when asked — remembering it would
        // switch thinking off for everyone who does ask.
        if (thinkAmount !== "off") {
          void rememberModelCannotReason(modelId, provider).catch((e) =>
            tlog.warn("could not persist that the model cannot reason", { error: errMsg(e) }),
          );
        }
        useReasoning = false;
        streamError = undefined;
        await discardPartial();
        foldDiscarded();
        result = makeStream();
        return true;
      }
      if (!reasoningStripped && isReasoningEchoRejectedError(err)) {
        // The backend behind this OpenAI-compatible endpoint (e.g. Cerebras via a
        // LiteLLM proxy) rejects the model's own `reasoning_content` when it's
        // echoed back — the openai-compatible SDK serializes prior reasoning parts
        // as that field unconditionally (vercel/ai#15042). We can't know the
        // backend up front, so flip reasoningStripped and re-stream. Two echo
        // sources, two folds: fold it into content on the historical modelMessages
        // here (covers a no-tool multi-turn chat, which has no tool loop /
        // prepareStep), AND — now that the flag is set — prepareStep folds it on
        // every intermediate tool-loop message going forward. Reasoning is kept as
        // content (Cerebras needs it back, just not as reasoning_content); the
        // DB/UI transcript keeps the original reasoning parts untouched.
        tlog.info("provider rejects reasoning_content echo — retrying with reasoning folded into content");
        reasoningStripped = true;
        streamError = undefined;
        await discardPartial();
        modelMessages = foldReasoningIntoText(modelMessages);
        foldDiscarded();
        result = makeStream();
        return true;
      }
      if (isStreamUsageRejectedError(err) && disableStreamUsage(configId)) {
        // This endpoint refuses `stream_options` — our ask for token counts on the
        // stream (providers/stream-usage.ts). The ask has no bearing on the ANSWER,
        // so re-stream without it rather than failing the user's turn. No rebuilt
        // model: the ask is stripped per request, so this same instance now sends a
        // body the endpoint accepts. The cost is that this turn — and every later
        // one on this connection, until a restart — records no token counts, exactly
        // as it did before we started asking. `disableStreamUsage` returning false
        // is what stops a rejection that survives the retry from looping.
        tlog.info("provider rejects stream_options — retrying without usage reporting");
        streamError = undefined;
        await discardPartial();
        foldDiscarded();
        result = makeStream();
        return true;
      }
      return false;
    };

    // Reactive context-overflow recovery. The proactive budget check compacts
    // BEFORE a turn, but a single huge first message (or a model whose window we
    // couldn't read) can still overrun. We can't summarize our way out — the
    // prefix is already too big to feed the model — so shrink MECHANICALLY: keep
    // only the most recent turns and re-stream. Once, so a still-too-big prompt
    // surfaces the friendly error instead of looping.
    let emergencyTrimmed = false;
    // Whether that trim dropped history rows, not only this turn's own tool traffic.
    let historyTrimmed = false;
    const retryOnContextOverflow = async (err: unknown): Promise<boolean> => {
      if (emergencyTrimmed || !isContextOverflowError(err)) return false;
      // The rejection usually names the real window. Remember it so this
      // overflow is paid once per model: the next turn's budget compacts against
      // the figure the provider just enforced instead of the catalog's (or the
      // default's) guess. Fire and forget, like the reasoning-effort memo above.
      const realWindow = parseContextWindow(err);
      if (realWindow && realWindow !== contextLength) {
        tlog.info("context overflow named the model's window — remembering it", { realWindow, assumed: contextLength });
        void rememberModelContextLength(modelId, provider, realWindow).catch((e) =>
          tlog.warn("could not persist learned context window", { error: errMsg(e) }),
        );
      }
      tlog.info("context overflow — emergency trim + retry", { keepRecent: EMERGENCY_KEEP_RECENT });
      emergencyTrimmed = true;
      streamError = undefined;
      await discardPartial();
      // Trim at the UI-message level — a tool call and its result live together
      // inside one assistant UIMessage there, so a mechanical slice can never
      // split the pair — then rebuild through the SAME safe pipeline the initial
      // build used (sealOrphanToolCalls + convertToModelMessages). Trimming the
      // already-split ModelMessage[] could strand a tool_result whose tool_use
      // was sliced off, which 400s as AI_MissingToolResultsError on the retry —
      // the very failure this path exists to recover from.
      const trimmedUi = trimToRecent(uiMessages, EMERGENCY_KEEP_RECENT);
      historyTrimmed = trimmedUi.length < uiMessages.length;
      modelMessages = await convertToModelMessages(sealOrphanToolCalls(trimmedUi));
      // Fresh objects — re-mark the cache tail, and BEFORE the note below goes on, as
      // at the initial build: the tail is the history's, and the turn context sits
      // between it and the note.
      markCacheTail(modelMessages);
      // Again, because the conversion above REPLACED the list discardPartial had
      // just put the note on. The trim keeps SETTLED turns, so by construction it
      // drops everything this turn did — and this note is the only thing between an
      // overflow and a duplicate create.
      carryEffectsIntoRestart();
      // Re-attach the turn's native files (the trim+reconvert produced fresh
      // model messages, dropping the bytes injected into the original set).
      if (injectedNative && nativeFiles.length) {
        // Same row id as the first injection — missing it here would drop the mark on
        // exactly the turn that overflowed. Monotonic, so the repeat is a no-op.
        await injectNativeFiles(userMessage(modelMessages, effectNote), sessionKey, userId, provider, nativeFiles, replyParentId ?? msgId);
      }
      foldDiscarded();
      result = makeStream();
      return true;
    };

    // Continuation: KEEP `parts`, rebuild the in-progress reply into a user-turn
    // "continue" request (never an assistant prefill — that 400s on modern
    // Anthropic), disable reasoning, arm the seam stitch, and re-stream. Returns
    // false when there's nothing to resume from (caller restarts clean instead).
    const resume = async (): Promise<boolean> => {
      await flushBuffers(); // canonical parts in DB + client before continuing
      // Only this run's own parts: on a continuation the history already ends on the
      // suspended half, and an approved call's result goes into that history's tail,
      // next to the approval, rather than as a result without its call here.
      const msgs = await buildResumeMessages(msgId,
        parts.slice(suspendedParts).filter((p) => !("id" in p && approvedRuns.has(p.id))));
      if (msgs.length === 0) return false;
      settleApprovedRuns();
      resumeTail = getFullText().slice(-500);
      stitchNextDelta = true;
      useReasoning = false; // partial reasoning isn't replayable
      resumeMessages = msgs;
      result = makeStream();
      return true;
    };

    // One attempt = a stream consumed to completion, plus its capability/context
    // retries. A stall (watchdog abort, no throw) or a transient stream error is
    // recovered by CONTINUING from the partial — up to MAX_RECOVERIES — instead of
    // regenerating from scratch. Once exhausted, `stalledOut` surfaces the
    // friendly "provider didn't respond" failure while keeping the partial answer.
    for (;;) {
      stalled = false;
      let transient: unknown;
      try {
        await consume();
        // Provider surfaced the error as a stream event, not a throw.
        if (streamError && !ac.signal.aborted) {
          if (await retryOnCapabilityError(streamError) || await retryOnContextOverflow(streamError)) continue;
          if (isTransientError(streamError)) transient = streamError;
        }
      } catch (e) {
        // A lost ledger write must not be re-read as a provider hiccup: a Postgres
        // blip classifies as `network`, so the transient branch below would
        // re-stream and carry on with an executed call unrecorded — losing the
        // durability this is all for. recordEffect already retried; fail the turn.
        if (e instanceof EffectLedgerError) throw e;
        if (await retryOnCapabilityError(e) || await retryOnContextOverflow(e)) continue;
        if (isTransientError(e)) transient = e;
        else throw e;
      }

      if (ac.signal.aborted) break;
      if (!stalled && transient === undefined) break;
      if (recoveries >= MAX_RECOVERIES) { stalledOut = true; break; }
      recoveries++;

      // Transient errors back off a beat; a stall retries at once (it already
      // burned the 60s idle window). On a successful resume the error must not
      // finalize as a failure.
      if (transient !== undefined) {
        streamError = undefined;
        await new Promise((r) => setTimeout(r, 1000));
        if (ac.signal.aborted) break;
      }
      tlog.info("provider recovery — re-streaming", { attempt: recoveries, max: MAX_RECOVERIES, kind: transient !== undefined ? "transient" : "stall" });

      // Replace the silent pause with a visible "model is slow, retrying". No seq —
      // a notice doesn't mutate the reply, so it must not consume a per-message slot.
      await publishTaskEvent(userId, {
        type: "task:notice", taskId, chatId, messageId: msgId,
        notice: { kind: "retrying", attempt: recoveries, max: MAX_RECOVERIES },
      }).catch((e) => tlog.warn("retry notice publish failed", { err: errMsg(e) }));

      attemptAc = new AbortController(); // fresh signal; the stalled one stays aborted
      // Continue from the partial; if there's nothing to continue, restart clean.
      if (!(await resume())) { await discardPartial(); foldDiscarded(); result = makeStream(); }
    }

    // Retry once if the model produced no content. Skip after a stall-out — the
    // empty parts there mean "provider never spoke", not "model chose silence",
    // and another attempt would just stall again.
    if (!ac.signal.aborted && !streamError && !stalledOut) {
      // Only this run's parts: a continuation's loaded half always holds a tool call,
      // so counting it would never retry an empty continuation reply.
      const hasContent = parts.slice(suspendedParts).some((p) => (p.type === "text" && p.text.trim()) || p.type === "tool-call");
      if (!hasContent) {
        tlog.info("empty response — retrying once");
        await discardPartial();
        foldDiscarded();
        result = makeStream();
        try {
          await consume();
        } catch (retryErr) {
          streamError = errMsg(retryErr);
        }
      }
    }

    // The model stopped because it ran out of output room, not because it was done.
    // Ranked LAST in both chains below: every other condition is a stronger statement
    // about the same turn — a cancel, a lost lease or a provider error explains the
    // short reply better than the length limit does. A suspended turn is excluded
    // outright: it stopped to ask, and its final step is a tool call, not a cut-off.
    const truncated = lastFinishReason === "length" && !awaitingApproval && !awaitingAnswer;
    if (truncated) {
      tlog.warn("model output hit the length limit; the reply is cut off", {
        model: modelId, provider, steps: stepCount,
      });
    }
    // Gemini sometimes writes a function call out as text (`call:default_api:update_plan{…}`)
    // instead of making it: nothing ran, and display strips the line. Logged only, to
    // measure how often — the turn is not treated any differently.
    const leaked = pseudoToolCallNames(
      parts.slice(suspendedParts).map((p) => (p.type === "text" || p.type === "reasoning" ? p.text : "")).join("\n"),
      (name) => name in tools,
    );
    if (leaked.length) tlog.warn("model wrote a tool call as text instead of calling it", { model: modelId, provider, tools: leaked });

    // The model ran its tools and then ended cleanly without writing a single word of
    // reply (seen with Gemini after a search step). The retry above does not catch it —
    // a tool call counts as content there — so the turn used to persist as "completed":
    // steps, no answer, no explanation. Continue once, as a stall recovery would; if
    // there is still nothing, fail with a message that says so. Any text at all counts
    // as a reply, so an answer followed by a trailing memory write is not flagged. Read
    // off `firstTextAt` (this run's, reset with a discarded attempt), not `parts`: a
    // continuation's text merges into the loaded half's last text part. A wrap-up step
    // that came back empty IS continued, and still as a wrap-up: the brakes read the
    // turn's step count, clock and output, none of which a resume resets, so the new
    // stream's first step is forced again and carries the instruction again. A step-cap
    // stop ("tool-calls") is not continued: reaching the cap means the provider already
    // ignored several forced steps, and a new stream's stopWhen would let it ignore a
    // whole cap's worth more. That case, like an empty continue, fails as no_reply —
    // explained, with Continue offered when work was done.
    let noReply = false;
    if (!ac.signal.aborted && !streamError && !stalledOut && !truncated && !awaitingApproval && !awaitingAnswer && firstTextAt == null) {
      tlog.warn("model ended the turn without a reply", { model: modelId, provider, finishReason: lastFinishReason, steps: stepCount });
      if (lastFinishReason !== "tool-calls" && await resume()) {
        try {
          await consume();
        } catch (e) {
          streamError = errMsg(e);
        }
      }
      noReply = !ac.signal.aborted && !streamError && !awaitingApproval && !awaitingAnswer && firstTextAt == null;
    }
    // `parts` is not the whole story: discardPartial drops an attempt's parts when it
    // is thrown away and keeps the executed-call ledger, so a failure right after a
    // restart has writes standing with nothing in parts to show for them.
    //
    // Nor is the in-memory mirror: it only learns of a call when its RESULT arrives, and
    // a tool still running when the deadline fires never produces one. Its write-ahead
    // row is already on disk, so the ledger is the only thing that knows the workspace
    // may have been touched — the same second source the SQL twin needed, on this side.
    // Asked only on a path that will actually form a verdict, because this line runs on
    // every turn; and a failed read answers TRUE, since "you may have work, continue" is
    // the recoverable mistake and "start over" duplicates writes that already landed.
    // Cut to what the person's screen held at Stop (see ShownAt): a failed read keeps
    // what was emitted, which is what a Stop with no screen (Telegram) keeps.
    if (partsAtAbort) parts.splice(0, parts.length, ...cutToShown(partsAtAbort, await shownAtStop(taskId, msgId).catch(() => undefined)));
    const hadEffects = turnEffects.length > 0
      || ((deadlineHit || leaseLost || stalledOut)
          && await loadEffects(msgId).then((r) => r.length > 0, () => true));
    const finalStatus = deadlineHit ? "failed" : leaseLost ? "failed" : ac.signal.aborted ? "cancelled" : (stalledOut || streamError) ? "failed" : (truncated || noReply) ? "failed" : "completed";
    // Map any provider error to a friendly, role-aware shape: users see
    // `error`, admins can expand `errorDetail`. Raw text stays in tasks.error.
    // A stall-out gets its own category (distinct from a clean timeout) so the
    // user is told to retry/switch models rather than "shorten your request" —
    // and a two-way split within it, because a stall that hit mid-work must not
    // advise "try again": regenerating re-runs every tool and rewrites what this
    // turn already wrote. `parts` is what the turn is keeping, so it decides.
    const failure = deadlineHit ? timedOutError(parts, hadEffects) : leaseLost ? interruptedError(parts, hadEffects) : stalledOut ? providerUnresponsiveError(parts, hadEffects) : streamError ? classifyLLMError(streamErrorRaw !== undefined && errMsg(streamErrorRaw) === streamError ? streamErrorRaw : streamError) : truncated ? RESPONSE_TRUNCATED_ERROR : noReply ? noReplyError(parts, hadEffects, lastFinishReason) : undefined;

    // Token usage + cost, computed once. Needed BOTH for the persisted message
    // metadata (so the (i) details survive a reload — elapsedMs and the usage
    // table are otherwise lost to the UI) and for the usage table below. Never
    // fatal: a failure here just omits the numbers from metadata. `inputTokens`
    // is the TOTAL input incl. cached reads, so split it — non-cached at the
    // input rate, cached reads at the discounted rate (avoids double-counting).
    // Usage from the live accumulator (robust to cancel/abort), not result.totalUsage.
    bankOpenStep();
    const usageMeta = liveUsageMeta();
    // Cost, resolved universally with a clear source of truth:
    //   • the provider's REAL charge wins whenever the provider reported one
    //     (OpenRouter served this turn — `orServed`). That figure is authoritative
    //     even when it's 0 (a `:free` model, or a flat-rate subscription gateway):
    //     a real 0 must NOT be overwritten by a catalog estimate.
    //   • otherwise fall back to the catalog price book (every other provider).
    // `costSource` is persisted so the UI can mark an estimate as approximate
    // rather than presenting it as the billed amount.
    // Not when a step was cut short: the gateway's charge covers only the finished
    // steps, so the whole turn is priced from the catalog over the tokens instead.
    const orServed = !usageEstimated && (orLive.generationId != null || orLive.upstreamProvider != null);
    let costMeta: number | null = null;
    let costSource: "provider" | "catalog" | undefined;
    if (orServed) {
      costMeta = orLive.cost;
      costSource = "provider";
    } else if (usageMeta) {
      try {
        costMeta = await costUsd(modelId, {
          inputTokens: usageMeta.input, outputTokens: usageMeta.output, cachedInputTokens: usageMeta.cached,
          // Billed above base input, and NOT part of `usageMeta.input` (the SDK's
          // noCacheTokens excludes them) — so this is the charge, not a duplicate.
          cacheWriteTokens: usageMeta.cacheWrite,
          cacheWrite1hTokens: liveUsage.cacheWrite1h,
        });
        if (costMeta != null) costSource = "catalog";
      } catch (e) {
        tlog.error("cost compute failed", { err: String(e) });
      }
    }

    // Context budget from the LAST step's actual prompt size (cached reads
    // included — the whole prefix occupies the window), NOT usageMeta's sum
    // across every step: a multi-step tool-calling turn re-reads the same
    // growing prefix from cache on each call, so summing would count that
    // prefix once per step and wildly overstate how full the window really is.
    // Drives the compaction trigger below. It used to feed a second consumer — the
    // memory pass rode the hot prefix when the chat was long — but candidate
    // extraction sees one turn, not the conversation, so it makes the same small
    // standalone call either way.
    // A main conversation compacts at a working-set cap, not near its window (see
    // MAIN_COMPACT_AT); the history estimate is what keeps a heavy prefix from tripping it.
    // Not from a step cut short: its prompt size was never measured (see bankOpenStep).
    const budget = usageMeta && lastStepContextTokens
      ? contextBudget({ usedTokens: lastStepContextTokens, modelContextLength: contextLength, adminCap: adminCap || null,
          main: isMain, ...(isMain ? { historyTokens: estimatePromptTokens(modelMessages) } : {}) })
      : undefined;

    // The reasoning/tool phase = start → first answer token (or the whole run if
    // it never produced answer text). Persisted so a reloaded transcript shows
    // the real "reasoned for …" time, not the full turn duration.
    const reasoningMs = (firstTextAt ?? Date.now()) - startedAt;

    // Files this turn changed that the reply never names. Tier one (the paths the
    // model wrote out) is derived client-side from the same text, so only the
    // remainder is persisted — the transcript folds it behind "Also changed".
    //
    // Deliberately fail-soft and last-thing-before-the-write: the workspace may be
    // gone (idle-evicted), the controller may be down, or the listing may time
    // out. None of that is worth failing a finished turn over — the user still
    // gets their answer, just without the secondary file list.
    //
    // A continuation's first half ran in its own windows, which this run's listing
    // cannot see, so its files are carried over — minus any this half's reply now names.
    // The cap is the turn's, not each half's: this half's newest files come first.
    let touchedFiles: string[] | undefined;
    const carried = firstHalf?.touchedFiles ?? [];
    const windows = [...approvedWindows, ...toolWindows];
    if (windows.length > 0 || carried.length > 0) {
      const named = extractWorkspacePaths(getFullText());
      let touched: string[] = [];
      if (windows.length > 0) {
        try {
          const { entries } = await listFiles(sessionKey, ".", userId, WORKSPACE_SCAN_DEPTH, WORKSPACE_SCAN_LIMIT);
          touched = selectTouchedFiles(entries ?? [], windows, named);
        } catch (e) {
          tlog.debug("artifacts.scan_skipped", { err: errMsg(e) });
        }
      }
      const all = [...new Set([...touched, ...carried.filter((p) => !named.includes(p))])].slice(0, MAX_TOUCHED);
      if (all.length > 0) touchedFiles = all;
    }

    // The message row carries the WHOLE turn, which for an approval continuation is
    // this run plus the half that ran before the user clicked. Everything below this
    // point that reports per-RUN facts — the `usage` ledger, the turn span, the log
    // line, the channel footer — deliberately keeps using the un-folded figures.
    const turn = foldTurnHalves(
      { usage: usageMeta, costUsd: costMeta ?? undefined, costSource, durationMs: Date.now() - startedAt, reasoningMs, llmCalls: stepCount },
      prior,
    );

    // The [N] markers this reply carries, resolved against branch + own sources
    // (numbers are branch-unique — see the seed at the path load — so a
    // follow-up may legitimately cite a source a PREVIOUS turn's search
    // produced). The resolved subset is persisted on the message: the web
    // client renders chips/footer per message and cannot see other rows'
    // parts, so a cross-turn citation would otherwise be inert there.
    const turnSourceMap = new Map<number, NumberedSource>();
    for (const s of branchSources) turnSourceMap.set(s.n, s);
    for (const p of parts) {
      if (p.type !== "tool-result") continue;
      for (const s of sourcesFromOutput(p.output) ?? []) turnSourceMap.set(s.n, s);
    }
    const citedLean = turnSourceMap.size
      ? citedSources(getFullText(), [...turnSourceMap.values()]).map(({ n, title, url }) => ({ n, title, url }))
      : [];

    // The quiet verdict, and the ONE place it is decided: the model called
    // `nothing_to_report` AND the turn actually got to the end. A run that failed,
    // was stopped, or suspended for a person has something to say by definition —
    // silencing those is the failure mode this feature must not have.
    const quietReason = finalStatus === "completed" && !awaitingApproval && !awaitingAnswer
      ? quiet.reason
      : undefined;

    const outcomeMeta: MessageMeta = {
        // A suspended turn is NOT done — mark it so the presenter maps the pending
        // tool call to its card state (approval-requested / ask input-available),
        // not an orphan error, and the client blocks the composer until the user
        // decides/answers.
        taskId, status: awaitingApproval ? "awaiting_approval" : awaitingAnswer ? "awaiting_answer" : finalStatus, parts: parts.length > 0 ? parts : undefined,
        ...(failure ? { error: failure.userMessage, errorDetail: failure.adminDetail, errorCategory: failure.category, errorOwned: ownKey } : {}),
        // How long the thinking/tool phase ran, on EVERY outcome — this one is not
        // a tech detail, it's the activity group's own header. A turn that broke
        // after three minutes should still say it thought for three minutes;
        // withholding it left the failed turns in the transcript labelled with a
        // bare "Reasoning", which reads as if nothing had happened at all.
        reasoningMs: turn.reasoningMs,
        // On EVERY outcome, like reasoningMs: a turn the user steered and that then
        // failed still had those words said to it, and the transcript is where the
        // user goes looking for them.
        ...(consumedSteers.length ? { steers: consumedSteers } : {}),
        ...(touchedFiles ? { touchedFiles } : {}),
        ...(citedLean.length ? { citedSources: citedLean } : {}),
        ...(quietReason ? { quiet: { reason: quietReason } } : {}),
        // The reply was written with its tools withdrawn, so the work behind it may
        // be unfinished — the transcript offers Continue. Completed turns only: a
        // failed one already carries its own notice (with Continue where work stands),
        // and a suspended one ended on a question, not a wrap-up.
        ...(wrapUpStep && finalStatus === "completed" && !awaitingApproval && !awaitingAnswer ? { wrapUp: wrapUpStep } : {}),
        // On EVERY outcome, not just the successful ones: a failed turn's message
        // still sits on the path the next turn reads, and this is how that turn
        // learns clearing is already on (see shouldClearToolResults). The mid-turn
        // prune counts: it cut into the history too, and the size it left behind can
        // sit under the trigger, which would build the next turn with every body back.
        ...(toolsCleared || pruneArmedEarlier ? { toolsCleared: true } : {}),
        ...(contextDeep ? { contextDeep: true } : {}),
        // Tech details for the (i) popover. A manual cancel still did real work
        // (it has a model, elapsed time, and billed tokens), so carry them too —
        // otherwise the stopped turn loses its (i) affordance. A failed turn owns
        // the ErrorNotice instead, so it stays excluded.
        ...(finalStatus === "completed" || finalStatus === "cancelled" ? {
          durationMs: turn.durationMs,
          // The reply's own request count, so the popover can account for every call
          // the message caused. Inside the completed/cancelled branch with the rest
          // of the (i) figures: a failed turn owns the ErrorNotice instead.
          ...(turn.llmCalls ? { llmCalls: turn.llmCalls } : {}),
          // The model of the LAST half. One field can't describe two halves that
          // resolved different models, and the later one is what produced the text
          // the user is reading; the cost above is still the sum of both halves,
          // each priced against its own model.
          model: modelId,
          ...(turn.usage ? { usage: turn.usage } : {}),
          ...(turn.costUsd != null ? { costUsd: turn.costUsd } : {}),
          ...(turn.costSource ? { costSource: turn.costSource } : {}),
          // The real upstream that served the turn (OpenRouter routes one model id
          // to many providers) — shown in the (i) popover's route section.
          ...(orLive.upstreamProvider ? { upstreamProvider: orLive.upstreamProvider } : {}),
          // OpenRouter generation id + the config it ran on: together they let the
          // (i) popover lazily fetch this turn's latency + provider chain from
          // GET /api/v1/generation, using the same key the turn was billed to.
          ...(orLive.generationId ? { generationId: orLive.generationId, configId } : {}),
          // Effective window (model ∩ admin cap) so the UI's context meter can
          // show how full the window is: contextTokens / this.
          ...(budget ? { contextWindow: budget.effectiveLimit, contextTokens: lastStepContextTokens } : {}),
        } : {}),
    };

    // Settle the turn's budget hold to the REAL figures BEFORE flipping the task
    // to its terminal status — so a completed task can never be left holding a
    // pending estimate (a crash between the two used to strand the hold until the
    // 30-day window; reconcileZombies' sweep is the backstop, this is the fix).
    // Reuses the split computed above; never throws on its own.
    if (usageMeta) {
      // Real-cost-aware fold of any retried-then-discarded attempts (billing
      // truth), even though the (i) popover above shows only the final one:
      //  • if the provider reported a real charge for a discarded attempt
      //    (discardedOrServed), add that authoritative cost to the final cost —
      //    don't lose it to a catalog recompute;
      //  • otherwise (catalog providers) let recordUsage recompute the cost from
      //    the combined token totals.
      const folded = discardedOrServed
        ? (costMeta ?? 0) + discarded.cost
        : hadDiscard
          ? undefined // recompute from combined tokens below
          : costMeta;
      await reconcileUsage({
        taskId, messageId: msgId, userId, provider, configId, model: modelId, onSharedKey: isShared,
        usage: {
          inputTokens: usageMeta.input + discarded.input,
          outputTokens: usageMeta.output + discarded.output,
          cachedInputTokens: usageMeta.cached + discarded.cached,
          // The fourth billable bucket, and the one the ledger silently lost: the
          // SDK's noCacheTokens EXCLUDES cache writes, so they are in neither
          // `input` nor `cached`. Omitting it here both under-stated the stored
          // token total and — on the catalog-recompute branch below, where
          // `folded` is undefined — re-derived the cost from a bucket short of
          // every write token, undoing the pricing fix for direct providers.
          cacheWriteTokens: (usageMeta.cacheWrite ?? 0) + discarded.cacheWrite,
          cacheWrite1hTokens: liveUsage.cacheWrite1h + discarded.cacheWrite1h,
        },
        costUsd: folded,
      });
      spendSettled = true;
    }

    // Claim the right to say how this turn ended, and write the message with it, in
    // one transaction. Everything after this point is that claim being acted on —
    // the realtime event, the automation streak, the channel push, the follow-up
    // work — so all of it hangs off the same answer.
    // A suspended turn reports nothing yet: its continuation finishes the work and reports.
    const report = branchParent && finalStatus !== "cancelled" && !awaitingApproval && !awaitingAnswer
      ? branchReport(finalStatus === "completed" ? "done" : "failed", finalStatus === "completed" ? getFullText() : failure?.userMessage ?? "")
      : undefined;
    // What the person sent that this turn never took in is written as their own rows in
    // the same commit — see keepInbox and `lateSteerPlan`.
    const steerPlan = lateSteerPlan({ status: finalStatus, suspended: Boolean(awaitingApproval || awaitingAnswer) });
    const inbox = steerPlan.persist
      ? { chatId, platform: payload.origin?.platform ?? "web", carried: carriedSteers, read: steersRead } as Parameters<typeof commitTurnOutcome>[0]["inbox"]
      : undefined;
    const owned = await commitTurnOutcome({
      taskId, workerId, status: finalStatus,
      error: failure?.adminDetail ?? streamError ?? null,
      message: { id: msgId, content: getFullText(), metadata: outcomeMeta },
      report,
      inbox,
    });
    if (!owned) {
      // The zombie reconciler got here first (our lease expired) and has already
      // told the user this turn was interrupted. Its verdict stands: publishing a
      // completed event or pushing the answer to Telegram now would contradict what
      // they were shown, which is the exact flip the CAS exists to prevent. The
      // spend is already settled above — that part is ours either way. An
      // automation's streak goes unrecorded here, same as after a hard crash.
      tlog.warn("turn outcome was already settled elsewhere (lease lost); standing down", { attempted: finalStatus });
      // Say so on the span too, or it would close as the success it never became.
      setTurnOutcome({ status: "failed" as TurnStatus, keyShared: runShared, tools: toolCount, errorCategory: "interrupted" });
      return; // `finally` still releases the hold and closes the MCP clients
    }
    if (payload.automationId) {
      // Outcome accounting must never fail the turn itself. A turn that SUSPENDED
      // for input (approval/ask) is neither a success nor a failure — report it as
      // "suspended" so the streak isn't reset (it didn't succeed) and isn't counted
      // as a failure; the overlap guard, keyed on the run's message state, blocks
      // the next occurrence until the user answers.
      const automationOutcome = awaitingApproval || awaitingAnswer ? "suspended" : finalStatus;
      const { recordAutomationOutcome } = await import("@/lib/automations/runs");
      await recordAutomationOutcome(payload.automationId, automationOutcome, undefined, !!quietReason).catch((e) =>
        tlog.warn("automation outcome accounting failed", { err: String(e) }),
      );
    }
    // Tell the main now rather than on the job watcher's next tick. Best-effort: the row
    // is committed, so the watcher delivers it if this does not.
    if (report && branchParent) void dispatchChat(branchParent).catch((e) => tlog.warn("branch report dispatch failed", { err: errMsg(e) }));
    // The outcome is committed: a realtime hiccup must not drop the epilogue below.
    await publishTaskEvent(userId, { type: "task:finish", taskId, chatId, messageId: msgId, status: finalStatus, ...(failure ? { error: failure.userMessage } : {}) })
      .catch((e) => tlog.warn("task:finish publish failed", { err: errMsg(e) }));

    // FALLBACK: steers this turn never read.
    //
    // A steer is folded in by `prepareStep`, and `prepareStep` runs before a step —
    // so a steer that arrives while the model is writing the LAST step (or during a
    // turn that called no tools at all) reaches no prompt: there is no next step to
    // fold it into. Those are the user's words, the endpoint has already told the
    // client it took them, and silently dropping them is the one outcome this
    // feature cannot have. So they become an ordinary user message, exactly as if
    // the user had sent it the moment the reply landed.
    //
    // Keeping the words and ANSWERING them are two decisions, not one — see
    // `lateSteerPlan` for which terminal status earns which.
    if (steerPlan.persist) {
      try {
        const kept = inbox?.kept;
        if (kept) {
          // `!kept.activated` is the second reason not to answer, and it is not a
          // failure: the person sent their own message in the same breath and took
          // the leaf, so the steer is a sibling branch. A turn queued now would run
          // against the ACTIVE path — their newer message — and answer that instead,
          // duplicating the turn their own send already created. Their send carries
          // the reply; the steer stays reachable through the branch switcher.
          if (!steerPlan.answer || !kept.activated) {
            tlog.info("late steers kept as a message; this turn does not answer them", {
              count: kept.count, status: finalStatus, activated: kept.activated,
            });
          } else {
            // A paid turn the user did not send through the chat route, so it passes
            // the SAME two gates that route does: the per-user flood bucket (same
            // key, so the two share one budget) and the shared-key budget
            // reservation. Without them, a user at their cap could start an extra
            // turn at the end of every reply just by steering.
            const followUpTaskId = nanoid();
            const flood = take(`chat:${userId}`);
            const reservation = flood.ok
              ? await reserveBudget({ userId, taskId: followUpTaskId, onSharedKey: isShared, modelId, provider, configId })
              : null;
            if (!reservation?.allowed) {
              // A refusal costs the user nothing they typed: the message above is
              // already persisted, and their next ordinary send is what surfaces the
              // limit in their own language (the chat route's 429).
              tlog.warn("late steers kept as a message but not answered: gate refused", {
                count: kept.count,
                reason: flood.ok ? `budget:${reservation?.window ?? "unknown"}` : "rate_limited",
              });
            } else {
              // ACCEPTED WINDOW, not a closed one. `kept.activated` is a moment, not
              // a lock: a concurrent send that has inserted its message but not yet
              // moved the leaf lets the CAS above win, and then takes the leaf. This
              // follow-up may therefore run against the newer active path while that
              // send enqueues its own turn, costing one extra paid turn. Closing it
              // needs this enqueue inside the same transaction as the CAS and
              // `chat/route.ts` taking the same per-chat lock — more machinery than a
              // duplicate turn in a race the person has to hit within milliseconds.
              // The two cheap guards that bound it stay: `enqueueTask` coalesces onto
              // an existing queued turn, and the budget reservation above is charged
              // either way.
              let handedOff = false;
              try {
                const { created } = await enqueueTask({
                  id: followUpTaskId, chatId, userId,
                  payload: { requestModel: payload.requestModel, projectId: payload.projectId, origin: payload.origin, ...(kept.attachedFiles.length ? { attachedFiles: kept.attachedFiles } : {}) },
                });
                handedOff = created;
                tlog.info("steers arrived too late to fold in; queued as a follow-up turn", { count: kept.count });
              } finally {
                // A turn that folded into an existing one does not own our hold, and
                // neither does a throw between the reservation and the enqueue —
                // release it, or with no task row to join it to, it holds the user's
                // budget until the orphan-hold sweep an hour later.
                if (!handedOff) await releaseHold(followUpTaskId);
              }
            }
          }
        }
      } catch (e) {
        // Never fail a finished turn over its epilogue — the reply is already
        // delivered and this is recovery of a message, not of the answer.
        tlog.warn("could not keep the late steers", { err: errMsg(e) });
      }
    }
    // One structured line per finished run — the happy path used to leave no
    // trace in the logs (everything went to the DB), so "what happened with
    // task X" wasn't greppable for successful turns.
    tlog[finalStatus === "completed" ? "info" : "warn"]("task finished", {
      status: finalStatus,
      model: modelId,
      durationMs: Date.now() - startedAt,
      toolCount,
      ...(usageMeta ? { usage: usageMeta } : {}),
      ...(hadDiscard ? { discardedUsage: discarded } : {}),
      ...(costMeta != null ? { costUsd: costMeta } : {}),
      ...(streamError ? { error: streamError } : {}),
      // The shape a provider will not tell us, and the reason an opaque 400 used to
      // be undiagnosable: the raw text landed in the DB, but nothing said how deep
      // the turn was when it arrived. On the same record rather than a second one —
      // this line already carries the error, so a separate log would only duplicate.
      contextTokens: lastStepContextTokens,
      messages: modelMessages.length,
      ...(recoveries ? { recoveries } : {}),
      ...(turnOutputChars ? { toolOutputChars: turnOutputChars } : {}),
      ...(wrapUpStep ? { wrapUp: wrapUpStep } : {}),
      ...(snapshotWrites ? { snapshotWrites, snapshotBytes } : {}),
    });
    // Same facts onto the turn span (the worker owns its lifecycle; we only report).
    // Cost is passed but NOT exported by default — the `usage` ledger is the money
    // truth, and a second dollar figure in a tracing backend would be a second
    // answer to the same question (CAPKA_TELEMETRY_COST=true to consolidate there).
    setTurnOutcome({
      status: finalStatus as TurnStatus,
      ...(usageMeta ? { usage: { input: usageMeta.input, output: usageMeta.output, cached: usageMeta.cached, cacheWrite: usageMeta.cacheWrite, reasoning: usageMeta.reasoning } } : {}),
      contextTokens: lastStepContextTokens,
      ...(costMeta != null ? { costUsd: costMeta } : {}),
      ...(costSource ? { costSource } : {}),
      keyShared: runShared,
      tools: toolCount,
      ...(hadDiscard ? { discardedTokens: discarded.input + discarded.output } : {}),
      ...(firstTextAt ? { firstTextMs: firstTextAt - startedAt } : {}),
      modelFinal: modelId,
      steps: stepCount,
      recoveries,
      stalled: stalledEver,
      ...(failure?.category ? { errorCategory: failure.category } : {}),
    });
    // Build the Telegram approval payload (buttons + preview) only on an origin
    // channel — the web card fetches its own preview, so this query is skipped there.
    let telegramApproval: { messageId: string; toolCallId: string; title: string; tool?: string; before: string; after: string; impact?: string; body?: string; items?: string[]; truncated?: boolean } | undefined;
    if (awaitingApproval && origin) {
      // The preview must describe the SAME call the tap will decide. A step can
      // suspend several gated calls at once, and a decision that arrives without a
      // toolCallId resolves to the FIRST undecided one (authed.ts) — so the card is
      // built from that first undecided part, never from the last-suspended scalar,
      // and its id travels in the payload so the callback can pin it explicitly.
      // Review finding (gpt-5.6-sol): a card showing call B must not approve call A.
      const callPart = parts.find(
        (p): p is Extract<StoredPart, { type: "tool-call" }> =>
          p.type === "tool-call" && !!p.approval && p.approval.approved === undefined,
      );
      const input = callPart?.input;
      const toolName = callPart?.name;
      if (callPart && toolName === "manage") {
        const { previewManageForUser } = await import("@/lib/manage/authed");
        // Pass the run's sandbox session so a workspace-path preview reads the real files, and
        // the call id so a preview that resolves a moving target pins what these buttons will
        // show — without it a Telegram approval of a repo install has no review to apply and
        // (correctly, but pointlessly) refuses.
        const pv = await previewManageForUser(userId, input, { sessionKey, toolCallId: callPart.id }).catch(() => null);
        if (pv) telegramApproval = { messageId: msgId, toolCallId: callPart.id, title: pv.title, before: pv.before, after: pv.after, impact: pv.impact, body: pv.body, items: pv.items };
      } else if (callPart && toolName) {
        // A governance-"ask" tool (a connector's tool, or a skill): there is no
        // staged change to diff — show WHAT would run (`tool`, localized into a
        // title by the delivery layer) and the raw arguments behind "Details".
        // The label is the consent headline and tool names come from untrusted MCP
        // servers, so it is flattened to one plain line before it can reach a
        // Markdown surface — no newlines, links, or backticks survive.
        const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
        const rawLabel = mcp ? `${mcp[1]}: ${mcp[2]}`
          : toolName === "skill" && input && typeof input === "object" && typeof (input as { name?: unknown }).name === "string"
            ? (input as { name: string }).name
            : toolName;
        const label = rawLabel.replace(/\s+/g, " ").replace(/[^\p{L}\p{N} ._:/-]/gu, "").slice(0, 120).trim() || "tool";
        let args = "";
        try { args = JSON.stringify(input, null, 2) ?? ""; } catch { /* unserializable input — approve on the label alone */ }
        // A truncated argument list cannot be consented to — a benign prefix could
        // hide a destructive tail. The flag makes the delivery layer withhold the
        // buttons and point at the web card, which always shows the full call.
        const truncated = args.length > 1500;
        if (truncated) args = `${args.slice(0, 1500)} …`;
        telegramApproval = {
          messageId: msgId, toolCallId: callPart.id, title: "", tool: label, before: "", after: "",
          ...(args && args !== "{}" ? { body: args } : {}),
          ...(truncated ? { truncated: true } : {}),
        };
      }
    }
    // A suspended `ask` on an origin channel starts a sequential field-by-field
    // collection there (the web card fills the same role in the browser).
    const telegramAsk = awaitingAnswer && origin
      ? { messageId: msgId, form: awaitingAnswer.form, userId }
      : undefined;
    // The same resolved subset the message metadata carries (`citedLean`) —
    // Telegram appends it as a quoted "Sources:" footer.
    const telegramSources = payload.origin ? citedLean : [];
    try {
      await sink.finish({
        // The whole answer, persisted as one rich message (no bubble fragmentation).
        status: finalStatus, text: getFullText(), reasoning: getReasoning(),
        error: failure?.userMessage, errorDetail: failure?.adminDetail, errorCategory: failure?.category,
        isAdmin: failure ? await resolveIsAdmin() : false,
        toolCount, elapsedMs: Date.now() - startedAt, reasoningMs,
        ...(blindModalities.length ? { blindModalities } : {}),
        // Telegram gets Approve/Reject buttons + the same before→after preview the web
        // card fetches — computed here (only on an origin channel) from the suspended
        // call's input, so the tap resumes the turn instead of applying out-of-band.
        ...(telegramApproval ? { approval: telegramApproval } : {}),
        ...(telegramAsk ? { ask: telegramAsk } : {}),
        ...(telegramSources.length ? { sources: telegramSources } : {}),
        // Nothing worth the owner's attention — the sink sends no message and
        // rings no notification. The web SSE finish below is unchanged: the row
        // exists and the transcript shows it, quietly.
        ...(quietReason ? { quiet: true } : {}),
      });
    } catch (e) {
      // Execution truth is already durable in tasks/messages. An outbound channel
      // outage is a delivery failure, not a model failure, and must never rewrite a
      // completed task to failed via the runner's outer catch.
      tlog.warn("final result delivery failed", {
        platform: payload.origin?.platform ?? "web",
        status: finalStatus,
        err: String(e),
      });
    }
    // Deliver any files the agent created/edited this run to the origin channel
    // (Telegram). Best-effort and only on success — never fail the task over it.
    // A quiet run is excluded for the same reason it sends no message: a file
    // arriving in Telegram is a notification, and it would contradict the one
    // thing the run just said about itself.
    if (finalStatus === "completed" && !awaitingApproval && !awaitingAnswer && !quietReason && payload.origin) {
      try {
        const outFiles = await collectReferencedFiles(sessionKey, userId, getFullText());
        if (outFiles.length) await sink.sendFiles(outFiles);
      } catch (e) {
        tlog.warn("output file delivery failed", { err: String(e) });
      }
    }

    // Mine the finished turn for durable facts (fire-and-forget). Each one lands in
    // the candidate ledger and waits for a person; the agent's own deliberate path is
    // `memory_fact_write`, which since slice 2 writes STRAIGHT to memory rather than to
    // this ledger, so the two no longer land in the same place. Extraction is the
    // after-the-fact sweep for what the agent did not think to save.
    // Gated on a clean completion (like the title): a cancelled/failed
    // turn shouldn't quietly spend tokens mining facts the user may have aborted.
    //
    // What the user said this turn is `userTurnText`, taken off the bundle — the SAME
    // value the write tools locate a quote in (§4.5 rule 1), and deliberately not
    // re-derived here.
    // The old derivation read `modelMessages.findLast(role === "user")`, which is not
    // the transcript: `carryEffectsIntoRestart` inserts the recovery note into it as a
    // user message and nothing takes it out again, so every turn that continued after a
    // part-way failure asked "did the user write these words" about a list of tool names
    // and clamped tool ARGUMENTS — text a fetched page can reach. Two derivations of one
    // concept was the defect; one value with one source is the fix, so nothing here may
    // reconstruct it a third time.
    //
    // Its emptiness has consequences beyond this call and they are all fail-safe: an
    // approval/`ask` continuation answers no user message, so nothing is mined from
    // that half of the turn rather than something being mined from the wrong text.
    // `userSpaceId` is absent exactly when memory is off, so it carries the same
    // gate the capability check does — but both are stated, because the space is
    // what the write actually needs and a widened capability must not silently
    // start writing into a space nobody resolved.
    // `background.factExtraction` sits INSIDE the memory capability, not beside it:
    // the capability decides whether this run has memory at all, the pass decides
    // whether a finished turn is swept for what the agent didn't deliberately save.
    // An operator who wants memory but not a request per turn turns off the pass.
    if (profile.background.factExtraction && profile.capabilities.memory && userSpaceId && finalStatus === "completed" && !awaitingApproval && !awaitingAnswer && userTurnText.trim()) {
      // trackAux: keep the worker's shutdown drain waiting on this fire-and-forget
      // call so a deploy doesn't kill it mid-flight (lost spend / dropped facts).
      void trackAux(extractFacts({
        userSpaceId,
        projectSpaceId,
        // The assistant row this turn is writing — the same id the snapshots use, so
        // every saved fact's origin and evidence point at the message it came from.
        messageId: msgId,
        taskId,
        userText: userTurnText,
        assistantText: getFullText(),
        // §4.5's class computation reads the TURN's fold, and the runner is the only
        // place that holds it: `taint` is per-MESSAGE and seeded from the row, so a
        // resumed continuation carries half 1's marks instead of recomputing false.
        // Read at DISPATCH, exactly as the compaction call below reads it — extraction
        // runs after the reply is delivered and nothing marks the turn after that.
        untrustedIngressSeen: taint.seen(),
        // The module knows nothing about providers or usage accounting; binding
        // model/provider and billing the spend to this turn's key is the call site's
        // job. Labelled "memory" so the aux span says which pass it was.
        generate: async (args) => {
          const on = await auxTarget();
          const { text, finishReason, usage } = await auxGenerate(on.model, on.provider, args, "memory");
          const billable = toTokenUsage(usage);
          if (billable) auxUsageRecorder("memory", on)(billable);
          return { text, finishReason };
        },
      })
        // The notice is a PROJECTION, so nothing here has a list to hand the client — only
        // the news that there is something new to read. Fired after the pass resolves,
        // unconditionally: this call writes nothing when the turn had nothing worth
        // saving, and a reload that finds no writes renders no notice, which is cheaper
        // than a second query here to decide whether to publish.
        .then(() => publishTaskEvent(userId, { type: "chat:memory_saved", chatId, messageId: msgId }))
        .catch((e) => tlog.error("memory extraction failed", { err: String(e) })));
    }

    // Auto-title the chat on its FIRST completed turn. "First turn" = no prior
    // assistant message in the history — a migration-free sentinel for "new chat"
    // that also never clobbers a title the user renamed by hand on a later turn.
    // The slice-of-first-message placeholder set by /api/chat stays visible until
    // this lands, so the sidebar always shows *something* in the meantime.
    //
    // Read off `uiMessages` and NOT `modelMessages`, and excluding the row this task is
    // writing. Both halves matter for the same case: a chat whose first turn goes
    // through an `ask` suspends, and the continuation answers from the SAME assistant
    // row (`replyParentId = resumeMessageId`), which is therefore on the path — so the
    // plain probe read "not the first turn", the first half was skipped by
    // `!awaitingAnswer`, and every later turn was skipped too. Such a chat kept the
    // `/api/chat` placeholder (a 100-char slice of the opening message) forever.
    // `modelMessages` is also the wrong list on its own terms: the emergency trim
    // replaces it with only the most recent turns, which reads as a first turn in a
    // conversation of any depth.
    const isFirstTurn = !uiMessages.some((m) => m.role === "assistant" && m.id !== resumeMessageId);
    if (profile.background.autoTitle && finalStatus === "completed" && !awaitingApproval && !awaitingAnswer && isFirstTurn) {
      void trackAux(
        (async () => {
          // The chat's OWN opening message, not `userTurnText`. These are different
          // questions — "what did the user type this turn" vs "what did this chat open
          // with" — and only the second one has an answer on a continuation, where
          // the payload names no user message and `userTurnText` holds at most the
          // words typed into an answered `ask` (see `run-context.ts`). Sourced from
          // the message ROW because a row survives a continuation; re-deriving it
          // from `modelMessages` is what F1 was and must not come back. Rides
          // idx_messages_chat_role_created. A main conversation is never titled
          // (the UI names it), so the join finds no opening there and the pass stops.
          const [opening] = await db
            .select({ content: messages.content })
            .from(messages)
            // Nor is a branch the agent started: it was named by its brief's title, and
            // its opening message is that brief, not the person.
            .innerJoin(chats, and(eq(chats.id, messages.chatId), eq(chats.kind, "branch"), isNull(chats.parentChatId)))
            .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
            .orderBy(asc(messages.createdAt))
            .limit(1);
          const openingText = opening?.content?.trim();
          if (!openingText) return;
          const on = await auxTarget();
          const title = await generateChatTitle(on.model, on.provider, openingText, getFullText(), auxUsageRecorder("title", on));
          // Settle this pass's accounting BEFORE the event that makes the client
          // re-read the row. `chat:title` is the only signal that a titled turn's
          // background work is done, so publishing ahead of the append means the
          // client fetches the row without it and nothing later corrects that.
          // `allSettled` semantics by hand: a failed write must not skip the title.
          await auxWrites.get("title")?.catch(() => {});
          if (!title) return;
          await db.update(chats).set({ title: stripNul(title) }).where(eq(chats.id, chatId));
          await publishTaskEvent(userId, { type: "chat:title", chatId, title });
        })().catch((e) => tlog.error("chat title generation failed", { err: String(e) })),
      );
    }

    // Compaction. If this turn's INPUT neared the context-window budget, summarize
    // the conversation and write a checkpoint, so the next turn's buildModelContext
    // collapses everything up to it into that summary. Same system+history with the
    // instruction appended as the final user turn (see COMPACTION_INSTRUCTION for
    // what that does and does not buy from the cache). Fire-and-forget like
    // title/memory; gated on a clean completion. `used` counts the FULL input
    // (cached reads included), since the whole prefix occupies the window.
    // A trim that dropped history compacts however small the trimmed prompt measured:
    // without a checkpoint the next turn loads the same history and trims again. One
    // that dropped nothing cut only this turn's own tool traffic, so the budget decides.
    if (profile.background.compaction && finalStatus === "completed" && !awaitingApproval && !awaitingAnswer && budget && (budget.shouldCompact || historyTrimmed)) {
      // `taint.seen()` at the moment compaction is DISPATCHED, not an OR recomputed
      // over `nodes` — that array is block-scoped inside the `if (replyParentId)` above
      // and is not in scope here. It is already the fold over exactly those rows plus
      // this turn's own marks, and it over-approximates in the safe direction: the
      // summary covers this turn too.
      const sourceTrust = taint.seen();
      const prior = compactionsInFlight.get(chatId);
      const job = trackAux(
        (async () => {
          // A turn that overlapped the previous turn's compaction measured a prompt built
          // before that checkpoint existed, so it trips the threshold too. Wait for that
          // job (it never rejects), then skip if its checkpoint landed above this turn:
          // only the splice below re-parents a row, and the next turn already collapses
          // there.
          await prior;
          if (loadedHead) {
            const [row] = await db.select({ parentId: messages.parentId }).from(messages).where(eq(messages.id, loadedHead.id)).limit(1);
            if (row && row.parentId !== loadedHead.parentId) return undefined;
          }
          // The summary must cover THIS reply too: the checkpoint hangs below it, and
          // the next turn drops everything up to the checkpoint — so a reply left out
          // of the summary input is a reply the model never sees again. `modelMessages`
          // ends at the user turn, so rebuild the reply from `parts` (see
          // compactionReply for why its stale tool bodies are cleared).
          const reply = await compactionReply(msgId, parts, consumedSteers, reasoningStripped);
          // A continuation's history already ends at this very row — its first half,
          // and the steers row expandSteers put before it. Replaying the whole reply
          // after them would repeat those tool-call ids and steers, so rebuild the
          // history without both. After an emergency trim too, from the untrimmed
          // view: that retry cut `modelMessages` to the recent turns, and the checkpoint
          // replaces EVERY turn before it, so a summary of the trimmed view would leave
          // the rest with no summary at all. If the whole no longer fits, compactConversation
          // summarizes it in halves, and past that no checkpoint is written. (The rebuild
          // re-sends no native files: their bytes only ever ride the current turn's user
          // message, and every later turn knows the file only through the reply and its
          // reference, so the summary loses nothing those turns would have had.
          // Re-injecting them would add image tokens to the one request that is already
          // over the window.)
          let history = modelMessages;
          if (resumeMessageId || emergencyTrimmed) {
            history = await convertToModelMessages(sealOrphanToolCalls(
              uiMessages.filter((m) => m.id !== msgId && m.id !== `${msgId}:steer`)));
            if (reasoningStripped) history = foldReasoningIntoText(history);
            markCacheTail(history); // fresh objects — re-mark the cache tail
          }
          // `shouldCompact` measured the prompt AFTER the turn shed tool bodies, and the
          // history still carries them — on a provider that clears server-side, and on
          // one we prune for once the mid-turn prune armed (it cuts into the history
          // too). So the request is shed the same way, the edit or the cut, or it replays
          // what the live turn shed and overflows. With the turn's own options, tools and
          // active tools besides, so the request reads the prefix the turn cached.
          return compactConversation(model, systemMessages, mergeUserRuns(compactionInput(history, reply, pruneArmedEarlier), provider), sourceTrust,
            auxUsageRecorder("compaction"), {
              providerOptions: turnProviderOptions(),
              ...(hasTools ? { tools: tools as never, ...(toolSearch.defer ? { activeTools: toolSearch.activeToolNames() } : {}) } : {}),
            }, tlog);
        })()
          .then(async (result) => {
            if (result === undefined) return;
            if (!result) {
              // compactConversation already logged why: an emergency-trimmed turn that cannot
              // compact leaves the chat near the window, so it keeps overflowing.
              if (emergencyTrimmed) tlog.warn("compaction failed after an emergency trim — chat may stay near the context limit");
              return;
            }
            const summary = result.text;
            // Re-entrancy floor: if the summary itself would still trip the
            // compaction threshold, checkpointing it is pointless — the next turn
            // would overflow again and we'd thrash compact→overflow→compact. Bail
            // and let the reactive emergency trim handle it. (~4 chars/token is a
            // deliberately rough estimate; we only need an order-of-magnitude.)
            const estSummaryTokens = Math.ceil(summary.length / 4);
            if (estSummaryTokens >= budget.effectiveLimit * COMPACT_THRESHOLD) {
              tlog.warn("compaction summary still over threshold — skipping checkpoint", {
                estSummaryTokens, effectiveLimit: budget.effectiveLimit, emergencyTrimmed,
              });
              return;
            }
            // Spliced in directly under the reply. applyCompaction is positional
            // (compaction.ts), so a checkpoint there collapses exactly the prefix it
            // summarized on every branch below it: a follow-up sent while the summary ran,
            // a late steer, an edit's branch. The leaf moves only when nothing followed.
            // A reply left with no children (regenerated or edited above) keeps the
            // checkpoint as a dead end, which only ever helps if that branch comes back.
            const checkpointId = nanoid();
            // The latest turns the next ones still read verbatim, the reply included — at
            // most a fifth of the trigger, so they can never trip compaction on their own.
            const keepFrom = recentWindowStart(
              [...pathRows, { id: msgId, role: "assistant", content: "", metadata: { parts }, createdAt: null, platform: null }],
              Math.min(RECENT_KEEP_TOKENS, Math.floor(budget.compactAt / 5)));
            await db.transaction(async (tx) => {
              await tx.insert(messages).values({
                id: checkpointId, chatId, parentId: msgId, role: "assistant", content: "",
                platform: payload.origin?.platform ?? "web",
                metadata: { status: "completed", compaction: { summary: stripNul(summary), summarizedUpTo: msgId, tokensSaved: budget.used, ...(keepFrom ? { keepFrom } : {}),
                  // The newest sources numbered above it, so a turn that reads from here on keeps numbering
                  // past them; capped, since each checkpoint carries the previous one's forward.
                  sources: [...turnSourceMap.values()].sort((a, b) => b.n - a.n).slice(0, 50).map(({ n, title, url }) => ({ n, title, url })) } },
                // The checkpoint IS a message row, so it carries the same column: the OR of
                // the marks of everything its summary replaced. Written in the SAME insert —
                // a checkpoint that existed for even a moment without its mark is a window
                // in which the next turn folds a compacted prompt clean.
                untrustedIngress: result.trust,
              });
              await tx.update(messages).set({ parentId: checkpointId })
                .where(and(eq(messages.chatId, chatId), eq(messages.parentId, msgId), ne(messages.id, checkpointId)));
              await tx.update(chats).set({ activeLeafId: checkpointId })
                .where(and(eq(chats.id, chatId), eq(chats.activeLeafId, msgId)));
            });
            // Tell the client so it reloads: the transcript gains the divider and
            // the context meter re-derives (hides until the next turn measures the
            // collapsed context). Without this the UI only catches up on a manual
            // reload — the compaction looked like nothing happened.
            await publishTaskEvent(userId, { type: "chat:compacted", chatId, messageId: checkpointId });
            tlog.info("conversation compacted", {
              usedTokens: budget.used, effectiveLimit: budget.effectiveLimit, checkpointId,
            });
          })
          .catch((e) => {
            tlog.error("compaction failed", { err: String(e), emergencyTrimmed });
          }),
      );
      compactionsInFlight.set(chatId, job);
      void job.finally(() => { if (compactionsInFlight.get(chatId) === job) compactionsInFlight.delete(chatId); });
    }
  } catch (e) {
    const isAbort = e instanceof Error && e.name === "AbortError" || ac.signal.aborted;
    // Whatever a stream throws once the turn was aborted is the abort's doing, not a fault.
    // A lost lease aborts by throwing — it must NOT read as a clean user cancel.
    const status = isAbort && !deadlineHit && !leaseLost ? "cancelled" : "failed";
    if (partsAtAbort) parts.splice(0, parts.length, ...cutToShown(partsAtAbort, await shownAtStop(taskId, msgId).catch(() => undefined)));
    // Same two sources as the finalize path above, and the same reason: the tool that
    // was mid-flight when this threw is in the ledger and nowhere else. Kept eager-but-
    // guarded rather than folded into a shared helper, because the two paths do not
    // share a scope — and a failed read answers TRUE here for the same asymmetry.
    const hadEffects = turnEffects.length > 0
      || ((deadlineHit || leaseLost)
          && await loadEffects(msgId).then((r) => r.length > 0, () => true));
    const failure = deadlineHit ? timedOutError(parts, hadEffects) : leaseLost ? interruptedError(parts, hadEffects) : isAbort ? undefined
      : e instanceof ProjectDeletedError ? PROJECT_DELETED_ERROR : classifyLLMError(e);
    // This catch swallows the error to finalize gracefully, so the worker's
    // crash log never fires — record it here instead. A clean cancel is info.
    tlog[status === "cancelled" ? "info" : "error"]("task ended", {
      status, elapsedMs: Date.now() - startedAt, toolCount,
      ...(failure ? { error: failure.adminDetail } : { err: String(e) }),
    });
    // Reading the suspended row is what threw: read it again, or the write below
    // replaces it with a failure that has no parts. A second throw leaves it as it is.
    if (resumeMessageId && !firstHalf) {
      const [row] = await db.select({ metadata: messages.metadata }).from(messages).where(eq(messages.id, resumeMessageId)).limit(1);
      firstHalf = (row?.metadata ?? {}) as MessageMeta;
      parts.push(...(firstHalf.parts ?? []));
    }
    // A continuation that failed before its stream started (prepareRun threw: its
    // project was deleted, say) ran none of the calls the user approved.
    if (resumeMessageId && !streamStarted) {
      sealUnrunApprovals(parts, failure?.category ?? "stopped", `Not run. ${failure?.userMessage ?? "The turn was stopped before this approved call ran."}`);
    }
    // A continuation's first half, kept: its steers, files and sources. Not its (i)
    // figures as they were: under this run's model they would read as the whole turn.
    // As on the success path, a failed turn owns the ErrorNotice and carries none,
    // and a cancelled one still did real work, so it shows both halves folded (the
    // ledger below bills this run alone, as it always has). The reasoning time is
    // folded on every outcome, as there: it heads the activity group, not the (i).
    const kept: MessageMeta = { ...firstHalf };
    for (const k of ["usage", "costUsd", "costSource", "durationMs", "llmCalls", "upstreamProvider", "generationId", "configId", "contextWindow", "contextTokens"] as const) delete kept[k];
    const reasoningMs = (firstTextAt ?? Date.now()) - startedAt;
    let figures: MessageMeta = { reasoningMs: foldTurnHalves({ reasoningMs }, firstHalf ?? {}).reasoningMs };
    bankOpenStep();
    if (status === "cancelled") {
      const usage = liveUsageMeta();
      const served = !usageEstimated && (orLive.generationId != null || orLive.upstreamProvider != null);
      const cost = served ? orLive.cost : usage && runModelId
        ? (await costUsd(runModelId, { inputTokens: usage.input, outputTokens: usage.output, cachedInputTokens: usage.cached, cacheWriteTokens: usage.cacheWrite, cacheWrite1hTokens: liveUsage.cacheWrite1h }).catch(() => null)) ?? undefined
        : undefined;
      const turn = foldTurnHalves({
        usage, costUsd: cost, costSource: cost == null ? undefined : served ? "provider" : "catalog",
        durationMs: Date.now() - startedAt, reasoningMs, llmCalls: stepCount || undefined,
      }, firstHalf ?? {});
      figures = {
        ...turn,
        ...(orLive.upstreamProvider ? { upstreamProvider: orLive.upstreamProvider } : {}),
        ...(orLive.generationId ? { generationId: orLive.generationId, configId: runConfigId } : {}),
      };
    }
    const failureMeta: MessageMeta = {
      ...kept,
      ...figures,
      taskId, status, parts: parts.length > 0 ? parts : undefined,
      // Which model failed/was cancelled — without it, model-filtered analytics
      // would silently exclude every failed turn and understate failure rates.
      // Null only when prepareRun threw before a model was ever resolved.
      ...(runModelId ? { model: runModelId } : {}),
      ...(failure ? { error: failure.userMessage, errorDetail: failure.adminDetail, errorCategory: failure.category, errorOwned: ownKey } : {}),
      // On EVERY outcome, as on the success path: the user said these to this turn.
      ...(consumedSteers.length ? { steers: consumedSteers } : {}),
    };
    // Bill the REAL spend already incurred before the abort/throw. A cancel,
    // deadline, lost lease, or thrown provider error can still leave tokens spent
    // on the shared key (live + any discarded-attempt tokens); reconcile it to the
    // hold so the shared key is billed. Before the claim, as on the success path:
    // the spend is ours whoever owns the outcome. When NOTHING was spent (or
    // prepareRun threw before resolving the run), there's no usage to bill — the
    // finally's releaseHold then correctly cancels the untouched hold.
    const spentInput = liveUsage.input + discarded.input;
    const spentOutput = liveUsage.output + discarded.output;
    const spentCached = liveUsage.cached + discarded.cached;
    const spentCacheWrite = liveUsage.cacheWrite + discarded.cacheWrite;
    if (!spendSettled && runModelId && (spentInput || spentOutput || spentCached || spentCacheWrite)) {
      // Prefer the provider's authoritative real charge whenever one was reported
      // (this attempt's orLive, plus any discarded attempts'); else let
      // reconcileUsage recompute from the catalog over the combined tokens.
      const orServed = orLive.generationId != null || orLive.upstreamProvider != null;
      const realCost = !usageEstimated && (orServed || discardedOrServed) ? orLive.cost + discarded.cost : undefined;
      await reconcileUsage({
        taskId, messageId: msgId, userId, provider: runProvider ?? "shared", configId: runConfigId, model: runModelId, onSharedKey: runShared,
        usage: {
          inputTokens: spentInput, outputTokens: spentOutput, cachedInputTokens: spentCached,
          cacheWriteTokens: spentCacheWrite,
          cacheWrite1hTokens: liveUsage.cacheWrite1h + discarded.cacheWrite1h,
        },
        costUsd: realCost,
      }).catch(() => {});
      spendSettled = true;
    }
    // Same single decision as the success path: claim the outcome and write the
    // message together, nothing before the claim. If prepareRun threw before the
    // assistant row existed (provider gone, model removed), there is nothing to
    // UPDATE — the row is INSERTed and the chat's leaf moved to it, inside the same
    // transaction, so the failure is a visible message rather than a silent dead end.
    let owned: boolean;
    const report = status === "failed" ? branchReport("failed", failure?.userMessage ?? "") : undefined;
    // Kept, never answered here: sending the same words back into whatever just broke
    // is not a reply (see `lateSteerPlan`).
    const inbox = lateSteerPlan({ status, suspended: false }).persist
      ? { chatId, platform: payload.origin?.platform ?? "web", carried: carriedSteers, read: steersRead } as Parameters<typeof commitTurnOutcome>[0]["inbox"]
      : undefined;
    try {
      owned = await commitTurnOutcome({
        taskId, workerId, status,
        error: failure?.adminDetail ?? null,
        report,
        inbox,
        message: {
          id: msgId,
          content: getFullText(),
          metadata: failureMeta,
          ...(messageInserted ? {} : {
            insert: {
              chatId,
              parentId: replyParentOf(payload),
              platform: payload.origin?.platform ?? "web",
            },
          }),
        },
      });
    } catch (e) {
      // A throw does NOT prove we don't own the outcome, and it does not prove we do:
      // the COMMIT may have landed with only its response lost, or this session alone
      // may have failed while the reconciler is working fine, or the rollback may be
      // real and nobody owns the turn yet. There is no way to tell them apart here.
      //
      // So this is a deliberate exception to the rule the rest of this file follows,
      // not an application of it: we report a failure WITHOUT confirmed ownership,
      // because this path's whole job is to tell the user something broke and going
      // silent would make the product quiet exactly when it has to speak. What keeps
      // the exception cheap is that every status this path produces is a non-success:
      // the worst case is a failure announced twice, or ahead of the row settling —
      // never the contradicting "interrupted turns into an answer" that the gate on
      // the success path exists to prevent.
      tlog.error("could not confirm ownership of the failure outcome; reporting it anyway", { err: errMsg(e) });
      owned = true;
    }
    if (!owned) {
      tlog.warn("failure outcome was already settled elsewhere (lease lost); standing down", { attempted: status });
      setTurnOutcome({ status: "failed" as TurnStatus, keyShared: runShared, tools: toolCount, errorCategory: "interrupted" });
      return; // `finally` still releases the hold and closes the MCP clients
    }
    await publishTaskEvent(userId, { type: "task:finish", taskId, chatId, messageId: msgId, status, ...(failure ? { error: failure.userMessage } : {}) }).catch(() => {});
    if (report && branchParent) void dispatchChat(branchParent).catch((e) => tlog.warn("branch report dispatch failed", { err: errMsg(e) }));

    if (inbox?.kept) tlog.info("late steers kept as messages after a turn that threw", { count: inbox.kept.count, status });

    // This catch path finalizes the turn WITHOUT rethrowing, so the turn span
    // would otherwise close as "completed". Report the real outcome here.
    setTurnOutcome({
      status: status as TurnStatus,
      keyShared: runShared,
      tools: toolCount,
      ...(runModelId ? { modelFinal: runModelId } : {}),
      ...(failure?.category ? { errorCategory: failure.category } : {}),
    });
    try {
      await sink.finish({
        status, text: getFullText(), error: failure?.userMessage, errorDetail: failure?.adminDetail, errorCategory: failure?.category,
        isAdmin: failure ? await resolveIsAdmin() : false,
        toolCount, elapsedMs: Date.now() - startedAt,
      });
    } catch (deliveryError) {
      // The failure itself is already persisted and published to the web. Keep a
      // secondary channel outage observable without letting it escape the runner.
      tlog.warn("failure result delivery failed", {
        platform: payload.origin?.platform ?? "web",
        status,
        err: String(deliveryError),
      });
    }
  } finally {
    clearTimeout(deadline);
    clearInterval(monitor);
    unlistenCancel();
    // A turn that stood down (lease lost) never reached sink.finish().
    sink.dispose?.();
    // Self-heal the budget hold: a turn that produced real spend (completed, or a
    // failed/cancelled turn that still billed tokens) already reconciled the hold
    // to its real cost above, so this deletes nothing; a turn that spent NOTHING
    // leaves the estimate pending — release it here so it never inflates the
    // budget. A hard process crash skips this; reconcileZombies sweeps those.
    await releaseHold(taskId).catch(() => {});
    await closeMcp?.().catch(() => {});
  }
}
