import { nanoid } from "nanoid";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { posInt } from "@/lib/config/env";
import { models } from "@/lib/db/schema";
import { realtime } from "@/lib/realtime";
import { claimNextTask, reconcileZombies, auxInFlight, INTERRUPTED_MESSAGE, INTERRUPTED_PARTIAL_MESSAGE } from "@/lib/tasks/queue";
import { drainInFlight } from "@/lib/tasks/drain";
import { reconcileStaleApplies } from "@/lib/marketplace/operation";
import { insertPluginAudit } from "@/lib/marketplace/audit";
import { runAgentTask } from "@/lib/tasks/runner";
import { publishTaskEvent } from "@/lib/tasks/events";
import { withTurnSpan, endActiveTurnSpans, shutdownTelemetry } from "@/lib/telemetry";
import { syncModelCatalog } from "@/lib/models/catalog";
import { log } from "@/lib/log";

/**
 * In-process durable worker. Started once per server instance via
 * instrumentation. It claims queued tasks from Postgres and runs them in the
 * background — so work continues with the user's tab closed, and any number of
 * instances can run side-by-side (claims are atomic via SKIP LOCKED).
 *
 * Robust + simple: no external broker, all state in Postgres.
 */

// Per-instance concurrent-task ceiling. Configurable so a beefier host (or a
// multi-instance deployment that wants to tune throughput) can raise it without a
// code change; claims stay atomic across instances via SKIP LOCKED.
//
// `posInt`, not `parseInt`: prefix-parsing OBEYED a typo. `WORKER_MAX_CONCURRENCY=10g`
// ran ten tasks at once, `2.7` ran two, and `-1` clamped to one and quietly served the
// whole instance single-threaded — three outcomes, none of them the default that boot
// promised. The old `Math.max(1, …)` floor is not lost with it: rejecting anything
// below 1 is what posInt does, so the floor is now the rule rather than a repair
// applied after the fact. A deliberate `0` yielded 3 before and still does — no
// concurrency is not a policy here, it is a worker that never claims anything.
const MAX_CONCURRENCY = posInt(process.env.WORKER_MAX_CONCURRENCY, 3);
const POLL_MS = 5_000;
const RECONCILE_MS = 30_000;
const CATALOG_REFRESH_MS = 24 * 60 * 60 * 1000;
const CATALOG_STALE_MS = 12 * 60 * 60 * 1000;
const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
/** §11.5's dual-write control, as the production witness. Six hours because a divergence
 *  is a defect to notice, not an incident to page on, and the repair is a release rather
 *  than a restart. The sweep is READ-ONLY, so several replicas running it merely produce
 *  the same warning twice - there is nothing to coordinate and no lock to take. */
const CONTAINS_PARITY_MS = 6 * 60 * 60_000;
/** On shutdown, how long to let already-running tasks finish before exiting.
 *  Most turns finish well inside this; the rare long one is reconciled as a
 *  retryable "interrupted" by the next instance. Keep the platform's
 *  stop_grace_period comfortably above this (see docker-compose.yml). */
const DRAIN_GRACE_MS = 25_000;
/** How long the Telegram stop may hold up the shutdown BEFORE the task drain
 *  starts. Short on purpose: the stop flushes message bursts (file downloads, DB
 *  writes) and running tasks must not queue behind a slow flush. It is a
 *  handover point, not the stop's whole allowance — see `stopThenDrain`. */
const TELEGRAM_STOP_FIRST_WAIT_MS = 3_000;
/** How long the whole shutdown may take before it must be exiting, measured from
 *  the signal: the platform's 35s stop_grace_period (docker-compose.yml) minus
 *  the reserve the telemetry flush needs after it (shutdownTelemetry's own 5s
 *  default). Everything before the flush shares this — the Telegram stop and the
 *  task drain are not fixed slots, so whichever still has work gets the time the
 *  other one left. */
const SHUTDOWN_BUDGET_MS = 30_000;

