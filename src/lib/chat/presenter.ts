import { steerFrame, withReplyQuote, type StoredPart, type MessageMeta } from "./contracts";
import type { TurnWrite } from "@/lib/vault/turn-writes";
import { INTERRUPTED_TOOL_RESULT, UNDECIDED_APPROVAL_REASON } from "./tool-results";

/**
 * Convert DB message rows to UI message format.
 *
 * `memoryWrites` is what a turn saved to memory, keyed by message id — a PROJECTION the
 * caller reads (see `readTurnWrites`), not a field on the row. It is a second parameter
 * rather than a column on the row shape because most callers of this function are not the
 * web chat: the runner builds the model's own view through it, `share/[token]` renders
 * somebody else's conversation, and Telegram has no notice to render. A row shape carrying
 * the field would make every one of them either supply it or explain why not, and the
 * share page supplying it would be a real leak rather than an omission. Omitted, no
 * message carries the metadata and nothing is rendered.
 */
/**
 * Make a turn's steers visible to EVERY LATER turn.
 *
 * A steer is stored on the assistant row it interrupted, so replaying the history
 * verbatim hands the model the reply without the instruction that shaped it — the
 * next turn then reads a conversation in which the user never said the thing they
 * are about to refer to ("do the rest like I asked"). This emits each row's steers
 * as one synthetic `user` message immediately BEFORE that assistant message.
 *
 * Before, not interleaved, and that is deliberate. Inside the assistant message is
 * where it truly happened, but `parts` carries no step boundaries to splice at, and
 * a user message spliced between an assistant's `tool_use` and its `tool_result` is
 * a hard 400 on Anthropic and OpenAI alike. Immediately before the reply is
 * approximate about the moment and exactly right about the order — the model reads
 * the instruction, then the work that followed it — and it is legal everywhere.
 *
 * A separate function rather than a flag on `toUIMessages`, because only the MODEL
 * should see these rows: the web transcript renders the same steer as a row on the
 * turn's own timeline, and emitting it here too would draw the user's words twice.
 */
export function expandSteers<T extends { id: string; role: string; content: string; metadata: unknown }>(rows: T[]): T[] {
  const out: T[] = [];
  for (const r of rows) {
    const steers = (r.metadata as MessageMeta | null)?.steers;
    if (steers?.length) {
      out.push({
        ...r,
        id: `${r.id}:steer`,
        role: "user",
        content: steers.map((s) => steerFrame(withReplyQuote(s.text, s.replyTo))).join("\n\n"),
        // No metadata: this row is text and nothing else. Carrying the original's
        // would hand the model a copy of the reply's `parts` under a user role.
        metadata: null,
      });
    }
    // A reply-to rides in the person's own text, at the model boundary only.
    const replyTo = r.role === "user" ? (r.metadata as MessageMeta | null)?.replyTo : undefined;
    out.push(replyTo ? { ...r, content: withReplyQuote(r.content, replyTo) } : r);
  }
  return out;
}

