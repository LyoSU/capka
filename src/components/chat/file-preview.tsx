"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Maximize2, Minimize2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { cn } from "@/lib/utils";
import { useChatDraft } from "./use-chat-draft";
import { PreviewContext } from "./files/preview-context";
import type { PreviewFile } from "./files/file-status";
import { Reader } from "./reader/reader";

// The public face of files and the reader. Everything else lives in ./files and
// ./reader; these re-exports keep every caller's import where it was.
export { probeFile, recheckFiles, useFileStatus, type PreviewFile } from "./files/file-status";
export { usePreview } from "./files/preview-context";
export { BinaryFileThumb, FileThumb, FileTile, SandboxFileTile, giveThumbSlot, takeThumbSlot } from "./files/file-thumbs";

type PreviewState = { files: PreviewFile[]; index: number };

/** What a host column needs to draw the reader itself. `state` is non-null only
 *  while the CURRENT preview belongs to that host. */
type PreviewDockCtx = {
  register: (host: (() => void) | null) => void;
  state: PreviewState | null;
  /** The docked preview is showing full-window instead of in the column. It belongs
   *  to the PREVIEW, so paging through a set keeps the size the reader asked for. */
  maximized: boolean;
  maximize: () => void;
  setIndex: (i: number) => void;
  close: () => void;
};
const PreviewDockContext = createContext<PreviewDockCtx | null>(null);

/**
 * Offer a column as the place previews open, instead of a dialog over the page.
 * `onRequestOpen` is how the provider asks that column to appear — a file opened
 * from a card has to bring the reader with it. Called with no argument it only
 * reads which file is docked.
 */
export function usePreviewDock(onRequestOpen?: () => void): PreviewDockCtx | null {
  const ctx = useContext(PreviewDockContext);
  const cb = useRef(onRequestOpen);
  cb.current = onRequestOpen;
  const register = ctx?.register;
  // A host with no way to make itself appear must NOT register: the provider would
  // hand it the file and skip the dialog, and the click would do nothing at all.
  const canOpen = !!onRequestOpen;
  useEffect(() => {
    if (!register || !canOpen) return;
    register(() => cb.current?.());
    return () => register(null);
  }, [register, canOpen]);
  return ctx;
}

/** Whether this file is the one open in the column beside the conversation, so the
 *  card that opened it can say "Open beside". A reply held in memory matches by
 *  its text too: two replies can share a title. */
export function useOpenBeside(file: Pick<PreviewFile, "path" | "chatId" | "text">): boolean {
  const state = useContext(PreviewDockContext)?.state;
  const shown = state?.files[state.index];
  return !!shown && shown.path === file.path && shown.chatId === file.chatId && shown.text === file.text;
}

export function PreviewProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<PreviewState | null>(null);
  // Decided once, when a file opens: a window crossing the breakpoint mid-read
  // does not tear the reader out and re-open it somewhere else.
  const [docked, setDocked] = useState(false);
  // Full-window. Never remembered across files: a file opened from the
  // conversation always lands beside it.
  const [maximized, setMaximized] = useState(false);
  const host = useRef<(() => void) | null>(null);
  const isMobile = useIsMobile();
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;

  // What had focus when the reader opened (a card, a chip, the files sheet's row):
  // closing gives it back, docked or full-window alike.
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback((files: PreviewFile[], index: number) => {
    if (files.length === 0) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) opener.current ??= document.activeElement;
    // A phone has no room beside anything: the reader is the whole screen there.
    const dock = isMobileRef.current ? null : host.current;
    setDocked(!!dock);
    setMaximized(false);
    dock?.();
    setState({ files, index: Math.max(0, Math.min(index, files.length - 1)) });
  }, []);
  const close = useCallback(() => {
    setState(null);
    setMaximized(false);
    const el = opener.current;
    opener.current = null;
    // After the reader is gone, so its own focus handling cannot take it back.
    if (el) requestAnimationFrame(() => el.isConnected && el.focus({ preventScroll: true }));
  }, []);
  const maximize = useCallback(() => setMaximized(true), []);
  const restore = useCallback(() => setMaximized(false), []);
  const setIndex = useCallback((i: number) => setState((s) => (s ? { ...s, index: i } : s)), []);
  const register = useCallback((fn: (() => void) | null) => {
    host.current = fn;
  }, []);

  const ctx = useMemo(() => ({ open }), [open]);
  // `state` stays while maximized: the column is what remembers which file this
  // chat has open, and going full-window is not closing it.
  const dockCtx = useMemo<PreviewDockCtx>(
    () => ({ register, state: docked ? state : null, maximized, maximize, setIndex, close }),
    [register, docked, state, maximized, maximize, setIndex, close],
  );

  return (
    <PreviewContext.Provider value={ctx}>
      <PreviewDockContext.Provider value={dockCtx}>
        {children}
        {/* One dialog, two jobs: the whole reader for a host with no column (the
            project hub, a phone), and the full-window rung of a docked reader —
            whose restore goes back to the column. */}
        {state && (!docked || maximized) && (
          <FilePreview
            files={state.files}
            index={state.index}
            onIndex={setIndex}
            onClose={close}
            forceFullscreen={docked && maximized}
            onRestore={docked && maximized ? restore : undefined}
          />
        )}
      </PreviewDockContext.Provider>
    </PreviewContext.Provider>
  );
}

