import { sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, pool } from "@/lib/db";
import { realtime } from "@/lib/realtime";
import { releaseHold } from "@/lib/billing/limits";
import { publishTaskEvent } from "@/lib/tasks/events";
import type { MessageMeta, StoredPart, Steer } from "@/lib/chat/contracts";
import type { TaskOrigin } from "./delivery";
import { UNDECIDED_APPROVAL_REASON } from "@/lib/chat/tool-results";
import { INTERRUPTED_ERROR, INTERRUPTED_PARTIAL_ERROR, type LLMErrorCategory } from "@/lib/errors/friendly";
import { log } from "@/lib/log";
import { replyText } from "@/lib/chat/tree";

/**
 * Durable task queue on Postgres. Tasks are rows; a worker claims them
 * atomically with FOR UPDATE SKIP LOCKED and holds a time-bounded lease it
 * must renew via heartbeat. If a worker dies, its lease expires and the task
 * is reconciled — no zombies, no in-memory state, works with the user's tab
 * closed.
 */

export const LEASE_SECONDS = 60;
/** How long a Stop may go unhonoured before reconcileZombies finalizes the turn as
 *  cancelled itself. A live runner honours one within a second; this only catches a
 *  run wedged on an await nothing aborts, and leaves a slow finishing write its time. */
export const CANCEL_GRACE_SECONDS = 30;

/**
 * Count of in-flight AUXILIARY work — the fire-and-forget LLM calls a finished
 * turn spawns (memory maintenance, chat-title generation, compaction). These
 * outlive the task that launched them (runAgentTask resolves the moment the main
 * reply is finalized), so the worker's drain — which only watches the task
 * in-flight count — used to exit on SIGTERM while they were still running,
 * killing them mid-flight (lost spend, dropped compaction checkpoints).
 *
 * `trackAux` wraps such a promise so the count rises for its lifetime and falls
 * when it settles; the worker's drain adds `auxInFlight()` to its wait condition
 * so a deploy/restart lets this work finish within the existing grace window.
 * Module-level (not per-request) so the single worker loop can observe it.
 */
const g = globalThis as unknown as { __auxInFlight?: number };
export function auxInFlight(): number {
  return g.__auxInFlight ?? 0;
}
export function trackAux<T>(p: Promise<T>): Promise<T> {
  g.__auxInFlight = (g.__auxInFlight ?? 0) + 1;
  return p.finally(() => {
    g.__auxInFlight = (g.__auxInFlight ?? 1) - 1;
  });
}

export type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface TaskRow {
  id: string;
  chat_id: string;
  user_id: string;
  status: TaskStatus;
  error: string | null;
  payload: unknown;
  lease_expires_at: Date | null;
  heartbeat_at: Date | null;
  worker_id: string | null;
  cancel_requested: boolean;
  attempts: number;
  created_at: Date;
  updated_at: Date;
}

/**
 * A drizzle transaction, or the pool-backed `db` when there isn't one. Mirrors
 * the marketplace's `OperationTx` — the way this codebase lets a caller pull a
 * module's own write into a wider transaction without the module growing a
 * second implementation of it.
 */
export type QueueTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

/** Wake a worker for a turn enqueued inside a transaction. Call it AFTER the
 *  commit: before it, the row the woken worker goes looking for isn't visible to
 *  any other connection, and the wake is wasted. */
export async function notifyTaskEnqueued(id: string): Promise<void> {
  await realtime.publish("task_enqueued", { id });
}

/**
 * Wake now, unless we're inside a caller's transaction (see notifyTaskEnqueued).
 *
 * Best-effort, and that is load-bearing rather than laziness. The task row is
 * already durably inserted by the time this runs, so a lost NOTIFY costs at most
 * one poll interval of latency — whereas THROWING turned a turn that WILL run into
 * a caller-visible failure. Every caller reads that throw as "the enqueue did not
 * happen" and releases the budget hold it reserved for the turn (the chat route,
 * Telegram, an automation, the runner's late-steer follow-up), and then the poll
 * picks the row up and runs it with no reservation at all — the budget gate
 * bypassed by the very error handling meant to protect it.
 *
 * Nothing depends on the throw: the transactional callers do not wake through here
 * at all, they await `notifyTaskEnqueued` after their commit and own its outcome.
 */
async function wake(id: string, tx?: QueueTx): Promise<void> {
  if (tx) return;
  try {
    await realtime.publish("task_enqueued", { id });
  } catch (err) {
    log.warn("task enqueue wake-up failed; the worker's poll will pick the row up", { id, err: String(err) });
  }
}

/**
 * Enqueue a turn for a chat, coalescing instead of duplicating.
 *
 * A chat holds at most one pending (queued) turn — enforced in the DB by the
 * `uq_tasks_one_queued_per_chat` partial unique index, not by hope. So if the
 * chat already has a pending turn (because another tab/device/Telegram message
 * or a stale-after-failure client just enqueued one), this insert conflicts and
 * we DON'T create a second turn: the caller already persisted the user message,
 * and the existing pending turn rebuilds its context from the live tree when it
 * runs (see runAgentTask), so the new message folds into that one reply.
 *
 * Returns the id of the turn that will actually answer — the freshly inserted
 * one, or the existing pending one it folded into — so the caller hands the
 * client a taskId that maps to a real, cancellable turn (never a phantom).
 * `created` says which happened; we only wake a worker when a turn was truly
 * created (a folded message rides a turn a worker will already pick up).
 *
 * Pass `tx` to enqueue inside a caller's transaction — the resume paths do, so
 * that recording a decision and queuing the turn that acts on it either both
 * happen or neither does (see manage/ask `authed.ts`). In that mode the wake-up
 * NOTIFY is NOT sent: it rides a separate connection, so a worker woken before
 * the commit would look for a row that isn't visible yet and fall back to its
 * 5s poll. The caller must call `notifyTaskEnqueued` AFTER it commits.
 */
