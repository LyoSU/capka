import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHmac } from "node:crypto";
import { rm, mkdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Boots the REAL controller HTTP server (no Docker) against a throwaway Postgres
// and a fake compute backend, then drives the full session lifecycle over real
// sockets — the coverage the unit tests of reconcile/gc/session-policy can't give.
// Gated on TEST_DATABASE_URL (like session-store.integration.test.js).
const dbUrl = process.env.TEST_DATABASE_URL;
const d = dbUrl ? describe : describe.skip;

const SECRET = "test-secret";
const DATA_ROOT = join(realpathSync(tmpdir()), `ctrl-http-${Math.random().toString(36).slice(2)}`);
const UID = process.getuid?.() ?? 1000;
const GID = process.getgid?.() ?? 1000;

d("controller HTTP API (lifecycle)", () => {
  let server, store, LocalFsStore, base, idleSweep;
  const containers = new Map();
  let nextId = 1;
  let execCalls = 0;
  const backend = {
    async ensureRuntime() {},
    // Boot resolves the running image so the posture can key on its bytes, not on
    // a mutable tag; a backend without it would crash recovery.
    async resolveImage() { return null; },
    async create(spec) { const handle = `h${nextId++}`; containers.set(handle, { sessionId: spec.sessionId, running: true }); return { handle }; },
    async exec(_handle, cmd) { execCalls++; return { stdout: `ran:${cmd}`, stderr: "", exitCode: 0 }; },
    async destroy(handle) { containers.delete(handle); },
    async list() { return [...containers].map(([handle, c]) => ({ sessionId: c.sessionId, handle, running: c.running })); },
  };

  const auth = { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" };
  const token = (uid, sid) => createHmac("sha256", SECRET).update(`${uid}|${sid}`).digest("hex");
  const post = (sid, uid) => fetch(`${base}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ sessionId: sid, userId: uid }) });
  const postMounts = (sid, uid, mounts) => fetch(`${base}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ sessionId: sid, userId: uid, mounts }) });
  const postNet = (sid, uid, networkMode) => fetch(`${base}/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ sessionId: sid, userId: uid, networkMode }) });

  beforeAll(async () => {
    process.env.CONTROLLER_NO_BOOT = "1";
    process.env.CONTROLLER_SECRET = SECRET;
    process.env.DATABASE_URL = dbUrl;
    process.env.DATA_ROOT = DATA_ROOT;
    process.env.MAX_SESSIONS_PER_USER = "2";
    process.env.MAX_WORKSPACE_MB = "1"; // tiny cap so a 2MB file trips the quota gate
    process.env.QUOTA_CACHE_TTL_MS = "0"; // no caching in tests — measure every exec
    process.env.SANDBOX_IDLE_TTL_MS = "1"; // every session is instantly "idle" when swept
    process.env.SANDBOX_ALLOW_NETWORK = "true"; // raise the ceiling so a "bridge" request isn't downgraded
    await mkdir(DATA_ROOT, { recursive: true });

    const mod = await import("./server.js");
    ({ server, store, idleSweep } = mod);
    ({ LocalFsStore } = await import("./stores/local-fs-store.js"));
    await store.init();
    await store.pool.query("DELETE FROM sandbox_sessions");
    mod.__setTestState({ backend, workspace: new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID }), ready: true });
    await new Promise((res) => server.listen(0, res));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((res) => (server ? server.close(res) : res()));
    await store?.pool?.end?.();
    await rm(DATA_ROOT, { recursive: true, force: true });
  });

  it("rejects unauthenticated requests", async () => {
    const r = await fetch(`${base}/sessions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
  });

  it("reports healthy", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("creates a session, then reuses the live container", async () => {
    const c = await post("s1", "u1");
    expect(c.status).toBe(201);
    expect((await c.json()).status).toBe("created");
    const r = await post("s1", "u1");
    expect(r.status).toBe(200);
    expect((await r.json()).status).toBe("reused");
  });

  it("executes a command in the live session", async () => {
    const r = await fetch(`${base}/sessions/s1/exec`, { method: "POST", headers: auth, body: JSON.stringify({ command: "echo hi" }) });
    expect(r.status).toBe(200);
    expect((await r.json()).stdout).toBe("ran:echo hi");
  });

  // A write_file of a few MB is base64 inside the JSON body; at the old shared 1 MB
  // cap it never reached the sandbox. The other control endpoints keep that cap.
  it("accepts a multi-MB exec body, and keeps the 1 MB cap on other control bodies", async () => {
    const command = `echo '${"A".repeat(4 * 1024 * 1024)}' | base64 -d > f`;
    const r = await fetch(`${base}/sessions/s1/exec`, { method: "POST", headers: auth, body: JSON.stringify({ command }) });
    expect(r.status).toBe(200);
    expect((await r.json()).stdout).toBe(`ran:${command}`);
    const big = await fetch(`${base}/sessions`, {
      method: "POST", headers: auth, body: JSON.stringify({ sessionId: "sbig", userId: "ubig", pad: "x".repeat(2 * 1024 * 1024) }),
    }).then((x) => x.status, () => "reset");
    expect([413, "reset"]).toContain(big);
  });

  it("a caller that hangs up mid-exec cancels the command it was waiting on", async () => {
    expect((await post("sabort", "uabort")).status).toBe(201);
    const orig = backend.exec;
    let seen;
    // Stay in flight like a real long command, and report what the controller
    // handed down. Closing the connection is the ONLY cancel signal there is — the
    // platform aborts this request when the user stops the turn — so if it doesn't
    // arrive as an aborted signal here, the container works on for a turn that
    // already ended.
    // Settles the mocked exec however the test ends, so a broken wiring leaves no
    // in-flight request for afterAll's close() to wait on (see the detached-socket
    // note above). Called from `finally`, not from a timer: `setTimeout(done, 3000)`
    // was invisible to vitest's budget — `testTimeout` governs how long an `it()` may
    // take and cannot govern a timer inside one — so under load it resolved the mock
    // BEFORE the abort arrived, and the failure landed on `rejects.toThrow()`,
    // pointing at cancellation when the real cause was the clock. `finally` runs on
    // every exit and needs no number at all.
    let release;
    backend.exec = (_h, _cmd, _t, signal) => new Promise((resolve) => {
      seen = signal;
      const done = () => resolve({ stdout: "", stderr: "", exitCode: 137 });
      release = done;
      signal?.addEventListener("abort", done, { once: true });
    });
    try {
      const ac = new AbortController();
      const inflight = fetch(`${base}/sessions/sabort/exec`, {
        method: "POST", headers: auth, body: JSON.stringify({ command: "sleep 300" }), signal: ac.signal,
      });
      await vi.waitFor(() => expect(seen).toBeTruthy());
      ac.abort();
      await expect(inflight).rejects.toThrow();
      await vi.waitFor(() => expect(seen.aborted).toBe(true));
    } finally {
      backend.exec = orig;
      release?.(); // no-op once the abort path already resolved it
    }
  });

  it("409s exec on a stopped workspace, then revives it (resumed)", async () => {
    await store.setStopped("s1");
    const e = await fetch(`${base}/sessions/s1/exec`, { method: "POST", headers: auth, body: JSON.stringify({ command: "x" }) });
    expect(e.status).toBe(409);
    const r = await post("s1", "u1");
    expect(r.status).toBe(201);
    expect((await r.json()).status).toBe("resumed");
    expect((await store.get("s1")).handle).not.toBeNull();
  });

  it("marks the workspace stopped when exec hits a STOPPED-but-present container (e.g. entrypoint died on startup)", async () => {
    expect((await post("sdead", "udead")).status).toBe(201);
    const orig = backend.exec;
    // Docker's 409 when the container EXISTS but its PID 1 has exited — distinct
    // from "no such container". Under gVisor a misconfigured egress firewall kills
    // the entrypoint instantly, so exec races into this state.
    backend.exec = async () => { throw new Error("(HTTP code 409) container stopped/paused - container abc123 is not running"); };
    try {
      const r = await fetch(`${base}/sessions/sdead/exec`, { method: "POST", headers: auth, body: JSON.stringify({ command: "echo hi" }) });
      expect(r.status).toBe(409);
      // The stale handle must be dropped so the platform's ensureSession recreates
      // a fresh container against the same files instead of looping on the dead one.
      // The ROW stays: without it the orphan GC would delete the workspace's files
      // if that recreate never happens.
      const row = await store.get("sdead");
      expect(row).not.toBeNull();
      expect(row.handle).toBeNull();
    } finally {
      backend.exec = orig;
    }
  });

  it("caps concurrent live containers per user by STOPPING the LRU (no files lost)", async () => {
    await post("s2", "u1"); // s1, s2 live → at cap of 2
    await post("s3", "u1"); // must evict the LRU live one
    const rows = await store.listByUser("u1");
    expect(rows.length).toBe(3);                              // all 3 workspaces kept
    expect(rows.filter((s) => s.handle).length).toBe(2);     // never exceeds the cap
    expect(rows.filter((s) => !s.handle).length).toBe(1);    // evicted one is STOPPED, not deleted
  });

  it("DELETE refuses teardown without a valid owner token", async () => {
    expect((await post("sauth", "u2")).status).toBe(201);
    const noTok = await fetch(`${base}/sessions/sauth`, { method: "DELETE", headers: auth });
    expect(noTok.status).toBe(400); // missing userId
    const wrong = await fetch(`${base}/sessions/sauth?userId=u2&token=deadbeef`, { method: "DELETE", headers: auth });
    expect(wrong.status).toBe(403); // bad token
    const otherUser = await fetch(`${base}/sessions/sauth?userId=u9&token=${token("u9", "sauth")}`, { method: "DELETE", headers: auth });
    expect(otherUser.status).toBe(403); // valid token, but not the owner of the live session
    expect(await store.get("sauth")).not.toBeNull(); // nothing torn down
  });

  it("DELETE tears down the container and wipes the workspace row", async () => {
    expect((await post("sdel", "u2")).status).toBe(201);
    const q = new URLSearchParams({ userId: "u2", token: token("u2", "sdel") });
    const del = await fetch(`${base}/sessions/sdel?${q}`, { method: "DELETE", headers: auth });
    expect(del.status).toBe(200);
    expect(await store.get("sdel")).toBeNull();
  });

  it("DELETE wipes a disk-only workspace with no session row", async () => {
    // A workspace can exist on disk with no session row (upload before first
    // create, or after an invalidation). Teardown must still wipe it.
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.ensure("udisk", "wdisk");
    await ws.write("udisk", "wdisk", "orphan.txt", Buffer.from("x"));
    expect(await store.get("wdisk")).toBeNull(); // no row — disk only
    const q = new URLSearchParams({ userId: "udisk", token: token("udisk", "wdisk") });
    const del = await fetch(`${base}/sessions/wdisk?${q}`, { method: "DELETE", headers: auth });
    expect(del.status).toBe(200);
    expect((await ws.list("udisk", "wdisk", ".")).entries).toEqual([]); // files gone
  });

  it("archives the whole workspace as a zip stream (owner-gated)", async () => {
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.ensure("uarc", "warc");
    await ws.write("uarc", "warc", "report.txt", Buffer.from("data"));
    const noTok = await fetch(`${base}/sessions/warc/archive`, { headers: { Authorization: `Bearer ${SECRET}` } });
    expect(noTok.status).toBe(400);
    const q = new URLSearchParams({ userId: "uarc", token: token("uarc", "warc") });
    const r = await fetch(`${base}/sessions/warc/archive?${q}`, { headers: { Authorization: `Bearer ${SECRET}` } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/zip");
    const buf = Buffer.from(await r.arrayBuffer());
    expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04])); // "PK\x03\x04"
  });

  it("copies one workspace into another under a subdir (idempotent, owner-gated both ends)", async () => {
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.ensure("ucopy", "wsrc");
    await ws.ensure("ucopy", "wdst");
    await ws.write("ucopy", "wsrc", "carry.txt", Buffer.from("x"));
    const q = new URLSearchParams({ userId: "ucopy", token: token("ucopy", "wdst") });
    const body = JSON.stringify({ srcSessionId: "wsrc", srcToken: token("ucopy", "wsrc"), subdir: "From chat" });
    const r = await fetch(`${base}/sessions/wdst/copy-from?${q}`, { method: "POST", headers: auth, body });
    expect(r.status).toBe(200);
    const inside = (await ws.list("ucopy", "wdst", "From chat")).entries.map((e) => e.name);
    expect(inside).toContain("carry.txt");
    // The destination never had a container; a stopped row hands it to the TTL
    // reaper instead of leaving it an orphan the GC would delete.
    const row = await store.get("wdst");
    expect(row).toMatchObject({ userId: "ucopy", handle: null });
    // Bad source token → 403.
    const bad = await fetch(`${base}/sessions/wdst/copy-from?${q}`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ srcSessionId: "wsrc", srcToken: "deadbeef", subdir: "From chat" }),
    });
    expect(bad.status).toBe(403);
  });

  it("refuses exec with 413 WORKSPACE_FULL once the workspace exceeds its quota (no command runs)", async () => {
    expect((await post("sfull", "ufull")).status).toBe(201);
    // Write straight to the bind mount, the way an in-sandbox process would —
    // bypassing the upload-path check, which is exactly the hole this guards.
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.write("ufull", "sfull", "big.bin", Buffer.alloc(2 * 1024 * 1024)); // 2MB > 1MB cap
    const before = execCalls;
    const r = await fetch(`${base}/sessions/sfull/exec`, { method: "POST", headers: auth, body: JSON.stringify({ command: "echo hi" }) });
    expect(r.status).toBe(413);
    expect((await r.json()).code).toBe("WORKSPACE_FULL");
    expect(execCalls).toBe(before); // gated before the backend ran anything
  });

  it("rejects a session create with a denied mount path (400 invalid_mount)", async () => {
    const r = await postMounts("smnt", "umnt", [{ hostPath: "/etc", name: "etc", ro: true }]);
    expect(r.status).toBe(400);
    expect((await r.json()).code).toBe("invalid_mount");
    expect(await store.get("smnt")).toBeNull(); // nothing created
  });

  it("dry-run /mounts/validate mirrors mount-safety", async () => {
    const ok = await fetch(`${base}/mounts/validate`, { method: "POST", headers: auth, body: JSON.stringify({ hostPath: "/srv/share" }) });
    expect(await ok.json()).toEqual({ ok: true });
    const bad = await fetch(`${base}/mounts/validate`, { method: "POST", headers: auth, body: JSON.stringify({ hostPath: "/etc" }) });
    expect(await bad.json()).toEqual({ ok: false, code: "denied" });
  });

  it("recreates the container when the mount set changes (drift), reuses when identical", async () => {
    const m = [{ hostPath: "/srv/share", name: "share", ro: true }];
    expect((await postMounts("sdrift", "udrift", m)).status).toBe(201);
    const h1 = (await store.get("sdrift")).handle;
    // Same mounts → hot reuse, same handle.
    const same = await postMounts("sdrift", "udrift", m);
    expect((await same.json()).status).toBe("reused");
    expect((await store.get("sdrift")).handle).toBe(h1);
    // Different mounts → destroy + recreate, new handle, status "resumed".
    const drift = await postMounts("sdrift", "udrift", [{ hostPath: "/srv/share", name: "share", ro: false }]);
    expect((await drift.json()).status).toBe("resumed");
    const h2 = (await store.get("sdrift")).handle;
    expect(h2).not.toBe(h1);
    expect(containers.has(h1)).toBe(false); // old container torn down
  });

  // NetworkMode is fixed when a container is CREATED, so reusing one whose network
  // no longer matches the request silently keeps the OLD network. That made an
  // admin turning egress off a no-op for every live sandbox until it was reaped.
  it("recreates the container when the requested network mode changed", async () => {
    expect((await postNet("snet", "unet", "bridge")).status).toBe(201);
    const withNet = await store.get("snet");
    expect(withNet.networkMode).toBe("bridge");

    // Same mode → hot reuse, same container.
    const same = await postNet("snet", "unet", "bridge");
    expect((await same.json()).status).toBe("reused");
    expect((await store.get("snet")).handle).toBe(withNet.handle);

    // Egress turned off for this session → the networked container cannot serve it.
    const off = await postNet("snet", "unet", "none");
    expect((await off.json()).status).toBe("resumed");
    const rebuilt = await store.get("snet");
    expect(rebuilt.handle).not.toBe(withNet.handle);
    expect(rebuilt.networkMode).toBe("none");
  });

  it("404s a busy lease for an unknown session", async () => {
    const r = await fetch(`${base}/sessions/nope/busy`, { method: "POST", headers: auth, body: "{}" });
    expect(r.status).toBe(404);
  });

  it("spares a session holding a busy lease from the idle sweep, but not a free one", async () => {
    // One sweep, two sessions: the lease is the ONLY difference between them, so a
    // surviving container can't be explained by anything else. IDLE_TTL is 1ms in
    // this suite, so both are long past idle.
    expect((await post("sbusy", "uidle")).status).toBe(201);
    expect((await post("sfree", "uidle")).status).toBe(201);
    const busyHandle = (await store.get("sbusy")).handle;
    const freeHandle = (await store.get("sfree")).handle;

    const lease = await fetch(`${base}/sessions/sbusy/busy`, { method: "POST", headers: auth, body: "{}" });
    expect(lease.status).toBe(200);

    await idleSweep();

    expect(containers.has(busyHandle)).toBe(true);
    expect((await store.get("sbusy")).handle).toBe(busyHandle);
    expect(containers.has(freeHandle)).toBe(false);
    expect((await store.get("sfree")).handle).toBeNull(); // stopped, workspace kept
  });

  it("does not let a recreated container inherit the previous lease", async () => {
    // The job the lease was taken for died with the old container, so the new one
    // must start unleased — otherwise a dead job pins compute for the full window.
    const m = [{ hostPath: "/srv/share", name: "share", ro: true }];
    expect((await postMounts("sinherit", "uinherit", m)).status).toBe(201);
    expect((await fetch(`${base}/sessions/sinherit/busy`, { method: "POST", headers: auth, body: "{}" })).status).toBe(200);

    // Mount drift forces destroy + recreate.
    await postMounts("sinherit", "uinherit", [{ hostPath: "/srv/share", name: "share", ro: false }]);
    const fresh = (await store.get("sinherit")).handle;

    await idleSweep();
    expect(containers.has(fresh)).toBe(false);
    expect((await store.get("sinherit")).handle).toBeNull();
  });

  it("lists files by HMAC token without a live container, honoring depth", async () => {
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.ensure("u3", "w3");
    await ws.write("u3", "w3", "a.txt", Buffer.from("x"));
    await ws.write("u3", "w3", "sub/b.txt", Buffer.from("y"));
    const q = new URLSearchParams({ path: ".", depth: "3", userId: "u3", token: token("u3", "w3") });
    const r = await fetch(`${base}/sessions/w3/files?${q}`, { headers: { Authorization: `Bearer ${SECRET}` } });
    expect(r.status).toBe(200);
    const paths = (await r.json()).entries.map((e) => e.path);
    expect(paths).toContain("a.txt");
    expect(paths).toContain("sub/b.txt"); // nested via depth, no container involved
  });

  it("says so when the listed folder does not exist, instead of only returning nothing", async () => {
    const ws = new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID });
    await ws.ensure("u3", "w3");
    await ws.write("u3", "w3", "sub/b.txt", Buffer.from("y")); // own fixture: runs alone under -t
    const list = async (path) => {
      const q = new URLSearchParams({ path, depth: "20", hash: "1", userId: "u3", token: token("u3", "w3") });
      return (await fetch(`${base}/sessions/w3/files?${q}`, { headers: { Authorization: `Bearer ${SECRET}` } })).json();
    };
    expect(await list("gone")).toMatchObject({ entries: [], truncated: false, missing: true });
    expect((await list("sub")).missing).toBe(false);
  });

  it("says so when a listed shared folder does not exist, too", async () => {
    await new LocalFsStore({ dataRoot: DATA_ROOT, uid: UID, gid: GID }).ensure("u4", "w4");
    const shared = createHmac("sha256", SECRET).update("u4|_shared:v1").digest("hex");
    const list = async (path) => {
      const q = new URLSearchParams({ path, depth: "20", token: shared });
      return (await fetch(`${base}/users/u4/shared/files?${q}`, { headers: { Authorization: `Bearer ${SECRET}` } })).json();
    };
    expect(await list("gone")).toMatchObject({ entries: [], truncated: false, missing: true });
    expect((await list(".")).missing).toBe(false);
  });
});
