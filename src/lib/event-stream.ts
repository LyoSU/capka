/**
 * One `/api/events` connection per tab, fanned out to every listener.
 *
 * The sidebar and the chat panel both want the user's task stream, and each used
 * to open its own EventSource with its own backoff. That is two Postgres LISTEN
 * subscriptions and two heartbeat timers held open per tab, for one stream of
 * events that both were filtering anyway.
 *
 * Ref-counted rather than opened once and left: a tab with no listener should
 * hold no server resources. Reconnect backoff lives here too, so a flapping
 * connection is retried once and not once per consumer.
 *
 * A socket can die without an `error`: after a laptop sleeps, or behind a NAT that
 * forgot it, EventSource sits "open" forever. The server sends a `ping` event
 * every PING_MS; a stream silent for WATCHDOG_MS is treated as dropped and
 * reopened. `offline` marks it down at once (an EventSource can sit "open" through
 * it for the whole watchdog); `online` and the tab becoming visible reconnect at
 * once instead of waiting out the backoff.
 */

export type StreamListener = {
  /** One parsed event. Parsing happens once here, not per listener. */
  onMessage: (data: unknown) => void;
  /** Connected — the backoff has been reset. */
  onOpen?: () => void;
  /** Dropped; a reconnect is already scheduled. */
  onError?: () => void;
};

/** Mirrors the server's ping interval in api/events. */
export const PING_MS = 15_000;
const WATCHDOG_MS = PING_MS * 2 + 5_000;
const MAX_RETRY_MS = 10_000;

/**
 * `down`: the stream dropped and has not come back yet (false until a first
 * failure, so a page still connecting is not "down").
 * `stale`: the server now runs a different build than the one this page met first.
 */
export type Connection = { down: boolean; stale: boolean };

const listeners = new Set<StreamListener>();
let source: EventSource | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 500;
let lastSeen = 0;
let firstBuild: string | null = null;
let connection: Connection = { down: false, stale: false };
const watchers = new Set<() => void>();

function setConnection(next: Partial<Connection>) {
  if (Object.entries(next).every(([k, v]) => connection[k as keyof Connection] === v)) return;
  connection = { ...connection, ...next };
  for (const w of watchers) w();
}

/** Any sign of life: re-arm the watchdog. */
function alive() {
  lastSeen = Date.now();
  if (watchdog) clearTimeout(watchdog);
  watchdog = setTimeout(drop, WATCHDOG_MS);
}

function connect() {
  retryTimer = null;
  source = new EventSource("/api/events");

  source.onopen = () => {
    retryDelay = 500;
    alive();
    setConnection({ down: false });
    for (const l of listeners) l.onOpen?.();
  };

  source.onmessage = (event) => {
    alive();
    let data: unknown;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    for (const l of listeners) l.onMessage(data);
  };

  // A named event, so it never reaches onmessage listeners.
  source.addEventListener("ping", (event) => {
    alive();
    let build: string | null = null;
    try {
      build = (JSON.parse((event as MessageEvent).data) as { build?: string | null }).build ?? null;
    } catch { /* an old server: no build identity */ }
    if (!build) return;
    firstBuild ??= build;
    if (build !== firstBuild) setConnection({ stale: true });
  });

  source.onerror = drop;
}

/** The stream is gone (error, or the watchdog found it silent): close it and
 *  schedule the next attempt. */
function drop() {
  if (watchdog) clearTimeout(watchdog);
  watchdog = null;
  source?.close();
  source = null;
  setConnection({ down: true });
  for (const l of listeners) l.onError?.();
  // Only rearm while someone is still listening: an error that lands during
  // the last unsubscribe would otherwise reconnect a stream nobody reads.
  if (listeners.size === 0) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
}

/** Back online, or back in front: reconnect now if the stream is not known good.
 *  A stream that looks open but has been silent past the watchdog is dead — its
 *  timer was frozen while the machine slept. */
function revive() {
  if (listeners.size === 0) return;
  if (document.visibilityState === "hidden") return;
  const healthy = source?.readyState === EventSource.OPEN && Date.now() - lastSeen < WATCHDOG_MS;
  if (healthy) return;
  if (source) drop();
  if (retryTimer) clearTimeout(retryTimer);
  retryDelay = 500;
  connect();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", revive);
  window.addEventListener("offline", () => { if (listeners.size > 0) drop(); });
  document.addEventListener("visibilitychange", revive);
}

/** Subscribe; the returned function unsubscribes and closes the stream if it was
 *  the last listener. */
export function subscribeEvents(listener: StreamListener): () => void {
  listeners.add(listener);
  // `source` is null both before the first connect and during backoff, so the
  // armed timer is what separates "nothing is happening" from "a reconnect is
  // already on its way" — without it a new subscriber would open a second stream
  // alongside the pending retry.
  if (!source && !retryTimer) connect();
  // A listener that joins an already-open stream never sees an `open` event, and
  // the chat panel reads that as "SSE is down" — which turns its insurance poll
  // into a 3-second poll for the whole turn. Report the state it arrived into.
  else if (source?.readyState === EventSource.OPEN) listener.onOpen?.();

  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    if (retryTimer) clearTimeout(retryTimer);
    if (watchdog) clearTimeout(watchdog);
    retryTimer = watchdog = null;
    retryDelay = 500;
    source?.close();
    source = null;
    setConnection({ down: false });
  };
}

/** For useSyncExternalStore: the connection's state, as one stable snapshot. */
export function subscribeConnection(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}
export const getConnection = () => connection;
const serverConnection: Connection = { down: false, stale: false };
export const getServerConnection = () => serverConnection;