export async function enqueueTask(input: {
  id: string;
  chatId: string;
  userId: string;
  payload: unknown;
}, tx?: QueueTx): Promise<{ id: string; created: boolean }> {
  const exec = tx ?? db;
  // One round-trip: try the insert; if the partial unique index rejects it,
  // fall through to the chat's existing pending turn. Exactly one row comes back
  // — the inserted row (created=true) OR the incumbent (created=false) — because
  // the second arm is gated on the insert having produced nothing.
  const first = await exec.execute(sql`
     WITH ins AS (
       INSERT INTO tasks (id, chat_id, user_id, status, payload)
       VALUES (${input.id}, ${input.chatId}, ${input.userId}, 'queued', ${JSON.stringify(input.payload)}::jsonb)
       ON CONFLICT (chat_id) WHERE status = 'queued' DO NOTHING
       RETURNING id
     )
     SELECT id, true AS created FROM ins
     UNION ALL
     SELECT id, false AS created FROM tasks
      WHERE chat_id = ${input.chatId} AND status = 'queued' AND NOT EXISTS (SELECT 1 FROM ins)
      LIMIT 1`);
  const row = (first.rows as { id: string; created: boolean }[])[0];
  if (row) {
    if (row.created) await wake(row.id, tx);
    return row;
  }
  // Neither arm returned a row: the incumbent was claimed (queued → running)
  // between our failed insert and the SELECT, so the partial unique index (QUEUED
  // rows only) no longer constrains the chat and the SELECT saw nothing. Loop the
  // insert-then-find a few times to settle the race deterministically:
  //   • the slot is free now → the re-insert creates a real queued follow-up
  //     carrying THIS message's payload (model switch / attachments), instead of
  //     dropping it onto the running turn (which re-reads only message TEXT);
  //   • another queued turn beat us to the freed slot → return THAT incumbent's
  //     real id so the caller's stop button targets the turn that will answer.
  // Either way we return a real, cancellable task id — never our own uninserted id.
  for (let attempt = 0; attempt < 5; attempt++) {
    const retry = await exec.execute(sql`
      INSERT INTO tasks (id, chat_id, user_id, status, payload)
       VALUES (${input.id}, ${input.chatId}, ${input.userId}, 'queued', ${JSON.stringify(input.payload)}::jsonb)
       ON CONFLICT (chat_id) WHERE status = 'queued' DO NOTHING
       RETURNING id`);
    const inserted = (retry.rows as { id: string }[])[0];
    if (inserted) {
      await wake(inserted.id, tx);
      return { id: inserted.id, created: true };
    }
    const incumbent = await exec.execute(sql`
      SELECT id FROM tasks WHERE chat_id = ${input.chatId} AND status = 'queued' LIMIT 1`);
    const existing = (incumbent.rows as { id: string }[])[0];
    if (existing) return { id: existing.id, created: false };
    // Raced again (the incumbent was claimed before we read it): loop and retry.
  }
  // Sustained churn kept flipping the slot for every attempt (not seen in practice
  // — a chat has one human driving it). Surface it rather than hand back an id that
  // maps to no task; the caller persisted the message, so a manual resend recovers.
  throw new Error(`enqueueTask: could not settle a turn for chat ${input.chatId}`);
}

/** Atomically claim the oldest queued task, taking a lease. Returns null if none. */
export async function claimNextTask(workerId: string): Promise<TaskRow | null> {
  const { rows } = await pool.query<TaskRow>(
    `UPDATE tasks
        SET status = 'running',
            worker_id = $1,
            lease_expires_at = now() + ($2 || ' seconds')::interval,
            heartbeat_at = now(),
            attempts = attempts + 1,
            updated_at = now()
      WHERE id = (
        SELECT t.id FROM tasks t
        INNER JOIN chats candidate_chat ON candidate_chat.id = t.chat_id
         WHERE t.status = 'queued'
           -- Serialize the workspace, not merely the chat. Every chat in one
           -- project mounts the same files, memory, and connectors; running two
           -- turns there concurrently creates nondeterministic writes. A chat
           -- outside a project is its own workspace. The transaction-scoped
           -- advisory lock closes the two-worker claim race: only one claimant
           -- may evaluate a workspace until its running row is committed.
           AND pg_try_advisory_xact_lock(
             hashtext(COALESCE(candidate_chat.project_id, candidate_chat.id))
           )
           AND NOT EXISTS (
             SELECT 1 FROM tasks r
             INNER JOIN chats running_chat ON running_chat.id = r.chat_id
              WHERE COALESCE(running_chat.project_id, running_chat.id) =
                    COALESCE(candidate_chat.project_id, candidate_chat.id)
                AND r.status = 'running'
                AND r.lease_expires_at > now()
         )
         ORDER BY t.created_at
         FOR UPDATE OF t SKIP LOCKED
         LIMIT 1
      )
      RETURNING *`,
    [workerId, String(LEASE_SECONDS)],
  );
  return rows[0] ?? null;
}

/**
 * Remove the other queued tasks for a chat, returning them. Used to batch a
 * burst of follow-up messages: the turn that's about to run answers from the
 * chat's latest message and absorbs the tasks those follow-ups created, so the
 * whole burst becomes one reply instead of a reply each. An approval/ask
 * continuation is not a follow-up: deleting it would leave its suspended row
 * waiting on a task that no longer exists.
 */
export async function absorbQueuedTasks(chatId: string, exceptId: string, tx: QueueTx = db): Promise<TaskRow[]> {
  const { rows } = await tx.execute(sql`
    DELETE FROM tasks WHERE chat_id = ${chatId} AND status = 'queued' AND id <> ${exceptId}
       AND payload->>'resumeMessageId' IS NULL RETURNING *`);
  return rows as unknown as TaskRow[];
}

/**
 * Renew a running task's lease. Returns null if the task is no longer ours —
 * which the runner's monitor treats as "lost lease" and aborts on — and otherwise
 * the row's `cancel_requested`, read in the same statement so the monitor's 5s tick
 * is one round trip per running task rather than two.
 *
 * `lease_expires_at > now()` is part of the guard, not decoration: an EXPIRED
 * lease may never be renewed. `claimNextTask` excludes a workspace only while
 * some running task there still holds an unexpired lease, so the instant ours
 * lapses another worker is free to start a turn in the same workspace. A worker
 * that froze past expiry (a long GC pause, a DB outage) and then resurrected its
 * own lease would silently un-do that mutual exclusion after the fact and write
 * into files a second turn is already using. Refusing the renewal makes the
 * frozen worker stand down instead, which is the only safe direction.
 *
 * Losing the lease costs a full minute of missed renewals (LEASE_SECONDS) while
 * the monitor retries every 5s, so this is not tripped by one hiccup.
 */
export async function heartbeat(id: string, workerId: string): Promise<{ cancelRequested: boolean } | null> {
  const { rows } = await pool.query<{ cancel_requested: boolean }>(
    `UPDATE tasks
        SET heartbeat_at = now(),
            lease_expires_at = now() + ($2 || ' seconds')::interval
      WHERE id = $1 AND status = 'running' AND worker_id = $3
        AND lease_expires_at > now()
      RETURNING cancel_requested`,
    [id, String(LEASE_SECONDS), workerId],
  );
  return rows[0] ? { cancelRequested: rows[0].cancel_requested } : null;
}

