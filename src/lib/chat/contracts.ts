import { z } from "zod";
import { askFormSchema, askAnswerSchema } from "@/lib/ask/types";
import { THINK_AMOUNTS } from "@/lib/models/thinking";
import { MAX_IMPORT_MESSAGE_CHARS } from "@/lib/import/types";

/** Longest quote a reply keeps. */
export const REPLY_QUOTE_MAX = 600;

// Inbound POST /api/chat body
export const chatRequestSchema = z.object({
  chatId: z.string().optional(),
  model: z.string().optional(),
  // Thinking depth for this chat, in the app's canonical vocabulary (never a
  // provider value — see models/thinking.ts). Sent alongside the message exactly
  // like `model`, and persisted on the chat the same way, so the setting sticks.
  thinkAmount: z.enum(THINK_AMOUNTS).optional(),
  projectId: z.string().optional(),
  // Same per-message ceiling an import clips to. Anything longer belongs in an
  // attached file, where the agent reads it from the workspace instead.
  userMessage: z.string().max(MAX_IMPORT_MESSAGE_CHARS, "This message is too long — attach it as a file instead.").default(""),
  // The client's optimistic user-message id. Persisting the row under this id
  // keeps the React key stable across the optimistic → loaded transition, so the
  // bubble doesn't remount (and visibly flash) when history reloads.
  userMessageId: z.string().optional(),
  // Explicit parent for the NEW message this request creates. The client sends no
  // history — parent linkage and the model's context both come from the DB — so
  // this is the only place it names a node. Semantics:
  //   absent (undefined) → a normal send: the server anchors to the chat's own
  //                        `activeLeafId` (authoritative, from the DB).
  //   string | null      → an edit: the sibling parent the caller computed from
  //                        loaded history (null = editing the first message, so
  //                        the new version is a root sibling).
  //   string             → a regenerate (empty `userMessage`): the user message
  //                        the new reply answers.
  // Either way the server checks the id belongs to this chat before using it.
  parentId: z.string().nullable().optional(),
  attachedFiles: z.array(z.object({ name: z.string().max(1024), type: z.string().max(255) })).max(500).optional(),
  // The bubble this message answers (Stage 4 reply-to). A text snapshot, so it still
  // means something after the quoted bubble is compacted away or regenerated.
  replyTo: z.object({
    messageId: z.string().max(64),
    part: z.number().int().min(0).max(1000).optional(),
    quote: z.string().max(REPLY_QUOTE_MAX * 2).transform((q) => clampQuote(q)),
    from: z.enum(["assistant", "user"]).optional(),
  }).optional(),
});

/** Head and tail of a long quote, so a whole-bubble reply stays compact. */
export function clampQuote(q: string): string {
  const s = q.trim();
  if (s.length <= REPLY_QUOTE_MAX) return s;
  const half = REPLY_QUOTE_MAX / 2 - 1;
  return `${s.slice(0, half).trimEnd()} … ${s.slice(-half).trimStart()}`;
}
export type ReplyTo = { messageId: string; part?: number; quote: string; from?: "assistant" | "user" };

/**
 * How a reply-to reaches the model: a short quoted block INSIDE the person's own
 * message text, in the uncached tail. Always added, even when the quoted text is still
 * in the window: its job is to say WHICH part was meant.
 */
export function withReplyQuote(text: string, replyTo?: ReplyTo | null): string {
  if (!replyTo?.quote) return text;
  const whose = replyTo.from === "user" ? "my own earlier message" : "this part of your earlier message";
  const quoted = replyTo.quote.split("\n").map((l) => `> ${l}`).join("\n");
  return `[Replying to ${whose}:]\n${quoted}\n\n${text}`;
}

// Stored in messages.metadata.parts — the DB representation
export const storedPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("reasoning"), text: z.string() }),
  // `approval` marks a tool call the AI SDK suspended for native human-in-the-loop
  // approval: present with `approved` undefined = awaiting the user; with `approved`
  // set = the user's decision (a matching tool-result appears once an approved call
  // resumes and executes). Absent on ordinary tool calls. See runner + presenter.
  z.object({
    type: z.literal("tool-call"), id: z.string(), name: z.string(), input: z.unknown(),
    approval: z.object({ id: z.string(), approved: z.boolean().optional(), reason: z.string().optional() }).optional(),
    // `answer` marks an `ask` tool call the runner suspended (no-execute) for a
    // human answer: present with `value` undefined = awaiting the user; with
    // `value` set = answered (a matching tool-result appears once the resume
    // runs). Absent on ordinary tool calls. See runner + presenter.
    answer: z.object({ form: askFormSchema, value: askAnswerSchema.optional() }).optional(),
  }),
  z.object({ type: z.literal("tool-result"), id: z.string(), name: z.string(), output: z.unknown() }),
  // `invalid` = the SDK rejected the call before running it (unparseable arguments,
  // unknown tool) and synthesized this error itself. The part is still recorded —
  // dropping it would orphan the call, which is a hard 400 — but nothing may read it
  // as evidence that work happened. See producedWork and its SQL twin.
  z.object({ type: z.literal("tool-error"), id: z.string(), name: z.string(), error: z.string(), invalid: z.boolean().optional() }),
]);
export type StoredPart = z.infer<typeof storedPartSchema>;

