"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { MOBILE_BREAKPOINT, useIsMobile } from "@/hooks/use-mobile";
import { RESIZE_HANDLE_CLASS, useResizableWidth } from "@/hooks/use-resizable-width";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { clearPreviewPath, readChatLayout, writeChatLayout } from "@/hooks/use-chat-layout";
import { previewKind } from "@/lib/file-kinds";
import { cn } from "@/lib/utils";
import { DockedPreview, probeFile, usePreview, usePreviewDock } from "./file-preview";
import { PreviewSelectionActions } from "./selection-actions";
import type { useFolderSync } from "./use-folder-sync";

/** What the conversation keeps for itself beside the reader, in px: a reply still
 *  reads at 45+ characters a line, and the header keeps its name. Below this plus
 *  the reader's own minimum the file covers the conversation instead. */
const CHAT_FLOOR = 560;
/** The narrowest column a document is read in. */
const READER_MIN = 420;

/**
 * The reader's place beside the conversation: one paper sheet that grows in from
 * the right when a file opens (a card, a chip, the files sheet) and goes when it
 * closes. `open` is whether a file is being read here. A table takes all the room
 * the conversation can spare; a document gets the width the reader last dragged
 * it to. On a phone nothing docks — the reader is a full-screen dialog there.
 */
export function WorkspacePanel({
  chatId,
  open,
  onOpen,
  onClose,
  onPrompt,
}: {
  chatId: string;
  open: boolean;
  /** Called when a file asks to be read here. */
  onOpen?: () => void;
  onClose: () => void;
  /** Unused since the files list moved to the header's sheet; kept so the host's props stay as they were. */
  running?: boolean;
  revision?: number;
  folderSync?: ReturnType<typeof useFolderSync>;
  /** Fills the composer, for the quote and ask actions inside the reader. */
  onPrompt?: (text: string) => void;
}) {
  const t = useTranslations("chat.workspace");
  const isMobile = useIsMobile();
  const ref = useRef<HTMLElement>(null);
  const dock = usePreviewDock(onOpen);
  const preview = dock?.state ?? null;
  const dockClose = dock?.close;
  const { open: openPreview } = usePreview();

  // The column and the docked file go together: closing one puts away the other.
  useEffect(() => {
    if (!open) dockClose?.();
  }, [open, dockClose]);
  useEffect(() => {
    if (open && !preview) onClose();
  }, [open, preview, onClose]);

  // ── The file this chat was left reading, restored on mount (desktop only) ──
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => {
    let alive = true;
    setHydratedFor(chatId);
    // Read from the media query: useIsMobile reports false until its own effect ran.
    if (window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`).matches) return;
    const path = readChatLayout(chatId)?.previewPath;
    if (!path) return;
    // A workspace is scratch space: ask first, and forget the path only on a definite 404.
    void (async () => {
      const file = { path, name: path.split("/").pop() || path, chatId };
      const verdict = await probeFile(file);
      if (!alive) return;
      if (verdict === "ok") openPreview([file], 0);
      else if (verdict === "gone") clearPreviewPath(chatId);
    })();
    return () => {
      alive = false;
    };
  }, [chatId, openPreview]);

  const file = preview?.files[preview.index] ?? null;
  // A reply held in memory has no path to come back to: only a workspace file is remembered.
  const previewPath = file?.text == null ? (file?.path ?? null) : null;
  useEffect(() => {
    if (hydratedFor !== chatId) return;
    writeChatLayout(chatId, { workspaceOpen: !!previewPath, previewPath });
  }, [hydratedFor, chatId, previewPath]);

  // Highlight-to-quote inside an open file, built here: this column is the host
  // with a composer to quote into, and the reader is also opened from settings.
  const selectionBar = useCallback(
    (fileName: string) => (onPrompt ? <PreviewSelectionActions fileName={fileName} onPrompt={onPrompt} /> : null),
    [onPrompt],
  );

  // The row this column may take: the window minus the nav and the conversation's
  // floor. The branches panel steps aside while a file is read (`data-reading`).
  const room = () => {
    const row = ref.current?.parentElement?.getBoundingClientRect();
    return (row?.width ?? window.innerWidth) - CHAT_FLOOR - 12;
  };
  const reader = useResizableWidth({
    storageKey: "capka.layout.reader",
    defaultWidth: 10_000,
    min: READER_MIN,
    maxWidth: room,
    label: t("resize"),
    direction: -1,
    onCollapse: onClose,
  });
  const wide = !!file && previewKind(file.name) === "sheet";

  // No reading width beside the conversation's floor (a tablet, a narrow window):
  // the file opens full-window rather than crushing the chat.
  const maximize = dock?.maximize;
  const maximized = !!dock?.maximized;
  const reading = !!file;
  useEffect(() => {
    if (!reading) return;
    const check = () => {
      if (!maximized && room() < READER_MIN) maximize?.();
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [reading, maximized, maximize]);

  // Full-window, the column gives its width back: the conversation under the
  // dialog is not left squeezed for when it closes.
  const shown = open && !!preview && !isMobile && !maximized;
  // Back closes the file, beside or full-window, rather than leaving the conversation.
  useBackDismiss(open && !!preview && !isMobile, onClose);
  return (
    <aside
      ref={ref}
      data-reading={shown ? "" : undefined}
      aria-hidden={!shown}
      inert={!shown}
      style={{ "--reader-w": wide ? `${Math.max(READER_MIN, room())}px` : `${reader.width}px` } as React.CSSProperties}
      className={cn(
        // A paper sheet floating off the window's edge like the sidebar, pushing the
        // conversation aside. It grows from 0 so the conversation slides rather than jumps.
        "relative hidden h-auto shrink-0 overflow-hidden rounded-panel bg-card shadow-paper transition-[width,margin] duration-300 ease-out md:flex",
        shown ? "my-3 mr-3 w-(--reader-w)" : "pointer-events-none m-0 w-0 shadow-none",
        reader.dragging && "transition-none",
      )}
    >
      {shown && !wide && <div {...reader.handleProps} className={cn(RESIZE_HANDLE_CLASS, "absolute inset-y-0 left-0 z-30")} />}
      {/* While the preview is full-window the dialog owns it; two live readers would fetch the file twice. */}
      {preview && dock && !dock.maximized && (
        <DockedPreview
          className="w-(--reader-w) shrink-0"
          files={preview.files}
          index={preview.index}
          onIndex={dock.setIndex}
          onClose={onClose}
          onMaximize={dock.maximize}
          selectionBar={selectionBar}
          onPrompt={onPrompt}
        />
      )}
    </aside>
  );
}