/**
 * Mark a task finished, but only if nothing has finished it already.
 *
 * Compare-and-set against a terminal status, because the write races
 * `reconcileZombies`: a worker that stalled long enough to lose its lease gets
 * reaped to `failed`, and if it then wakes up an unconditional UPDATE would revive
 * the row as `completed` — the user watching the turn sees "interrupted" flip to an
 * answer, or the reverse. The 15-second reap margin makes that rare; this makes it
 * impossible. First terminal status wins.
 *
 * Returns false when the row was already terminal, i.e. this run no longer owns the
 * turn's outcome.
 */
export async function finalizeTask(
  id: string,
  status: Extract<TaskStatus, "completed" | "failed" | "cancelled">,
  error?: string | null,
  /** The worker claiming the outcome. Adds an ownership check to the CAS; omit only
   *  where there is no run to own the row (clearing a still-queued task). */
  workerId?: string,
  /** To commit the outcome together with a write that depends on owning it. */
  tx: QueueTx = db,
): Promise<boolean> {
  const { rowCount } = await tx.execute(sql`
    UPDATE tasks SET status = ${status}, error = ${error ?? null}, updated_at = now()
     WHERE id = ${id} AND status NOT IN ('completed', 'failed', 'cancelled')
       ${workerId ? sql`AND worker_id = ${workerId}` : sql``}`);
  return (rowCount ?? 0) > 0;
}

/**
 * Settle a turn's outcome: the task's terminal status and the assistant message's
 * final content/metadata, in ONE transaction, gated by the same compare-and-set as
 * {@link finalizeTask}.
 *
 * Guarding only the task row is not enough. What the user actually sees is the
 * message row and the realtime event, so a reaped worker that wakes up could leave
 * the task `failed` while rewriting the message to `completed` and pushing the
 * answer out — the "interrupted flips to an answer" the reaper exists to prevent,
 * just moved one table over. Binding both writes to the CAS makes the outcome a
 * single decision: whoever wins it owns the message, the event, the channel push and
 * the follow-up work; whoever loses must not touch any of them.
 *
 * Returns false when the outcome was already settled — by then `reconcileZombies`
 * has told the user the turn was interrupted, and that verdict stands.
 *
 * Money is deliberately NOT part of this: tokens were really spent whoever owns the
 * outcome, so the caller settles the usage ledger before calling and regardless of
 * the answer here.
 *
 * Throwing is NOT the same answer as `false`. False means someone else owns the
 * outcome and the caller must stand down; a throw means the question is unanswerable
 * (the database is unreachable) — and then nobody else recorded an outcome either,
 * so a caller whose job is to report a failure should still report it.
 */
export async function commitTurnOutcome(input: {
  taskId: string;
  workerId: string;
  status: Extract<TaskStatus, "completed" | "failed" | "cancelled">;
  error?: string | null;
  message: {
    id: string;
    content: string;
    metadata: MessageMeta;
    /**
     * Set when the assistant row does not exist yet — a failure before the reply was
     * ever inserted (e.g. the provider was gone at setup). The row is inserted and
     * the chat's leaf moved to it inside this same transaction, so the failure is a
     * visible message rather than a silent dead end.
     *
     * This is why the insert cannot be left outside: `reconcileZombies` repairs an
     * existing message stranded at `running`, but it cannot conjure one that was
     * never written — so a crash between the CAS and an out-of-transaction insert
     * would leave a terminal task with nothing in the chat at all.
     */
    insert?: { chatId: string; parentId: string | null; platform: string };
  };
  /**
   * A branch's report to the main conversation that started it: a `background_jobs`
   * row born `finished` on the main, which the job-notice pipeline delivers. Written
   * here, after the CAS, so only the run that owns the outcome reports, once. The
   * statement itself decides whether this turn reports at all: only when the reply
   * answers the branch's brief (`platform = 'branch'`, so not a message the person
   * typed in the branch) — or, once, the first reply after a brief the person stopped
   * before it reported — and the parent is still a main conversation (a project's
   * deleted main is retired, a deleted one is gone). Otherwise it inserts nothing.
   */
  report?: { state: "done" | "failed"; summary: string; chain: number; requestModel?: string; origin?: TaskOrigin };
  /**
   * The messages this turn's inbox still holds (see keepInbox), written as the person's
   * own rows in the SAME transaction that ends the turn. `kept` is filled in.
   */
  inbox?: InboxInput & { kept?: KeptInbox | null };
}): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      `UPDATE tasks SET status = $2, error = $3, updated_at = now()
        WHERE id = $1 AND worker_id = $4 AND status NOT IN ('completed', 'failed', 'cancelled')`,
      [input.taskId, input.status, input.error ?? null, input.workerId],
    );
    if (!rowCount) {
      await client.query("ROLLBACK");
      return false;
    }
    const { id, content, metadata, insert } = input.message;
    const meta = JSON.stringify(metadata);
    if (insert) {
      await client.query(
        `INSERT INTO messages (id, chat_id, parent_id, role, content, platform, metadata)
         VALUES ($1, $2, $3, 'assistant', $4, $5, $6::jsonb)`,
        [id, insert.chatId, insert.parentId, content, insert.platform, meta],
      );
      await client.query(`UPDATE chats SET active_leaf_id = $1 WHERE id = $2`, [id, insert.chatId]);
    } else {
      const { rowCount } = await client.query(
        `UPDATE messages SET content = $2, metadata = $3::jsonb WHERE id = $1`,
        [id, content, meta],
      );
      // The reply row is gone — deleted (or its subtree pruned) between this task
      // being enqueued and reaching here. Without this check the UPDATE matched
      // nothing, the transaction committed, and the task reported COMPLETED with no
      // reply anywhere in the chat: a turn that both succeeded and left no trace.
      // Roll back and answer like any other lost race, so the caller stands down
      // instead of claiming an outcome it did not write.
      if (rowCount === 0) {
        await client.query("ROLLBACK");
        // `false` otherwise means "another actor owns this outcome", and the callers
        // log exactly that. This case is different and must not hide inside it: the
        // task WAS ours and the reply is simply gone. Named here so a genuinely lost
        // reply is greppable rather than reading as an ordinary lost race.
        console.warn(`[queue] reply row ${id} is gone; standing down instead of reporting an outcome for task ${input.taskId}`);
        return false;
      }
    }
    if (input.inbox) input.inbox.kept = await keepInbox(client, input.taskId, id, input.inbox);
    if (input.report) {
      const { state, summary, chain, requestModel, origin } = input.report;
      await client.query(
        `INSERT INTO background_jobs (id, chat_id, user_id, session_key, job_id, command, chain, turn, status, result, finished_at)
         SELECT $1, m.id, b.user_id, coalesce(m.project_id, m.id), b.id, coalesce(b.title, ''), $3,
                jsonb_strip_nulls(jsonb_build_object('requestModel', $4::text, 'projectId', m.project_id, 'origin', $6::jsonb)),
                'finished', $5::jsonb, now()
           FROM messages r
           JOIN messages u ON u.id = r.parent_id
           JOIN chats b ON b.id = r.chat_id
           JOIN chats m ON m.id = b.parent_chat_id AND m.kind = 'main' AND m.user_id = b.user_id
          WHERE r.id = $2
            AND (u.platform = 'branch'
              -- A brief the person stopped never reported; their next message picks the
              -- work back up, so its reply is the one that reports.
              OR (EXISTS (SELECT 1 FROM messages x WHERE x.chat_id = b.id AND x.platform = 'branch')
                  AND NOT EXISTS (SELECT 1 FROM background_jobs j WHERE j.job_id = b.id)))`,
        [nanoid(), id, chain, requestModel ?? null, JSON.stringify({ outcome: "branch", state, summary }), origin ? JSON.stringify(origin) : null],
      );
    }
    await client.query("COMMIT");
    return true;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