/**
 * What an LLM call bought. "turn" is the reply the user asked for; the others are
 * background calls. The `usage` ledger stores this verbatim in its `purpose`
 * column, so cost analytics can separate "what the chat cost" from "what the
 * housekeeping cost" without guessing from the model id.
 *
 * "run_when" is the odd one out and is deliberately excluded from `AuxRecord`
 * below: it is an automation's condition gate, which fires BEFORE a turn exists
 * and often instead of one, so it has a ledger row and no message row to
 * denormalize onto. See src/lib/automations/run-when.ts.
 */
export type LlmPurpose = "turn" | "title" | "memory" | "compaction" | "run_when";

/**
 * A mid-turn instruction the user added while the reply was already streaming —
 * the third way to send a message, next to queueing it behind the turn and
 * stopping the turn to send it now. Stored on `tasks.steers` (append-only) by the
 * steer endpoint and folded into the running turn's next step by the runner.
 *
 * `id` is minted by the CLIENT and travels unchanged: the composer draws the
 * steer on the timeline the instant it is sent, and the same id coming back in
 * the turn's snapshot is what tells it the optimistic row has been replaced by
 * the real one.
 */
export interface Steer {
  id: string;
  text: string;
  /** ISO timestamp of when the user sent it. */
  at: string;
  /** Not folded into this turn: it waits for the next one (files, too long, or a
   *  message behind one that waits). Kept in the same list so the order stays true. */
  next?: true;
  attachedFiles?: { name: string; type: string }[];
  replyTo?: ReplyTo;
}

/** A steer the runner actually folded into the prompt, with where it landed. */
export interface ConsumedSteer extends Steer {
  /** The model step it was folded into — for logs and for reading a turn back. */
  atStep: number;
  /** The last `tool-call` the reply had recorded when this landed, or `null` if it
   *  had not called anything yet. THIS is what places the row on the transcript's
   *  timeline: `parts` carries no step boundaries (a `StoredPart` has no
   *  `step-start`), so `atStep` alone cannot be turned back into a position among
   *  the tool calls the user can see.
   *
   *  An ANCHOR and not an index, because the two ends count in different
   *  coordinates. The runner's `parts` holds a call and its result as two separate
   *  entries and keeps text/reasoning parts it never renders; the presenter folds
   *  each call+result pair into ONE `dynamic-tool` part and drops the empty ones.
   *  So after N tool calls a stored index of ~2N addresses ~N on screen — the row
   *  lands under the wrong step, or past the end of the list entirely. A tool-call
   *  id survives that collapse unchanged, which is the one thing both sides agree
   *  on. */
  afterToolCallId: string | null;
}

/**
 * How a steer reaches the model. Framed rather than passed bare so the model can
 * tell an instruction that arrived MID-TASK from the request it started on — an
 * unframed sentence spliced after a tool result reads as part of the original
 * brief. Shared by the two places a steer is rendered into a prompt: the running
 * turn's own step (see `injectSteers`) and every LATER turn, which replays it out
 * of the message row (see `expandSteers`).
 */
export const steerFrame = (text: string) => `The user added while you were working: ${text}`;

/** Which budget made a step answer in text instead of calling tools. */
export type WrapUpReason = "steps" | "time" | "output";


/** One background call's own accounting, denormalized onto the message row so the
 *  (i) popover needs no JOIN — the same bargain `usage`/`costUsd` make. */
export interface AuxRecord {
  /** The purposes that belong to a MESSAGE. "turn" is the message itself, and
   *  "run_when" never has one (see LlmPurpose) — both are excluded so the
   *  popover's label map stays exhaustive over what it can actually render. */
  purpose: Exclude<LlmPurpose, "turn" | "run_when">;
  input: number;
  output: number;
  cached?: number;
  costUsd?: number;
  /** The model that served it — worth storing because an admin may point background
   *  work at a cheaper model than the conversation's, and then this differs from
   *  `model` below. Omitted when it is the same as the turn's. */
  model?: string;
}