/** The reader as a column beside the conversation. Escape and Close put it away. */
export function DockedPreview({ files, index, onIndex, onClose, onMaximize, selectionBar, onPrompt, className }: {
  files: PreviewFile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** Show this file full-window instead. */
  onMaximize?: () => void;
  /** Built per file by the host, which owns the composer. */
  selectionBar?: (fileName: string) => React.ReactNode;
  /** Fills the composer — "ask about this row" in a table. */
  onPrompt?: (text: string) => void;
  className?: string;
}) {
  const t = useTranslations("chat.preview");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Focus moves into the reader when it opens, so Escape and the arrows reach it.
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    paneRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={paneRef} tabIndex={-1} className={cn("h-full min-w-0 outline-none", className)}>
      <Reader
        files={files}
        index={index}
        onIndex={onIndex}
        onClose={onClose}
        closeLabel={t("close")}
        selectionBar={selectionBar}
        onAsk={onPrompt}
        extra={onMaximize && (
          <IconButton label={t("fullscreen")} onClick={onMaximize}>
            <Maximize2 />
          </IconButton>
        )}
      />
    </div>
  );
}

function FilePreview({ files, index, onIndex, onClose, forceFullscreen = false, onRestore }: {
  files: PreviewFile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** Open already full-window: promoted from a docked column. */
  forceFullscreen?: boolean;
  /** Where "smaller" goes when there is a column to go back to. */
  onRestore?: () => void;
}) {
  const t = useTranslations("chat.preview");
  const [wide, setWide] = useState(forceFullscreen);
  // A phone has one size for a file: the whole screen, so there is no toggle.
  const isMobile = useIsMobile();
  const fullscreen = isMobile || wide;
  // On a phone the reader IS the screen, so the system Back closes it.
  useBackDismiss(isMobile, onRestore ?? onClose);

  // "Ask about this row" fills the composer under the dialog and steps down so the
  // person sees it there — only where there is a conversation to ask in.
  const chatId = files[index]?.chatId;
  const { setDraft } = useChatDraft(chatId ?? "");
  const ask = chatId
    ? (prompt: string) => {
        setDraft((cur) => (cur.trim() ? `${cur.trim()}\n\n` : "") + prompt);
        (onRestore ?? onClose)();
        toast.success(t("askConvertDone"));
      }
    : undefined;

  return (
    // Escape and the backdrop step down ONE rung: back to the column for a
    // promoted preview, all the way out for a dialog that is the only host.
    <Dialog open onOpenChange={(o) => !o && (onRestore ?? onClose)()}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "gap-0 overflow-hidden bg-card p-0 transition-[height,max-width] duration-300",
          // dvh, not vh: mobile Safari's vh ignores the browser chrome.
          fullscreen ? "h-dvh max-h-none w-screen max-w-none rounded-none" : "h-[85dvh] max-w-5xl",
        )}
      >
        <Reader
          files={files}
          index={index}
          onIndex={onIndex}
          onClose={onClose}
          closeLabel={isMobile ? t("backToConversation") : t("close")}
          phone={isMobile}
          title={DialogTitle}
          onAsk={ask}
          extra={!isMobile && (
            <IconButton onClick={onRestore ?? (() => setWide((f) => !f))} label={fullscreen ? t("exitFullscreen") : t("fullscreen")}>
              {fullscreen ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}
