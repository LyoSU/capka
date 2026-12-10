import { describe, it, expect, vi } from "vitest";
import { apiHandler } from "@/lib/auth";

describe("apiHandler", () => {
  // `await req.json()` on a malformed body throws a SyntaxError. That is the
  // client's mistake: a 400 it can read, not an opaque 500 logged as our failure.
  it("answers a malformed JSON body with 400, not a logged 500", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = apiHandler(async (req: Request) => Response.json(await req.json()));
    const res = await handler(new Request("http://x/api/t", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("still answers an unknown error with a generic 500", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = apiHandler(async (req: Request): Promise<Response> => { void req; throw new Error("db down: postgres://secret"); });
    const res = await handler(new Request("http://x/api/t"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
    error.mockRestore();
  });

  // A body read cut short because the client left is not our failure, and nobody reads the answer.
  it("does not log a request the client abandoned", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const gone = new AbortController();
    gone.abort();
    const handler = apiHandler(async (req: Request): Promise<Response> => { void req; throw Object.assign(new Error("aborted"), { code: "ECONNRESET" }); });
    const res = await handler(new Request("http://x/api/t", { method: "PUT", body: "{}", signal: gone.signal }));
    expect(res.status).toBe(499);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
