import { describe, it, expect, vi, afterEach } from "vitest";
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { probeFile, recheckFiles, useFileStatus } from "../file-preview";

/**
 * A file chip asks once whether its file is there and then trusts the answer, so a
 * file deleted while the chip stayed mounted kept looking clickable until a remount.
 * recheckFiles is how the page says the workspace may have changed; chips naming the
 * same file must still cost one request between them.
 */
describe("file status probes", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubFetch = () => {
    const calls: ((status: number) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      // 200: the folder's listing, with the file in it; anything else: the route's own status.
      calls.push((status) => resolve(status === 200 ? Response.json({ entries: [{ name: "report.pdf" }] }) : new Response(null, { status })));
    })));
    return calls;
  };
  const file = { path: "report.pdf", name: "report.pdf", chatId: "c1" };

  it("asks once for chips that name the same file", async () => {
    const calls = stubFetch();
    const a = probeFile(file);
    const b = probeFile(file);
    expect(calls).toHaveLength(1);
    calls[0](200);
    expect(await a).toBe("ok");
    expect(await b).toBe("ok");
  });

  it("asks again after a recheck, not trusting an answer that may predate the change", async () => {
    const calls = stubFetch();
    const before = probeFile(file);
    recheckFiles();
    const after = probeFile(file);
    expect(calls).toHaveLength(2);
    calls[0](200);
    calls[1](404);
    expect(await before).toBe("ok");
    expect(await after).toBe("gone");
  });

  it("after a turn that could only have created files, asks again for the chips showing gone and no others", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("window", { HTMLIFrameElement: class {} });
    const exists = new Set(["a/kept.md"]);
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const dir = decodeURIComponent(/path=([^&]+)/.exec(url)![1]);
      asked.push(dir);
      return Response.json({ entries: [...exists].filter((p) => p.startsWith(`${dir}/`)).map((p) => ({ name: p.slice(dir.length + 1) })) });
    }));
    const seen: Record<string, string> = {};
    function Chip({ path }: { path: string }) {
      const status = useFileStatus({ path, name: path, chatId: "c2" });
      useEffect(() => { seen[path] = status; });
      return null;
    }
    const container = {
      nodeType: 1, tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", textContent: "",
      ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {},
    };
    const root = createRoot(container as unknown as HTMLElement);
    const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { root.render([createElement(Chip, { key: 1, path: "a/kept.md" }), createElement(Chip, { key: 2, path: "b/notes.md" })]); });
    await settle();
    expect(seen).toEqual({ "a/kept.md": "ok", "b/notes.md": "gone" });

    exists.add("b/notes.md"); // the agent writes it again
    asked.length = 0;
    await act(async () => recheckFiles("gone"));
    await settle();
    expect(asked).toEqual(["b"]);
    expect(seen["b/notes.md"]).toBe("ok");
    await act(async () => root.unmount());
  });

  it("a gone answer is remembered: a missing file is asked about once, not on every mount", async () => {
    const calls = stubFetch();
    const gone = { path: "deleted.xlsx", name: "deleted.xlsx", chatId: "c3" };
    const first = probeFile(gone);
    calls[0](404);
    expect(await first).toBe("gone");
    expect(await probeFile(gone)).toBe("gone");
    expect(calls).toHaveLength(1);
    // …until the page says the workspace may have changed.
    recheckFiles();
    void probeFile(gone);
    expect(calls).toHaveLength(2);
  });

  it("a missing workspace file is read off its folder's listing — no 404 — and files of one folder share it", async () => {
    const fetchMock = vi.fn(async () => Response.json({ entries: [{ name: "here.md" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const [here, missing] = await Promise.all([
      probeFile({ path: "/workspace/out/here.md", name: "here.md", chatId: "c7" }),
      probeFile({ path: "/workspace/out/missing.md", name: "missing.md", chatId: "c7" }),
    ]);
    expect([here, missing]).toEqual(["ok", "gone"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/sandbox/files?chatId=c7&path=out"]);
  });

  const goneOnce = async (f: { path: string; name: string; chatId: string }) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    expect(await probeFile(f)).toBe("gone");
    return fetch as unknown as ReturnType<typeof vi.fn>;
  };

  it("a gone answer lapses after a minute, so a file re-created elsewhere is found on the next mount", async () => {
    const f = { path: "later.docx", name: "later.docx", chatId: "c4" };
    const now = Date.now();
    const fetched = await goneOnce(f);
    await probeFile(f);
    expect(fetched).toHaveBeenCalledTimes(1);
    vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    await probeFile(f);
    expect(fetched).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("coming back to the tab asks again about missing files, once each", async () => {
    const on: Record<string, () => void> = {};
    const target = { addEventListener: (t: string, l: () => void) => { on[t] = l; } };
    vi.stubGlobal("window", target);
    vi.stubGlobal("document", { ...target, visibilityState: "visible" });
    const f = { path: "elsewhere.pptx", name: "elsewhere.pptx", chatId: "c5" };
    const fetched = await goneOnce(f);
    on.focus();
    await Promise.all([probeFile(f), probeFile(f)]);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("remembers a bounded number of missing files, dropping the oldest", async () => {
    const f = (i: number) => ({ path: `f${i}.txt`, name: `f${i}.txt`, chatId: "c6" });
    const fetched = await goneOnce(f(0));
    for (let i = 1; i <= 500; i++) await probeFile(f(i));
    await probeFile(f(500));
    expect(fetched).toHaveBeenCalledTimes(501);
    await probeFile(f(0));
    expect(fetched).toHaveBeenCalledTimes(502);
  });
});

// The controller caps a listing at 1000 entries: a file missing from a cut listing may
// simply be past the cut, so the file itself is asked for, never assumed gone.
describe("a folder too big to list whole", () => {
  afterEach(() => vi.unstubAllGlobals());
  const listing = (truncated: boolean) => vi.fn(async (url: string) =>
    url.startsWith("/api/sandbox/files?") ? Response.json({ entries: [{ name: "a.csv" }], truncated }) : new Response("x", { status: 200 }));

  it("a file absent from a truncated listing is fetched", async () => {
    const fetch = listing(true);
    vi.stubGlobal("fetch", fetch);
    expect(await probeFile({ path: "/workspace/big/z.csv", name: "z.csv", chatId: "big" })).toBe("ok");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("a file absent from a whole listing is gone, in one request", async () => {
    const fetch = listing(false);
    vi.stubGlobal("fetch", fetch);
    expect(await probeFile({ path: "/workspace/small/z.csv", name: "z.csv", chatId: "small" })).toBe("gone");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
