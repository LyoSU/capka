"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { nanoid } from "nanoid";
import { type FileRef } from "@/lib/constants";
import type { ReplyTo } from "@/lib/chat/contracts";
import type { TaskEvent } from "@/lib/tasks/events";
import { mergePendingMessages, pendingStillUnknown } from "@/lib/chat/optimistic";
import { classifyStreamEvent, snapshotBehind } from "@/lib/chat/stream-reconcile";
import { createStreamRecovery } from "@/lib/chat/stream-recovery";
import { createDeltaPacer } from "@/lib/chat/delta-pacer";
import { subscribeEvents } from "@/lib/event-stream";

// ── Types ────────────────────────────────────────────────────

type Part =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "dynamic-tool"; toolCallId: string; toolName: string; state: string; input?: unknown; output?: unknown; errorText?: string; approval?: { id: string; approved?: boolean; reason?: string }; askForm?: import("@/lib/ask/types").AskForm; askValue?: import("@/lib/ask/types").AskAnswer };

// The events the reconcile path can hold and replay: the ones that mutate a
// specific reply and carry a seq (see GATED below). Narrowed off TaskEvent so a
// new event type can't silently become bufferable without a seq to order it by.
type GapEvent = Extract<TaskEvent, { messageId: string }> & { seq?: number };

type Message = {
  id: string;
  role: string;
  parts: Part[];
  metadata?: Record<string, unknown>;
};
/** One transcript message as GET /api/chat (and the chat page) hands it over. */
export type TranscriptMessage = Message;

/** A reply stopped here (`stopped`) keeps what it showed at the click: the server's
 *  rows for it bring their status and figures, never more of the reply — the worker
 *  honours the Stop a beat later and keeps what it had sent by then. Only a turn the
 *  server reports COMPLETED (it finished before the Stop reached it) is taken whole. */
function holdStopped(stopped: ReadonlySet<string>, prev: Message[], m: Message): Message {
  const status = (m.metadata as { taskStatus?: string } | undefined)?.taskStatus;
  const seen = stopped.has(m.id) && status !== "completed" && prev.find((p) => p.id === m.id);
  return !seen ? m : status === "running" ? seen : { ...m, parts: seen.parts };
}

