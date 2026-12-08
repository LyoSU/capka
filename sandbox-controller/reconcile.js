/** Reconcile durable session records (Postgres) against the live backend on boot.
 *
 *  A row represents a WORKSPACE, not necessarily a running container: `handle`
 *  may be null, meaning the workspace exists on disk but its container was
 *  reclaimed (idle eviction, host restart, …). Reconcile only ever reconciles
 *  COMPUTE — it clears a stale handle when the container is gone, but NEVER
 *  deletes a workspace row. Deleting a workspace (row + disk) is exclusively the
 *  TTL reaper's / orphan-dir GC's job. This is what keeps a user's files alive
 *  across restarts instead of vanishing once the container is gone.
 *
 *  `backend.list()` throwing (daemon unreachable) propagates BEFORE any record is
 *  touched, so the caller (boot's withRetry) retries with readiness still false —
 *  we never mutate records on a transient backend failure.
 *
 *  `currentSpec(networkMode)` — optional — returns the posture fingerprint a
 *  container created right now would carry. A running container whose own
 *  `capka.spec` label differs is torn down rather than kept: caps, mount options
 *  and the read-only rootfs are fixed at CREATE time, so a hardening change reaches
 *  an already-running sandbox only by rebuilding it. Omit it and nothing is
 *  recreated on posture grounds.
 *
 *  `desiredMode(recordedMode)` — optional — returns the network a container should
 *  be on TODAY. It exists because the fingerprint alone cannot answer this: it is
 *  computed from the mode each container carries, so a container whose mode is
 *  simply the wrong one is compared against its own posture and agrees with itself.
 *  That is the shape of a stale-posture hole rather than a drift one — an admin
 *  turning egress off, or turning an allowlist on, changes which network a sandbox
 *  belongs to, and a self-consistent old container would keep the old one. */
export async function reconcile({ store, backend, currentSpec, desiredMode }) {
  const records = await store.all();
  const live = await backend.list(); // may throw — intentional (see above)

  // A row owns only the container its handle names. Any other container for the
  // session (a row already stopped while its container survived a failed destroy)
  // is outside the idle sweep and the per-user cap, so it goes with the orphans.
  // Safe at boot: no request is served until reconcile finishes, so nothing here
  // can be a container still being created.
  const handleOf = new Map(records.map((r) => [r.sessionId, r.handle]));
  const bySession = new Map(live.filter((b) => b.handle === handleOf.get(b.sessionId)).map((b) => [b.sessionId, b]));

  const kept = [];
  const stopped = [];
  const outdated = [];
  const destroyedOrphans = [];

  // DB-driven rows
  for (const rec of records) {
    const b = bySession.get(rec.sessionId);
    // Built by a different spec than we build today — including by no recorded spec
    // at all, which means it predates the label and is exactly the container a
    // posture fix needs to reach. Treated like a dead container: compute goes, the
    // workspace row and its files stay, and the next request rebuilds it hardened.
    const stale = b != null && (
      (currentSpec != null && b.spec !== currentSpec(b.networkMode))
      // Right posture FOR the network it is on, but the wrong network.
      || (desiredMode != null && b.networkMode !== desiredMode(b.networkMode))
    );
    if (b && b.running && !stale) {
      kept.push(rec.sessionId); // live container — leave it running
    } else {
      // No live container for this workspace (or one we won't keep). Tear down a
      // stopped/dead/outdated container if one lingers, then mark the workspace
      // stopped (handle → null). Row stays.
      if (b) await backend.destroy(b.handle);
      if (rec.handle != null) await store.setStopped(rec.sessionId, rec.handle);
      (stale ? outdated : stopped).push(rec.sessionId);
    }
  }

  // Backend-driven rows: containers no DB record owns → orphans
  for (const b of live) {
    if (b.handle !== handleOf.get(b.sessionId)) {
      await backend.destroy(b.handle);
      destroyedOrphans.push(b.sessionId);
    }
  }

  return { kept, stopped, outdated, destroyedOrphans };
}
