import { PassThrough } from "node:stream";

// Caller-supplied MCP env is untrusted: a connector spec can come from a user.
// Drop names that influence how the shell/interpreter loads code, so a spec can't
// inject a library/preload/script into the in-sandbox process (which runs as the
// separate `mcp` uid and would otherwise honor e.g. LD_PRELOAD or BASH_ENV).
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/i;
const ENV_BLOCK = new Set([
  "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "BASH_ENV", "ENV", "IFS", "PS4", "SHELLOPTS", "BASHOPTS",
  "PATH", "PYTHONPATH", "PYTHONSTARTUP", "NODE_OPTIONS", "NODE_PATH", "PERL5LIB", "RUBYOPT", "RUBYLIB",
  // Names the CONTROLLER owns (set below). HOME is the sharp one: the server starts
  // through a LOGIN shell — needed so npx/uvx find node tooling — and a login shell
  // SOURCES profile files out of $HOME. /opt/mcp is a 0700 tmpfs owned by the mcp
  // uid, where the agent cannot plant one; point HOME at /workspace instead and the
  // agent's own .bash_profile runs as the mcp uid with this connector's secrets in
  // its environment, which is precisely the separation that uid exists to create.
  // The cache/config dirs are the same trick one step milder — a planted npm or uv
  // cache is executable content too.
  "HOME", "UV_CACHE_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  // The egress proxy the container was built with. A connector overriding these
  // cannot escape the firewall — the rules permit one endpoint whatever the
  // environment says — but it CAN silently lose its only route out and fail in a
  // way that looks like the connector being broken. `docker exec` inherits the
  // container's environment, so the right values are already there.
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
]);
export function sanitizeEnv(env = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_NAME.test(k) || k.startsWith("LD_") || k.startsWith("DYLD_") || ENV_BLOCK.has(k.toUpperCase())) continue;
    // npm reads its whole config surface from npm_config_* (case-insensitively),
    // including which .npmrc to load — too wide to enumerate name by name.
    if (k.toLowerCase().startsWith("npm_config_")) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Bridges a stdio MCP server running INSIDE a sandbox container to the platform.
 *
 * The sandbox is never on the controller's network (NetworkMode none/bridge), so a
 * port can't be proxied — instead we ride the Docker control plane: a long-lived
 * `docker exec` with stdin attached runs the MCP server, and we shuttle newline-
 * delimited JSON-RPC frames over the hijacked stream. Each request goes out under a
 * bridge-local id, and its response is returned under the caller's own. The process stays isolated in gVisor; only frames
 * cross the boundary. v1 is request/response only (server→client notifications are
 * dropped — tools/list + tools/call don't need them).
 */
export function createMcpBridge(docker, { user, rpcTimeoutMs = 60000 } = {}) {
  const live = new Map(); // `${handle}:${name}` -> entry
  // Outbound JSON-RPC ids. Callers can't be trusted to pick unique ones: every MCP
  // client (one per turn, and chats in a project share a sandbox) numbers from 0, so
  // keying pending calls by the caller's id let concurrent calls overwrite each
  // other and hand a response to the wrong caller.
  let nextId = 0;
  // One stdout frame. Generous (a tool result can carry a base64 image) but finite:
  // a server that never writes a newline must not grow the buffer without bound.
  const MAX_LINE = 16 * 1024 * 1024;

  // Single-quote-escape an argv so a login shell runs it verbatim (gives the
  // process a real PATH/HOME — a bare `docker exec` of "npx" otherwise can't find
  // node tooling and dies instantly).
  function shellJoin(argv) {
    return argv.map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`).join(" ");
  }

  // The one teardown path — idempotent. Rejecting a pending call runs its wrapper
  // (see rpc), which clears the per-call timeout, so tearing down here immediately
  // frees the pending promises and their timers instead of leaving them to a
  // possibly-delayed stream `close` (or to the 60s rpc timeout if close never
  // comes). Both the stream error/close handlers AND stopAll route through this.
  // Acts only on the entry still registered under `key`: a stale process's late
  // `close` must not tear down the one that replaced it.
  function closeEntry(key, entry, err) {
    if (!entry || live.get(key) !== entry) return; // already torn down or replaced
    entry.closed = true;
    const detail = entry.stderr.trim();
    const e = detail ? new Error(`${(err?.message ?? "mcp server closed")}: ${detail.slice(-500)}`) : (err ?? new Error("mcp server closed"));
    for (const p of entry.pending.values()) p.reject(e);
    entry.pending.clear();
    try { entry.stream?.end(); } catch { /* already gone */ }
    live.delete(key);
  }

  /** Launch the server once per key. The entry is registered BEFORE the first
   *  await, so a concurrent start joins this one instead of spawning a second
   *  process. */
  function start(handle, name, opts) {
    const key = `${handle}:${name}`;
    const cur = live.get(key);
    if (cur && !cur.closed) return cur.ready;
    const entry = { stream: null, pending: new Map(), buf: "", stderr: "", closed: false };
    live.set(key, entry);
    entry.ready = spawn(key, entry, handle, opts).catch((e) => {
      closeEntry(key, entry, e);
      throw e;
    });
    return entry.ready;
  }

  async function spawn(key, entry, handle, { command, args = [], env = {} }) {
    const container = docker.getContainer(handle);
    // /opt/mcp is the dedicated exec-allowed tmpfs (see sandbox-spec.js): writable,
    // ephemeral, and outside the agent's /workspace so it never pollutes the user's
    // files. npx/uvx install + run the server here. It is mounted 0700 owned by THIS
    // uid, which is what makes the login shell below safe: `-l` sources the profile
    // files under HOME, and the agent's uid cannot create them.
    const MCP_HOME = "/opt/mcp";
    // Caller env FIRST, ours LAST: sanitizeEnv already refuses these names, and this
    // ordering means a gap in that filter still can't win — the two together are why
    // a connector spec cannot redirect HOME (see ENV_BLOCK).
    const Env = Object.entries({
      ...sanitizeEnv(env),
      HOME: MCP_HOME,
      npm_config_cache: `${MCP_HOME}/.npm`,
      npm_config_update_notifier: "false",
      NPM_CONFIG_FUND: "false",
      UV_CACHE_DIR: `${MCP_HOME}/.uv`,
      XDG_CACHE_HOME: `${MCP_HOME}/.cache`,
    }).map(([k, v]) => `${k}=${v}`);
    const exec = await container.exec({
      Cmd: ["bash", "-lc", `mkdir -p ${MCP_HOME} && exec ${shellJoin([command, ...args])}`],
      Env,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      ...(user ? { User: user } : {}),
      WorkingDir: "/workspace",
    });
    const stream = await exec.start({ hijack: true, stdin: true });
    // Torn down (stopAll) while we were spawning: nothing owns this process.
    if (entry.closed) {
      try { stream.end(); } catch { /* already gone */ }
      throw new Error("mcp server closed");
    }
    entry.stream = stream;

    const stdout = new PassThrough();
    const stderr = new PassThrough();
    docker.modem.demuxStream(stream, stdout, stderr);

    stdout.on("data", (chunk) => {
      if (entry.closed) return;
      entry.buf += chunk.toString("utf8");
      let idx;
      while ((idx = entry.buf.indexOf("\n")) >= 0) {
        const line = entry.buf.slice(0, idx).trim();
        entry.buf = entry.buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        // Only a RESPONSE (no `method`) settles a call; a server-initiated request
        // carries an id from the server's own space and must not be mistaken for one.
        const p = msg && msg.method === undefined ? entry.pending.get(msg.id) : undefined;
        if (p) {
          entry.pending.delete(msg.id);
          p.resolve({ ...msg, id: p.callerId });
        }
      }
      if (entry.buf.length > MAX_LINE) {
        entry.buf = "";
        closeEntry(key, entry, new Error("mcp server sent an oversized message"));
      }
    });
    // Keep the last of stderr so a crash (missing pkg, no network) is reportable.
    stderr.on("data", (chunk) => {
      entry.stderr = (entry.stderr + chunk.toString("utf8")).slice(-4000);
    });
    stream.on("close", () => closeEntry(key, entry, new Error("mcp server exited")));
    stream.on("error", (e) => closeEntry(key, entry, e instanceof Error ? e : new Error("mcp stream error")));
  }

  /** Send one JSON-RPC message. Returns the matching response (carrying the
   *  caller's own id), or null for a notification (no `id`). Throws if the server
   *  isn't started or times out. */
  async function rpc(handle, name, message) {
    const entry = live.get(`${handle}:${name}`);
    if (!entry || entry.closed) throw new Error("mcp server not started");
    if (message == null || message.id == null) {
      await entry.ready;
      if (entry.closed) throw new Error("mcp server closed");
      entry.stream.write(JSON.stringify(message) + "\n");
      return null;
    }
    // Register before waiting on the start, so a teardown in between (or a failed
    // start, via closeEntry) settles this call with its reason.
    const id = ++nextId;
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(new Error("mcp rpc timed out"));
      }, rpcTimeoutMs);
      entry.pending.set(id, {
        callerId: message.id,
        resolve: (m) => { clearTimeout(timer); resolve(m); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
    await entry.ready.catch(() => {}); // a failed start has already rejected `response`
    if (!entry.closed) entry.stream.write(JSON.stringify({ ...message, id }) + "\n");
    return await response;
  }

  /** Tear down every MCP process for a container (called on session destroy).
   *  Routes through closeEntry so pending RPCs reject and their timers clear now,
   *  rather than lingering until the stream's close event or the rpc timeout. */
  function stopAll(handle) {
    for (const key of [...live.keys()]) {
      if (key.startsWith(`${handle}:`)) closeEntry(key, live.get(key), new Error("mcp session destroyed"));
    }
  }

  return { start, rpc, stopAll };
}
