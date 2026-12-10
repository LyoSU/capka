import { realtime } from "@/lib/realtime";

/**
 * Every event delivered to a user's realtime channel (`user:<id>`), consumed by
 * the SSE bridge in `useBackgroundChat`. This union is the single contract
 * between publishers (runner, worker, Telegram bot) and the client — publish
 * through `publishTaskEvent` so TypeScript enforces the shape and the literals
 * can never silently drift from what the client switches on.
 */
// `seq` is a per-message monotonic counter the runner stamps on every event
// that mutates (or finalizes) the assistant reply. It lets a client that
// (re)mounts mid-stream tell whether a delta is already covered by the persisted
// snapshot (`metadata.streamSeq`), is the next contiguous one, or sits past a
// gap — so resumed streams reconcile instead of appending onto a stale prefix
// and showing a truncated reply. Optional: legacy/non-runner publishers
// (Telegram bot, `new_message`) omit it and the client applies them as before.
export type TaskEvent =
  | { type: "task:start"; taskId: string; chatId: string; messageId: string; seq?: number }
  | { type: "task:text-delta"; taskId: string; chatId: string; messageId: string; delta: string; seq?: number }
  | { type: "task:reasoning-delta"; taskId: string; chatId: string; messageId: string; delta: string; seq?: number }
  // Fired the instant the model STARTS emitting a tool call — before its
  // arguments have streamed in. Lets the UI surface the step (a spinner with a
  // generic label) immediately, then refine it once `task:tool-call` carries the
  // parsed args. Purely a liveness affordance: nothing is persisted for it.
  | { type: "task:tool-input-start"; taskId: string; chatId: string; messageId: string; toolCallId: string; toolName: string; seq?: number }
  | { type: "task:tool-call"; taskId: string; chatId: string; messageId: string; toolCallId: string; toolName: string; args: unknown; seq?: number }
  // isError marks a genuine tool failure (the AI SDK tool-error event). The
  // result shape alone can't be trusted — successful tools like read_file return
  // an `error: null` field, which the client must NOT read as a failure.
  | { type: "task:tool-result"; taskId: string; chatId: string; messageId: string; toolCallId: string; result: unknown; isError?: boolean; seq?: number }
  // The SDK suspended a tool call for native human-in-the-loop approval — flip
  // the live tool part to "approval-requested" so the card shows Approve/Reject
  // and the composer blocks. The reconnect/reload path re-derives the same state
  // from the persisted `approval` marker (see presenter), so this is the live-only
  // fast path; `approvalId` ties the decision back to the SDK's request.
  | { type: "task:tool-approval"; taskId: string; chatId: string; messageId: string; toolCallId: string; approvalId: string; seq?: number }
  // The runner suspended a no-execute `ask` tool call (or an MCP server elicited)
  // — surface the question card and block the composer. `form` is the AskForm to
  // render; `toolCallId` ties the answer back (an `elicit:<id>` prefix marks a
  // block-and-poll MCP elicitation, whose answer routes to the row writer). The
  // reload path re-derives an ask card from the persisted `answer` marker (see
  // presenter); this is the live-only fast path.
  | { type: "task:ask"; taskId: string; chatId: string; messageId: string; toolCallId: string; form: import("@/lib/ask/types").AskForm; seq?: number }
  // A retry inside the runner threw away the partial reply. The client must DISCARD
  // the streamed parts for this message past the first `keep` and resync its
  // applied-seq, so retry deltas land on a clean slate instead of being appended to
  // the abandoned attempt. `keep` is the suspended half an approval/`ask`
  // continuation loaded, which the retry does not throw away. Absent from a runner
  // older than the field, which kept nothing.
  | { type: "task:reset"; taskId: string; chatId: string; messageId: string; seq: number; keep?: number }
  // A transient, non-persisted heads-up about the run itself (not the reply
  // content). Lets the UI replace a silent pause with a calm sentence instead of
  // leaving the user wondering whether anything is happening:
  //  - `retrying` — the provider stalled and we're re-streaming.
  //  - `phase`    — which part of the setup the turn is currently in, for the
  //    stretches that produce no content at all. `preparing` covers resolving
  //    the model and connecting the tools/connectors (it precedes task:start, so
  //    that whole wait was previously unattributed); `sandbox` covers building
  //    the container, which is the single longest unexplained pause in the
  //    product. `null` means that phase is over. NOT persisted and NOT replayed:
  //    a client joining mid-turn simply falls back to the generic "Thinking…".
  | { type: "task:notice"; taskId: string; chatId: string; messageId: string; notice: { kind: "retrying"; attempt: number; max: number } | { kind: "phase"; phase: "preparing" | "sandbox" | null }; seq?: number }
  // Messages the person sent mid-turn that the turn just took in (folded at a step):
  // their bubbles get "read" and settle at their anchor. Unsequenced: merged by id.
  | { type: "task:steer"; taskId: string; chatId: string; messageId: string; steers: import("@/lib/chat/contracts").ConsumedSteer[] }
  // messageId is absent when a task fails/cancels before an assistant message exists.
  | { type: "task:finish"; taskId: string; chatId: string; messageId?: string; status: string; error?: string; seq?: number }
  // A freshly-generated title for a new chat, pushed once after its first turn
  // so the sidebar can swap the placeholder in place (and animate) without a refetch.
  | { type: "chat:title"; chatId: string; title: string }
  // A compaction checkpoint was written — the client reloads so the transcript
  // shows the divider and the context meter re-derives (it hides until the next
  // turn reports the post-compaction size).
  | { type: "chat:compacted"; chatId: string; messageId: string }
  // Post-turn extraction saved something to memory. It exists because that pass runs
  // AFTER `task:finish` — it is a fire-and-forget aux model call, deliberately, so the
  // reply is not held behind it — and the client reloads on finish. Without this event the
  // "saved to memory" notice would be correct and simply invisible until the next reload,
  // which is the shipped-but-inert failure this repo has already paid for twice. The
  // notice's data is a projection, so the event carries no payload beyond the message:
  // there is nothing to keep in step, only a read to redo.
  | { type: "chat:memory_saved"; chatId: string; messageId: string }
  | { type: "new_message"; chatId: string };

/** The per-user realtime channel name. Centralized so it never drifts. */
export function userChannel(userId: string): string {
  return `user:${userId}`;
}

/** Publish a typed event to a user's channel. */
export function publishTaskEvent(userId: string, event: TaskEvent): Promise<void> {
  return realtime.publish(userChannel(userId), event);
}
