import { requireActive } from "@/lib/auth";
import { isAppError, type AppError } from "@/lib/errors";
import { realtime } from "@/lib/realtime";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PING_MS } from "@/lib/event-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Which build this server runs, carried on every ping so an open tab can tell a
// redeploy happened and offer a reload. Next's own BUILD_ID changes with every
// `next build` (CI release images and self-built ones alike). Null under
// `next dev` — there is no build, and HMR already keeps the page current — and
// null if the file cannot be read, which simply turns the prompt off.
const BUILD = (() => {
  if (process.env.NODE_ENV !== "production") return null;
  try {
    return readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim() || null;
  } catch {
    return null;
  }
})();

export async function GET(req: Request) {
  let userId: string;
  try {
    const ctx = await requireActive();
    userId = ctx.userId;
  } catch (e) {
    if (isAppError(e)) return (e as AppError).toResponse();
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let torndown = false;

  // Single teardown, idempotent. Runs from cancel() (the normal client-disconnect
  // path), from req.signal abort (an independent trigger — some proxy/runtime
  // disconnects fire the request AbortSignal but never call cancel()), and from a
  // persistently-failing enqueue. Without all three, a dropped socket could leak
  // the heartbeat interval AND the Postgres LISTEN callback forever (every NOTIFY
  // then fans out to a growing set of dead closures).
  const teardown = () => {
    torndown = true;
    // Release-and-null, NOT an early return on `torndown`. Both resources below are
    // assigned after an abort can already have run this once, so a flag-guarded
    // return would skip exactly the subscription and timer it exists to free.
    // Nulling is what keeps a second call harmless.
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  };
  req.signal.addEventListener("abort", teardown);

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();

      const send = (data: string) => {
        if (torndown) return;
        try {
          // Backpressure guard: a consumer that stopped reading (a laptop asleep
          // behind NAT, a wedged proxy) never errors the stream — enqueue just
          // buffers without bound. Past a sane backlog treat the client as dead
          // and drop the connection; a live client reconnects and resyncs from
          // the DB snapshot anyway.
          if ((controller.desiredSize ?? 0) < -1_000_000) {
            teardown();
            try { controller.close(); } catch { /* already closed */ }
            return;
          }
          controller.enqueue(encoder.encode(data));
        } catch {
          // Controller closed without cancel() firing — clean up proactively.
          teardown();
        }
      };

      // Send initial connection event
      send(`data: ${JSON.stringify({ type: "connected" })}\n\n`);

      // Subscribe to user events over Postgres LISTEN/NOTIFY
      unsubscribe = await realtime.subscribe(
        `user:${userId}`,
        (data: unknown) => {
          send(`data: ${JSON.stringify(data)}\n\n`);
        },
      );
      // The abort can land DURING the await above, while there is still nothing to
      // free — teardown then ran against two nulls, and this subscription would
      // outlive the request, taking every NOTIFY for that user forever. Assign
      // first, then tear down what now exists, and never arm a heartbeat for a
      // connection that is already gone.
      if (torndown || req.signal.aborted) {
        teardown();
        try { controller.close(); } catch { /* already closed */ }
        return;
      }

      // A named event, not an SSE comment: the client's watchdog has to SEE it to
      // tell a quiet stream from a dead one. Sent once now, for the build identity.
      const ping = `event: ping\ndata: ${JSON.stringify({ build: BUILD })}\n\n`;
      send(ping);
      heartbeat = setInterval(() => send(ping), PING_MS);
    },
    cancel() {
      // Called when client disconnects
      teardown();
    },
    // Byte-counting strategy so the backpressure guard above measures the
    // backlog in BYTES (the default strategy counts chunks, which would let a
    // dead client hoard gigabytes of large events before tripping the guard).
  }, new ByteLengthQueuingStrategy({ highWaterMark: 65_536 }));

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Defeat proxy buffering. Without this an upstream (nginx, and Caddy's
      // `encode`) holds the chunks and the whole reply lands at once — the
      // "I only see 'Processing' then all the text" symptom. `no-transform`
      // above tells Caddy not to compress; this covers nginx-style proxies.
      "X-Accel-Buffering": "no",
    },
  });
}
