import { describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
// The very code path that leaves the request without its error listener: Next's own body
// replay for `proxy.ts`, not a model of it.
import { getCloneableBody } from "next/dist/server/body-streams";
import { quietClientAborts } from "../client-abort";

describe("quietClientAborts", () => {
  it("a client hanging up before the route reads a proxied body is not an uncaught exception", async () => {
    quietClientAborts();
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onUncaught);

    let closed!: () => void;
    const requestClosed = new Promise<void>((r) => (closed = r));
    const server = http.createServer(async (req, res) => {
      const body = getCloneableBody(req);
      await new Promise((r) => body.cloneBodyStream().resume().on("end", r)); // what the proxy reads
      await body.finalize();
      // After `finalize`: before it, a listener lands on the `_events` Next then replaces.
      res.once("close", () => setTimeout(closed, 50));
      // The route is still awaiting its session when the client goes; it never reads the body.
      setTimeout(() => res.end("late"), 300);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const client = http.request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", method: "PUT", path: "/" });
      client.on("error", () => {});
      client.end(JSON.stringify({ timezone: "Europe/Kyiv" }));
      setTimeout(() => client.destroy(), 100);
      await requestClosed;
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
      server.close();
    }
  });
});