export function toUIMessages(rows: {
  id: string;
  role: string;
  content: string;
  metadata: unknown;
  createdAt: Date | null;
  platform: string | null;
  parentId?: string | null;
  /** Position among siblings (0-based) — drives the "‹ i/N ›" version switcher. */
  siblingIndex?: number;
  siblingCount?: number;
  pinnedAt?: Date | null;
}[], memoryWrites: Record<string, TurnWrite[]> = {}, { isAdmin = false, continues = false, reasoning = true }: {
  isAdmin?: boolean;
  /** Keep the model's thinking parts. Off for a person who has it hidden: what they
   *  do not see is not served either. On for the model's own view of the history. */
  reasoning?: boolean;
  /** The conversation goes on past the last row given (an earlier stretch of it). */
  continues?: boolean;
} = {}) {
  return rows.map((m, i) => {
    const meta = m.metadata as MessageMeta | null;
    // Regenerate re-answers the user message a reply hangs off — the chat route
    // refuses any other parent — so a reply that follows another reply (an imported
    // chat that dropped a user turn) can't offer it. Known only when that predecessor
    // is among these rows; a tail read's first row leaves it unsaid.
    const prev = rows[i - 1];
    const regenerable = m.role === "assistant" && prev && prev.id === m.parentId ? prev.role === "user" : undefined;
    // A card only waits on the last message. One the chat already went past reads the
    // way a new turn settles it (settleMovedPast) — a row stored before that existed,
    // or that a turn went past without settling, renders the same and offers no buttons.
    const movedPast = continues || i < rows.length - 1;
    const parts: unknown[] = [];

    if (meta?.parts) {
      // New format: ordered parts array — preserves text → tools → text sequence
      const resultMap = new Map<string, StoredPart>();
      const errorMap = new Map<string, string>();
      for (const p of meta.parts) {
        if (p.type === "tool-result") resultMap.set(p.id, p);
        else if (p.type === "tool-error") errorMap.set(p.id, p.error);
      }
      for (const p of meta.parts) {
        if (p.type === "text") {
          if (p.text) parts.push({ type: "text", text: p.text });
        } else if (p.type === "reasoning") {
          if (p.text && reasoning) parts.push({ type: "reasoning", text: p.text });
        } else if (p.type === "tool-call") {
          const tr = resultMap.get(p.id) as { output?: unknown } | undefined;
          const err = errorMap.get(p.id);
          // A call the runner suspended (no-execute `ask`) for a human answer.
          // awaiting (no value, no result) → input-available; answered → output-
          // available once its tool-result lands. `answer.form`/`answer.value` ride
          // along so the AskCard owns the whole lifecycle — NOT the orphan→error
          // fallback below. (Safe past sealOrphanToolCalls: an answered call is
          // output-available, and so is one the chat moved past, as skipped; an
          // unanswered one still last only reaches the model feed on a fork, where
          // sealing it as unanswered is the correct behavior.)
          if (p.answer) {
            const skipped = !tr && !p.answer.value && movedPast ? { action: "skip", values: {}, movedPast: true } : undefined;
            parts.push({
              type: "dynamic-tool", toolCallId: p.id, toolName: p.name, input: p.input,
              state: tr || skipped ? "output-available" : "input-available",
              output: tr?.output ?? skipped,
              askForm: p.answer.form, askValue: p.answer.value ?? skipped,
            });
            continue;
          }
          // A call the SDK suspended for native human-in-the-loop approval. Mapped
          // to the AI SDK 6 approval states so convertToModelMessages rebuilds the
          // exact tool-approval-request/response the resume needs (and the card
          // renders Approve/Reject), NOT the orphan→output-error fallback below.
          if (p.approval) {
            const a = p.approval.approved === undefined && movedPast
              ? { id: p.approval.id, approved: false, reason: UNDECIDED_APPROVAL_REASON }
              : p.approval;
            // awaiting → approval-requested; approved-and-executed → output-available
            // (its tool-result landed) or output-error (it threw — the card reads
            // failed, and later turns carry the error as the call's result);
            // approved-not-yet-run OR denied → approval-responded (a denied call is
            // given its result in model history by sealOrphanToolCalls). The
            // `approval` marker rides along in every state so the card owns the
            // whole lifecycle.
            //
            // "Not yet run" holds only while the row still waits for its
            // continuation (awaiting_approval) or is that continuation (running).
            // On a COMPLETED turn an approved call with no result never ran — had the
            // continuation run it, it would have stored the result: the resume
            // re-checked it and dropped it (its connector gone, or it no longer needs
            // approval). It gets the NOT_RUN result approveManageForUser stores for
            // the same outcome, so the card stops spinning and later turns carry a
            // result. Any other finished status (failed, cancelled) may have stopped
            // the call mid-run with its effect already landed, so it is sealed as
            // interrupted, like any dangling call: "never ran" would invite a repeat.
            const unsettled = a.approved === true && !tr && !err && meta?.status !== "awaiting_approval" && meta?.status !== "running";
            const notRun = unsettled && meta?.status === "completed";
            const errorText = err ?? (unsettled && !notRun ? INTERRUPTED_TOOL_RESULT : undefined);
            const output = notRun ? { status: "error", code: "NOT_RUN", error: "Not run. This approved call never ran, so it has no result." } : tr?.output;
            const state = a.approved === undefined ? "approval-requested" : tr || notRun ? "output-available" : errorText ? "output-error" : "approval-responded";
            parts.push({
              type: "dynamic-tool", toolCallId: p.id, toolName: p.name, input: p.input, state,
              output, ...(state === "output-error" ? { errorText } : {}),
              approval: { id: a.id, approved: a.approved, reason: a.reason },
            });
            continue;
          }
          // AI SDK 6 tool-part states: input-streaming | input-available |
          // output-available | output-error. A call with neither result nor
          // error yet is awaiting output — but only LEGITIMATELY so while its
          // turn is still streaming. On a finished turn (status !== "running")
          // an output-less call is an orphan: the turn was interrupted mid-tool
          // (deadline, lost worker, cancel) or this row was COPIED by a fork.
          // Render it as a terminal error, not a forever-spinner — and, just as
          // important, the model's history view (this same mapping) then carries
          // a complete call→result pair, so convertToModelMessages won't throw
          // AI_MissingToolResultsError on the next turn. See sealOrphanToolCalls.
          const isLive = meta?.status === "running";
          const orphan = !tr && !err && !isLive;
          const state = tr ? "output-available" : err || orphan ? "output-error" : "input-available";
          parts.push({
            type: "dynamic-tool",
            toolCallId: p.id,
            toolName: p.name,
            state,
            input: p.input,
            output: tr?.output,
            ...(err ? { errorText: err } : orphan ? { errorText: INTERRUPTED_TOOL_RESULT } : {}),
          });
        }
      }
    } else if (meta?.toolCalls) {
      // Legacy format: flat arrays, tools first then text
      const resultMap = new Map(meta.toolResults?.map((tr) => [tr.id, tr]) ?? []);
      for (const tc of meta.toolCalls) {
        const tr = resultMap.get(tc.id);
        parts.push({
          type: "dynamic-tool",
          toolCallId: tc.id,
          toolName: tc.name,
          state: tr ? "output-available" : "output-error",
          input: tc.input,
          output: tr?.output,
        });
      }
      if (m.content) parts.push({ type: "text", text: m.content });
    } else if (m.content) {
      parts.push({ type: "text", text: m.content });
    }

    return {
      id: m.id,
      role: m.role,
      parts,
      metadata: {
        createdAt: m.createdAt?.toISOString() ?? null,
        platform: m.platform ?? "web",
        taskStatus: meta?.status,
        // How long this turn had ALREADY been running when this snapshot was
        // built. Only meaningful while status:"running": it lets a client that
        // joins a live turn late (tab reopened, reconnect) tick the elapsed clock
        // from the run's real start instead of from its own first paint, which is
        // what made a reopened tab report a few seconds for a turn that had been
        // thinking for a minute. Deliberately a DURATION, not a timestamp: the
        // client subtracts it from its own clock, so a skewed client clock can't
        // become a wrong number on screen.
        runningMs: meta?.status === "running" && m.createdAt ? Date.now() - m.createdAt.getTime() : undefined,
        // Seq the persisted parts cover — lets a client resuming mid-stream
        // reconcile live deltas against this snapshot. See MessageMeta.streamSeq.
        streamSeq: meta?.streamSeq,
        // Forward the failure shape so a failed turn's ErrorNotice shows the real
        // message after a reload (not the generic fallback). message.tsx reads
        // these to pick a localized, role-aware error.
        error: meta?.error,
        // The raw provider text (base URLs, account/quota wording, key fragments) is
        // the admin's — or the user's own when the failing key was theirs. Gated here,
        // not only in the component: this payload is served as-is.
        errorDetail: isAdmin || meta?.errorOwned ? meta?.errorDetail : undefined,
        errorCategory: meta?.errorCategory,
        errorOwned: meta?.errorOwned,
        parentId: m.parentId ?? null,
        siblingIndex: m.siblingIndex ?? 0,
        siblingCount: m.siblingCount ?? 1,
        regenerable,
        // Surfaced so the user bubble can render attachment thumbnails.
        attachedFiles: meta?.attachedFiles,
        // Files the turn changed but never named — the folded second tier under
        // the artifact tiles. The NAMED tier isn't forwarded: it's re-derived from
        // the reply text on render, so it stays correct if the text is edited.
        touchedFiles: meta?.touchedFiles,
        // The resolved [N] → source snapshot written at finalize — how a chip
        // citing a PREVIOUS turn's source still links (this message's own tool
        // parts don't carry that source).
        citedSources: meta?.citedSources,
        // Compaction checkpoint — the transcript renders a divider (not an empty
        // bubble) and lets the user expand the summary it stands in for.
        compaction: meta?.compaction,
        // A monitor run that found nothing worth reporting — the transcript draws
        // one muted row with the reason instead of a full assistant bubble.
        quiet: meta?.quiet,
        // Capka's "background job ended" notice — a muted line, not a user bubble.
        jobNotice: meta?.jobNotice,
        // A scheduled run's opening row: which automation spoke, and how it was started.
        automation: meta?.automation,
        // The reply was written with tools withdrawn (out of steps, time or tool
        // output): the message offers Continue under it. See MessageMeta.wrapUp.
        wrapUp: meta?.wrapUp,
        // Tech details for the assistant (i) popover.
        durationMs: meta?.durationMs,
        reasoningMs: meta?.reasoningMs,
        model: meta?.model,
        usage: meta?.usage,
        // The background calls this turn made after its reply landed. Forwarded so
        // the popover can account for every request the message caused, not just the
        // one that wrote the text — `usage` above deliberately excludes them (they
        // are billed as their own ledger rows).
        aux: meta?.aux?.length ? meta.aux : undefined,
        // The reply's own request count. Distinct from the tool-call parts the
        // popover's "steps" row counts — see contracts.ts.
        llmCalls: meta?.llmCalls,
        costUsd: meta?.costUsd,
        costSource: meta?.costSource,
        upstreamProvider: meta?.upstreamProvider,
        // Whether this turn has an OpenRouter generation to pull latency + the
        // provider chain from. The raw gen id stays server-side (the popover hits
        // /api/messages/[id]/generation, which resolves it); the client only needs
        // to know the affordance exists.
        hasGeneration: meta?.generationId ? true : undefined,
        contextWindow: meta?.contextWindow,
        contextTokens: meta?.contextTokens,
        // What this turn saved to memory, if anything. `undefined` and not `[]` when it
        // saved nothing: the notice's own rule is that it says nothing at all, and an
        // empty array is a value a renderer can accidentally treat as "render the frame
        // with no rows in it".
        memoryWrites: memoryWrites[m.id]?.length ? memoryWrites[m.id] : undefined,
        // The mid-turn instructions this reply took, so the transcript can draw
        // them on the turn's own rail — the client has no other view of the row.
        // `undefined` and not `[]` for the same reason as `memoryWrites`.
        steers: meta?.steers?.length ? meta.steers : undefined,
        // The bubble a user message answers: drawn as a quote above its text.
        replyTo: meta?.replyTo,
        // Pinned to the bar under the header (lib/chat/pins.ts): the action reads Unpin.
        pinned: m.pinnedAt ? true : undefined,
      },
    };
  });
}
