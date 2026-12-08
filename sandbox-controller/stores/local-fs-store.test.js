import { describe, it, expect } from "vitest";
import { rm, mkdir, writeFile, symlink, readFile, stat, utimes } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { LocalFsStore } from "./local-fs-store.js";
import { runWorkspaceStoreContract } from "./workspace-store.contract.js";

// Canonicalize the temp base: on macOS tmpdir() is under /var -> /private/var, and
// safeRealPath's symlink-containment check would otherwise reject every path.
// On the Linux deploy dataRoot (/data/storage) is already canonical.
const TMP = realpathSync(tmpdir());

runWorkspaceStoreContract(() => {
  const dir = join(TMP, `ws-${Math.random().toString(36).slice(2)}`);
  const store = new LocalFsStore({
    dataRoot: dir,
    uid: process.getuid?.() ?? 1000,
    gid: process.getgid?.() ?? 1000,
  });
  return { store, cleanup: async () => { await rm(dir, { recursive: true, force: true }); } };
});

describe("LocalFsStore.list depth", () => {
  it("returns a single level by default and a nested tree at depth>1, capped by limit", async () => {
    const dataRoot = join(TMP, `ws-tree-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      const { wsHostPath } = await store.ensure("u1", "s1");
      await mkdir(join(wsHostPath, "sub", "deep"), { recursive: true });
      await writeFile(join(wsHostPath, "top.txt"), "a");
      await writeFile(join(wsHostPath, "sub", "mid.txt"), "b");
      await writeFile(join(wsHostPath, "sub", "deep", "leaf.txt"), "c");

      const flat = await store.list("u1", "s1");
      expect(flat.entries.map((e) => e.path).sort()).toEqual(["sub", "top.txt"]); // one level only

      const tree = await store.list("u1", "s1", ".", 3);
      const paths = tree.entries.map((e) => e.path).sort();
      expect(paths).toContain("sub/mid.txt");
      expect(paths).toContain("sub/deep/leaf.txt"); // nested, full relative path
      expect(tree.truncated).toBe(false); // whole tree fit within depth + limit

      const capped = await store.list("u1", "s1", ".", 3, 2);
      expect(capped.entries.length).toBe(2); // hard limit respected
      expect(capped.truncated).toBe(true); // …and flagged as incomplete
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("keeps the shallowest entries, in name order, when the limit cuts a deep tree", async () => {
    const dataRoot = join(TMP, `ws-bfs-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      const { wsHostPath } = await store.ensure("u1", "s1");
      // "a" is a big early folder; depth-first would spend the whole budget inside it.
      await mkdir(join(wsHostPath, "a", "x"), { recursive: true });
      for (let i = 0; i < 10; i++) await writeFile(join(wsHostPath, "a", "x", `f${i}.txt`), "x");
      await writeFile(join(wsHostPath, "a", "mid.txt"), "m");
      await writeFile(join(wsHostPath, "b.txt"), "b");
      await mkdir(join(wsHostPath, "c"));
      await writeFile(join(wsHostPath, "c", "c1.txt"), "c");

      const cut = await store.list("u1", "s1", ".", 3, 6);
      expect(cut.entries.map((e) => e.path)).toEqual(["a", "b.txt", "c", "a/mid.txt", "a/x", "c/c1.txt"]);
      expect(cut.truncated).toBe(true);

      const again = await store.list("u1", "s1", ".", 3, 6);
      expect(again.entries.map((e) => e.path)).toEqual(cut.entries.map((e) => e.path)); // deterministic

      // A limit that exactly fits the whole tree is not a truncation.
      const all = await store.list("u1", "s1", ".", 3, 10000);
      const exact = await store.list("u1", "s1", ".", 3, all.entries.length);
      expect(exact.entries.length).toBe(all.entries.length);
      expect(exact.truncated).toBe(false);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("flags truncated when a subtree is deeper than the requested depth", async () => {
    const dataRoot = join(TMP, `ws-depth-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      const { wsHostPath } = await store.ensure("u1", "s1");
      await mkdir(join(wsHostPath, "a", "b", "c"), { recursive: true });
      await writeFile(join(wsHostPath, "a", "b", "c", "deep.txt"), "x");
      // depth 2 stops at a/b — but a/b has a child dir (c) it didn't descend, so the
      // listing is INCOMPLETE and must say so (else sync reads deep.txt as deleted).
      const shallow = await store.list("u1", "s1", ".", 2, 10000);
      expect(shallow.truncated).toBe(true);
      // Deep enough to see everything → not truncated.
      const full = await store.list("u1", "s1", ".", 5, 10000);
      expect(full.truncated).toBe(false);
      expect(full.entries.map((e) => e.path)).toContain("a/b/c/deep.txt");
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("includes a content hash for files when withHash is set", async () => {
    const dataRoot = join(TMP, `ws-hash-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await store.ensure("u1", "s1");
      await store.write("u1", "s1", "f.txt", Buffer.from("hello"));
      const { entries } = await store.list("u1", "s1", ".", 1, 100, { withHash: true });
      const f = entries.find((e) => e.path === "f.txt");
      // sha256("hello")
      expect(f.hash).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("invalidates a cached hash after a same-size rewrite with restored mtime", async () => {
    const dataRoot = join(TMP, `ws-hash-rewrite-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      const { wsHostPath } = await store.ensure("u1", "s1");
      const file = join(wsHostPath, "f.txt");
      await writeFile(file, "hello");
      const original = await stat(file);
      const first = await store.list("u1", "s1", ".", 1, 100, { withHash: true });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await writeFile(file, "world"); // same byte length
      await utimes(file, original.atime, original.mtime); // restore cache-visible mtime

      const second = await store.list("u1", "s1", ".", 1, 100, { withHash: true });
      expect(second.entries[0].hash).not.toBe(first.entries[0].hash);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("does not stat or hash a child symlink that escapes the workspace", async () => {
    const dataRoot = join(TMP, `ws-list-sec-${Math.random().toString(36).slice(2)}`);
    const outside = join(TMP, `outside-list-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "secret.txt"), "do not inspect");
      const { wsHostPath } = await store.ensure("u1", "s1");
      await symlink(join(outside, "secret.txt"), join(wsHostPath, "escape.txt"));

      const listed = await store.list("u1", "s1", ".", 1, 100, { withHash: true });
      expect(listed.entries.map((entry) => entry.path)).not.toContain("escape.txt");
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

// Filesystem-specific hardening beyond the shared contract: a process inside the
// sandbox owns its /workspace and can plant symlinks there. A later controller-side
// write MUST NOT follow such a symlink out of the workspace (matches the multi-tenant
// untrusted-code threat model).
describe("LocalFsStore symlink containment on write", () => {
  it("refuses to write through a symlinked parent dir, leaving the outside target untouched", async () => {
    const dataRoot = join(TMP, `ws-sec-${Math.random().toString(36).slice(2)}`);
    const outside = join(TMP, `outside-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "victim.txt"), "original");
      const { wsHostPath } = await store.ensure("u1", "s1");
      // Sandbox plants `escape -> outside/` inside its own workspace.
      await symlink(outside, join(wsHostPath, "escape"));

      await expect(store.write("u1", "s1", "escape/victim.txt", Buffer.from("pwned"))).rejects.toBeTruthy();
      // The outside file was neither overwritten nor a new one created through the link.
      expect(await readFile(join(outside, "victim.txt"), "utf8")).toBe("original");
      expect(existsSync(join(outside, "new.txt"))).toBe(false);
      await expect(store.write("u1", "s1", "escape/new.txt", Buffer.from("pwned"))).rejects.toBeTruthy();
      expect(existsSync(join(outside, "new.txt"))).toBe(false);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("LocalFsStore.delete on symlinks and the root", () => {
  const withStore = async (fn) => {
    const dataRoot = join(TMP, `ws-del-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await fn(store, (await store.ensure("u1", "s1")).wsHostPath);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  };

  it("removes a symlink to an in-workspace directory, not the directory it points at", async () => {
    await withStore(async (store, ws) => {
      await mkdir(join(ws, "real"));
      await writeFile(join(ws, "real", "keep.txt"), "x");
      await symlink(join(ws, "real"), join(ws, "link"));
      for (const p of ["link", "link/", "link/."]) {
        await symlink(join(ws, "real"), join(ws, "link")).catch(() => {});
        await store.delete("u1", "s1", p);
        expect(existsSync(join(ws, "link"))).toBe(false);
        expect(await readFile(join(ws, "real", "keep.txt"), "utf8")).toBe("x");
      }
    });
  });

  it("removes a symlink to an in-workspace file, not the file", async () => {
    await withStore(async (store, ws) => {
      await writeFile(join(ws, "target.txt"), "x");
      await symlink(join(ws, "target.txt"), join(ws, "alias.txt"));
      await store.delete("u1", "s1", "alias.txt");
      expect(existsSync(join(ws, "alias.txt"))).toBe(false);
      expect(await readFile(join(ws, "target.txt"), "utf8")).toBe("x");
    });
  });

  it("refuses to delete the workspace root itself", async () => {
    await withStore(async (store, ws) => {
      await writeFile(join(ws, "keep.txt"), "x");
      for (const p of [".", "", "./", "sub/..", "/"]) {
        await expect(store.delete("u1", "s1", p)).rejects.toThrow();
      }
      expect(await readFile(join(ws, "keep.txt"), "utf8")).toBe("x");
      // The shared store is the same code path.
      const shared = (await store.ensure("u1", "s1")).sharedHostPath;
      await expect(store.sharedDelete("u1", ".")).rejects.toThrow(/whole folder/);
      expect(existsSync(shared)).toBe(true);
    });
  });

  it("still refuses a path that escapes the workspace", async () => {
    await withStore(async (store) => {
      await expect(store.delete("u1", "s1", "../../other")).rejects.toThrow(/traversal/);
    });
  });
});

describe("LocalFsStore.archive symlink handling", () => {
  it("stores a symlink as a link instead of archiving the outside file it points at", async () => {
    // `tar` never follows symlinks. `zip` follows them BY DEFAULT, reading the
    // target through the controller's own filesystem — so a link the sandbox
    // planted would hand the caller a file from outside the workspace. The size
    // check is the honest assertion: a stored link costs a few bytes, while a
    // followed one embeds the target, and the payload is incompressible so
    // deflate cannot hide the difference.
    const dataRoot = join(TMP, `ws-arc-${Math.random().toString(36).slice(2)}`);
    const outside = join(TMP, `outside-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await mkdir(outside, { recursive: true });
      const secret = randomBytes(200_000); // incompressible, so deflate can't mask a leak
      await writeFile(join(outside, "secret.bin"), secret);
      const { wsHostPath } = await store.ensure("u1", "s1");
      await writeFile(join(wsHostPath, "keep.txt"), "kept");
      await symlink(join(outside, "secret.bin"), join(wsHostPath, "escape.bin"));

      const child = await store.archive("u1", "s1");
      const chunks = [];
      for await (const c of child.stdout) chunks.push(c);
      const buf = Buffer.concat(chunks);

      expect(buf.length).toBeLessThan(20_000); // the 200KB target is not in there
      expect(buf.toString("latin1")).toContain("escape.bin"); // the link itself was archived
      expect(buf.includes(secret.subarray(0, 64))).toBe(false);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("LocalFsStore.remove", () => {
  it("removes the whole session dir, so the orphan GC scan can't find an empty shell every sweep", async () => {
    const dataRoot = join(TMP, `ws-rm-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await store.ensure("u1", "s1");
      await store.ensure("u1", "s2");

      await store.remove("u1", "s1");

      expect(existsSync(join(dataRoot, "u1", "s1"))).toBe(false);
      expect(existsSync(join(dataRoot, "u1", "s2", "sandbox"))).toBe(true); // a sibling session is untouched
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("refuses an id that sanitizes to nothing instead of widening to the user's dir", async () => {
    const dataRoot = join(TMP, `ws-rm-empty-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await store.ensure("u1", "s1");

      await expect(store.remove("u1", "..")).rejects.toThrow();

      expect(existsSync(join(dataRoot, "u1", "s1", "sandbox"))).toBe(true);
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });
});

describe("LocalFsStore.pruneRegenerable", () => {
  it("removes regenerable dep/build dirs but keeps the user's files and .git history", async () => {
    const dataRoot = join(TMP, `ws-prune-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      const { wsHostPath } = await store.ensure("u1", "s1");
      await mkdir(join(wsHostPath, "node_modules", "pkg"), { recursive: true });
      await writeFile(join(wsHostPath, "node_modules", "pkg", "a.js"), "junk");
      await mkdir(join(wsHostPath, "src", "__pycache__"), { recursive: true });
      await writeFile(join(wsHostPath, "src", "__pycache__", "m.pyc"), "bytecode");
      await mkdir(join(wsHostPath, ".venv", "lib", "python3.12", "site-packages"), { recursive: true });
      await mkdir(join(wsHostPath, ".git"), { recursive: true });
      await writeFile(join(wsHostPath, ".git", "HEAD"), "ref: refs/heads/main");
      await writeFile(join(wsHostPath, "src", "main.py"), "print(1)");
      await writeFile(join(wsHostPath, "report.csv"), "1,2,3");

      await store.pruneRegenerable("u1", "s1");

      expect(existsSync(join(wsHostPath, "node_modules"))).toBe(false);
      expect(existsSync(join(wsHostPath, "src", "__pycache__"))).toBe(false);
      expect(existsSync(join(wsHostPath, ".venv"))).toBe(false);
      expect(existsSync(join(wsHostPath, ".git"))).toBe(true);            // version history is NOT regenerable
      expect(existsSync(join(wsHostPath, "src", "main.py"))).toBe(true);  // the user's code stays
      expect(existsSync(join(wsHostPath, "report.csv"))).toBe(true);      // the user's data stays
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("never deletes THROUGH a symlink named like a regenerable dir (sandbox can plant it)", async () => {
    const dataRoot = join(TMP, `ws-prune-sec-${Math.random().toString(36).slice(2)}`);
    const outside = join(TMP, `outside-${Math.random().toString(36).slice(2)}`);
    const store = new LocalFsStore({ dataRoot, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    try {
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "victim.txt"), "precious");
      const { wsHostPath } = await store.ensure("u1", "s1");
      await symlink(outside, join(wsHostPath, "node_modules")); // looks reapable, but it's a link out

      await store.pruneRegenerable("u1", "s1");

      expect(existsSync(join(outside, "victim.txt"))).toBe(true); // the link's target is untouched
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
