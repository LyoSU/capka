/**
 * Last connect error per (user, MCP server), kept in-process so the connectors UI
 * can show *why* a server didn't load — especially stdio servers, which can't be
 * probed outside a run (the health probe skips them). The worker records here when
 * a connect fails at run time; the health endpoint (same process) reads it.
 *
 * Keyed per USER, not per server: a `system`/shared connector is one row seen by
 * everyone, but its connect outcome is per-user (OAuth tokens, per-user secrets).
 * Keying on the bare server id would let one user's sign-in failure back off the
 * connector for — and leak its error detail to — every other user.
 */
type ConnectError = { detail: string; at: number; auth?: boolean };
// On `globalThis`, like tool-cache.ts: the worker (loaded via instrumentation) writes
// here and route handlers read/clear, and Next.js evaluates this module once per
// bundle — a module-level Map would give each side its own copy.
const g = globalThis as unknown as { __mcpConnectErrors?: Map<string, ConnectError> };
const errors = (g.__mcpConnectErrors ??= new Map<string, ConnectError>());
const TTL_MS = 10 * 60_000;

function key(userId: string, id: string): string {
  return `${userId}:${id}`;
}

export function recordConnectError(userId: string, id: string | undefined, detail: string, auth = false): void {
  if (!id) return;
  const now = Date.now();
  // Bound the map on the way in. An entry for a connector that was edited away or
  // uninstalled is never read again — the health endpoint only asks about rows that
  // still exist — so `getConnectError`'s lazy expiry never reaches it and the map
  // would grow for the life of the process. Every entry past the TTL is already dead
  // to readers, so dropping it here changes no answer.
  //
  // Safe only while no caller's backoff window exceeds the TTL: load.ts's
  // CONNECT_BACKOFF_MS is exactly TTL_MS. A longer window would need this threshold
  // raised to match, or the backoff it asks for would be silently cut short.
  for (const [k, e] of errors) if (now - e.at > TTL_MS) errors.delete(k);
  errors.set(key(userId, id), { detail: detail.slice(0, 400), at: now, ...(auth ? { auth } : {}) });
}

export function clearConnectError(userId: string, id: string | undefined): void {
  if (id) errors.delete(key(userId, id));
}

/** Drop every user's entry for a server — its endpoint changed, so no recorded
 *  failure (or backoff) describes it any more. */
export function clearConnectErrorsForServer(id: string): void {
  for (const k of errors.keys()) if (k.endsWith(`:${id}`)) errors.delete(k);
}

export function getConnectError(userId: string, id: string): string | null {
  const k = key(userId, id);
  const e = errors.get(k);
  if (!e) return null;
  if (Date.now() - e.at > TTL_MS) { errors.delete(k); return null; }
  return e.detail;
}

/**
 * Connect backoff: did this server fail to connect for THIS user within the last
 * `withinMs`?
 *
 * Every agent run reconnects all enabled connectors, so a persistently broken one
 * (e.g. a connector whose token was revoked) was re-dialed on every single run —
 * adding the full connect timeout to each turn's startup and flooding the logs.
 * Skipping a server that just failed avoids hammering a dead endpoint, while the
 * short window means a fixed/re-authorized server is retried again soon.
 * `clearConnectError` (called on a successful connect or a config edit) cancels
 * the backoff immediately, so a recovery is never delayed.
 */
export function recentlyFailed(userId: string, id: string, withinMs: number, now: () => number = Date.now): boolean {
  const e = errors.get(key(userId, id));
  return !!e && now() - e.at < withinMs;
}

/**
 * A server that connects fine but fails its tool CALLS on sign-in grounds — Tavily's
 * remote server answered every search with "Upstream refresh failed: invalid_request …"
 * once its own upstream session expired, while `initialize` and `tools/list` kept
 * succeeding. The health probe only dials, so it reported "Connected" for a connector
 * that could not do anything. The call path records such a failure with `auth` set, and
 * the health endpoint lets it override an "ok" probe until a fresh connect or sign-in
 * clears it. Matched on the error TEXT because that is all an `isError` result carries.
 */
export const AUTH_FAILURE_RE =
  /\b(refresh(ing)? (the )?(access )?token failed|refresh failed|invalid_grant|(access|refresh) token (is |has )?(expired|invalid|revoked)|token has expired|re-?authenticate|re-?authori[sz]e)\b/i;

/** The recorded auth failure for this user's connector, if one is still current. */
export function getAuthFailure(userId: string, id: string): string | null {
  const e = errors.get(key(userId, id));
  return e?.auth && Date.now() - e.at <= TTL_MS ? e.detail : null;
}
