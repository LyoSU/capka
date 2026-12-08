/** Durable session state in Postgres, replacing the in-memory Map so the
 *  controller survives restarts (no lost networkMode) and reconciles against the
 *  backend on boot. The hot path (exec) only calls touch(), which updates an
 *  in-process cache; a periodic flush() persists lastActivity — so we don't write
 *  a row on every exec. */
export class PostgresSessionStore {
  constructor({ pool }) {
    this.pool = pool;
    this._activity = new Map(); // sessionId -> lastActivity (not yet flushed)
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS sandbox_sessions (
        session_id    text PRIMARY KEY,
        user_id       text   NOT NULL,
        handle        text   NOT NULL,
        network_mode  text   NOT NULL,
        last_activity bigint NOT NULL,
        created_at    bigint NOT NULL
      )
    `);
    // A row now represents a WORKSPACE; `handle` is null when its container has
    // been reclaimed (stopped) but the files live on. Drop the legacy NOT NULL on
    // existing deployments. Idempotent — no-op once already nullable.
    await this.pool.query("ALTER TABLE sandbox_sessions ALTER COLUMN handle DROP NOT NULL");
    // Host folder bind-mounts attached to this session, as a JSON array of
    // {hostPath, name, ro}. Drives drift detection: a create request whose mount
    // set differs from the stored one recreates the container. Idempotent.
    await this.pool.query("ALTER TABLE sandbox_sessions ADD COLUMN IF NOT EXISTS mounts text");
    // Background-job lease (see nextBusyUntil in session-policy.js): `busy_until`
    // holds the idle reaper off, `busy_since` anchors the absolute ceiling so a
    // job that keeps renewing can't pin a container forever. Idempotent.
    await this.pool.query("ALTER TABLE sandbox_sessions ADD COLUMN IF NOT EXISTS busy_since bigint");
    await this.pool.query("ALTER TABLE sandbox_sessions ADD COLUMN IF NOT EXISTS busy_until bigint");
  }

  #map(row) {
    if (!row) return null;
    return {
      sessionId: row.session_id,
      userId: row.user_id,
      handle: row.handle,
      networkMode: row.network_mode,
      mounts: row.mounts ? JSON.parse(row.mounts) : [],
      lastActivity: Number(row.last_activity),
      createdAt: Number(row.created_at),
      busySince: row.busy_since == null ? null : Number(row.busy_since),
      busyUntil: row.busy_until == null ? null : Number(row.busy_until),
    };
  }

  /** Called only when a container was actually created (see the create/revive path
   *  in server.js), so any lease on the row belonged to a job that died with the
   *  previous container — clear it, or a dead job pins the new one for its window. */
  async upsert(rec) {
    await this.pool.query(
      `INSERT INTO sandbox_sessions (session_id, user_id, handle, network_mode, mounts, last_activity, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (session_id) DO UPDATE SET
         user_id = EXCLUDED.user_id, handle = EXCLUDED.handle,
         network_mode = EXCLUDED.network_mode, mounts = EXCLUDED.mounts,
         last_activity = EXCLUDED.last_activity,
         busy_since = NULL, busy_until = NULL`,
      [rec.sessionId, rec.userId, rec.handle, rec.networkMode,
       JSON.stringify(rec.mounts || []), rec.lastActivity, rec.createdAt],
    );
  }

  async get(sessionId) {
    const { rows } = await this.pool.query("SELECT * FROM sandbox_sessions WHERE session_id = $1", [sessionId]);
    return this.#map(rows[0]);
  }

  async delete(sessionId) {
    this._activity.delete(sessionId);
    await this.pool.query("DELETE FROM sandbox_sessions WHERE session_id = $1", [sessionId]);
  }

  /** Persist a background-job lease. The window itself is computed by
   *  `nextBusyUntil` (pure, in session-policy.js) — this only writes it. */
  async setBusy(sessionId, { busySince, busyUntil }) {
    await this.pool.query(
      "UPDATE sandbox_sessions SET busy_since = $2, busy_until = $3 WHERE session_id = $1",
      [sessionId, busySince, busyUntil],
    );
  }

  /** Reclaim compute: the container is gone, but the workspace row (and its disk)
   *  survive. `lastActivity` is intentionally left untouched so the workspace-TTL
   *  reaper keeps counting from the last real use.
   *
   *  Pass the `handle` that was actually destroyed: callers work from a snapshot
   *  and await a slow destroy, so a rebuild may have written a NEWER handle in the
   *  meantime — nulling that one would strand a running container outside the idle
   *  sweep and the per-user cap. */
  async setStopped(sessionId, handle) {
    await this.pool.query(
      "UPDATE sandbox_sessions SET handle = NULL WHERE session_id = $1 AND ($2::text IS NULL OR handle = $2)",
      [sessionId, handle ?? null],
    );
  }

  /** Give a workspace that has files but never had a container a stopped row, so
   *  the TTL reaper owns it — with no row the orphan GC would delete the user's
   *  files after its grace window. Never touches an existing row: a concurrent
   *  create's live handle must win. A later create overwrites this via upsert. */
  async insertStopped({ sessionId, userId }) {
    const now = Date.now();
    await this.pool.query(
      `INSERT INTO sandbox_sessions (session_id, user_id, handle, network_mode, mounts, last_activity, created_at)
       VALUES ($1,$2,NULL,'none','[]',$3,$3)
       ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, userId, now],
    );
  }

  async listByUser(userId) {
    const { rows } = await this.pool.query("SELECT * FROM sandbox_sessions WHERE user_id = $1", [userId]);
    return rows.map((r) => this.#map(r));
  }

  async all() {
    const { rows } = await this.pool.query("SELECT * FROM sandbox_sessions");
    return rows.map((r) => this.#map(r));
  }

  /** Record activity in-process; persisted later by flush(). */
  touch(sessionId, ts = Date.now()) {
    this._activity.set(sessionId, ts);
  }

  /** Serialize the create/revive critical section for one workspace across
   *  processes via a Postgres advisory lock, so two concurrent requests for the
   *  same stopped session can't each spin up a container (the second would leak,
   *  orphaned until reconcile). The lock is held on a dedicated pooled connection
   *  and released in `finally`; `fn`'s own queries run on the pool as usual — the
   *  lock is just a cooperative mutex every create/revive path takes. */
  async withSessionLock(sessionId, fn) {
    const client = await this.pool.connect();
    try {
      // hashtext → int4 key; collisions only over-serialize unrelated ids (rare, safe).
      await client.query("SELECT pg_advisory_lock(hashtext($1))", [sessionId]);
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [sessionId]).catch(() => {});
      client.release();
    }
  }

  /** Persist cached lastActivity values, then clear the cache. */
  async flush() {
    if (this._activity.size === 0) return;
    const entries = [...this._activity.entries()];
    for (const [sessionId, ts] of entries) {
      await this.pool.query("UPDATE sandbox_sessions SET last_activity = $2 WHERE session_id = $1", [sessionId, ts]);
      // A request may touch this session while the query is in flight. Delete only
      // the exact timestamp we persisted; retain a newer value for the next flush.
      // On query failure the entry also stays cached, so a transient DB outage
      // cannot silently discard the activity that graceful shutdown is preserving.
      if (this._activity.get(sessionId) === ts) this._activity.delete(sessionId);
    }
  }
}
