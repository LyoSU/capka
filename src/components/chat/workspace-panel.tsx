"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { MOBILE_BREAKPOINT, useIsMobile } from "@/hooks/use-mobile";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { RESIZE_HANDLE_CLASS, useResizableWidth } from "@/hooks/use-resizable-width";
import { clearPreviewPath, readChatLayout, writeChatLayout } from "@/hooks/use-chat-layout";
import { cn } from "@/lib/utils";
import { chatTarget } from "@/lib/workspace-target";
import { WorkspaceBrowser } from "./workspace-browser";
import { DockedPreview, probeFile, usePreview, usePreviewDock } from "./file-preview";
import { PreviewSelectionActions } from "./selection-actions";
import type { useFolderSync } from "./use-folder-sync";

// The chat's sliding workspace panel: the shared WorkspaceBrowser (addressed at
// this chat) wrapped in the right-edge sheet that grows in on desktop and slides
// over on mobile. All the file logic lives in WorkspaceBrowser, which the project
// hub's Files tab reuses with a project target.
//
// On desktop this column is also where a previewed file opens — the browser steps
// aside for the viewer rather than a dialog covering the conversation the file was
// produced for. See DockedPreview in file-preview.tsx.

/** What the conversation keeps for itself, in px (28rem). The panel may take the
 *  rest of the row and no more: the chat is what the panel is a panel *of*. */
const CHAT_FLOOR = 448;
/** The narrowest column a document is read in. */
const READER_MIN = 420;

