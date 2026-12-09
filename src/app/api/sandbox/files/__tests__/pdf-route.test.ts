import { describe, it, expect, vi, beforeEach } from "vitest";

const session = vi.hoisted(() => ({ role: "user" as "user" | "admin" }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireSession: vi.fn(async () => ({ userId: "u1", role: session.role })) };
});
vi.mock("@/lib/db/ownership", () => ({
  requireOwned: vi.fn(async () => ({ id: "c1", projectId: null })),
}));
const sandbox = vi.hoisted(() => ({
  listFiles: vi.fn(),
  execCommand: vi.fn(),
  downloadFile: vi.fn(),
}));
vi.mock("@/lib/sandbox/client", () => sandbox);

import { GET } from "@/app/api/sandbox/files/pdf/route";
import { THUMBNAIL_SCRIPT } from "@/lib/sandbox/thumbnail";

// Each test uses its own file version (size) so the route's in-memory failure
// cache from one test cannot answer for the next.
let size = 1000;
function listing(name = "report.docx") {
  size += 1;
  sandbox.listFiles.mockResolvedValue({ entries: [{ path: `./${name}`, isDirectory: false, modifiedAt: "2026-10-02T10:00:00.000Z", size }] });
}
const get = (path: string, headers?: Record<string, string>) =>
  GET(new Request(`http://x/api/sandbox/files/pdf?chatId=c1&path=${encodeURIComponent(path)}`, { headers }));

/** A fake workspace: `kept` maps a workspace path to the bytes stored there, and
 *  the download reads it off the host (no sandbox involved). A conversion writes
 *  `pdf` where the script keeps it and answers with its size. */
function workspaceWith(pdf: Buffer, { exitCode = 0 } = {}) {
  const files = new Map<string, Buffer>();
  sandbox.downloadFile.mockImplementation(async (_s: string, path: string) => {
    const b = files.get(path);
    if (!b) throw Object.assign(new Error("File download failed"), { status: 404 });
    return new Response(new Uint8Array(b));
  });
  sandbox.execCommand.mockImplementation(async (_s: string, script: string, _t: number, _sig: unknown, env: Record<string, string>) => {
    expect(script).toBe(THUMBNAIL_SCRIPT);
    expect(env.CAPKA_THUMB_FORMAT).toBe("pdf");
    if (exitCode !== 0) return { stdout: "", stderr: "", exitCode };
    files.set(`.capka/previews/${env.CAPKA_THUMB_KEY}.pdf`, pdf);
    return { stdout: `${pdf.length}\n`, stderr: "", exitCode: 0 };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "user";
});

describe("document preview route", () => {
  it("converts a missing PDF once, then serves it from the workspace", async () => {
    listing();
    const pdf = Buffer.alloc(2_000_123, 7);
    pdf.write("%PDF-1.7");
    workspaceWith(pdf);
    const res = await get("report.docx");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    const etag = res.headers.get("ETag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf)).toBe(true);
    expect(sandbox.execCommand).toHaveBeenCalledTimes(1);
    // The kept path is built from the key, under .capka/previews.
    expect(sandbox.downloadFile).toHaveBeenLastCalledWith("c1", `.capka/previews/${etag.slice(1, -1)}.pdf`, "u1");
  });

  it("serves a kept PDF with no sandbox at all", async () => {
    listing();
    const pdf = Buffer.from("%PDF-kept");
    workspaceWith(pdf);
    await get("report.docx"); // converts and keeps it
    sandbox.execCommand.mockClear();
    sandbox.execCommand.mockRejectedValue(new Error("SANDBOX_GONE"));
    const res = await get("report.docx");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf)).toBe(true);
    expect(sandbox.execCommand).not.toHaveBeenCalled();
  });

  it("answers a revalidation with 304 without touching the sandbox", async () => {
    listing();
    workspaceWith(Buffer.from("%PDF"));
    const etag = (await get("report.docx")).headers.get("ETag")!;
    sandbox.execCommand.mockClear();
    sandbox.downloadFile.mockClear();
    const res = await get("report.docx", { "If-None-Match": etag });
    expect(res.status).toBe(304);
    expect(sandbox.execCommand).not.toHaveBeenCalled();
    expect(sandbox.downloadFile).not.toHaveBeenCalled();
  });

  it("runs one conversion for two viewers opening the same document at once", async () => {
    listing();
    workspaceWith(Buffer.from("%PDF-small"));
    const [a, b] = await Promise.all([get("report.docx"), get("report.docx")]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(sandbox.execCommand).toHaveBeenCalledTimes(1);
  });

  it("refuses formats it does not convert, and paths that leave the workspace", async () => {
    for (const p of ["sheet.xlsx", "doc.pdf", "notes.txt", "../x.docx", "/etc/x.docx", ".capka/previews/x.docx/../a.docx"]) {
      expect((await get(p)).status).toBe(404);
    }
    expect(sandbox.listFiles).not.toHaveBeenCalled();
  });

  it("is 404 for a document that is not in the workspace", async () => {
    sandbox.listFiles.mockResolvedValue({ entries: [] });
    expect((await get("gone.docx")).status).toBe(404);
    expect(sandbox.execCommand).not.toHaveBeenCalled();
    expect(sandbox.downloadFile).not.toHaveBeenCalled();
  });

  it("is 503 when nothing is kept and no sandbox is running, and never starts one", async () => {
    listing();
    workspaceWith(Buffer.from("%PDF"));
    sandbox.execCommand.mockRejectedValue(new Error("409 SANDBOX_GONE"));
    const res = await get("report.docx");
    expect(res.status).toBe(503);
    // Not remembered: the next open, with a sandbox, converts.
    expect((await get("report.docx")).status).toBe(503);
    expect(sandbox.execCommand).toHaveBeenCalledTimes(2);
  });

  it("is 503, not a remembered failure, when the workspace has no room", async () => {
    listing();
    workspaceWith(Buffer.alloc(0), { exitCode: 6 });
    session.role = "admin";
    const res = await get("report.docx");
    expect(res.status).toBe(503);
    expect((await res.json()).reason).toMatch(/full or read-only/);
    await get("report.docx");
    expect(sandbox.execCommand).toHaveBeenCalledTimes(2);
  });

  it("tells an admin why a conversion failed, and nobody else", async () => {
    listing();
    workspaceWith(Buffer.alloc(0), { exitCode: 8 });
    const user = await get("report.docx");
    expect(user.status).toBe(422);
    expect(await user.json()).toEqual({ error: "No preview" });

    session.role = "admin";
    const admin = await get("report.docx");
    expect(admin.status).toBe(422);
    expect((await admin.json()).reason).toMatch(/LibreOffice/);
    // The failure is remembered for this file version: no second LibreOffice run.
    expect(sandbox.execCommand).toHaveBeenCalledTimes(1);
  });

  it("refuses a converted PDF over the preview limit without reading it out, and remembers it", async () => {
    listing("deck.pptx");
    workspaceWith(Buffer.alloc(0));
    sandbox.execCommand.mockResolvedValue({ stdout: String(25 * 1024 * 1024), stderr: "", exitCode: 0 });
    const res = await get("deck.pptx");
    expect(res.status).toBe(413);
    expect(sandbox.downloadFile).toHaveBeenCalledTimes(1); // the probe for a kept one only
    expect((await get("deck.pptx")).status).not.toBe(200);
    expect(sandbox.execCommand).toHaveBeenCalledTimes(1);
  });
});
