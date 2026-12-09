"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations, useLocale } from "next-intl";
import { toast } from "sonner";
import {
  FileUp, FolderPlus, FolderUp, Folder, FolderOpen, RefreshCw, Download, Loader2, X,
  KeyRound, BookOpen, Blocks, Puzzle, ChevronRight, ChevronLeft, FolderInput, Sparkles,
} from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import { rel } from "@/components/chat/folder-chips";
import { targetQuery } from "@/lib/workspace-target";
import { FOLDER_MAX_FILES, FOLDER_MAX_TOTAL_MB } from "@/lib/folder-bridge/filter";
import { formatSize } from "@/lib/constants";

type FolderSync = ReturnType<typeof useFolderSync>;

/**
 * The composer's "+" menu: everything a person can bring INTO this chat, in one
 * place — files, a folder from their computer (when folder access is on), the
 * credentials the assistant may use here — and, below a rule, where the chat lives
 * (its project) and the doors to what extends the assistant (skills, connectors,
 * plugins), the last behind one "Capabilities" row that drills in. One button
 * rather than a row of icons, so the footer stays legible on a phone and a new
 * option never costs the composer another glyph.
 */
export function ComposerMenu({
  folders,
  onUpload,
  onOpenSecrets,
  onMoveToProject,
  projectName,
  children,
}: {
  folders?: FolderSync;
  onUpload: () => void;
  /** Absent for a chat that cannot hold credentials (read-only, no id yet). */
  onOpenSecrets?: () => void;
  /** Opens the move-to-project dialog. Absent for a chat that is not saved yet,
   *  which has nothing to move. */
  onMoveToProject?: () => void;
  projectName?: string | null;
  children: React.ReactNode;
}) {
  const t = useTranslations("chat.folders");
  const tInput = useTranslations("chat.input");
  const tMenu = useTranslations("chat.input.menu");
  const locale = useLocale();
  const tChat = useTranslations("chat.menu");
  const [open, setOpen] = useState(false);
  // "main" is the list; "capabilities" drills in (a touch-friendly stand-in for a
  // flyout, which has no hover to open it).
  const [view, setView] = useState<"main" | "capabilities">("main");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [imported, setImported] = useState<{ name: string; count: number } | null>(null);

  const connect = async () => {
    if (!folders) return;
    setBusy(true); setErr("");
    const r = await folders.connect();
    if (!r.ok) {
      // A folder that did attach is listed in this menu with the status line's "will retry";
      // only one that was never added needs a line of its own — and nothing retries it.
      if (r.tooLarge) setErr(t("tooLarge", { count: r.tooLarge.count, size: formatSize(r.tooLarge.bytes), maxFiles: FOLDER_MAX_FILES, maxMb: FOLDER_MAX_TOTAL_MB }));
      else if (!r.attached) setErr(t("attachFailed"));
    }
    setBusy(false);
    if (r.ok) setOpen(false);
  };

  const importFolder = async () => {
    if (!folders) return;
    setBusy(true); setErr("");
    try {
      const r = await folders.importFallback();
      if (r) setImported(r);
    } catch (e) {
      // Same ceiling as live sync — surface the same localized "too large" message.
      // Anything else: nothing retries a one-shot import.
      if (e instanceof Error && e.name === "FolderTooLargeError") {
        const m = e as Error & { count?: number; bytes?: number };
        setErr(t("tooLarge", { count: m.count ?? 0, size: formatSize(m.bytes ?? 0), maxFiles: FOLDER_MAX_FILES, maxMb: FOLDER_MAX_TOTAL_MB }));
      } else setErr(t("attachFailed"));
    }
    setBusy(false);
  };

  // Same two repairs as the chips: re-grant a lapsed permission, or point at the
  // folder again when this browser has no handle for it. Never fail silently.
  const reconnect = async (id: string, name: string) => {
    if (!folders) return;
    const r = await folders.reconnect(id);
    if (r === "wrong-folder") toast(t("wrongFolder", { name }));
    else if (r === "failed") toast(t("reconnectFailed"));
  };

  const item = "flex min-h-10 w-full items-center gap-3 rounded-row px-3 py-2.5 pointer-coarse:min-h-11 text-left text-meta leading-5 text-foreground transition-colors hover:bg-fill disabled:opacity-60";
  const icon = "size-5 shrink-0 text-muted-foreground";

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setView("main"); }}>
      <PopoverTrigger aria-label={tInput("add")} className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring">{children}</PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-64 p-2">
        {view === "capabilities" ? (
          <>
            <button type="button" className={`${item} font-medium`} onClick={() => setView("main")}>
              <ChevronLeft className={icon} />
              {tMenu("capabilities")}
            </button>
            <CapabilityLinks onNavigate={() => setOpen(false)} />
          </>
        ) : (
          <>
        <button type="button" className={item} onClick={() => { onUpload(); setOpen(false); }}>
          <FileUp className={icon} />
          {t("uploadFiles")}
        </button>

        {folders?.canAttach && (
          folders.supported ? (
            <>
              <button type="button" className={item} onClick={connect} disabled={busy}>
                {busy ? <Loader2 className="size-5 shrink-0 animate-spin" /> : <FolderPlus className={icon} />}
                {t("connect")}
              </button>

              {folders.folders.map((f) => {
                const lapsed = folders.needReconnect.includes(f.id);
                return (
                  <div key={f.id} className="flex items-center gap-3 px-3 py-1 text-meta">
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="flex-1 truncate">{f.name}</span>
                    {lapsed && (
                      <button type="button" onClick={() => reconnect(f.id, f.name)} className="inline-flex items-center gap-0.5 text-caption text-state-need hover:underline">
                        {folders.reconnectKind[f.id] === "gone" ? (
                          <>
                            <FolderOpen className="size-3" />
                            {t("chooseAgain")}
                          </>
                        ) : (
                          <>
                            <RefreshCw className="size-3" />
                            {t("reconnect")}
                          </>
                        )}
                      </button>
                    )}
                    <button type="button" onClick={() => folders.remove(f.id)} aria-label={t("disconnect")} className="text-muted-foreground transition-colors hover:text-foreground">
                      <X className="size-3.5" />
                    </button>
                  </div>
                );
              })}

              {/* Also while the FIRST folder is copying: there is no chip yet to carry
                  the state, and that first sync is the longest one a person sits through. */}
              {(folders.folders.length > 0 || folders.phase === "syncing") && (
                <div className="px-3 pt-1 text-caption text-muted-foreground">
                  {folders.phase === "syncing" ? (
                    <>
                      <span>{folders.progress ? t(`progress.${folders.progress.phase}`, { done: folders.progress.done, total: folders.progress.total }) : t("syncing")}</span>
                      {folders.progress && folders.progress.total > 0 && (
                        <span className="mt-1 block h-0.5 w-full overflow-hidden rounded-full bg-fill">
                          <span className="block h-full bg-primary transition-[width]" style={{ width: `${Math.round((folders.progress.done / folders.progress.total) * 100)}%` }} />
                        </span>
                      )}
                    </>
                  ) : folders.phase === "error" ? (
                    <span className="text-state-err">{t("syncFailed")}</span>
                  ) : folders.phase === "busy-elsewhere" ? (
                    t("busyElsewhere")
                  ) : folders.needReconnect.length > 0 ? (
                    // Honest before flattering: a folder waiting to be reconnected did
                    // not sync, so the last-synced time must not stand in for it.
                    <span className="text-state-need">{t("reconnectNeeded", { n: folders.needReconnect.length })}</span>
                  ) : folders.lastSyncedAt ? t("syncedAgo", { ago: rel(folders.lastSyncedAt, locale, t) }) : ""}
                  {folders.conflicts > 0 && <span className="text-state-need"> · {t("conflicts", { n: folders.conflicts })}</span>}
                  {folders.phase !== "syncing" && folders.skipped > 0 && <span className="block text-muted-foreground">{t("skipped", { n: folders.skipped })}</span>}
                </div>
              )}
            </>
          ) : (
            <>
              <button type="button" className={item} onClick={importFolder} disabled={busy}>
                {busy ? <Loader2 className="size-5 shrink-0 animate-spin" /> : <FolderUp className={icon} />}
                {t("importFolder")}
              </button>
              {imported && (imported.count > 0 ? (
                <div className="px-3 pt-1 text-caption text-muted-foreground">
                  {t("imported", { n: imported.count, name: imported.name })}{" "}
                  <a
                    href={`/api/sandbox/files/download-all?${targetQuery(folders.target)}&paths=${encodeURIComponent(imported.name)}`}
                    className="inline-flex items-center gap-1 text-foreground hover:underline"
                  >
                    <Download className="size-3" />
                    {t("downloadZip")}
                  </a>
                </div>
              ) : (
                // Nothing survived the filter (all skipped/oversized) — no folder was
                // created, so don't offer a zip link to a path that doesn't exist.
                <div className="px-3 pt-1 text-caption text-muted-foreground">{t("nothingImported")}</div>
              ))}
              <div className="px-3 pt-1 text-caption text-muted-foreground">{t("unsupportedBrowser")}</div>
            </>
          )
        )}

        {onOpenSecrets && (
          <button type="button" className={item} onClick={() => { setOpen(false); onOpenSecrets(); }}>
            <KeyRound className={icon} />
            {tMenu("secrets")}
          </button>
        )}

        {err && <div className="px-3 pt-1 text-caption text-state-err">{err}</div>}

        <div className="my-1.5 border-t border-border" />

        {onMoveToProject && (
          <button type="button" className={item} onClick={() => { setOpen(false); onMoveToProject(); }}>
            <FolderInput className={icon} />
            <span className="flex-1">{tChat("moveToProject")}</span>
            {projectName && <span className="max-w-24 truncate text-caption text-muted-foreground">{projectName}</span>}
          </button>
        )}
        <button type="button" className={item} onClick={() => setView("capabilities")}>
          <Sparkles className={icon} />
          <span className="flex-1">{tMenu("capabilities")}</span>
          <ChevronRight className="size-3.5 text-muted-foreground/60" />
        </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Doors, not actions: each opens the settings page that owns the thing. */
export function CapabilityLinks({ onNavigate }: { onNavigate?: () => void }) {
  const tMenu = useTranslations("chat.input.menu");
  const item = "flex min-h-10 w-full items-center gap-3 rounded-row px-3 py-2.5 pointer-coarse:min-h-11 text-left text-meta leading-5 text-foreground transition-colors hover:bg-fill";
  const icon = "size-5 shrink-0 text-muted-foreground";
  return [
    { href: "/settings/skills", icon: <BookOpen className={icon} />, label: tMenu("skills") },
    { href: "/settings/connectors", icon: <Blocks className={icon} />, label: tMenu("connectors") },
    { href: "/settings/marketplace", icon: <Puzzle className={icon} />, label: tMenu("plugins") },
  ].map((l) => (
    <Link key={l.href} href={l.href} className={item} onClick={onNavigate}>
      {l.icon}
      <span className="flex-1">{l.label}</span>
      <ChevronRight className="size-3.5 text-muted-foreground/60" />
    </Link>
  ));
}