export function WorkspacePanel({
  chatId,
  open,
  onOpen,
  onClose,
  running,
  revision,
  folderSync,
  onPrompt,
}: {
  chatId: string;
  open: boolean;
  /** Called when something outside asks the panel to appear — opening a file
   *  preview, which docks here. */
  onOpen?: () => void;
  onClose: () => void;
  running: boolean;
  revision: number;
  folderSync?: ReturnType<typeof useFolderSync>;
  /** Fills the composer, for the quote actions in the docked text viewer. */
  onPrompt?: (text: string) => void;
}) {
  const t = useTranslations("chat.workspace");
  const isMobile = useIsMobile();
  const ref = useRef<HTMLElement>(null);
  // On phones the panel is a full-screen sheet, so the Back gesture should close
  // it rather than leave the chat.
  useBackDismiss(open && isMobile, onClose);

  // Register as the host for file previews. On a phone nothing docks and the
  // provider keeps its dialog; the hook itself is what tells it a host exists.
  const dock = usePreviewDock(onOpen);
  const preview = dock?.state ?? null;
  const dockClose = dock?.close;

  // Closing the column puts the preview away with it — re-opening Files should
  // show the files, not the document someone was reading before lunch.
  useEffect(() => {
    if (!open) dockClose?.();
  }, [open, dockClose]);

  // ── Where this chat's chrome was left ──────────────────────────────────────
  //
  // Restored on mount, not on first render: the server has no localStorage, so
  // deciding the panel is open before hydration would be a mismatch. Keyed by the
  // chat, so the answer follows the conversation rather than the tab.
  const { open: openPreview } = usePreview();
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  // Pointer over the resize handle. The handle draws no line of its own here (see
  // below); the panel's border is the line, and this is what tints it.
  const [handleHot, setHandleHot] = useState(false);
  // `onOpen`/`onClose` are fresh arrows every render of the parent; the restore
  // must not re-run because of that.
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let alive = true;
    // Unblocks the write below for THIS chat. A bare boolean would let the
    // previous chat's state be written under the new chat's id on a navigation
    // that doesn't remount.
    setHydratedFor(chatId);
    // Desktop only, and read straight from the media query rather than from
    // `useIsMobile`: that hook reports false until its own effect has run, which
    // is this same commit. On a phone the column and the viewer are overlays that
    // COVER the conversation — restoring one would land the reader on a file list
    // instead of the chat they opened.
    if (window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`).matches) return;

    const stored = readChatLayout(chatId);
    // Both ways round: arriving at a chat that was left shut has to shut the
    // column, or it rides in from whichever chat was open before.
    if (stored?.workspaceOpen) onOpenRef.current?.();
    else onCloseRef.current();

    const path = stored?.previewPath;
    if (!path) return;
    // The file may be gone: a workspace is scratch space. Ask before opening a
    // viewer onto nothing — and only a definite 404 forgets the path, because a
    // controller that is merely down would otherwise erase a good one.
    void (async () => {
      const file = { path, name: path.split("/").pop() || path, chatId };
      const verdict = await probeFile(file);
      if (!alive) return;
      if (verdict === "ok") {
        onOpenRef.current?.();
        openPreview([file], 0);
      } else if (verdict === "gone") {
        clearPreviewPath(chatId);
      }
    })();
    return () => {
      alive = false;
    };
  }, [chatId, openPreview]);

  const previewPath = preview?.files[preview.index]?.path ?? null;
  useEffect(() => {
    if (hydratedFor !== chatId) return;
    writeChatLayout(chatId, { workspaceOpen: open, previewPath });
  }, [hydratedFor, chatId, open, previewPath]);

  // Highlight-to-quote inside an open file. Built here rather than in the viewer:
  // this column is the only host of one that has a composer to quote into, and a
  // component naming a namespace pulls those strings into every route that can
  // reach it — the viewer is also opened from settings.
  const selectionBar = useCallback(
    (fileName: string) =>
      onPrompt ? <PreviewSelectionActions fileName={fileName} onPrompt={onPrompt} /> : null,
    [onPrompt],
  );

  // What this column may take: the row it sits in (exactly the window minus the
  // nav, whatever width the nav has), less the conversation's floor and this
  // column's own outer margin — and, for the file list, less whatever stands
  // beside it on the right (the branches panel on a wide screen). A file being
  // read does not share: the branches panel steps aside while it is open
  // (`data-reading`, globals.css), or a 1280px screen would leave the document
  // a strip.
  const room = (beside = true) => {
    const el = ref.current;
    const row = el?.parentElement?.getBoundingClientRect();
    if (!el || !row) return window.innerWidth - CHAT_FLOOR;
    const next = beside ? el.nextElementSibling?.getBoundingClientRect() : undefined;
    return row.width - CHAT_FLOOR - (next?.width ? row.right - next.left : 0) - 12;
  };
  const list = useResizableWidth({
    storageKey: "capka.layout.workspace",
    defaultWidth: 320,
    min: 320,
    maxWidth: () => Math.min(window.innerWidth * 0.6, room()),
    label: t("resize"),
    direction: -1,
    // Same gesture as the nav's, mirrored: shoved hard into the right edge, the
    // column shuts rather than grinding against its 20rem floor. Closing it also
    // clears the docked preview, through the effect above.
    onCollapse: onClose,
  });
  // A file being read gets a reading width of its own: everything the
  // conversation can spare, until the reader drags it narrower — remembered
  // apart from the file list's, so the list does not come back page-wide.
  const reader = useResizableWidth({
    storageKey: "capka.layout.reader",
    defaultWidth: 10_000,
    min: READER_MIN,
    maxWidth: () => room(false),
    label: t("resize"),
    direction: -1,
    onCollapse: onClose,
  });
  const resize = preview ? reader : list;

  // No reading width left beside the conversation's floor (a tablet, a narrow
  // window with the nav open): the file opens full-window rather than crushing
  // the chat. Checked as each file opens and as the window narrows, not again after
  // "smaller" — that one is the person's own choice of a cramped column.
  const opened = preview?.files[preview.index]?.path;
  const maximize = dock?.maximize;
  useEffect(() => {
    if (!opened) return;
    const check = () => {
      if (room(false) < READER_MIN) maximize?.();
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [opened, maximize]);

  // Always mounted so open/close can animate. On mobile it's a fixed overlay that
  // slides in from the right; on desktop it's a flex item that grows from 0 → its
  // remembered width, pushing the chat smoothly instead of popping in. justify-end
  // pins the inner fixed-width column to the panel's right edge so the chat slides
  // aside to reveal it in place instead of the column riding the left edge and
  // getting clipped.
  return (
    <aside
      ref={ref}
      data-reading={open && preview && !isMobile ? "" : undefined}
      aria-hidden={!open}
      inert={!open}
      // The width lives in a variable rather than on the element so the inner
      // column can match it at the same breakpoint, and so the closed state stays
      // a plain class instead of a JS branch that would guess wrong before hydration.
      style={{ "--workspace-w": `${resize.width}px` } as React.CSSProperties}
      className={cn(
        // Two different things wear one component. On a phone it's a sheet that
        // covers the chat, so it takes the `overlay` rung and has to read as ON TOP.
        // On desktop it PUSHES the chat aside but floats like the sidebar and the
        // branches panel: inset, rounded, on the `panel` rung. Paper, not glass —
        // it holds content. Its left border stays, transparent, as the resize
        // handle's line.
        "z-40 flex h-full shrink-0 justify-end overflow-hidden border-l bg-card shadow-overlay transition-[width,transform,margin] duration-300 ease-out",
        // `md:relative`, stated on purpose: the resize handle is an absolute child and
        // needs this box as its containing block. A bare `relative` beside `fixed`
        // is dropped by the class merger (they conflict), and the handle then only
        // held its place because `translate-x-0` happens to create a containing
        // block too — a side effect of the slide animation, not a decision.
        "fixed inset-y-0 right-0 w-full md:relative md:z-auto md:h-auto md:w-(--workspace-w) md:my-3 md:mr-3 md:rounded-[28px] md:border-l-transparent md:shadow-panel",
        open
          ? "translate-x-0"
          : "pointer-events-none translate-x-full md:m-0 md:w-0 md:translate-x-0 md:border-l-0 md:shadow-none",
        // Chasing the pointer 300ms late reads as a broken drag, not a smooth one.
        resize.dragging && "transition-none",
        // The border IS the handle's line: brighter under the pointer, brand
        // while dragging — the same two states the nav's hairline shows.
        open && handleHot && !resize.dragging && "md:border-l-foreground/40",
        open && resize.dragging && "md:border-l-primary",
      )}
    >
      {/* Inside the panel, not straddling its border: the box clips its own
          overflow so the sliding animation doesn't leak, and half a handle would
          be the half that gets cut. Being inside, the handle's own hairline would
          sit 4px from the panel's border and read as a doubled edge — so it draws
          none (`after:hidden`) and the border above takes the hover/drag colour. */}
      {open && (
        <div
          {...resize.handleProps}
          onPointerEnter={() => setHandleHot(true)}
          onPointerLeave={() => setHandleHot(false)}
          className={cn(RESIZE_HANDLE_CLASS, "absolute inset-y-0 left-0 after:hidden")}
        />
      )}
      {/* The browser stays mounted under the viewer so coming back lands in the
          folder you left, not at the workspace root. */}
      <WorkspaceBrowser
        className={cn("md:w-(--workspace-w) md:shrink-0", preview && "hidden")}
        target={chatTarget(chatId)}
        active={open && !preview}
        running={running}
        revision={revision}
        folderSync={folderSync}
        onClose={onClose}
      />
      {/* While the preview is full-window the dialog owns it, so the column does
          NOT draw a second copy: two live viewers would fetch the same file
          twice, and only one of them would ever be looked at. */}
      {preview && dock && !dock.maximized && (
        <DockedPreview
          className="md:w-(--workspace-w) md:shrink-0"
          files={preview.files}
          index={preview.index}
          onIndex={dock.setIndex}
          onBack={dock.close}
          onClose={onClose}
          onMaximize={dock.maximize}
          selectionBar={selectionBar}
          onPrompt={onPrompt}
        />
      )}
    </aside>
  );
}