/** Await `work`, but stop waiting after `budgetMs`; returns whether it finished
 *  in time. Timing out does not cancel or fail anything — the work keeps running,
 *  we just stop blocking on it — so both outcomes are normal and neither throws
 *  (a rejection counts as finished; the caller owns its own error reporting).
 *
 *  Pure (the sleep is injectable) so the timeout branch is testable without
 *  real timers. */
export async function awaitWithin(
  work: Promise<unknown>,
  budgetMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  let done = false;
  const settled = work.then(
    () => { done = true; },
    () => { done = true; },
  );
  await Promise.race([settled, sleep(budgetMs)]);
  return done;
}

/**
 * Run the two halves of a shutdown against ONE shared budget, and report which
 * of them finished.
 *
 * Order matters and so does the second wait. Tasks already running must not
 * queue behind a slow burst flush, so the stop only gets `firstWaitMs` before
 * the drain starts. But an idle worker's drain returns at once, and with fixed
 * slots the shutdown would then exit seconds into a 35s grace period — killing a
 * burst flush (a Telegram album can take longer than that to download) with most
 * of the budget unspent. So once the drain is done, anything still pending gets
 * the time left before `hardDeadline`.
 *
 * Every wait here is bounded by `hardDeadline`, the drain included: it has its
 * own grace window today (which is the shorter of the two), but a helper whose
 * deadline binds only one of its two waits is a deadline in name only.
 *
 * Neither promise may reject: both are awaited more than once or after their
 * timeout, so the caller owns its own error reporting (a rejection counts here
 * as "finished" and is otherwise swallowed).
 *
 * Pure (clock and sleep injectable) so every wait is testable without real time.
 */
export async function stopThenDrain(
  stopping: Promise<unknown>,
  drainTasks: () => Promise<unknown>,
  firstWaitMs: number,
  hardDeadline: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ stopped: boolean; drainFinished: boolean }> {
  const stoppedEarly = await awaitWithin(stopping, firstWaitMs, sleep);
  const drainFinished = await awaitWithin(drainTasks(), Math.max(0, hardDeadline - now()), sleep);
  if (stoppedEarly) return { stopped: true, drainFinished };
  const left = hardDeadline - now();
  if (left <= 0) return { stopped: false, drainFinished };
  return { stopped: await awaitWithin(stopping, left, sleep), drainFinished };
}

interface WorkerState {
  started: boolean;
  workerId: string;
  inFlight: number;
  ticking: boolean;
  /** Set on SIGTERM/SIGINT: stop claiming new tasks so the process can exit. */
  draining: boolean;
}

const g = globalThis as unknown as { __worker?: WorkerState };

function state(): WorkerState {
  if (!g.__worker) g.__worker = { started: false, workerId: `w_${nanoid(8)}`, inFlight: 0, ticking: false, draining: false };
  return g.__worker;
}

async function tick(): Promise<void> {
  const s = state();
  if (s.ticking || s.draining) return;
  s.ticking = true;
  try {
    while (s.inFlight < MAX_CONCURRENCY && !s.draining) {
      const task = await claimNextTask(s.workerId);
      if (!task) break;
      s.inFlight++;
      // The turn span wraps the run from HERE (its only call site) rather than
      // inside runAgentTask, so the AI SDK's own ai.streamText / ai.toolCall spans
      // attach as children via the active context without runner.ts owning any
      // span lifecycle — it only reports the outcome (setTurnOutcome).
      const payload = (task.payload ?? {}) as { projectId?: string; automationId?: string; resumeMessageId?: string; origin?: { platform?: string } };
      void withTurnSpan(
        {
          taskId: task.id,
          chatId: task.chat_id,
          userId: task.user_id,
          projectId: payload.projectId ?? null,
          workerId: s.workerId,
          channel: payload.automationId ? "automation" : payload.origin?.platform === "telegram" ? "telegram" : "web",
          resumeOf: payload.resumeMessageId ?? null,
        },
        () => runAgentTask(task, s.workerId),
      )
        .catch((e) => log.error("task crashed", { workerId: s.workerId, taskId: task.id, chatId: task.chat_id, err: String(e) }))
        .finally(() => {
          s.inFlight--;
          void tick(); // a slot freed — try to claim more
        });
    }
  } catch (e) {
    log.error("tick error", { workerId: s.workerId, err: String(e) });
  } finally {
    s.ticking = false;
  }
}