type InboxInput = {
  chatId: string;
  platform: string;
  /** Inherited from the half of this turn that suspended, if any. */
  carried: Steer[];
  /** How far the runner's read cursor got into `tasks.steers`. */
  read: number;
};
export type KeptInbox = { ids: string[]; count: number; activated: boolean; attachedFiles: { name: string; type: string }[] };

/**
 * Write the messages a turn never folded in as the person's own rows, each under its
 * own (client) id, in the order they were sent, right under the reply.
 *
 * Runs inside the transaction that ends the turn, after the task row is locked by that
 * UPDATE: a send placed meanwhile waits on the lock, then finds the turn over and becomes
 * a turn of its own, chained after these. Anything that already hangs under the reply
 * (a send after Stop, another channel) was said after these, so it is moved to follow
 * them; the leaf moves only if it was the reply itself (`activated`). Nothing is a
 * hidden sibling, nothing jumps the order on screen.
 */
export async function keepInbox(
  client: { query: (text: string, params: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }> },
  taskId: string,
  replyId: string,
  input: InboxInput,
): Promise<KeptInbox | null> {
  const { rows } = await client.query(`SELECT steers FROM tasks WHERE id = $1`, [taskId]);
  const steers = ((rows[0] as { steers?: Steer[] } | undefined)?.steers ?? []);
  const unread = [...input.carried, ...steers.slice(input.read)];
  if (!unread.length) return null;
  await client.query(`SELECT id FROM chats WHERE id = $1 FOR NO KEY UPDATE`, [input.chatId]);
  const ids: string[] = [];
  let prev = replyId;
  for (const u of unread) {
    const meta = u.attachedFiles?.length || u.replyTo
      ? JSON.stringify({ ...(u.attachedFiles?.length ? { attachedFiles: u.attachedFiles } : {}), ...(u.replyTo ? { replyTo: u.replyTo } : {}) })
      : null;
    const insert = (id: string) => client.query(
      `INSERT INTO messages (id, chat_id, parent_id, role, content, platform, metadata)
       VALUES ($1, $2, $3, 'user', $4, $5, $6::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, input.chatId, prev, u.text, input.platform, meta],
    );
    // The client's id, so its bubble keeps its identity; another row's id gets a fresh one.
    const row = ((await insert(u.id)).rows[0] ?? (await insert(nanoid())).rows[0]) as { id: string };
    ids.push(row.id);
    prev = row.id;
  }
  await client.query(
    `UPDATE messages SET parent_id = $1
      WHERE parent_id = $2 AND role = 'user' AND id <> ALL($3::text[])
        AND NOT (coalesce(metadata, '{}'::jsonb) ? 'compaction')`,
    [prev, replyId, ids],
  );
  const moved = await client.query(
    `UPDATE chats SET active_leaf_id = $1, updated_at = now() WHERE id = $2 AND active_leaf_id = $3`,
    [prev, input.chatId, replyId],
  );
  return { ids, count: ids.length, activated: (moved.rowCount ?? 0) > 0, attachedFiles: unread.flatMap((u) => u.attachedFiles ?? []) };
}

/** Request cooperative cancellation: a durable flag the runner's heartbeat polls,
 *  plus a NOTIFY that reaches the running turn now instead of up to 5 s later —
 *  every word the model writes in between is one the person already said no to.
 *  The wake is best-effort: the flag is committed, so a lost NOTIFY costs only the
 *  heartbeat's latency, and throwing here would report a recorded cancel as failed. */
export async function requestCancel(id: string, shown?: ShownAt[]): Promise<void> {
  // `updated_at` keeps the FIRST Stop's time: it is the clock reconcileZombies reads
  // (CANCEL_GRACE_SECONDS), and a second click must not restart it. The first Stop's
  // screen is kept the same way, in the same statement, so it is on the row before the
  // NOTIFY below wakes the runner.
  await pool.query(
    `UPDATE tasks SET updated_at = CASE WHEN cancel_requested THEN updated_at ELSE now() END,
                      payload = CASE WHEN cancel_requested OR $2::jsonb IS NULL THEN payload
                                     ELSE coalesce(payload, '{}'::jsonb) || jsonb_build_object('shownAtStop', $2::jsonb) END,
                      cancel_requested = true
      WHERE id = $1`,
    [id, shown?.length ? JSON.stringify(shown) : null],
  );
  try {
    await realtime.publish("task_cancel", { id });
  } catch (err) {
    log.warn("task cancel wake-up failed; the heartbeat will pick the flag up", { id, err: String(err) });
  }
}

/**
 * Cancel a turn that has NOT started — now, not whenever a worker gets to it.
 *
 * `requestCancel` alone is the wrong inverse for a queued row: the flag is only
 * read once a worker CLAIMS the task, and a chat's turns are serialized, so a
 * follow-up waiting behind a running reply stays visibly "waiting" for the whole
 * remaining turn and is only then finalized as cancelled. Deleting the row ends
 * it immediately, which is what the user pressing "Don't send" asked for.
 *
 * The delete is also what makes releasing the hold OUR job rather than a later
 * sweep's. `enqueueTask`'s callers reserve a pending budget hold keyed to the
 * task id, and every path that clears one — the runner's absorb, the reaper's
 * `swept_holds` — finds it by joining the task row. Once the row is gone nothing
 * can ever attribute that hold again, so only the age-bounded orphan-hold sweep
 * would release it, an hour late. Delete and release travel together.
 *
 * The queued turn's user message is deliberately left in the transcript: it is
 * already persisted, and the next turn rebuilds its context from the live tree,
 * so those words are answered by whatever runs next rather than being lost.
 *
 * Returns which arm ran. "flagged" means a worker claimed the row between our
 * DELETE and its own UPDATE — the turn is live now, so the cooperative flag is
 * the only cancellation left, and the runner releases the hold on its way out.
 */
export async function cancelQueuedTurn(input: {
  id: string;
  userId: string;
  chatId: string;
  shown?: ShownAt[];
}): Promise<"removed" | "flagged"> {
  // An ordinary turn is one statement. A continuation leaves a row behind that waits
  // on this task, so its delete commits only together with settling that row: once
  // the task is gone nothing else would ever settle it.
  let { rows } = await pool.query<{ id: string }>(
    `DELETE FROM tasks WHERE id = $1 AND status = 'queued' AND payload->>'resumeMessageId' IS NULL RETURNING id`,
    [input.id],
  );
  if (!rows[0]) {
    rows = await db.transaction(async (tx) => {
      const removed = (await tx.execute(sql`
        DELETE FROM tasks WHERE id = ${input.id} AND status = 'queued'
        RETURNING id, payload->>'resumeMessageId' AS resume`)).rows as { id: string; resume: string | null }[];
      if (removed[0]?.resume) await settleCancelledContinuation(removed[0].resume, tx);
      return removed;
    });
  }
  if (!rows[0]) {
    await requestCancel(input.id, input.shown);
    return "flagged";
  }
  await releaseHold(input.id);
  // The row is gone, so nothing will ever publish an outcome for it — say so
  // here or every open client keeps showing a turn that no longer exists.
  await publishTaskEvent(input.userId, {
    type: "task:finish",
    taskId: input.id,
    chatId: input.chatId,
    status: "cancelled",
  }).catch(() => {});
  return "removed";
}

/**
 * Why an approved call was not run, stored as `reason` on its NOT_RUN result beside
 * the model-facing `error`, so the card can say it in the reader's own words:
 * - `tool_unavailable`: the tool was gone when the call was due (its connector did
 *   not connect, or the tool was removed or turned off);
 * - `rule_changed`: the tool no longer asks for approval, so the approval no longer
 *   applies and the call was dropped;
 * - `stopped`: the turn was stopped before the call ran;
 * - otherwise the category of the failure that ended the turn before it got there
 *   (`model_unavailable`, …), which `errors.llm.*` already words for the reader.
 */
export type NotRunReason = "tool_unavailable" | "rule_changed" | "stopped" | LLMErrorCategory;

/**
 * Give each approved call without a result the one a call that will never run gets
 * (approveManageForUser stores the same). Without it the card spins on "Applying…"
 * forever and every later turn sends the model a call with no result, which
 * providers reject. A declined call keeps its decision alone, as it always does.
 * Mutates `parts` and returns it.
 */
export function sealUnrunApprovals(parts: StoredPart[], reason: NotRunReason, error: string): StoredPart[] {
  const settled = new Set(parts.flatMap((p) => (p.type === "tool-result" || p.type === "tool-error" ? [p.id] : [])));
  for (const p of [...parts]) {
    if (p.type === "tool-call" && p.approval?.approved === true && !settled.has(p.id)) {
      parts.push({ type: "tool-result", id: p.id, name: p.name, output: { status: "error", code: "NOT_RUN", reason, error } });
    }
  }
  return parts;
}

/**
 * Settle the row a cancelled continuation was queued to finish. That row still reads
 * `awaiting_approval` with the user's decision on it, or `awaiting_answer` with the
 * user's answer already stored as its result, and nothing else will ever move it; its
 * approved calls never ran. Compare-and-set on the metadata read, so a write landing
 * in between (a second decision) is never overwritten.
 */
export async function settleCancelledContinuation(messageId: string, tx: QueueTx = db): Promise<void> {
  const { rows } = await tx.execute(sql`
    SELECT metadata FROM messages
     WHERE id = ${messageId} AND metadata->>'status' IN ('awaiting_approval', 'awaiting_answer')`);
  const meta = (rows as { metadata: MessageMeta }[])[0]?.metadata;
  if (!meta) return;
  const parts = sealUnrunApprovals([...(meta.parts ?? [])], "stopped", "Not run. The turn was stopped before this approved call ran.");
  await tx.execute(sql`
    UPDATE messages SET metadata = ${JSON.stringify({ ...meta, status: "cancelled", parts })}::jsonb
     WHERE id = ${messageId} AND metadata = ${JSON.stringify(meta)}::jsonb`);
}

/**
 * Settle a reply still waiting on the user once a new turn goes past it. Nobody will
 * decide or answer it after that: its card would stay live (keeping the web composer
 * blocked), and a late tap would resume a reply the conversation has moved on from.
 * Each undecided approval is declined with the reason the model reads, and its card
 * reads "Not decided" by that reason; each unanswered ask is skipped with the result an
 * explicit Skip stores. Calls already decided are left to the continuation that owns
 * them. Pass the admission's transaction, so the new message and this settle land
 * together.
 *
 * Compare-and-set on the metadata read, so a decision landing at the same moment is
 * never overwritten: whichever writes first wins (a decision needs its call still
 * undecided, this needs the row unchanged), and the loser re-reads.
 */
export async function settleMovedPast(messageId: string, tx: QueueTx = db): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows } = await tx.execute(sql`
      SELECT metadata FROM messages
       WHERE id = ${messageId} AND metadata->>'status' IN ('awaiting_approval', 'awaiting_answer')`);
    const meta = (rows as { metadata: MessageMeta }[])[0]?.metadata;
    if (!meta) return;
    const read = JSON.stringify(meta);
    const parts = [...(meta.parts ?? [])];
    let waiting = false;
    for (const p of [...parts]) {
      if (p.type !== "tool-call") continue;
      if (p.approval && p.approval.approved === undefined) {
        p.approval = { id: p.approval.id, approved: false, reason: UNDECIDED_APPROVAL_REASON };
        waiting = true;
      } else if (p.answer && p.answer.value === undefined) {
        const value = { action: "skip" as const, values: {} };
        p.answer = { form: p.answer.form, value: { ...value, movedPast: true } };
        parts.push({ type: "tool-result", id: p.id, name: p.name, output: p.answer.value });
        waiting = true;
      }
    }
    if (!waiting) return;
    const settled = await tx.execute(sql`
      UPDATE messages SET metadata = ${JSON.stringify({ ...meta, status: "completed", parts })}::jsonb
       WHERE id = ${messageId} AND metadata = ${read}::jsonb`);
    if (settled.rowCount) return;
  }
  // Left to the read-time seal, so a card that stayed waiting leaves a trace.
  log.warn("could not settle a waiting reply the chat went past", { messageId });
}

/** Longest single steer we accept. Generous for a sentence or two of correction,
 *  short enough that it can't become a second brief spliced into a running turn. */
export const STEER_MAX_CHARS = 4000;
/** How many steers one turn will take. The array is re-read and re-injected on
 *  EVERY step, so its cost is paid per step, not once — an unbounded column would
 *  let a fast typist grow every remaining prompt of the turn without limit. */
export const STEER_MAX_PER_TURN = 10;

/** How many messages one turn's inbox holds before a send becomes its own turn. A
 *  ceiling on the row, not on the person: past it the message is simply the next turn. */
export const STEER_MAX_TOTAL = 50;

/** Where a message sent now goes: folded into the running turn at its next step
 *  ("steer"), kept in that turn's inbox for the turn after it ("next"), or a turn of
 *  its own ("turn"). The whole send rule, pure, so every edge is a unit test. */
export type Placement = "steer" | "next" | "turn";
export function placeMessage(
  task: { cancelRequested: boolean; steers: Steer[] } | null,
  msg: { id: string; text: string; files?: number },
): Placement {
  // Nothing running (idle, queued, waiting on a card, stopped): a turn. A waiting card
  // is settled by the chat route as moved past; a queued turn absorbs this one.
  if (!task) return "turn";
  // A resend of a message the inbox already holds: where it already is.
  const same = task.steers.find((s) => s.id === msg.id);
  if (same) return same.next ? "next" : "steer";
  // After Stop: its own next turn. What was sent before Stop is kept ahead of it by the
  // runner (see keepInbox), so the order on screen holds.
  if (task.cancelRequested || task.steers.length >= STEER_MAX_TOTAL) return "turn";
  if (msg.files || msg.text.length > STEER_MAX_CHARS) return "next";
  // Nothing overtakes a message that waits for the next turn.
  if (task.steers.some((s) => s.next)) return "next";
  return task.steers.length >= STEER_MAX_PER_TURN ? "next" : "steer";
}

/**
 * Put a message into the chat's RUNNING turn, if it takes one. The row is locked for
 * the decision, so a turn that settles meanwhile (its commit takes the same lock and
 * reads the inbox in the same transaction) can never miss an entry: either the entry
 * is in, or the turn is over and this answers "turn".
 */
export async function placeInRunningTurn(
  chatId: string,
  userId: string,
  entry: Steer,
  tx: QueueTx = db,
): Promise<{ taskId: string; placement: Exclude<Placement, "turn"> } | null> {
  const { rows } = await tx.execute(sql`
    SELECT id, cancel_requested, steers FROM tasks
     WHERE chat_id = ${chatId} AND user_id = ${userId} AND status = 'running'
     LIMIT 1 FOR UPDATE`);
  const task = (rows as { id: string; cancel_requested: boolean | null; steers: Steer[] }[])[0];
  const placement = placeMessage(
    task ? { cancelRequested: !!task.cancel_requested, steers: task.steers ?? [] } : null,
    { id: entry.id, text: entry.text, files: entry.attachedFiles?.length },
  );
  if (!task || placement === "turn") return null;
  if (!task.steers.some((s) => s.id === entry.id)) {
    const stored: Steer = { ...entry, ...(placement === "next" ? { next: true as const } : {}) };
    await tx.execute(sql`UPDATE tasks SET steers = steers || ${JSON.stringify([stored])}::jsonb, updated_at = now() WHERE id = ${task.id}`);
  }
  return { taskId: task.id, placement };
}

/** Every steer sent to a turn so far, oldest first. The runner keeps its own read
 *  cursor in memory (this column is never rewritten), so this stays a plain read. */
export async function readSteers(taskId: string): Promise<Steer[]> {
  const { rows } = await pool.query<{ steers: Steer[] }>(
    `SELECT steers FROM tasks WHERE id = $1`,
    [taskId],
  );
  return rows[0]?.steers ?? [];
}

/**
 * What a person's screen held of a reply when they pressed Stop: how many characters of
 * its text, and of its reasoning, the client had drawn — each counted along that kind's
 * parts in order, which the client's copy and the stored parts share (deltas append to
 * the last part of their kind in both). The client draws less than the runner emitted
 * (its pacer releases a large delta over seconds), and the stopped reply is kept at the
 * client's count so a reload shows exactly the frozen frame.
 */
export type ShownAt = { messageId: string; text: number; reasoning: number };

/**
 * `parts` cut to what was shown: text and reasoning past their counts are dropped; tool
 * parts all stay, since a call that ran had its effect whether or not its card was drawn.
 * Only ever shortens, so a count past what was emitted keeps what was emitted.
 */
export function cutToShown(parts: StoredPart[], shown: ShownAt | undefined): StoredPart[] {
  if (!shown) return parts;
  const left = { text: shown.text, reasoning: shown.reasoning };
  return parts.flatMap((p): StoredPart[] => {
    if (p.type !== "text" && p.type !== "reasoning") return [p];
    const text = p.text.slice(0, Math.max(0, left[p.type]));
    left[p.type] -= p.text.length;
    return text ? [{ ...p, text }] : [];
  });
}

/** The first Stop's screen for `messageId`, if a client sent one (Telegram does not). */
export async function shownAtStop(taskId: string, messageId: string): Promise<ShownAt | undefined> {
  const { rows } = await pool.query<{ s: ShownAt[] | null }>(`SELECT payload->'shownAtStop' AS s FROM tasks WHERE id = $1`, [taskId]);
  return rows[0]?.s?.find((s) => s.messageId === messageId);
}

export async function isCancelRequested(id: string): Promise<boolean> {
  const { rows } = await pool.query<{ cancel_requested: boolean }>(
    `SELECT cancel_requested FROM tasks WHERE id = $1`,
    [id],
  );
  return rows[0]?.cancel_requested ?? false;
}

/** A task the reaper failed, plus whether its row still holds work worth keeping —
 *  the caller needs that to tell a live tab the same thing the reloaded row says. */
export type ReconciledZombie = Pick<TaskRow, "id" | "user_id" | "chat_id"> & { status: "failed" | "cancelled"; partial: boolean; shown?: ShownAt[] | null };

/**
 * User-facing text for a task whose worker died mid-flight. Shared by the
 * persisted message metadata and the live SSE so a reload and a live tab show
 * the exact same thing.
 *
 * Taken FROM the friendly errors rather than written again here. These used to be
 * a separate sentence ("The task was interrupted before it finished"), which meant
 * one event was described two ways depending on whether the runner or the
 * reconciler happened to win the finalize race — and only one of them could ever
 * be the one the category renders to.
 */
export const INTERRUPTED_MESSAGE = INTERRUPTED_ERROR.userMessage;
/** Its partial twin: the crash landed on a turn that had already produced work. */
export const INTERRUPTED_PARTIAL_MESSAGE = INTERRUPTED_PARTIAL_ERROR.userMessage;

/** The characters JavaScript's `trim()` strips (ECMAScript WhiteSpace and
 *  LineTerminator), as a Postgres literal: `btrim` with it drops exactly what the
 *  TypeScript twins below drop, where its default takes only the ASCII space. */
const TRIM_CHARS_SQL = String.raw`E'\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'`;

/**
 * The SQL twin of `producedWork` (errors/friendly.ts): did this row leave the user
 * anything to keep? Finished text, a tool result, or a tool that ran and threw — a
 * failed tool still had its hands on the workspace. Reasoning and an unanswered tool
 * call are not work.
 *
 * It has to be written twice because one side is TypeScript and the other is a
 * statement Postgres runs without us; the pairing is pinned by
 * __tests__/reconcile-partial.test.ts, and any change here belongs in both.
 *
 * TWO sources, because `parts` is not durable: an emergency context trim empties it
 * while deliberately KEEPING the executed-call ledger. The TypeScript twin already
 * has that second source — `producedWork(parts, executedWork)` short-circuits on the
 * runner's in-memory ledger — but this statement runs on the path where no runner is
 * left to supply it: the worker died, so the table is the only witness. Reading only
 * `parts` there advises a retry that re-runs writes which already landed, which is
 * the one outcome the ledger exists to prevent.
 */
const PRODUCED_WORK_SQL = `(EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(m.metadata->'parts') = 'array'
                 THEN m.metadata->'parts' ELSE '[]'::jsonb END) AS p
           WHERE p->>'type' = 'tool-result'
              -- Excluded: a tool-error the SDK synthesized for a call it rejected
              -- BEFORE running it. Mirrors producedWork in errors/friendly.ts; the
              -- two are one definition in two languages and must move together.
              OR (p->>'type' = 'tool-error' AND p->>'invalid' IS DISTINCT FROM 'true')
              OR (p->>'type' = 'text' AND btrim(COALESCE(p->>'text', ''), ${TRIM_CHARS_SQL}) <> ''))
        OR EXISTS (
          SELECT 1 FROM message_effects me WHERE me.message_id = m.id))`;

/** What to merge into a stranded message, split on the evidence above. $1 is the
 *  total-loss sentence, $2 the partial one. */
const INTERRUPTED_METADATA_SQL = `CASE WHEN ${PRODUCED_WORK_SQL}
            THEN jsonb_build_object('status', 'failed', 'error', $2::text, 'errorCategory', 'interrupted_partial')
            ELSE jsonb_build_object('status', 'failed', 'error', $1::text, 'errorCategory', 'interrupted')
          END`;

/**
 * `replyText` (chat/tree.ts) in SQL: a stranded reply's text, rebuilt from its parts.
 * Mid-stream snapshots leave `content` to the finishing write, which a dead worker
 * never reaches, so failing the row is also what gives it the text that
 * search, export and a later fork read. A row without parts keeps its content.
 */
const REPLY_TEXT_SQL = `CASE WHEN jsonb_typeof(m.metadata->'parts') = 'array'
            THEN COALESCE((
              SELECT string_agg(btrim(p->>'text', ${TRIM_CHARS_SQL}), E'\\n\\n' ORDER BY i)
                FROM jsonb_array_elements(m.metadata->'parts') WITH ORDINALITY AS e(p, i)
               WHERE p->>'type' = 'text' AND btrim(p->>'text', ${TRIM_CHARS_SQL}) <> ''), '')
            ELSE m.content END`;

/** How old a budget hold with no task row must be before reconcileZombies releases it.
 *  Every admission that reserves before its task row exists has to finish inside it. */
export const ORPHAN_HOLD_AGE_MS = 60 * 60_000;

/**
 * Fail any running task whose lease has expired (its worker died), reconcile its
 * abandoned assistant message, AND settle its outstanding budget hold — all in
 * one statement. tasks.status, messages.metadata.status, and the pending usage
 * row represent one logical state: leaving the message at "running" revives a
 * stuck spinner on reload, and leaving the hold pending inflates the user's
 * budget until the 30-day window rolls. So all three move together atomically.
 *
 * The hold sweep is deliberately broader than the reaped set: it also clears any
 * pending hold whose owning task is ALREADY terminal (completed/failed/cancelled
 * — e.g. a crash between finalizeTask and reconcileUsage left a completed task
 * holding a pending estimate forever, or releaseHold's DB delete failed and was
 * swallowed), and any hour-old hold whose task row never existed or is gone.
 * This makes a leaked hold recoverable on the next sweep instead of
 * permanent-until-30-days. Returns the reaped task rows so the caller notifies
 * connected clients.
 */
export async function reconcileZombies(): Promise<ReconciledZombie[]> {
  const { rows } = await pool.query<ReconciledZombie>(
    `WITH dead AS (
        UPDATE tasks
           SET status = CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
               error = CASE WHEN cancel_requested THEN NULL ELSE 'worker lost (lease expired)' END,
               updated_at = now()
         -- Margin past expiry so a SINGLE missed heartbeat (a transient DB hiccup —
         -- the monitor swallows one and retries next tick) doesn't reap a task that's
         -- still streaming. Without it the reconciler could fail+publish a turn the
         -- runner then finalizes again → the user sees "interrupted" flip to the real
         -- answer (double finalize).
         -- And a Stop its runner has not honoured within the grace (requestCancel keeps
         -- the first Stop's time in updated_at), whatever its lease says: a run wedged on
         -- an await nothing aborts still renews its lease from the monitor, and would
         -- hold the conversation forever. The runner's own finish is CAS'd and stands down.
         WHERE status = 'running' AND (lease_expires_at < now() - interval '15 seconds'
            OR (cancel_requested AND updated_at < now() - make_interval(secs => $4)))
         RETURNING id, user_id, chat_id, status, payload->>'resumeMessageId' AS resume_message_id, payload
     ), branch_reports AS (
        -- A reaped branch turn that was answering its brief tells its main it failed,
        -- as the runner's own failure path would have (commitTurnOutcome's report). The
        -- task id keys the row: a task is reaped once.
        INSERT INTO background_jobs (id, chat_id, user_id, session_key, job_id, command, chain, turn, status, result, finished_at)
        SELECT 'reaped_' || d.id, m.id, b.user_id, coalesce(m.project_id, m.id), b.id, coalesce(b.title, ''),
               coalesce((d.payload->>'jobChain')::int, 0),
               jsonb_strip_nulls(jsonb_build_object('requestModel', d.payload->'requestModel', 'projectId', m.project_id, 'origin', d.payload->'reportOrigin')),
               'finished', jsonb_build_object('outcome', 'branch', 'state', 'failed', 'summary', $1::text), now()
          FROM dead d
          JOIN chats b ON b.id = d.chat_id AND d.status = 'failed'
          JOIN chats m ON m.id = b.parent_chat_id AND m.kind = 'main' AND m.user_id = b.user_id
         WHERE EXISTS (SELECT 1 FROM messages r JOIN messages u ON u.id = r.parent_id AND u.platform = 'branch'
                        WHERE r.chat_id = d.chat_id AND (r.metadata->>'taskId' = d.id OR r.id = d.resume_message_id))
     ), reconciled_messages AS (
        -- A reaped Stop keeps its last snapshot as the reply, as the runner would have.
        UPDATE messages m
           SET content = ${REPLY_TEXT_SQL},
               metadata = m.metadata || CASE WHEN dead.status = 'cancelled'
                 THEN '{"status":"cancelled"}'::jsonb ELSE ${INTERRUPTED_METADATA_SQL} END
          FROM dead
         WHERE m.metadata->>'taskId' = dead.id
           AND m.metadata->>'status' = 'running'
        -- The verdict just written, handed back so the live tab is told the same
        -- thing the reloaded row will say.
        RETURNING dead.id AS task_id, m.metadata->>'errorCategory' = 'interrupted_partial' AS partial
     ), reconciled_continuations AS (
        -- An approval/ask continuation that died before its first snapshot never put
        -- its own taskId on the row it was finishing: that row still waits under the
        -- first half's id, out of reach of the match above, and its card spins on
        -- "Applying…" for good. Reached through the task's resumeMessageId instead,
        -- and only while the row still waits: a snapshot would have moved it to
        -- 'running' under this task's id, and a concurrent one is re-checked against
        -- this condition before the write. The approved calls run ahead of that first
        -- snapshot, so one may have landed — interrupted, never "didn't run".
        UPDATE messages m
           SET metadata = m.metadata || ${INTERRUPTED_METADATA_SQL}
          FROM dead
         WHERE m.id = dead.resume_message_id
           AND m.metadata->>'status' IN ('awaiting_approval', 'awaiting_answer')
        RETURNING dead.id AS task_id, m.metadata->>'errorCategory' = 'interrupted_partial' AS partial
     ), reconciled_terminal AS (
        -- Messages stranded at 'running' whose owning task ALREADY reached a
        -- terminal, non-success status: the failure path's finalizeTask succeeded
        -- but the message UPDATE was lost (swallowed .catch), so the row keeps a
        -- live spinner across every reload. The dead CTE above only covers
        -- lease-expired zombies (status still 'running'), never an already-failed
        -- task, so this is the sibling repair -- mirroring swept_holds' broader
        -- terminal sweep. 'completed' is excluded so a genuinely finished answer is
        -- never rewritten to "interrupted".
        UPDATE messages m
           SET content = ${REPLY_TEXT_SQL},
               metadata = m.metadata || ${INTERRUPTED_METADATA_SQL}
          FROM tasks t
         WHERE m.metadata->>'taskId' = t.id
           AND m.metadata->>'status' = 'running'
           AND t.status IN ('failed', 'cancelled')
     ), swept_holds AS (
        -- Release every pending hold whose task is no longer live: the ones we
        -- just reaped (the dead CTE flips them this same statement, so a sibling
        -- read of tasks would not see it yet -- union them in explicitly), plus
        -- any whose owning task already reached a terminal status (H5 crash-window
        -- holds, swallowed releaseHold failures). A terminal task real spend, if
        -- any, was reconciled to its own row, so whatever is still pending here is
        -- a stale estimate -- delete it.
        DELETE FROM usage u
         USING tasks t
         WHERE u.pending = true
           AND u.task_id = t.id
           AND (t.status IN ('completed', 'failed', 'cancelled')
                OR u.task_id IN (SELECT id FROM dead WHERE status <> 'cancelled'))
     ), reaped_spend AS (
        -- A reaped Stop was streaming when the person pressed it, so the provider
        -- billed it, and its runner can no longer say how much: the hold's estimate
        -- stands as the spend. NULL tokens mark the figure as an estimate, and are
        -- what lets reconcileUsage replace it should that runner ever finish.
        UPDATE usage u
           SET pending = false, purpose = 'turn', input_tokens = NULL, output_tokens = NULL, cached_input_tokens = NULL
          FROM dead
         WHERE u.pending = true AND u.task_id = dead.id AND dead.status = 'cancelled'
     ), orphan_holds AS (
        -- The holds swept_holds cannot reach: no task row at all. Every admission
        -- path reserves BEFORE inserting its task (and the title route never inserts
        -- one), so a crash or dropped connection between the reserve and the insert
        -- or the release, or between cancelQueuedTurn's delete and its release,
        -- leaves a hold nothing joins to. The age bound is what makes this safe
        -- against an admission still in flight, whose task row is not committed
        -- yet: the longest one is a Telegram album's file ingest or a title call
        -- (two AUX_TIMEOUT_MS attempts), both far inside an hour. Sweeping one
        -- early would cost no spend anyway -- reconcileUsage records the real cost
        -- fresh when its hold is gone.
        DELETE FROM usage u
         WHERE u.pending = true
           AND u.created_at < now() - make_interval(secs => $3)
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = u.task_id)
     )
     SELECT d.id, d.user_id, d.chat_id, d.status, COALESCE(rm.partial, rc.partial, false) AS partial,
            CASE WHEN d.status = 'cancelled' THEN d.payload->'shownAtStop' END AS shown
       FROM dead d
       LEFT JOIN reconciled_messages rm ON rm.task_id = d.id
       LEFT JOIN reconciled_continuations rc ON rc.task_id = d.id`,
    [INTERRUPTED_MESSAGE, INTERRUPTED_PARTIAL_MESSAGE, ORPHAN_HOLD_AGE_MS / 1000, CANCEL_GRACE_SECONDS],
  );
  // A reaped Stop keeps its last snapshot, cut to what the person's screen held (the
  // runner's own cancel does the same). Before the caller announces the finish, so the
  // reload it triggers already reads the cut row.
  for (const { id, shown } of rows) {
    for (const s of shown ?? []) {
      const { rows: [m] } = await pool.query<{ metadata: MessageMeta }>(
        `SELECT metadata FROM messages WHERE id = $1 AND metadata->>'taskId' = $2 AND metadata->>'status' = 'cancelled'`, [s.messageId, id]);
      if (!m?.metadata.parts) continue;
      const parts = cutToShown(m.metadata.parts, s);
      await pool.query(`UPDATE messages SET content = $2, metadata = $3::jsonb WHERE id = $1 AND metadata = $4::jsonb`,
        [s.messageId, replyText(parts), JSON.stringify({ ...m.metadata, parts }), JSON.stringify(m.metadata)]);
    }
  }
  return rows;
}
