import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

/**
 * A client that hangs up mid-request is not a server fault, and must never surface as an
 * `uncaughtException`.
 *
 * WHY IT DID. With a `proxy.ts`, Next buffers the body of every non-GET request so both the
 * proxy and the route can read it, then copies the buffer stream's own fields onto the
 * request (`replaceRequestBody` in `next/dist/server/body-streams.js`) — its `_events`, and
 * `Readable.prototype._destroy`, which shadows `IncomingMessage`'s. When the socket closes
 * before the route has read that body (a PUT still awaiting `requireSession()` while the
 * page navigates away), Node destroys the request with `Error: aborted` / ECONNRESET, and
 * the copied `_destroy` passes it on as an `error` event with no listener. Node's own
 * `_destroy` would have dropped it.
 *
 * THE FIX gives exactly that request a listener at exactly that moment: a `close` listener
 * PREPENDED to the socket runs before Node's own, which is what destroys the request — and
 * the listener goes on `request.on`, i.e. on whatever `_events` the request holds by then.
 * Added at request start instead, it would be on the object Next later replaces.
 */
const ignore = () => {};

export function quietClientAborts() {
  subscribe("http.server.request.start", (m) => {
    const { request, response, socket } = m as { request: IncomingMessage; response: ServerResponse; socket: Socket };
    const onClose = () => {
      if (!response.writableFinished) request.on("error", ignore);
    };
    socket.prependOnceListener("close", onClose);
    // A keep-alive socket serves many requests; each takes its listener back when done.
    response.once("close", () => socket.off("close", onClose));
  });
}