async function reconcile(): Promise<void> {
  try {
    const dead = await reconcileZombies();
    // Their budget holds were already released by reconcileZombies' swept_holds.
    for (const t of dead) {
      // Per task: these rows are failed now and never come back, so one failed
      // publish must not cost the rest of the batch their notice.
      await publishTaskEvent(t.user_id, {
        type: "task:finish", taskId: t.id, chatId: t.chat_id, status: t.status,
        // Same split the reaper just wrote into the row: a crash that landed on a
        // turn with files already written must not tell the user to start over.
        // A reaped Stop is no failure and carries none.
        ...(t.status === "failed" ? { error: t.partial ? INTERRUPTED_PARTIAL_MESSAGE : INTERRUPTED_MESSAGE } : {}),
      }).catch((e) => log.warn("zombie task:finish publish failed", { taskId: t.id, err: String(e) }));
    }
    if (dead.length) log.info("reconciled zombie tasks", { count: dead.length, taskIds: dead.map((t) => t.id) });
  } catch (e) {
    log.error("reconcile error", { err: String(e) });
  }
  try {
    // A plugin apply whose worker died holds its install `applying`, which hides that
    // plugin's connectors and skills from every run (marketplace/runtime-view.ts). Without
    // a reaper the lease never lapses in anyone's eyes and the plugin stays dark forever.
    //
    // It is never RESUMED, only failed: the executable plan may have existed only in
    // memory and the observations have moved, so continuing would apply something nobody
    // reviewed. Same stance as a zombie task, which is failed and never requeued.
    //
    // The flip and the terminal journal entry it owes are ONE transaction. Committing the
    // state first and logging the audit failure afterwards — which is what this used to do —
    // left the only unrepairable end state in the system: the install `failed` forever, the
    // journal ending at `accepted`, and no later reaper coming back for it, because the
    // reaper only ever looks at `applying`. Rolling back instead leaves the row expired and
    // `applying`, which is exactly the state this pass is for, so the next tick retries it.
    const stale = await db.transaction(async (tx) => {
      const reaped = await reconcileStaleApplies(tx);
      for (const s of reaped) {
        // No `.catch`: `insertPluginAudit` throws precisely so that a journal write which
        // cannot land takes the transition down with it (see audit.ts).
        await insertPluginAudit(tx, {
          operationId: s.operationId, event: "failed", actorId: null,
          reviewHash: s.reviewHash ?? "", targetKey: s.pluginName, errorCode: "lease_expired",
        });
      }
      return reaped;
    });
    if (stale.length) log.info("reconciled stale plugin applies", { count: stale.length, installIds: stale.map((s) => s.installId) });
  } catch (e) {
    log.error("plugin apply reconcile error", { err: String(e) });
  }
}

