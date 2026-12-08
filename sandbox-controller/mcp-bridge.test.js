import { describe, it, expect, vi } from "vitest";
import { PassThrough } from "node:stream";
import { createMcpBridge, sanitizeEnv } from "./mcp-bridge.js";

// A Docker stub whose exec produces a stream we control — enough to exercise the
// bridge's lifecycle (start → pending rpc → teardown) without a real container.
function fakeDocker() {
  const stream = new PassThrough();
  const execOpts = []; // what the bridge actually asked Docker to run
  return {
    stream,
    execOpts,
    modem: { demuxStream: () => {} }, // no server output in these tests
    getContainer: () => ({
      exec: async (opts) => { execOpts.push(opts); return { start: async () => stream }; },
    }),
  };
}

describe("mcp-bridge teardown", () => {
  it("stopAll rejects in-flight RPCs immediately instead of leaving them to time out", async () => {
    const docker = fakeDocker();
    const bridge = createMcpBridge(docker, { rpcTimeoutMs: 60_000 });
    await bridge.start("h1", "srv", { command: "server" });

    // A request with an id parks a pending promise (the fake server never answers).
    const pending = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 1, method: "tools/list" });

    // Destroying the session must settle it now — not after the 60s rpc timeout.
    bridge.stopAll("h1");
    await expect(pending).rejects.toThrow(/destroyed/);
  });

  it("a second stopAll is a no-op (idempotent teardown)", async () => {
    const docker = fakeDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    bridge.stopAll("h1");
    expect(() => bridge.stopAll("h1")).not.toThrow();
    // The server is gone, so a subsequent rpc reports "not started".
    await expect(bridge.rpc("h1", "srv", { id: 2 })).rejects.toThrow(/not started/);
  });

  it("sanitizeEnv drops loader-influencing names", () => {
    const out = sanitizeEnv({ LD_PRELOAD: "x", PATH: "/bad", TOKEN: "ok", NODE_OPTIONS: "--eval" });
    expect(out).toEqual({ TOKEN: "ok" });
  });

  it("sanitizeEnv drops the names the controller owns, whatever their case", () => {
    const out = sanitizeEnv({
      HOME: "/workspace", home: "/workspace",
      npm_config_cache: "/workspace/.npm", NPM_CONFIG_USERCONFIG: "/workspace/.npmrc",
      UV_CACHE_DIR: "/workspace/.uv", XDG_CONFIG_HOME: "/workspace",
      TOKEN: "ok",
    });
    expect(out).toEqual({ TOKEN: "ok" });
  });

  // The exec's environment is the thing that actually matters, and it used to be
  // decided by object-spread order: caller env came last and overrode HOME. A
  // connector spec that redirects HOME to an agent-writable directory gets its
  // .bash_profile sourced by the `bash -lc` below — running as the mcp uid, with
  // this connector's secrets in scope.
  it("start() pins HOME to the mcp tmpfs even when the spec tries to move it", async () => {
    const docker = fakeDocker();
    const bridge = createMcpBridge(docker, { user: "1001:1001" });
    await bridge.start("h1", "srv", {
      command: "server",
      env: { HOME: "/workspace", XDG_CACHE_HOME: "/workspace", TOKEN: "keep-me" },
    });

    const env = Object.fromEntries(docker.execOpts[0].Env.map((e) => e.split(/=(.*)/s).slice(0, 2)));
    expect(env.HOME).toBe("/opt/mcp");
    expect(env.XDG_CACHE_HOME).toBe("/opt/mcp/.cache");
    expect(env.TOKEN).toBe("keep-me"); // the connector's own secrets still pass
    // And it really is a login shell, which is why the above has to hold.
    expect(docker.execOpts[0].Cmd[1]).toContain("-l");
  });
});

// A Docker stub with a scriptable server: each exec gets its own stdin stream and
// stdout pipe, so a test can read what the bridge sent and answer as the server.
function scriptedDocker() {
  const procs = []; // { stdin, stdout, sent: parsed frames }
  return {
    procs,
    modem: { demuxStream: (stream, stdout) => { procs.find((p) => p.stdin === stream).stdout = stdout; } },
    getContainer: () => ({
      exec: async () => ({
        start: async () => {
          const stdin = new PassThrough();
          const proc = { stdin, stdout: null, sent: [] };
          stdin.on("data", (b) => { for (const l of String(b).split("\n").filter(Boolean)) proc.sent.push(JSON.parse(l)); });
          procs.push(proc);
          return stdin;
        },
      }),
    }),
  };
}
const reply = (proc, msg) => proc.stdout.write(JSON.stringify(msg) + "\n");

describe("mcp-bridge request routing", () => {
  it("routes concurrent calls that reuse the same caller id to the right caller", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    const proc = docker.procs[0];

    // Two MCP clients (two turns in one project) both number their first call 0.
    const a = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 0, method: "tools/call", params: { who: "a" } });
    const b = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 0, method: "tools/call", params: { who: "b" } });
    await vi.waitFor(() => expect(proc.sent).toHaveLength(2));
    const [sa, sb] = proc.sent;
    expect(sa.id).not.toBe(sb.id); // distinct on the wire

    // Answer out of order.
    reply(proc, { jsonrpc: "2.0", id: sb.id, result: sb.params.who });
    reply(proc, { jsonrpc: "2.0", id: sa.id, result: sa.params.who });
    expect(await a).toEqual({ jsonrpc: "2.0", id: 0, result: "a" });
    expect(await b).toEqual({ jsonrpc: "2.0", id: 0, result: "b" });
  });

  it("does not mistake a server-initiated request for the response to a call", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    const proc = docker.procs[0];
    const call = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 7, method: "tools/list" });
    await vi.waitFor(() => expect(proc.sent).toHaveLength(1));
    const wireId = proc.sent[0].id;
    reply(proc, { jsonrpc: "2.0", id: wireId, method: "roots/list" }); // same id, but a request
    reply(proc, { jsonrpc: "2.0", id: wireId, result: { tools: [] } });
    expect(await call).toEqual({ jsonrpc: "2.0", id: 7, result: { tools: [] } });
  });

  it("passes a notification through without waiting for an answer", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    expect(await bridge.rpc("h1", "srv", { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    await vi.waitFor(() => expect(docker.procs[0].sent).toEqual([{ jsonrpc: "2.0", method: "notifications/initialized" }]));
  });

  it("two simultaneous starts spawn one process", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await Promise.all([bridge.start("h1", "srv", { command: "server" }), bridge.start("h1", "srv", { command: "server" })]);
    expect(docker.procs).toHaveLength(1);
  });

  it("a replaced process closing late does not tear down its replacement", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    const old = docker.procs[0];
    bridge.stopAll("h1");
    await bridge.start("h1", "srv", { command: "server" });
    old.stdin.emit("close"); // the first exec's stream finally reports closing

    const call = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 1, method: "ping" });
    const proc = docker.procs[1];
    await vi.waitFor(() => expect(proc.sent).toHaveLength(1));
    reply(proc, { jsonrpc: "2.0", id: proc.sent[0].id, result: {} });
    expect(await call).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("closes the server when it sends an unbounded line", async () => {
    const docker = scriptedDocker();
    const bridge = createMcpBridge(docker);
    await bridge.start("h1", "srv", { command: "server" });
    const call = bridge.rpc("h1", "srv", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    docker.procs[0].stdout.write("x".repeat(17 * 1024 * 1024)); // no newline, ever
    await expect(call).rejects.toThrow(/oversized/);
    await expect(bridge.rpc("h1", "srv", { id: 2 })).rejects.toThrow(/not started/);
  });
});