export type MessageMeta = {
  taskId?: string;
  status?: string;
  // Failure shape (role-aware): `error` is the friendly user-facing message,
  // `errorDetail` the raw text admins can expand, `errorCategory` the LLM error
  // class used to pick a localized message. Written by the runner on a failed
  // turn; the presenter forwards all three so the message's ErrorNotice survives
  // a reload with the real error, not a generic placeholder.
  error?: string;
  errorDetail?: string;
  errorCategory?: string;
  /** Whether the failing turn ran on the USER's own provider key. Decides whether
   *  the raw detail is theirs to see, so it has to survive a history reload — it is
   *  written by the runner and read by the message component, and was for a while
   *  neither declared here nor forwarded by the presenter. */
  errorOwned?: boolean;
  parts?: StoredPart[];
  // Highest realtime `seq` reflected in `parts` at the moment this snapshot was
  // persisted. A client that (re)mounts mid-stream seeds its applied-seq from
  // this so resumed deltas reconcile against the snapshot (covered/next/gap)
  // instead of appending onto a stale prefix. Only meaningful while streaming
  // (status:"running"); irrelevant once the turn is finalized.
  streamSeq?: number;
  // Tech details for the (i) popover, captured at finalize (completed turns only).
  // Denormalized copies of the usage table + elapsed time so the UI needs no JOIN
  // and the numbers survive a page reload.
  durationMs?: number;
  // Reasoning/tool phase only (start → first answer token), so the "reasoned
  // for …" label reflects thinking time rather than the whole turn.
  reasoningMs?: number;
  model?: string;
  // `reasoning` is a display-only split (it is already part of `output`).
  // `cacheWrite` is NOT: it is a fourth billable bucket, disjoint from `input`
  // (the SDK's noCacheTokens excludes it) and priced at its own higher rate.
  // Both are present only when non-zero, and are captured generically from the AI
  // SDK's normalized usage, so they work for every provider, not just OpenRouter.
  // `estimated`: a step was cut short (a Stop mid-stream) before the provider
  // reported its usage, so part of these figures, and the cost, are estimates.
  usage?: { input: number; output: number; cached: number; cacheWrite?: number; reasoning?: number; estimated?: boolean };
  // The BACKGROUND calls this turn spawned after its reply was already delivered:
  // the chat title, the memory sweep, the compaction summary. One entry per call
  // that actually ran, so "your message cost three requests" is answerable from the
  // row instead of being folded invisibly into `usage` above.
  //
  // Appended AFTER `commitTurnOutcome` has already written this metadata (these
  // calls outlive the turn — see trackAux), so it is never part of `outcomeMeta`
  // and `foldTurnHalves` must not learn about it: a suspended first half cannot
  // produce any of these (all three are gated on `!awaitingApproval &&
  // !awaitingAnswer`), so there is no earlier half's array to fold in.
  aux?: AuxRecord[];
  // How many requests the REPLY itself took: the AI SDK issues one per step of its
  // tool loop, and a retried attempt's steps count too (the counter is never reset).
  //
  // Not the same thing as the tool-call parts the transcript shows, which is what
  // the popover's "steps" row has always been: two tools called in ONE step are two
  // parts and one request, and a plain answer is no parts and one request. Reading
  // that number as a request count is what this field exists to stop.
  //
  // A FLOOR, not a total. Three kinds of request never reach a finish-step and so
  // are not here: an attempt that died mid-request (a hung gateway, a rejected
  // parameter, a cancel), the AI SDK's own transport retries (maxRetries defaults to
  // 2 and is not surfaced per attempt), and a background pass that failed or
  // reported no usage. Left as a floor rather than corrected by adding `recoveries`,
  // which would double-count every attempt that DID report steps before failing.
  llmCalls?: number;
  costUsd?: number;
  // Where `costUsd` came from: "provider" = the gateway's real billed charge
  // (authoritative, may legitimately be 0 for a free/subscription model),
  // "catalog" = our price-book estimate. Lets the UI mark estimates as approximate.
  costSource?: "provider" | "catalog";
  // The real upstream provider that served this turn (OpenRouter routes one model
  // id across many providers). Shown in the (i) popover's route section.
  upstreamProvider?: string;
  // OpenRouter generation id (`gen-…`) + the provider config it ran on. Together
  // they let the (i) popover lazily fetch this turn's latency + provider chain via
  // GET /api/v1/generation, billed to the same key. OpenRouter turns only.
  generationId?: string;
  configId?: string;
  // Effective context window (model window ∩ admin cap) at this turn. With
  // `usage`, lets the UI render a "context full" meter: (input+cached)/this.
  contextWindow?: number;
  // The LAST LLM call's actual prompt size (that step's input+cached), i.e. the
  // real context size at the end of this turn. `usage.input`/`usage.cached` sum
  // across every step of a multi-step tool-calling turn, so they overstate the
  // window fill once the turn made more than one call — this is the number the
  // "context full" meter should divide by contextWindow, not the turn total.
  contextTokens?: number;
  // Set when this turn's context was built with stale tool-result bodies cleared
  // (providers with no server-side edit of their own). It has to be persisted
  // because clearing shrinks the very measurement that triggers it: without a
  // record, the next turn would read a small `contextTokens`, decide not to
  // clear, and replay every tool body again. See `shouldClearToolResults`.
  toolsCleared?: boolean;
  /** The turn decided this conversation had grown deep enough to shed. Persisted so
   *  the decision is STICKY: shedding makes the next measurement smaller, so a fresh
   *  answer each turn would oscillate and re-shape the prompt every other turn.
   *  Provider-blind, unlike `toolsCleared` — the server-side edits need it too. */
  contextDeep?: boolean;
  // Files the user attached to THIS message — reference metadata only (name +
  // type, no bytes). Same shape as FileRef / chatRequestSchema.attachedFiles.
  // Lets the chat history show what was attached; the bytes live in the sandbox
  // workspace and are fetched lazily by the client (never re-sent to the model).
  attachedFiles?: { name: string; type: string }[];
  // The bubble this user message answers (see chatRequestSchema.replyTo).
  replyTo?: ReplyTo;
  // Workspace files this turn changed that its reply never names — the folded
  // "Also changed" tier under the file tiles. Kept separate from the named ones
  // (which are re-derived from the text, not stored) precisely because a listing
  // has no sense of relevance: it cannot tell `Report.xlsx` from `~$Report.xlsx`.
  // See `selectTouchedFiles` for how a turn's own writes are told apart from a
  // parallel chat's in a shared project workspace.
  touchedFiles?: string[];
  // The numbered sources this reply's [N] markers actually resolved to, written
  // at finalize. Persisted (not re-derived) because numbers are unique across
  // the BRANCH and a follow-up may cite a source a previous turn's search
  // produced — the client renders one message at a time and cannot see other
  // rows' tool parts, so without this snapshot a cross-turn citation would
  // render as inert text.
  citedSources?: { n: number; title: string; url: string }[];
  // Marks this row as a COMPACTION CHECKPOINT — a summary that stands in for
  // every turn up to `summarizedUpTo` when building context for the model. The
  // full history stays in the DB and in the UI transcript (rendered as a
  // divider); only what we feed the model is collapsed. Written by the runner's
  // async compaction step. `tokensSaved` is best-effort, for the UI/analytics.
  // `sources`: every numbered search source above the checkpoint, so the runner, which
  // reads only from the checkpoint on, keeps branch-unique numbering (absent on older rows).
  // `keepFrom`: the first row of the recent turns the model still reads verbatim after
  // the summary (see applyCompaction); absent, the summary alone stands in for them.
  compaction?: { summary: string; summarizedUpTo: string; tokensSaved?: number; sources?: { n: number; title: string; url: string }[]; keepFrom?: string };
  // Mid-turn instructions the user added while this reply was streaming, in the
  // order the turn folded them in. Written by the SAME snapshot that writes
  // `parts` — this whole object replaces the row's metadata on every save, so a
  // steer appended separately would be erased by the next token that arrives.
  steers?: ConsumedSteer[];
  // This turn was an automation run that deliberately said nothing: the agent
  // called `nothing_to_report`, and `reason` is the one line it gave. Present
  // only on a COMPLETED quiet run, and it is what makes the row quiet everywhere
  // downstream — the unread predicate skips it, Telegram sends nothing, and the
  // transcript renders a muted row instead of a bubble. The reply text is still
  // stored: a monitor's owner must be able to see that it ran.
  quiet?: { reason: string };
  // On a `platform: "job"` user-role row only: Capka's notice that background jobs
  // ended (src/lib/tasks/background-jobs.ts). The transcript draws a muted line, not
  // a bubble the person said; `outcome` is the one that most needs their attention.
  // "branch": every row in it is a report from a branch this chat's agent started
  // (start_branch); the branch's card in the transcript is the surface for it.
  // `branches`: the branch chats among them, which the transcript links above the report.
  jobNotice?: { outcome: "done" | "lost" | "unwatched" | "branch"; count: number; branches?: { id: string; title: string; state?: "done" | "failed" }[] };
  /** On a `platform: "automation"` user row: the automation that fired it (runs.ts). */
  automation?: { id: string; title: string; via: "schedule" | "manual" | "webhook" };
  // This COMPLETED turn ended on a wrap-up step: it ran out of steps, time or tool
  // output, had its tools withdrawn, and was told to say what is done and what is
  // left (see wrapUpReason). The reply stands, but the work may not be finished, so
  // the transcript offers Continue under it. Absent on every other turn.
  wrapUp?: WrapUpReason;
  // Legacy format
  toolCalls?: { id: string; name: string; input: unknown }[];
  toolResults?: { id: string; name: string; output: unknown }[];
};