async function refreshCatalogIfStale(): Promise<void> {
  try {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int`, latest: sql<Date | null>`max(${models.updatedAt})`.mapWith(models.updatedAt) })
      .from(models);
    const empty = !row || row.n === 0;
    const stale = row?.latest ? Date.now() - new Date(row.latest).getTime() > CATALOG_STALE_MS : true;
    if (empty || stale) {
      log.info("refreshing model catalog", { reason: empty ? "empty" : "stale" });
      await syncModelCatalog();
    }
  } catch (e) {
    log.error("catalog refresh error", { err: String(e) });
  }
}

/**
 * Idempotent. Returns quickly: sets up the listener/intervals and kicks off
 * the first tick asynchronously so it never blocks server startup.
 */
export async function startWorker(): Promise<void> {
  const s = state();
  if (s.started) return;
  s.started = true;
  log.info("worker starting", { workerId: s.workerId });

  // Polling is the durable baseline and must exist BEFORE the optional LISTEN
  // fast path. A cold-start DB/LISTEN blip must not reject startWorker after the
  // started latch is set and leave this process permanently unable to claim work.
  const pollTimer = setInterval(() => void tick(), POLL_MS);
  void realtime.subscribe("task_enqueued", () => void tick()).catch((e) => {
    // Polling keeps the worker fully functional; Realtime reconnects established
    // subscriptions after later drops, while the next process start retries an
    // initial connection that never registered.
    log.warn("task LISTEN unavailable; polling fallback active", {
      workerId: s.workerId,
      err: String(e),
    });
  });

  // Reconcile zombies on boot and periodically.
  void reconcile();
  const reconcileTimer = setInterval(() => void reconcile(), RECONCILE_MS);

  // Keep the model catalog fresh (background, never blocks startup).
  void refreshCatalogIfStale();
  const catalogTimer = setInterval(() => void refreshCatalogIfStale(), CATALOG_REFRESH_MS);

  // Bound durable operational history. Advisory locking inside the sweep makes
  // this safe across replicas; bounded batches keep a first cleanup after a long-
  // lived install from monopolizing Postgres.
  const { runRetentionCleanup } = await import("@/lib/db/retention");
  const sweepRetention = async () => {
    try {
      const result = await runRetentionCleanup();
      if (!result.skipped && (result.tasks || result.usage || result.audit)) {
        log.info("database retention cleanup", {
          tasks: result.tasks,
          usage: result.usage,
          audit: result.audit,
        });
      }
    } catch (e) {
      log.error("database retention cleanup failed", { err: String(e) });
    }
  };
  void sweepRetention();
  const retentionTimer = setInterval(() => void sweepRetention(), RETENTION_SWEEP_MS);

  // Report any `note_claims` / `vault_edges` divergence per live space (§11.5). Never
  // repairs and never throws: a repair would close the divergence the dual-write period
  // exists to detect. Delayed rather than immediate so a boot is not spent on a full-table
  // scan of every space.
  const { sweepContainsParity } = await import("@/lib/vault/edges");
  const parityRun = () => void sweepContainsParity().catch((e) => log.error("vault contains parity sweep failed", { err: String(e) }));
  const parityFirstRun = setTimeout(parityRun, 60_000);
  const parityTimer = setInterval(parityRun, CONTAINS_PARITY_MS);

  // Periodic health line: heap + the retainers a slow leak would show up in
  // (realtime listeners, the NOTIFY client's query queue, in-flight/aux work).
  // One line a minute so a memory incident can be diagnosed from the log
  // trail instead of requiring a live heap snapshot after the fact.
  const opsTimer = setInterval(() => {
    const mu = process.memoryUsage();
    log.info("ops", {
      heapUsedMb: Math.round(mu.heapUsed / 1048576),
      rssMb: Math.round(mu.rss / 1048576),
      externalMb: Math.round(mu.external / 1048576),
      inFlight: s.inFlight,
      aux: auxInFlight(),
      ...realtime.stats(),
    });
  }, 60_000);

  // Fire due automations (scheduled agent runs). Same pattern as reconcile:
  // cheap DB poll, safe across replicas via SKIP LOCKED inside the tick.
  const { schedulerTick } = await import("@/lib/automations/scheduler");
  // Fire anything already due right now (a due one-off shouldn't wait up to 30s
  // for the first interval after a deploy/restart), then poll on the interval.
  void schedulerTick().catch(() => {});
  const schedulerTimer = setInterval(() => void schedulerTick().catch(() => {}), 30_000);

  // Notice ended background jobs and tell their chats (background-jobs.ts). Same
  // cadence and the same replica-safety as the scheduler: every transition is conditional.
  const { watchBackgroundJobs } = await import("@/lib/tasks/background-jobs");
  const jobsWatch = () => void watchBackgroundJobs().catch((e) => log.warn("background job watch failed", { err: String(e) }));
  const jobsTimer = setInterval(jobsWatch, 30_000);

  // Finish any project delete whose post-commit teardown failed (controller blip,
  // crash between commit and teardown): a tombstoned row is retried until its
  // sandbox/workspace/folders are gone and the row is physically removed.
  const { retryPendingProjectTeardowns } = await import("@/lib/projects/teardown");
  void retryPendingProjectTeardowns().catch(() => {});
  const teardownTimer = setInterval(() => void retryPendingProjectTeardowns().catch(() => {}), 60_000);

  // Graceful shutdown: a deploy/restart sends SIGTERM. WITHOUT this, every
  // in-flight task was killed mid-run and surfaced to the user as an interruption
  // (the single biggest source of "worker lost" failures during the beta, one
  // batch per redeploy). Now we stop claiming new work and let running tasks
  // finish within a grace window; anything still running when it elapses is
  // reconciled as a retryable "interrupted" by the next instance. Registered once
  // (startWorker is idempotent). Clearing the intervals lets the loop wind down.
  //
  // NEXT_MANUAL_SIG_HANDLE=1 (set in prod compose) suppresses Next's own SIGTERM
  // handler so this one owns shutdown — otherwise Next's server.close()→exit(143)
  // races and, for a background task with no open SSE, exits before we drain.
  const shutdown = async (signal: NodeJS.Signals) => {
    if (s.draining) return;
    s.draining = true;
    clearInterval(pollTimer);
    clearInterval(reconcileTimer);
    clearInterval(catalogTimer);
    clearInterval(retentionTimer);
    clearInterval(opsTimer);
    clearInterval(schedulerTimer);
    clearInterval(jobsTimer);
    clearInterval(teardownTimer);
    clearTimeout(parityFirstRun);
    clearInterval(parityTimer);
    const signalAt = Date.now();
    log.info("worker draining on signal — no new tasks; waiting for in-flight", { signal, workerId: s.workerId, inFlight: s.inFlight });
    // Stop the Telegram bot FIRST: it stops polling (so no update is pulled into a
    // process that is leaving), hands the poller lock to a standby, and flushes
    // every open message burst into the queue as durable rows the next instance
    // picks up. Without this a SIGTERM inside a burst window dropped the person's
    // already-received messages with no task, no reply and no error. Safe when no
    // bot is configured (every step null-checks); imported lazily so processes
    // that never poll do not load the bot.
    // Rejection handled HERE, once: stopThenDrain awaits this promise twice.
    const stopping = (await import("@/lib/telegram/bot"))
      .stopBot()
      .catch((e) => log.error("telegram stop on shutdown failed", { err: String(e) }));
    const { stopped, drainFinished } = await stopThenDrain(
      stopping,
      // Also wait on fire-and-forget aux work (title/memory/compaction) so a
      // deploy doesn't kill an in-flight LLM call mid-write and lose the
      // spend/checkpoint. Its own failure is reported here, once: stopThenDrain
      // bounds this wait and must not be handed a promise that rejects.
      async () => {
        const { drained, remaining } = await drainInFlight(() => state().inFlight + auxInFlight(), DRAIN_GRACE_MS)
          .catch((e) => {
            log.error("worker drain failed", { signal, err: String(e) });
            return { drained: false, remaining: -1 };
          });
        log.info("worker drain complete", { signal, workerId: s.workerId, drained, remaining });
      },
      TELEGRAM_STOP_FIRST_WAIT_MS,
      signalAt + SHUTDOWN_BUDGET_MS,
    );
    if (!drainFinished)
      log.warn("task drain did not finish inside the shutdown budget — exiting anyway", {
        signal,
        budgetMs: SHUTDOWN_BUDGET_MS,
      });
    if (!stopped)
      log.warn("telegram stop did not finish inside the shutdown budget — exiting anyway", {
        signal,
        budgetMs: SHUTDOWN_BUDGET_MS,
      });
    // A BatchSpanProcessor only sees a span in onEnd, so any turn still running
    // past the drain window would never be exported — and the drain deliberately
    // tolerates that case (see DRAIN_GRACE_MS). Close those spans as interrupted
    // WITHOUT touching the tasks (the next instance reconciles them as retryable),
    // then flush. Budget: everything above shares SHUTDOWN_BUDGET_MS (30s) from
    // the signal, and the flush's own 5s reserve sits on top — 35s total, which is
    // the platform's stop_grace_period in docker-compose.yml.
    endActiveTurnSpans(signal);
    await shutdownTelemetry();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));

  // Pick up anything already queued.
  void tick();
}
