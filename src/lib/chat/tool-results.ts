/**
 * Seal tool calls that never received a result, so the model SDK accepts the
 * history.
 *
 * `convertToModelMessages` throws `AI_MissingToolResultsError` when an assistant
 * tool call has no matching tool result. That happens whenever a turn is
 * interrupted mid-tool — the deadline fires, the worker's lease is lost, or the
 * user cancels — after the call was persisted (saveSnapshot writes each call the
 * moment it starts) but before its result arrived. The dangling call then sits
 * in history forever and poisons EVERY later turn that feeds it to the model,
 * not just the one that died. Forking makes it vivid: the fork copies the
 * interrupted turn into a fresh chat, and the new chat is dead on its first
 * send ("the cloned chat died").
 *
 * Each orphan becomes a terminal error result rather than being dropped: the
 * model still sees the call that was made, learns it didn't finish, and the
 * assistant message keeps any surrounding text (dropping a lone tool call would
 * leave an empty assistant message — its own SDK error). Mutates in place and
 * returns the same array.
 *
 * A declined approval gets the same treatment for the same reason, and so do an
 * approved one that nothing will run any more and an undecided one the chat moved
 * past (see below).
 *
 * Only ever apply this to HISTORY being fed to the model — never to a live,
 * streaming turn, where an `input-available` tool call legitimately means
 * "running right now" and the UI must keep showing its spinner.
 */
const ORPHAN_STATES = new Set(["input-streaming", "input-available"]);

/** The synthetic result a dangling tool call is sealed with — shared with the
 *  presenter so the model-feed seal and the transcript display agree on wording. */
export const INTERRUPTED_TOOL_RESULT =
  "The previous turn was interrupted before this tool finished, so it has no result.";
/** What the model reads for an `ask` nobody answered — it was never interrupted. */
export const UNANSWERED_ASK_RESULT = "The user did not answer this question.";
/** The decline an approval the chat moved past without a decision is sealed with. */
export const UNDECIDED_APPROVAL_REASON = "The user moved on without deciding, so this did not run.";
/** What the model reads for a call the user declined. Without it the SDK's bare denial
 *  read as an error, and the reply opened "it did not work" on the person's own choice. */
export const DECLINED_APPROVAL_REASON = "The user chose not to do this. It is their decision, not a failure: acknowledge it in a few words without apologising, and do not ask again.";
/** What a connector call refused over the SERVICE's sign-in fails with. English,
 *  because the model reads and relays it; the transcript matches it back with
 *  {@link CONNECTOR_SIGNIN_RE} and shows a localized sentence in its place. */
export const connectorSignInResult = (server: string) =>
  `${server} needs to be signed in again: its access to the service has expired. Open Settings → Connections and sign in to ${server} again, then retry.`;
export const CONNECTOR_SIGNIN_RE = /^(.+) needs to be signed in again: its access to the service has expired\./;

export function sealOrphanToolCalls<T extends { role: string; parts?: unknown[] }>(messages: T[]): T[] {
  for (const [i, m] of messages.entries()) {
    if (m.role !== "assistant" || !Array.isArray(m.parts)) continue;
    for (const part of m.parts as Array<Record<string, unknown>>) {
      const type = part.type;
      // toUIMessages emits tool steps as `dynamic-tool`; accept typed `tool-*`
      // parts too so any future producer is covered. An orphan is a tool part
      // still in an input-* state (no output yet).
      const isToolPart =
        type === "dynamic-tool" || (typeof type === "string" && type.startsWith("tool-"));
      if (isToolPart && ORPHAN_STATES.has(part.state as string)) {
        part.state = "output-error";
        if (part.errorText == null) part.errorText = part.askForm ? UNANSWERED_ASK_RESULT : INTERRUPTED_TOOL_RESULT;
      }
      // An approval still waiting on a decision is a bare call: the SDK emits its
      // request and nothing answers it. That is right only while it is the LAST
      // message (the user can still decide); once the chat moved past it, nobody
      // will, and every later turn would be rejected. Sealed as declined — it did not
      // run, and the model reads why.
      if (isToolPart && part.state === "approval-requested" && i < messages.length - 1) {
        part.state = "output-denied";
        part.approval = { ...(part.approval as object), approved: false, reason: UNDECIDED_APPROVAL_REASON };
      }
      // A declined approval is stored as its decision alone — nothing ever writes
      // it a result, and the web card needs it that way to read "declined". The
      // SDK synthesizes the denial only while that response is the LAST message
      // (the resume); on every later turn it strips the response and leaves a bare
      // call, which providers reject. `output-denied` makes convertToModelMessages
      // emit the denial as a real result on every turn, the resume included (the
      // SDK skips synthesizing one for an approval whose result is already there).
      const approved = (part.approval as { approved?: boolean } | undefined)?.approved;
      if (isToolPart && part.state === "approval-responded" && approved === false) {
        part.state = "output-denied";
      }
      // An approved call with no result runs only while its response is the LAST
      // message — the continuation's history ends on it. Anywhere earlier nothing
      // will run it (its queued continuation was cancelled, say), and the SDK would
      // strip the response and leave a bare call. Sealed as interrupted, not as
      // never-ran: from here a call cut off mid-run looks the same, and its effect
      // may have landed.
      if (isToolPart && part.state === "approval-responded" && approved === true && i < messages.length - 1) {
        part.state = "output-error";
        if (part.errorText == null) part.errorText = INTERRUPTED_TOOL_RESULT;
      }
    }
  }
  return messages;
}

/** The exit code of a sandbox command that ran and failed. Capka's own exec tools
 *  return `{ output, exitCode }` — a first-party shape — and the tool call itself
 *  completes fine, so the part is not `output-error`; only the code says it failed. */
export function failedExitCode(output: unknown): number | null {
  const o = output as Record<string, unknown> | null;
  return o && typeof o === "object" && typeof o.output === "string" && typeof o.exitCode === "number" && o.exitCode !== 0
    ? o.exitCode
    : null;
}