/** Stop a turn, saying how much of each frozen reply this tab had drawn (see freezeStopped). */
const cancelTask = (id: string, shown: { messageId: string; text: number; reasoning: number }[]) =>
  fetch(`/api/tasks/${id}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shown }) });

const noSubscribe = () => () => {};
const NO_MESSAGES: Message[] = [];

/** A turn queued behind the chat's live one, as `GET /api/tasks` reports it.
 *  `platform` is that of the newest user message it will answer — the only thing
 *  that can tell the user where a follow-up they did not type came from. */

/** What `GET /api/tasks?chatId=` answers: the chat's live turn (the running one
 *  when there is one), plus its pending follow-up. */
type TaskProbe = { id: string; status: string; error: string | null; };

/** A queued row is the chat's next turn waiting on a free worker, and the cancel
 *  endpoint removes it — so for the UI it is as live as a running one. */
const isLive = (task: { status: string }) => task.status === "running" || task.status === "queued";

type TaskInfo = { startedAt: number; currentTool: string | null; retrying: { attempt: number; max: number } | null; phase: "queued" | "preparing" | "sandbox" | null; lastEventAt: number };
const IDLE_INFO: TaskInfo = { startedAt: 0, currentTool: null, retrying: null, phase: null, lastEventAt: 0 };

/** The chat.hook line a coded /api/chat refusal reads as. Budget and flood share
 *  the 429 status, so the code is what tells them apart. */
export const REFUSALS: Record<string, string> = {
  BUDGET_EXCEEDED: "budgetReached",
  RATE_LIMITED: "rateLimited",
  MESSAGE_TOO_LONG: "messageTooLong",
  CANNOT_REGENERATE: "cannotRegenerate",
  NOTHING_TO_SEND: "nothingToSend",
  MESSAGE_ID_IN_USE: "messageIdInUse",
  CHAT_NOT_FOUND: "chatNotFound",
  CHAT_PROJECT_MISMATCH: "chatProjectMismatch",
  PROJECT_DELETING: "projectDeleting",
  PROJECT_NOT_FOUND: "projectNotFound",
  STALE_CONVERSATION: "staleConversation",
  MODEL_UNAVAILABLE: "modelUnavailable",
  // requireRole's: an expired session, and an account that may not send (pending,
  // suspended, view-only).
  UNAUTHORIZED: "sessionEnded",
  FORBIDDEN: "accountCantSend",
};

/** Turn a refused send or re-run into the error its caller throws, in the user's language.
 *  `fallback` is the line for a refusal with no code this build knows: a regenerate
 *  sends no message, so it must not say that one could not be sent. */
export async function refusal(res: Response, t: ReturnType<typeof useTranslations>, fallback: "requestFailed" | "rerunFailed" = "requestFailed"): Promise<Error> {
  const err = (await res.json().catch(() => null)) as { code?: string; admin?: boolean } | null;
  if (err?.code === "MODEL_UNAVAILABLE" && err.admin) return new Error(t("modelUnavailableAdmin"));
  const key = err?.code ? REFUSALS[err.code] : undefined;
  if (key) return new Error(t(key));
  // The proxy turns away a request with no session cookie before the route runs, uncoded.
  if (res.status === 401) return new Error(t("sessionEnded"));
  if (res.status === 429) return new Error(t("rateLimited"));
  // Never the body's own `error`: that is English written for a log — a 500's "Internal
  // server error", or the line behind a code this build does not know.
  return new Error(t(fallback));
}

/** Apply a `task:reset`: the runner threw its partial reply away, so drop it from our
 *  copy too — all but the first `keep` parts, the suspended half a continuation loaded,
 *  which the retry keeps and does not stream again.
 *
 *  `keep` counts that half as the presenter draws it, and slicing by count is sound
 *  because our copy of it is that drawing in that order: the suspended turn's
 *  task:finish reloads it (refreshTurn), a page opened mid-continuation loads it from
 *  the snapshot, and the continuation only appends past it. runner.approval-effects.e2e
 *  pins the count against that drawing. */
export function resetReply<M extends { id: string; parts: unknown[] }>(msgs: M[], reset: { messageId: string; keep?: number }): M[] {
  const idx = msgs.findIndex((m) => m.id === reset.messageId);
  if (idx === -1) return msgs;
  const next = [...msgs];
  next[idx] = { ...msgs[idx], parts: msgs[idx].parts.slice(0, reset.keep ?? 0) };
  return next;
}

const parentOf = (m: { metadata?: unknown } | undefined) => (m?.metadata as { parentId?: string | null } | undefined)?.parentId ?? null;

/** A freshly read stretch running to the end of the branch, over what is held. The
 *  transcript arrives as the branch's last rows, so what this tab holds is always a
 *  contiguous run ending at the leaf; when the new stretch starts on a row we hold,
 *  everything above that row is still this branch (a row's ancestors never change)
 *  and stays. Otherwise — a version switched above it, a pile of turns from elsewhere
 *  — the new stretch replaces it. */
export function spliceTail<M extends { id: string }>(held: M[], tail: M[]): M[] {
  const at = held.findIndex((m) => m.id === tail[0]?.id);
  return at > 0 ? [...held.slice(0, at), ...tail] : tail;
}

/** Rows read from above the first one held, put in front of it — only if they lead
 *  straight into it; a branch switched meanwhile leaves the held rows alone. */
export function prependEarlier<M extends { id: string; metadata?: unknown }>(held: M[], earlier: M[]): M[] {
  return earlier.length > 0 && parentOf(held[0]) === earlier[earlier.length - 1].id ? [...earlier, ...held] : held;
}

// ── Hook ─────────────────────────────────────────────────────

export function useBackgroundChat({
  chatId,
  projectId,
  initialMessages,
}: {
  chatId: string;
  projectId?: string;
  /** The transcript the page was rendered with. It is drawn at once, in place of
   *  the skeleton, and is ONLY drawn: everything live about the chat — a running
   *  turn's status, its stop target, its clock, the seq cursor its deltas reconcile
   *  against, `historyLoaded` — is still adopted from the load below, at the same
   *  moment it always was. The page can be much older than it looks: back/forward
   *  replays a cached RSC payload, so a "running" turn in it may have ended minutes
   *  ago, and adopting that would strand a stop button on an idle chat. */
  initialMessages?: Message[];
}) {
  const t = useTranslations("chat.hook");
  const [messages, setMessages] = useState<Message[]>(initialMessages ?? []);
  // What the load below compares its answer with, so a snapshot identical to the
  // one already on screen keeps its identity and re-renders nothing.
  const preloadRef = useRef<{ messages: Message[]; json?: string } | null>(initialMessages?.length ? { messages: initialMessages } : null);
  // Server render and hydration draw no transcript, as before: rendering it on the
  // server would put day stamps and times through the server's timezone and miss
  // the browser's on hydration. True from the first client render on, so a soft
  // navigation paints the transcript on its first frame and a hard load right after
  // hydrating, neither waiting on the load.
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [status, setStatus] = useState<"idle" | "running">("idle");
  const [taskId, setTaskId] = useState<string | null>(null);
  // The turn waiting behind the one in flight, as the SERVER sees it — a message
  // sent from Telegram, another device, or an automation. Distinct from the local
  // send queue (`useChatQueue`): that one is this tab's own typing, held in
  // localStorage and never POSTed until the chat frees up, so it has no task row
  // and cannot appear here. A chat holds at most one of these
  // (`uq_tasks_one_queued_per_chat`), which is why this is a value, not a list.
  // `phase` names the stretches of a turn that produce no content of their own,
  // so the status row can say which one the user is waiting on instead of a
  // uniform "Thinking…". "queued" is ours to set (we posted and nothing has come
  // back); "preparing"/"sandbox" are pushed by the runner; null means the turn is
  // in its ordinary streaming life. See TaskStatus for how they're prioritized.
  // `lastEventAt` is when the last realtime event for the turn landed, whatever
  // its kind. It lets the status row tell a stream that is quiet from one that is
  // still writing (see TaskStatus.quietSince): a provider that does not stream a
  // tool call's arguments goes silent for as long as the model takes to generate
  // them, and nothing else in the UI moves during that stretch.
  const [taskInfo, setTaskInfo] = useState<TaskInfo>(IDLE_INFO);
  // Every way a turn ends goes through here: an idle chat left holding a stale
  // `startedAt` would start a later turn's clock minutes in the past.
  const goIdle = useCallback(() => {
    setStatus("idle");
    setTaskId(null);
    setTaskInfo(IDLE_INFO);
  }, []);
  // Start the wait clock at the moment WE act, not at the task's own task:start.
  // Between the two sit the POST, the queue, and `prepareRun` (resolving the
  // model, connecting the connectors) — the part of the wait that most needs
  // explaining, and the part that used to show a spinner with no number beside
  // it. The server's own measured duration still wins for the finished label, so
  // this only ever governs the live row.
  const startWaiting = useCallback(() => {
    setTaskInfo({ startedAt: Date.now(), currentTool: null, retrying: null, phase: "queued", lastEventAt: Date.now() });
  }, []);
  const msgRef = useRef(messages);
  msgRef.current = messages;
  // Optimistic user messages whose POST is still in flight. A task:finish for a
  // PRIOR turn can reload history before a just-queued message has committed —
  // the reloaded path wouldn't include it, so loadHistory re-appends these and
  // drops each one only once a reload actually returns its id (durably saved).
  const pendingRef = useRef<Message[]>([]);
  // Whether the SSE stream is currently connected — drives how hard the polling
  // fallback works (aggressive only when SSE is down).
  const sseHealthyRef = useRef(false);
  // Highest realtime `seq` already applied to each streaming message. SSE has no
  // replay and deltas are incremental, so a client that (re)mounts mid-stream
  // would otherwise append live deltas onto an empty/stale prefix and show a
  // truncated reply. Seeded from the DB snapshot's `streamSeq` on load; each
  // applied delta advances it. Lets us tell covered/next/gapped deltas apart and
  // reconcile from the DB when there's a gap. See classifyStreamEvent.
  const appliedSeqRef = useRef<Map<string, number>>(new Map());
  // Turns the user stopped, by task and by reply row. The cancel reaches the worker
  // a beat after the click, and what it streams in that beat still arrives: none of
  // it is drawn, and none of it adopts the turn again: see holdStopped.
  // One entry per Stop click, for the life of this mount. `clicks` lets a send whose
  // POST was still out at the click cancel the task it learns of only afterwards.
  const stoppedRef = useRef({ tasks: new Set<string>(), messages: new Set<string>(), clicks: 0 });
  // Freeze every reply streaming now (each is the one being stopped) and go idle.
  // The frozen row reads as stopped from the click — held as it streamed, "Stopped"
  // under it — not from the worker's settle: a row task:start made carries no status,
  // and drawn as an ordinary finished reply it showed its unfinished table as raw
  // pipes until task:finish took them back.
  // Frozen on the frame last DRAWN (`msgRef`), not on whatever a pacer release has queued
  // since, and that frame is what the cancel reports (`shown`): the server keeps the
  // reply at exactly these counts, so a reload draws the same thing (ShownAt in queue.ts).
  const freezeStopped = useCallback((id: string | null) => {
    if (id) stoppedRef.current.tasks.add(id);
    const frozen = [...appliedSeqRef.current.keys()];
    for (const m of frozen) stoppedRef.current.messages.add(m);
    const drawn = new Map(msgRef.current.filter((m) => frozen.includes(m.id)).map((m) => [m.id, m.parts]));
    setMessages((prev) => prev.map((m) => frozen.includes(m.id) ? { ...m, parts: drawn.get(m.id) ?? m.parts, metadata: { ...m.metadata, taskStatus: "cancelled" } } : m));
    goIdle();
    const count = (parts: Part[], type: "text" | "reasoning") => parts.reduce((n, p) => n + (p.type === type ? p.text.length : 0), 0);
    return [...drawn].map(([messageId, parts]) => ({ messageId, text: count(parts, "text"), reasoning: count(parts, "reasoning") }));
  }, [goIdle]);
  // The send's POST answered with its task: adopt it, unless Stop came first.
  const adoptSent = useCallback((id: string, clicks: number) => {
    if (stoppedRef.current.clicks === clicks) return setTaskId(id);
    void cancelTask(id, freezeStopped(id)).catch(() => {});
  }, [freezeStopped]);

  const [error, setError] = useState<string | null>(null);
  // Has the initial history fetch resolved at least once? Guards the send/drain
  // path, for the UI only: the server takes no history from us (parent linkage and
  // the model's context both come from the DB), but before history loads
  // `msgRef.current` is still empty, so an optimistic send would draw its bubble on
  // a blank transcript and read an existing chat as brand new.
  // A persisted send queue draining on mount is the trigger.
  const [historyLoaded, setHistoryLoaded] = useState(false);

  // ── Load history from DB ───────────────────────────────────
  // Returns the in-flight load so the reconcile path can replay the events it
  // held back the moment the snapshot lands (see createStreamRecovery below).
  // `around` reaches the read back to that message (a deep link, a switched version).
  const fetchHistory = useCallback((around?: string | null) => {
    return fetch(`/api/chat?chatId=${chatId}${around ? `&around=${encodeURIComponent(around)}` : ""}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to load chat (${r.status})`);
        return r.json();
      })
      .then((history: Message[]) => {
        // A running reply this tab has drawn PAST the snapshot keeps its drawn parts and
        // its cursor: drawn words never go back. Decided here, not in the updater, which
        // may run after the cursor below has moved.
        const ahead = new Set(history.filter((m) => {
          const meta = m.metadata as { taskStatus?: string; streamSeq?: number } | undefined;
          return meta?.taskStatus === "running" && snapshotBehind(appliedSeqRef.current.get(m.id), meta.streamSeq)
            && msgRef.current.some((d) => d.id === m.id);
        }).map((m) => m.id));
        if (history.length > 0) {
          // The server now owns any pending message it returns — stop preserving
          // those, then keep re-appending the ones still mid-flight so a queued
          // message never blinks out between turns.
          pendingRef.current = pendingStillUnknown(history, pendingRef.current);
          const preload = preloadRef.current;
          preloadRef.current = null;
          // The first load usually answers exactly what the page already drew;
          // keep that array then, rather than re-render every message for nothing.
          setMessages((prev) => {
            const frozen = history.map((m) => holdStopped(stoppedRef.current.messages, prev, ahead.has(m.id) ? { ...m, parts: prev.find((d) => d.id === m.id)?.parts ?? m.parts } : m));
            const next = mergePendingMessages(spliceTail(prev, frozen), pendingRef.current);
            return preload && prev === preload.messages && JSON.stringify(next) === (preload.json ??= JSON.stringify(prev)) ? prev : next;
          });
        }
        setError(null);
        setHistoryLoaded(true);
        // Find the running assistant reply (the snapshot we may be resuming). It's
        // normally the last message, but a just-queued user follow-up can sit
        // after it — so scan from the end rather than assuming `last`.
        const running = [...history].reverse().find(
          (m) => (m.metadata as { taskStatus?: string } | undefined)?.taskStatus === "running"
            && !stoppedRef.current.messages.has(m.id),
        );
        if (running) {
          setStatus("running");
          // Adopt the running turn's taskId from the message it's attached to.
          // Without this, a reconnect to a live turn shows "running" (and the
          // stop button) but leaves taskId null — so stop() was a dead no-op.
          const meta = running.metadata as { streamSeq?: number; taskId?: string; runningMs?: number } | undefined;
          if (meta?.taskId) setTaskId(meta.taskId);
          // Anchor the elapsed clock to the turn's REAL start when we join it
          // late (tab reopened, SSE reconnect): task:start already fired, so
          // without this the "working…" indicator has no start time at all and
          // shows no elapsed time for the rest of the turn. `runningMs` is
          // measured server-side, so subtracting it from our own clock is
          // skew-free. Seeded only when we aren't already timing this turn, so a
          // routine reload (a finished turn, a compaction) can't restart the
          // clock on a live one.
          const runningMs = meta?.runningMs;
          if (runningMs != null) {
            setTaskInfo((prev) => (prev.startedAt ? prev : { ...prev, startedAt: Date.now() - runningMs }));
          }
          // Seed the applied-seq from the snapshot we just loaded so resumed
          // deltas reconcile against it (this IS the gap-closing step on resume).
          if (!ahead.has(running.id)) appliedSeqRef.current.set(running.id, meta?.streamSeq ?? 0);
        }
        // No cleanup needed for finished turns: message ids are unique per reply,
        // so a stale cursor can never gate a future stream, and task:finish
        // already drops the running one. (Avoids racing a just-set task:start
        // cursor when this load was triggered by a prior turn finishing.)
      })
      .catch((e) => {
        console.error("[chat] loadHistory failed:", e);
        setError(t("loadFailed"));
        // Release the send gate even on failure: parent linkage is safe server-
        // side regardless, so blocking sends forever on a transient load error
        // would be worse UX than sending with possibly-incomplete context.
        setHistoryLoaded(true);
      });
  }, [chatId, t]);
  const loadHistory = useCallback(() => fetchHistory(), [fetchHistory]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  // ── Earlier messages ───────────────────────────────────────
  // The first row held has a parent: there is more conversation above it (the parent
  // is a cascading foreign key, so it always exists). An empty answer only means that
  // row is not on the server's path YET — an optimistic edit, a version switched in
  // another tab — and its id (client-made) becomes readable once the turn settles.
  const hasEarlier = parentOf(messages[0]) != null;
  const loadEarlier = useCallback(() => {
    const first = msgRef.current[0];
    if (!first) return Promise.resolve();
    return fetch(`/api/chat?chatId=${chatId}&before=${encodeURIComponent(first.id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Message[]>) : Promise.reject(new Error(`Failed to load chat (${r.status})`))))
      .then((earlier) => setMessages((prev) => prependEarlier(prev, earlier)))
      .catch((e) => console.error("[chat] loadEarlier failed:", e));
  }, [chatId]);

  // ── Catch up on one finished turn ──────────────────────────
  // A finished turn only changes its own rows (plus whatever got queued behind it),
  // so re-reading the whole branch — every earlier reply with every tool output —
  // after each one is wasted. Read that turn onward and splice it in where our copy
  // has it. Whatever the splice can't vouch for falls back to the full reload, which
  // owns those cases: a turn this tab never saw begin (Telegram, another tab, a
  // dropped task:start), a branch switched elsewhere, a follow-up already streaming
  // (its seq cursor is seeded only by loadHistory).
  //
  // `settling` counts these reads in flight. The turn goes idle before its rows are
  // back, and until then our copy can lack the card it ended on — a poll noticed the
  // finish while SSE was down, or the task:tool-approval was held past a gap and
  // dropped at task:finish — so idle alone is not "free to send the queue".
  const [settling, setSettling] = useState(0);
  const refreshTurn = useCallback((messageId: string | undefined) => {
    setSettling((n) => n + 1);
    const done = () => setSettling((n) => n - 1);
    if (!messageId) return loadHistory().finally(done);
    return fetch(`/api/chat?chatId=${chatId}&messageId=${encodeURIComponent(messageId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Message[]>) : null))
      .then((tail) => {
        if (
          !tail?.length
          || !msgRef.current.some((m) => m.id === tail[0].id)
          || tail.some((m) => (m.metadata as { taskStatus?: string } | undefined)?.taskStatus === "running")
        ) return loadHistory();
        pendingRef.current = pendingStillUnknown(tail, pendingRef.current);
        const ids = new Set(tail.map((m) => m.id));
        setMessages((prev) => {
          const at = prev.findIndex((m) => m.id === tail[0].id);
          if (at === -1) return prev;
          // Past the turn, keep only what the server can't know yet, in place: a
          // send still mid-POST, and a reply whose task:start beat this response.
          const live = prev.slice(at).filter((m) =>
            !ids.has(m.id) && (appliedSeqRef.current.has(m.id) || pendingRef.current.some((p) => p.id === m.id)),
          );
          return mergePendingMessages([...prev.slice(0, at), ...tail.map((m) => holdStopped(stoppedRef.current.messages, prev, m)), ...live], pendingRef.current);
        });
        setError(null);
      })
      .catch(() => loadHistory())
      .finally(done);
  }, [chatId, loadHistory]);

  // ── Check for running task on mount (reconnection) ─────────
  /** Re-read the chat's live turn, so the caller can adopt it. */
  const syncTask = useCallback(async (): Promise<TaskProbe | null> => {
    const task = (await fetch(`/api/tasks?chatId=${chatId}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as TaskProbe | null;
    return task;
  }, [chatId]);

  useEffect(() => {
    void syncTask().then((task) => {
      if (task && isLive(task)) {
        setTaskId(task.id);
        setStatus("running");
      }
    });
  }, [syncTask]);

  // ── SSE listener ───────────────────────────────────────────
  useEffect(() => {

    // Streaming events that mutate the reply and carry a per-message seq — gated
    // through classifyStreamEvent so a resumed stream reconciles instead of
    // truncating. task:start/reset/finish are handled explicitly, not gated.
    const GATED = new Set([
      "task:text-delta", "task:reasoning-delta",
      "task:tool-input-start", "task:tool-call", "task:tool-result", "task:tool-approval",
    ]);

    // The full per-event state application, shared by the immediate path and
    // the pacer's deferred release. Returns false when the event could NOT be
    // applied, so the caller holds it for the reconcile path instead of letting
    // it vanish.
    const applyEvent = (data: TaskEvent): boolean => {
      // A stopped turn's late events are dropped, not held: holding would replay them.
      // Its task:finish still lands, to settle the row.
      if (data.type !== "task:finish" && (
        ("taskId" in data && stoppedRef.current.tasks.has(data.taskId as string))
        || ("messageId" in data && stoppedRef.current.messages.has(data.messageId as string))
      )) return true;
      // Every handler below bails out (`idx === -1`) when the reply row isn't in
      // our copy — and the seq cursor has ALREADY counted the event as applied by
      // then, so the loss would be invisible to the gap detector and the text
      // would never come back until the turn ended. Report it as unapplied.
      // The row goes missing when a history reload lands between task:start and
      // the deltas that follow it: the GET ran before the reply row existed, so
      // its snapshot replaces the row task:start just appended.
      if (GATED.has(data.type) && "messageId" in data && data.messageId
          && !msgRef.current.some((m) => m.id === data.messageId)) {
        return false;
      }
      // Any event is proof the stream is alive; text deltas are the one kind that
      // arrives often (coalesced to ~4/s), so this is one extra state write per
      // batch, not per token.
      setTaskInfo((prev) => ({ ...prev, lastEventAt: Date.now() }));
      switch (data.type) {
        case "task:start": {
          setStatus("running");
          // Track the taskId from the live event too — a turn that begins
          // while we're watching (a queued send draining, a Telegram-sourced
          // turn, another tab) would otherwise leave the stop button unable
          // to cancel anything (taskId was only set by our own POST before).
          setTaskId(data.taskId);
          // The turn that just started may BE the follow-up we were announcing —
          // re-read so the "waiting" caption goes away the moment it stops waiting.
          void syncTask();
          // Keep the clock our own send already started: task:start fires only
          // after the task was claimed and `prepareRun` resolved the model and
          // connected the tools, so re-anchoring here would throw away the part
          // of the wait the user actually noticed and restart at zero. Only a
          // clock still in the "queued" phase is ours to keep — that phase exists
          // solely between our POST and this event, so a stale `startedAt` left
          // by an earlier turn (whose task:start already cleared the phase) can
          // never be mistaken for this turn's start.
          setTaskInfo((prev) => ({
            startedAt: prev.phase === "queued" && prev.startedAt ? prev.startedAt : Date.now(),
            currentTool: null,
            retrying: null,
            phase: null,
            lastEventAt: Date.now(),
          }));
          // Baseline the seq cursor for this reply (task:start is seq 0), so
          // the first delta (seq 1) is the next contiguous one. NEVER lower a
          // cursor we've already advanced: a redelivered/late task:start
          // (reconnect racing a snapshot load) must not reset us to 0, or
          // already-applied deltas would re-classify as `apply` and duplicate.
          {
            const prevSeq = appliedSeqRef.current.get(data.messageId);
            const baseline = data.seq ?? 0;
            appliedSeqRef.current.set(
              data.messageId,
              prevSeq === undefined ? baseline : Math.max(prevSeq, baseline),
            );
          }
          // A new reply whose message this tab never drew (sent from another tab,
          // or a placed "next" now answered) — read it in, as a page opened
          // mid-turn does; the reply's row comes with it, never ahead of the
          // message it answers (deltas meanwhile wait for that read).
          if (!msgRef.current.some((m) => m.id === data.messageId) && msgRef.current.at(-1)?.role !== "user") {
            void loadHistory();
            break;
          }
          // Idempotent: if history already loaded this assistant row
          // (reconnect / cross-channel), don't append a duplicate.
          setMessages((prev) =>
            prev.some((m) => m.id === data.messageId)
              ? prev
              : [...prev, { id: data.messageId, role: "assistant", parts: [] }],
          );
          break;
        }

        case "task:reset": {
          // A runner retry threw away the partial reply — clear the streamed
          // parts so retry deltas don't append onto the abandoned attempt, and
          // move the cursor to the reset's seq.
          appliedSeqRef.current.set(data.messageId, data.seq);
          setMessages((prev) => resetReply(prev, data));
          break;
        }

        case "task:text-delta":
        case "task:reasoning-delta": {
          const type = data.type === "task:text-delta" ? "text" : "reasoning";
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msgs = [...prev];
            const msg = msgs[idx];
            const parts = [...msg.parts];
            const lastPart = parts[parts.length - 1];
            if (lastPart?.type === type) {
              parts[parts.length - 1] = { type, text: lastPart.text + data.delta };
            } else {
              parts.push({ type, text: data.delta });
            }
            msgs[idx] = { ...msg, parts };
            return msgs;
          });
          break;
        }

        case "task:tool-input-start": {
          // The model began a tool call; args haven't arrived yet. Show the
          // step immediately as a spinner with a generic label — `tool-call`
          // refines it once the parsed args land.
          setTaskInfo((prev) => ({ ...prev, currentTool: data.toolName }));
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msg = prev[idx];
            // A reconnect may replay it — don't add the same step twice.
            if (msg.parts.some((p) => p.type === "dynamic-tool" && p.toolCallId === data.toolCallId)) return prev;
            const msgs = [...prev];
            msgs[idx] = {
              ...msg,
              parts: [...msg.parts, {
                type: "dynamic-tool",
                toolCallId: data.toolCallId,
                toolName: data.toolName,
                // AI SDK 6 state for a call whose args are still streaming in.
                state: "input-streaming",
              }],
            };
            return msgs;
          });
          break;
        }

        case "task:tool-call": {
          setTaskInfo((prev) => ({ ...prev, currentTool: data.toolName }));
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msgs = [...prev];
            const msg = msgs[idx];
            const existing = msg.parts.some((p) => p.type === "dynamic-tool" && p.toolCallId === data.toolCallId);
            msgs[idx] = {
              ...msg,
              // Refine the step opened by tool-input-start: fill the parsed
              // args and mark the input complete (output still pending). If no
              // input-start was seen (older worker / missed event), add it.
              parts: existing
                ? msg.parts.map((p) =>
                    p.type === "dynamic-tool" && p.toolCallId === data.toolCallId
                      ? { ...p, state: "input-available", input: data.args }
                      : p,
                  )
                : [...msg.parts, {
                    type: "dynamic-tool",
                    toolCallId: data.toolCallId,
                    toolName: data.toolName,
                    state: "input-available",
                    input: data.args,
                  }],
            };
            return msgs;
          });
          break;
        }

        case "task:tool-result": {
          setTaskInfo((prev) => ({ ...prev, currentTool: null }));
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msgs = [...prev];
            const msg = msgs[idx];
            // Trust the server's explicit failure flag — a successful tool can
            // legitimately carry an `error: null` field, which must not read
            // as a failure (otherwise it flashes red mid-stream).
            const isError = data.isError === true;
            // The thrown message as errorText, the way the presenter draws the stored
            // row: an approval card tells a throw from an interruption by it, and must
            // not read "interrupted" until the reload at task:finish.
            const errorText = isError ? String((data.result as { error?: unknown } | undefined)?.error ?? "") : undefined;
            const parts = msg.parts.map((p) =>
              p.type === "dynamic-tool" && p.toolCallId === data.toolCallId
                ? { ...p, state: isError ? "output-error" : "output-available", output: data.result, errorText }
                : p,
            );
            msgs[idx] = { ...msg, parts };
            return msgs;
          });
          break;
        }

        case "task:tool-approval": {
          // Native HITL: the SDK suspended this tool call — flip it to
          // approval-requested so the card shows Approve/Reject and the composer
          // blocks. task:finish follows (the turn finalized as awaiting_approval);
          // loadHistory then re-derives the same state from the persisted marker.
          setTaskInfo((prev) => ({ ...prev, currentTool: null }));
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msgs = [...prev];
            const msg = msgs[idx];
            const parts = msg.parts.map((p) =>
              p.type === "dynamic-tool" && p.toolCallId === data.toolCallId
                ? { ...p, state: "approval-requested", approval: { id: data.approvalId } }
                : p,
            );
            msgs[idx] = { ...msg, parts };
            return msgs;
          });
          break;
        }

        case "task:ask": {
          // The runner suspended a no-execute `ask` call — flip the live tool
          // part to input-available and attach the form so the question card
          // renders and the composer blocks. task:finish follows (finalized as
          // awaiting_answer); loadHistory then re-derives the same state from the
          // persisted `answer` marker. (An `elicit:` toolCallId has no persisted
          // part yet — handled in the MCP elicitation phase.)
          setTaskInfo((prev) => ({ ...prev, currentTool: null }));
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === data.messageId);
            if (idx === -1) return prev;
            const msgs = [...prev];
            const msg = msgs[idx];
            const found = msg.parts.some((p) => p.type === "dynamic-tool" && p.toolCallId === data.toolCallId);
            const parts = found
              ? msg.parts.map((p) =>
                  p.type === "dynamic-tool" && p.toolCallId === data.toolCallId
                    ? { ...p, state: "input-available", askForm: data.form }
                    : p,
                )
              // An MCP elicitation (`elicit:` id) has no persisted tool-call part —
              // append a transient ask part so the same card renders mid-turn. It's
              // not persisted (elicitation is non-durable), so a reload drops it.
              : [...msg.parts, { type: "dynamic-tool" as const, toolCallId: data.toolCallId, toolName: "ask", state: "input-available", askForm: data.form }];
            msgs[idx] = { ...msg, parts };
            return msgs;
          });
          break;
        }

        case "task:finish": {
          // A stopped turn went idle at the click; its finish can land after the
          // next turn started, and must not idle that one.
          if (!stoppedRef.current.tasks.has(data.taskId)) goIdle();
          // Stop tracking this reply's seq — the turn is done; the reload
          // below brings back the final, authoritative content. Drop anything still
          // held for this reply too: with its cursor gone, a later drain would
          // read "nothing applied yet" and replay those deltas onto the finished
          // message, duplicating text the reload already brought back in full.
          if (data.messageId) {
            appliedSeqRef.current.delete(data.messageId);
            recovery.drop(data.messageId);
          }
          // Don't surface a failure via the bottom banner here: the server
          // has already persisted it on the message row (taskStatus:"failed"
          // + error), so the reload below brings it back as the message's own
          // durable ErrorNotice. Setting `error` would only flash the banner
          // for the one render before the reload clears it again — an
          // unreadable red blink above the composer. The banner is reserved
          // for load errors (loadHistory's own catch).
          refreshTurn(data.messageId);
          // A follow-up may have been queued behind this turn and be next in line
          // (or, if the user dismissed it, be gone) — either way this is stale now.
          void syncTask();
          break;
        }

        case "task:steer": {
          // Taken in at a step: the person's bubble settles at its anchor, read.
          setMessages((prev) => prev.map((m) => {
            if (m.id !== data.messageId) return m;
            const had = (m.metadata?.steers as { id: string }[] | undefined) ?? [];
            const fresh = data.steers.filter((s) => !had.some((h) => h.id === s.id));
            return fresh.length ? { ...m, metadata: { ...m.metadata, steers: [...had, ...fresh] } } : m;
          }));
          break;
        }

        case "task:notice": {
          // The provider stalled and the runner is re-streaming. Surface a
          // calm "model is slow, retrying" instead of a silent pause; the next
          // content delta clears it (see the GATED apply path above).
          if (data.notice.kind === "retrying") {
            // Read out here, not inside the updater: a closure erases the
            // discriminated-union narrowing `data.notice.kind` just established.
            const { attempt, max } = data.notice;
            setTaskInfo((prev) => ({ ...prev, retrying: { attempt, max } }));
          }
          // Which setup step the turn is in, for the stretches that stream
          // nothing. Applied only while we believe a turn is live: this event is
          // transient and unsequenced, so a "preparing" that arrives after its
          // own task:finish (out-of-order delivery, a reconnect flush) would
          // otherwise strand a phase label on an idle chat with no later event
          // left to clear it.
          if (data.notice.kind === "phase") {
            const { phase } = data.notice;
            setTaskInfo((prev) => (prev.startedAt ? { ...prev, phase } : prev));
          }
          break;
        }

        case "new_message": {
          // External message (e.g. Telegram) — reload. It may also have enqueued a
          // turn behind the reply in flight, which is the whole point of announcing
          // it: the words are in the transcript, the turn that answers them is not.
          loadHistory();
          void syncTask();
          break;
        }

        case "chat:compacted": {
          // A compaction checkpoint landed — reload so the transcript shows
          // the divider and the context meter re-derives from the new leaf.
          loadHistory();
          break;
        }

        case "chat:title": {
          // The sidebar swaps the name in on its own; this reload is for the TURN.
          // Titling is a background LLM call, and its accounting is appended to the
          // message row after `task:finish` has already reloaded — so without this
          // the (i) popover's request breakdown is short by one until the next
          // visit. Same shape as memory_saved below, and for the same reason.
          loadHistory();
          break;
        }

        case "chat:memory_saved": {
          // The post-turn extraction finished and saved something. It runs after
          // task:finish, so the reload that finish triggered ran too early to see it —
          // this is the second read, and the notice appears in the turn it belongs to
          // instead of on the next visit.
          refreshTurn(data.messageId);
          break;
        }
      }
      return true;
    };

    // Events that arrive past a gap (an SSE reconnect, a dropped NOTIFY, a payload
    // too big for one) are held here and replayed once a fresh DB snapshot covers
    // the hole — rather than dropped, which used to freeze the reply on screen for
    // the rest of the turn while the agent kept working. See stream-recovery.
    const recovery = createStreamRecovery<GapEvent>({
      reload: loadHistory,
      apply: applyEvent,
      cursors: appliedSeqRef.current,
    });

    // Text/reasoning deltas arrive in ~100ms server batches. Shown as they land
    // they read as slabs, so the pacer releases them word by word at a steady
    // cadence (see delta-pacer.ts); it also lengthens its tick on long replies,
    // since each applied delta re-renders the whole streaming message at O(its
    // full length) and 20 renders/s of that saturates a phone's main thread.
    // All other events are rare but order-sensitive relative to the deltas, so
    // they flush the backlog first and apply immediately.
    // A delta held here is applied a beat after it arrived, so the reply row can
    // disappear underneath it (a reload landing in between) — hold those for the
    // reconcile path rather than dropping them.
    const pacer = createDeltaPacer((event: TaskEvent & { delta: string }) => {
      if (!applyEvent(event)) recovery.hold(event as GapEvent);
    });

    // One connection per tab, shared with the sidebar — reconnect and backoff
    // live in the stream module, not here. SSE has no replay, so a RE-open
    // resyncs: anything published during the drop (a whole turn, a new message,
    // a title, a compaction) is otherwise lost until the next visit.
    let opened = false;
    const unsubscribe = subscribeEvents({
      onOpen: () => {
        sseHealthyRef.current = true;
        if (opened) {
          loadHistory();
          void syncTask();
        }
        opened = true;
      },
      onError: () => { sseHealthyRef.current = false; },
      onMessage: (event) => {
        const data = event as TaskEvent;

        // Only handle events for this chat
        if ("chatId" in data && data.chatId !== chatId) return;

        // A NOTIFY payload too big for Postgres (e.g. an oversized text burst)
        // arrives as a stripped marker carrying only `_truncated: true` plus the
        // ids — its body (delta/result) is gone. Honour the contract the realtime
        // layer promises and re-read this message from the DB, which holds the
        // full part. Deliberately leaves the cursor where it is: this seq was
        // never applied, so the events after it read as gapped and buffer
        // themselves until a snapshot covers the hole. (Big tool results are
        // already capped server-side, so this is a rare safety net.)
        // Both recovery paths flush the pacer first: what it holds is already counted
        // in the cursor, so the reload's snapshot is compared with what is DRAWN.
        if ((data as { _truncated?: boolean })._truncated) {
          pacer.flush();
          recovery.reconcile((data as { messageId?: string }).messageId ?? "");
          return;
        }

        // Reconcile gate: for seq-stamped streaming events, decide whether this
        // delta is already covered by our snapshot (ignore), the next one
        // (apply), or past a gap (reconcile from the DB). A delta with no seq
        // (legacy publisher) always applies, so nothing else regresses.
        if (GATED.has(data.type) && "messageId" in data) {
          const mid = data.messageId as string;
          const seq = (data as { seq?: number }).seq;
          const action = classifyStreamEvent(appliedSeqRef.current.get(mid) ?? -1, seq);
          if (action === "ignore") return;
          // Past a gap: hold the event instead of dropping it, so the reload's
          // snapshot can be topped up with everything it doesn't cover.
          if (action === "reconcile") { pacer.flush(); recovery.hold(data as GapEvent); return; }
          // action === "apply": advance the cursor, then run the handler below.
          // (The cursor advances at receive time even for buffered deltas —
          // classification is about arrival order, not paint time.)
          if (typeof seq === "number") appliedSeqRef.current.set(mid, seq);
          // Content is flowing again — clear any "retrying" notice from a stall.
          setTaskInfo((prev) => (prev.retrying ? { ...prev, retrying: null } : prev));
        }

        if (data.type === "task:text-delta" || data.type === "task:reasoning-delta") {
          pacer.enqueue(data);
          return;
        }
        pacer.flush();
        if (!applyEvent(data)) recovery.hold(data as GapEvent);
      },
    });

    return () => {
      sseHealthyRef.current = false;
      recovery.dispose();
      pacer.dispose();
      unsubscribe();
    };
  }, [chatId, loadHistory, refreshTurn, syncTask, goIdle]);

  // ── Polling fallback — only really needed when SSE is down ──
  useEffect(() => {
    if (status !== "running") return;

    let ticks = 0;
    const poll = setInterval(() => {
      ticks += 1;
      // When SSE is healthy it already delivers task:finish — running a full
      // poll alongside it every 3s is wasted load. Poll aggressively only while
      // SSE is down; otherwise keep a light insurance check (~every 21s).
      if (sseHealthyRef.current && ticks % 7 !== 0) return;

      fetch(`/api/tasks?chatId=${chatId}`)
        // A failed REQUEST is not an answer. `!r.ok -> null` used to read as "no
        // task is running", so one 500 or 429 from this insurance poll dropped the
        // UI to idle, cleared taskId and killed the stop button while the turn was
        // still going. Reject instead, and let the catch below ignore it — the next
        // tick asks again.
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`tasks ${r.status}`))))
        .then((task: TaskProbe | null) => {
          // A queued row is still this chat's turn, only not claimed yet (every
          // worker busy). Follow its id so Stop reaches the turn that is live now.
          if (task && isLive(task)) {
            setTaskId(task.id);
          } else {
            goIdle();
            // The reply we were showing, or — if its task:start never reached us —
            // the one before it, whose turn onward still covers the missed one.
            refreshTurn(msgRef.current.findLast((m) => m.role === "assistant")?.id);
            clearInterval(poll);
          }
        })
        .catch(() => {});
    }, 3000);

    return () => clearInterval(poll);
  }, [status, chatId, refreshTurn, goIdle]);

  // ── Ensure chat row exists in DB (needed before file upload) ──
  const ensureChatRef = useRef(false);
  const ensureChat = useCallback(async () => {
    if (ensureChatRef.current) return;
    ensureChatRef.current = true;
    await fetch("/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: chatId, projectId }),
    }).catch(() => {}); // ignore conflict (chat already exists)
  }, [chatId, projectId]);

  // ── Send message ───────────────────────────────────────────
  // Attachments arrive already uploaded (the composer uploads eagerly on attach,
  // so the bytes are in the sandbox before send) — we only carry their refs here.
  const sendMessage = useCallback(
    // `thinkAmount` rides along on the SEND only. Every other path (rerun, edit,
    // regenerate) acts on a chat that already exists, whose row the composer has
    // already PATCHed; a first send is the one case where there is no row yet, so
    // the value has to travel with the request that creates it.
    async (text: string, model: string, attachedFiles?: FileRef[], messageId?: string, thinkAmount?: string, replyTo?: ReplyTo) => {
      const files = attachedFiles ?? [];
      if (!text.trim() && files.length === 0) return;

      const displayText = text.trim() || (files.length > 0 ? t("processFiles") : "");

      // Optimistically add the user message. Carry the attachment refs in
      // metadata so the bubble shows thumbnails immediately — before history
      // reloads — matching what the server persists.
      const userMsg: Message = {
        // A stable id supplied by the caller (the send queue) makes the whole
        // send idempotent: the server upserts on this id (onConflictDoNothing),
        // so the same queued message draining from two tabs collapses to one row
        // instead of producing a duplicate bubble.
        id: messageId ?? nanoid(),
        role: "user",
        parts: [{ type: "text", text: displayText }],
        // `sending`: drawn with a clock until the server has it (then one tick).
        metadata: { ...(files.length > 0 ? { attachedFiles: files } : {}), ...(replyTo ? { replyTo } : {}), sending: true },
      };
      const currentMessages = [...msgRef.current, userMsg];
      setMessages(currentMessages);
      setStatus("running");
      startWaiting();
      // Preserve this message across any reload until it's durably persisted —
      // a prior turn finishing mid-POST would otherwise reload it away.
      pendingRef.current = [...pendingRef.current, userMsg];
      const clicks = stoppedRef.current.clicks;

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chatId,
            projectId,
            model,
            thinkAmount,
            userMessage: displayText,
            userMessageId: userMsg.id,
            attachedFiles: files.length > 0 ? files : undefined,
            replyTo,
          }),
        });

        if (!res.ok) throw await refusal(res, t);

        const { taskId: newTaskId, placed } = (await res.json()) as { taskId: string; placed?: "steer" | "next" };
        // The server put it into the reply already running (a send that raced the
        // turn starting or stopping): not a turn of its own, so no row here — the
        // caller draws it inside that reply until the reply shows it.
        if (placed) {
          pendingRef.current = pendingRef.current.filter((m) => m.id !== userMsg.id);
          setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
          return placed;
        }
        pendingRef.current = pendingRef.current.map((m) => (m.id === userMsg.id ? { ...m, metadata: { ...m.metadata, sending: undefined } } : m));
        setMessages((prev) => prev.map((m) => (m.id === userMsg.id ? { ...m, metadata: { ...m.metadata, sending: undefined } } : m)));
        adoptSent(newTaskId, clicks);
      } catch (e) {
        pendingRef.current = pendingRef.current.filter((m) => m.id !== userMsg.id);
        setMessages((prev) => prev.filter((m) => m.id !== userMsg.id));
        goIdle();
        // fetch() rejects with a TypeError when the network itself fails (offline,
        // DNS, connection reset) — swap the browser's raw, English "Failed to
        // fetch"/"Load failed" for a localized line. HTTP errors above are already
        // thrown as localized Error strings, so they pass through untouched.
        // `offline` lets the composer keep the message as a failed bubble with a retry.
        throw e instanceof TypeError ? Object.assign(new Error(t("offline")), { offline: true }) : e;
      }
    },
    [chatId, projectId, t, startWaiting, goIdle, adoptSent],
  );

  // ── Re-run the tail (regenerate / edit) ────────────────────
  // Both share a shape: truncate the DB from a point, set the optimistic
  // history, then POST to /api/chat. `model` carries the currently-selected model
  // so re-running after a model switch uses the new one; omitting it lets the
  // server reuse the chat's persisted model. An empty userMessage means "don't
  // insert a new user row" (regenerate); a non-empty one re-inserts the edited
  // message (edit).
  const rerun = useCallback(
    async (history: Message[], userMessage: string, userMessageId?: string, attachedFiles?: FileRef[], model?: string, parentId?: string | null) => {
      // Non-destructive: the server inserts a sibling branch under the explicit
      // `parentId` we compute here, so the previous version stays reachable via
      // ‹ i/N ›. `history` only draws the optimistic transcript — it is never sent.
      // Passing parentId is what makes an edit a sibling instead of an append: the
      // server anchors a *normal* send to the chat's leaf, so edit MUST state its
      // own (older) parent — null when editing the first message.
      setMessages(history);
      setStatus("running");
      startWaiting();
      const clicks = stoppedRef.current.clicks;
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chatId,
            projectId,
            userMessage,
            userMessageId,
            parentId,
            model,
            // Edit only changes the text — the original attachments ride along so
            // the server re-persists them and the runner re-feeds them to the model.
            attachedFiles: attachedFiles?.length ? attachedFiles : undefined,
          }),
        });
        // An edit sends a message; only a regenerate (no userMessage) does not.
        if (!res.ok) throw await refusal(res, t, userMessage ? "requestFailed" : "rerunFailed");
        const { taskId: newTaskId } = await res.json();
        adoptSent(newTaskId, clicks);
      } catch (e) {
        goIdle();
        loadHistory(); // the DB and UI may now disagree — resync from source
        // See sendMessage: turn a raw fetch network reject into a localized line.
        throw e instanceof TypeError ? new Error(t("offline")) : e;
      }
    },
    [chatId, projectId, t, loadHistory, startWaiting, goIdle, adoptSent],
  );

  // Regenerate: drop the latest assistant reply and re-run the same prompt.
  const regenerate = useCallback(async (model?: string) => {
    const msgs = msgRef.current;
    const lastAssistantIdx = msgs.findLastIndex((m) => m.role === "assistant");
    if (lastAssistantIdx === -1) return;
    const history = msgs.slice(0, lastAssistantIdx);
    if (!history.some((m) => m.role === "user")) return;
    // The new reply answers the message the old one did — named explicitly, since
    // the server no longer reads it off a history array.
    await rerun(history, "", undefined, undefined, model, history[history.length - 1].id);
  }, [rerun]);

  // Edit: replace a user message's text and re-run from there.
  const editMessage = useCallback(async (messageId: string, newText: string, model?: string, files?: FileRef[]) => {
    const text = newText.trim();
    const msgs = msgRef.current;
    const idx = msgs.findIndex((m) => m.id === messageId);
    if (idx === -1) return;
    const history = msgs.slice(0, idx);
    // An edit settles BOTH halves of the message. `files` is what the editor
    // ended on — including "none left", which is why an explicit array has to
    // win over the old metadata rather than being merged with it. Without an
    // editor supplying one (a caller that only rewrites text) the message keeps
    // what it had. The refs ride in metadata so the bubble shows its thumbnails
    // optimistically, and through rerun so the server re-persists and re-feeds
    // them to the model.
    const attachedFiles = files ?? (msgs[idx].metadata as { attachedFiles?: FileRef[] } | undefined)?.attachedFiles;
    // Nothing to say and nothing to show: an empty turn would burn a reply on a
    // blank prompt.
    if (!text && !attachedFiles?.length) return;
    // A files-only edit still sends words, as sendMessage does: an empty
    // userMessage is how a regenerate says "save no user row", so the edit would
    // be dropped and the reply re-run off whatever preceded it.
    const sent = text || t("processFiles");
    // The edited message is a sibling of the original, so its parent is whatever
    // preceded the original in the visible path (null = the original was the
    // first message). Passed explicitly so the server branches instead of
    // appending to the current leaf. The first row held may have earlier ones
    // above it that were never loaded, so it names its own — and the optimistic
    // row carries it too, or "Show earlier" would vanish until the turn settles.
    const parentId = history[history.length - 1]?.id ?? parentOf(msgs[idx]);
    const edited: Message = {
      id: nanoid(),
      role: "user",
      parts: [{ type: "text", text: sent }],
      metadata: { parentId, ...(attachedFiles?.length ? { attachedFiles } : {}) },
    };
    await rerun([...history, edited], sent, edited.id, attachedFiles, model, parentId);
  }, [rerun, t]);

  // ── Switch branch (‹ i/N › version arrows) ─────────────────
  // Point the chat at another sibling's branch, then resync from the server,
  // which returns that branch as the visible conversation.
  const switchBranch = useCallback(async (messageId: string, direction: "prev" | "next") => {
    await fetch("/api/chat", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, messageId, direction }),
    }).catch(() => {});
    // From the switched message's parent down: that row is on both versions, so the
    // stretch above it stays put while everything below is the new version. Only a
    // parent we hold: reaching back to one above the window would read the whole
    // conversation from there, where a plain tail read simply replaces what is held.
    const parent = parentOf(msgRef.current.find((m) => m.id === messageId));
    fetchHistory(msgRef.current.some((m) => m.id === parent) ? parent : null);
  }, [chatId, fetchHistory]);

  // ── Fork from a message into a new independent chat ─────────
  const forkChat = useCallback(async (fromMessageId: string): Promise<string | null> => {
    const res = await fetch("/api/chats/fork", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, fromMessageId }),
    }).catch(() => null);
    if (!res || !res.ok) return null;
    const { id } = (await res.json()) as { id: string };
    return id;
  }, [chatId]);

  // ── Stop / Cancel ──────────────────────────────────────────
  const stop = useCallback(async () => {
    stoppedRef.current.clicks++;
    const shown = freezeStopped(taskId);
    // The taskId may be unknown to this client even while it shows "running":
    // a turn started elsewhere (Telegram, another tab) or via an SSE task:start
    // we adopted without a local POST, or a reconnect that found a running
    // message. Resolve the chat's live task on demand so the button is never a
    // dead no-op. If nothing is actually running, clear the stuck spinner anyway
    // — that itself un-hangs a chat the UI wrongly believes is still working.
    let id = taskId;
    if (!id) {
      id = await fetch(`/api/tasks?chatId=${chatId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((task: TaskProbe | null) => (task && isLive(task) ? task.id : null))
        .catch(() => null);
    }
    // The cancel endpoint handles both: a running turn is flagged, a queued one
    // is removed outright (cancelQueuedTurn).
    if (id) {
      stoppedRef.current.tasks.add(id);
      await cancelTask(id, shown).catch(() => {});
    }
  }, [taskId, chatId, freezeStopped]);

  // A tool call is suspended awaiting the user — a `manage` approval OR an `ask`
  // question. The composer blocks (like Claude Code) so the card is the only next
  // action. Once decided/answered the part leaves the awaiting state, so this
  // clears itself. Only the LAST message can wait: a card the chat already went
  // past (a follow-up queued while its reply ran) is settled by the turn that
  // passed it, and must not block the composer meanwhile.
  const last = messages.at(-1);
  const awaitingInput = last?.role === "assistant" && last.parts.some((p) =>
    p.type === "dynamic-tool" && (p.state === "approval-requested" || (p.toolName === "ask" && p.askForm && p.state === "input-available")),
  );

  return {
    messages: hydrated ? messages : NO_MESSAGES, status, error, historyLoaded, sendMessage, regenerate, editMessage, switchBranch,
    hasEarlier: hydrated && hasEarlier, loadEarlier, seekMessage: fetchHistory,
    forkChat, stop, ensureChat, reload: loadHistory, isLoading: status === "running",
    awaitingInput, settling: settling > 0, taskInfo,
    // Never our OWN in-flight turn. A direct send from this tab is queued for the
    // moments between the POST and a worker claiming it, and announcing "a message
    // from another device is waiting" for the message the user just typed here is
    // the one thing this caption must not do.
  };
}
