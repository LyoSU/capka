import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Clicking a file in the transcript has to bring the files column with it, even
 * when that column is shut.
 *
 * The whole path is optional props and a registration made in an effect, so
 * nothing about it is visible to types: drop the `onOpen` on the panel and the
 * code still compiles, still passes every other test, and a click on a file
 * becomes a click that does nothing — the provider hands the preview to a column
 * that never appears, and skips the dialog because it thinks a host took it. That
 * is the failure this file exists to catch.
 */

const read = (p: string) => readFileSync(p, "utf8");

describe("a file opened from the chat brings the column with it", () => {
  it("the panel is handed a way to open itself, and forwards it to the dock", () => {
    const panel = read("src/components/chat/chat-panel.tsx");
    // The chat panel owns `filesOpen`, so it is the only thing that can open it.
    expect(panel).toMatch(/onOpen=\{\(\) => setFilesOpen\(true\)\}/);
    const workspace = read("src/components/chat/workspace-panel.tsx");
    expect(workspace).toMatch(/usePreviewDock\(onOpen\)/);
  });

  it("a host with no way to appear does not register, so the dialog still shows the file", () => {
    const preview = read("src/components/chat/file-preview.tsx");
    // The gate, and the fact that it is part of the effect's condition.
    expect(preview).toMatch(/const canOpen = !!onRequestOpen;/);
    expect(preview).toMatch(/if \(!register \|\| !canOpen\) return;/);
    expect(preview).toMatch(/\}, \[register, canOpen\]\);/);
  });

  it("full-window is a rung on the same ladder, not a second way out", () => {
    const preview = read("src/components/chat/file-preview.tsx");
    // Escape and the backdrop go back to the COLUMN for a promoted preview, and
    // all the way out only for a dialog that is the sole host. Wiring both to
    // `onClose` is the easy mistake: Escape would then throw away the file
    // instead of shrinking it.
    expect(preview).toMatch(/onOpenChange=\{\(o\) => !o && \(onRestore \?\? onClose\)\(\)\}/);
    // The size control restores to the column when there is one to restore to.
    expect(preview).toMatch(/onClick=\{onRestore \?\? \(\(\) => setWide\(\(f\) => !f\)\)\}/);
    // A phone has one size — the whole screen — so the toggle is not drawn there
    // and the sheet cannot fall back to the 85dvh rung.
    expect(preview).toMatch(/const fullscreen = isMobile \|\| wide;/);
    expect(preview).toMatch(/\{!isMobile && \(\s*<IconButton onClick=\{onRestore/);
  });

  it("the column stops drawing the file while the window owns it", () => {
    const panel = read("src/components/chat/workspace-panel.tsx");
    // Two live viewers would fetch the same file twice and only one be looked at.
    expect(panel).toMatch(/preview && dock && !dock\.maximized/);
    const preview = read("src/components/chat/file-preview.tsx");
    // …but the dock's own state stays, because that is what remembers which file
    // this chat has open. Going full-window must not read as having closed it.
    expect(preview).toMatch(/state: docked \? state : null/);
  });

  it("full-window is not remembered across files", () => {
    const preview = read("src/components/chat/file-preview.tsx");
    const from = preview.indexOf("const open = useCallback(");
    expect(preview.slice(from, preview.indexOf("}, []);", from))).toMatch(/setMaximized\(false\)/);
  });

  it("opening asks the registered host to appear before handing it the file", () => {
    const preview = read("src/components/chat/file-preview.tsx");
    const from = preview.indexOf("const open = useCallback(");
    expect(from).toBeGreaterThan(-1);
    const body = preview.slice(from, preview.indexOf("}, []);", from));
    // Order matters only in that both happen; the same batch commits them together.
    expect(body).toMatch(/dock\?\.\(\)/);
    expect(body).toMatch(/setState\(\{ files, index:/);
    // On a phone there is nothing to dock beside, so the dialog stays.
    expect(body).toMatch(/isMobileRef\.current \? null : host\.current/);
  });

  it("on a phone the system Back closes the viewer, not the conversation under it", () => {
    const preview = read("src/components/chat/file-preview.tsx");
    const from = preview.indexOf("function FilePreview(");
    expect(preview.slice(from, preview.indexOf("<Dialog open", from))).toMatch(/useBackDismiss\(isMobile, onRestore \?\? onClose\)/);
  });

  it("a file being read gets its own remembered width, still leaving the chat its floor", () => {
    const panel = read("src/components/chat/workspace-panel.tsx");
    expect(panel).toMatch(/storageKey: "capka\.layout\.reader"/);
    // The ceiling is the row minus the chat's floor; the file list no longer lives
    // in this column (it is the header's sheet), so there is one width, not two.
    expect(panel).toMatch(/return \(row\?\.width \?\? window\.innerWidth\) - CHAT_FLOOR - \d+;/);
    expect(Number(/const CHAT_FLOOR = (\d+);/.exec(panel)?.[1])).toBeGreaterThanOrEqual(520);
    expect(panel).toMatch(/maxWidth: room,/);
    // A table takes all the room there is, and still only that room.
    expect(panel).toMatch(/"--reader-w": wide \? `\$\{Math\.max\(READER_MIN, room\(\)\)\}px`/);
    // No reading width left beside the floor: the file goes full-window instead of
    // squeezing the conversation, on open and on every resize.
    expect(panel).toMatch(/if \(!maximized && room\(\) < READER_MIN\) maximize\?\.\(\);/);
    expect(panel).toMatch(/window\.addEventListener\("resize", check\)/);
    // …which is honest only because the branches panel steps aside while reading.
    expect(panel).toMatch(/data-reading=\{shown \? "" : undefined\}/);
    // Browser Back closes the file (beside or full-window), not the conversation.
    expect(panel).toMatch(/useBackDismiss\(open && !!preview && !isMobile, onClose\)/);
    expect(read("src/app/globals.css")).toMatch(/\[data-reading\] ~ aside \{ display: none; \}/);
  });

  it("a long reply's document card opens the reader, with its text in memory", () => {
    const card = read("src/components/chat/conversation/reply-doc-card.tsx");
    expect(card).toContain("const file = { path: `${name}.md`, name: `${name}.md`, chatId, text };");
    expect(card).toContain("open([file], 0)");
    expect(card).not.toMatch(/Dialog/);
    // …which the reader reads as it is, never from the workspace.
    expect(read("src/components/chat/reader/load.tsx")).toMatch(/if \(file\.text != null\) return setLoaded\(\{ state: "ok", text: file\.text \}\);/);
  });

  it("the HTML preview runs scripts with no network, forms, popups or same-origin", () => {
    const preview = read("src/components/chat/reader/text-viewers.tsx");
    expect(preview).toMatch(/srcDoc=\{previewSrcDoc\(loaded\.text\)\}/);
    const sandbox = /sandbox="([^"]*)"/.exec(preview.slice(preview.indexOf("function HtmlViewer(")))?.[1].split(" ");
    expect(sandbox).toBeDefined();
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).not.toContain("allow-forms");
    expect(sandbox).not.toContain("allow-top-navigation");
    // A popup is a top-level window: navigating it to this app sends the session
    // cookie (measured live), so the frame may not open one.
    expect(sandbox).toEqual(["allow-scripts"]);
  });
});
