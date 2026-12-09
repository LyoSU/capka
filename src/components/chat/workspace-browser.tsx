"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, Download, Eye, FileWarning, Folder, FolderSymlink, MoreVertical, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { ActionMenu } from "@/components/ui/action-menu";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button, IconButton, buttonVariants } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Row } from "@/components/ui/row";
import { Skeleton } from "@/components/ui/skeleton";
import { formatSize } from "@/lib/constants";
import { fileKind } from "@/lib/file-kinds";
import { cn } from "@/lib/utils";
import { type WorkspaceTarget, targetQuery } from "@/lib/workspace-target";
import { canDownloadAll } from "./workspace-paths";
import { recheckFiles, type PreviewFile } from "./files/file-status";
import { usePreview } from "./files/preview-context";
import type { useFolderSync } from "./use-folder-sync";

export type FileEntry = { name: string; path: string; isDirectory: boolean; size: number; modifiedAt: string | null };

/**
 * The files of a workspace as a calm list — a chat's (in the files sheet the header
 * opens) or a project's (its Files tab). Folders first, then files newest first; a
 * row opens the file in the reader, its ⋮ downloads or deletes it. Listing, upload,
 * download and delete all work off the host disk with no live container.
 */
export function WorkspaceBrowser({
  target,
  active = true,
  running = false,
  revision = 0,
  folderSync,
  className,
  initialEntries,
  onLoaded,
  heading: Heading = "h2",
  onOpenFile,
  onClose,
}: {
  target: WorkspaceTarget;
  /** Whether the list is on screen; a hidden one does not poll the sandbox. */
  active?: boolean;
  /** Root entries the host already fetched (the hub), so this does not re-fetch them. */
  initialEntries?: FileEntry[];
  /** The root listing after each root fetch, for a host's own count. */
  onLoaded?: (entries: FileEntry[]) => void;
  /** True while a task runs — the list polls so live writes show up. */
  running?: boolean;
  /** Bumps when a tool call completes, so the list refreshes right after a write. */
  revision?: number;
  /** PC-folder sync state: a connected folder and its files say whether they are synced. */
  folderSync?: ReturnType<typeof useFolderSync>;
  className?: string;
  /** The element the title is (a sheet passes its own title, for its name). */
  heading?: React.ElementType;
  /** A file was opened in the reader (the sheet closes itself then). */
  onOpenFile?: () => void;
  /** Draws a close at the end of the title row. */
  onClose?: () => void;
}) {
  const t = useTranslations("chat.workspace");
  const tp = useTranslations("chat.preview");
  const locale = useLocale();
  const { open: openPreview } = usePreview();
  const [path, setPath] = useState(".");
  const [entries, setEntries] = useState<FileEntry[]>(initialEntries ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<FileEntry | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const uploadId = useId();
  // The per-user shared folder (`/shared` in every sandbox) has its own routes —
  // it is not a workspace addressed by an id — so it is entered as a scope.
  const [scope, setScope] = useState<"workspace" | "shared">("workspace");
  const shared = scope === "shared";
  const query = targetQuery(target);
  const filesApi = shared ? "/api/sandbox/shared/files" : "/api/sandbox/files";
  const scopeQuery = shared ? "" : `${query}&`;

  const ago = useMemo(() => {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    return (iso: string) => {
      const mins = Math.round(Math.max(0, Date.now() - Date.parse(iso)) / 60000);
      if (mins < 60) return rtf.format(-Math.max(1, mins), "minute");
      const hours = Math.round(mins / 60);
      if (hours < 24) return rtf.format(-hours, "hour");
      const days = Math.round(hours / 24);
      return days < 30 ? rtf.format(-days, "day") : rtf.format(-Math.round(days / 30), "month");
    };
  }, [locale]);

  const fileFor = useCallback(
    (e: FileEntry): PreviewFile =>
      shared
        ? { path: e.path, name: e.name, shared: true }
        : target.kind === "chat" ? { path: e.path, name: e.name, chatId: target.chatId } : { path: e.path, name: e.name, projectId: target.projectId },
    [target, shared],
  );

  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  // A `silent` refresh (live updates) neither shows skeletons nor wipes the list on a blip.
  const inFlight = useRef<AbortController | null>(null);
  const fetchFiles = useCallback(async (silent = false) => {
    if (silent && inFlight.current) return;
    inFlight.current?.abort();
    const ac = new AbortController();
    inFlight.current = ac;
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`${filesApi}?${scopeQuery}path=${encodeURIComponent(path)}`, { signal: ac.signal });
      const data = await res.json();
      if (ac.signal.aborted) return;
      setError(data.error ?? null);
      setEntries(data.entries ?? []);
      if (path === "." && !shared) onLoadedRef.current?.(data.entries ?? []);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return;
      if (!silent) setError(t("loadError"));
    } finally {
      if (inFlight.current === ac) inFlight.current = null;
      if (!silent) setLoading(false);
    }
  }, [filesApi, scopeQuery, shared, path, t]);

  // A seeded root is not fetched again on mount; the seed is consumed once.
  const seededRef = useRef(initialEntries != null);
  useEffect(() => {
    if (!active || seededRef.current) return;
    fetchFiles();
  }, [active, fetchFiles]);
  useEffect(() => {
    if (!active) return;
    if (seededRef.current) { seededRef.current = false; return; }
    fetchFiles(true);
    if (!running) return;
    const id = setInterval(() => fetchFiles(true), 4000);
    return () => clearInterval(id);
  }, [active, running, revision, fetchFiles]);
  useEffect(() => () => inFlight.current?.abort(), []);

  const { folders, files } = useMemo(() => {
    const visible = entries.filter((e) => !e.name.startsWith("."));
    const when = (e: FileEntry) => (e.modifiedAt ? Date.parse(e.modifiedAt) : 0);
    return {
      folders: visible.filter((e) => e.isDirectory).sort((a, b) => a.name.localeCompare(b.name)),
      files: visible.filter((e) => !e.isDirectory).sort((a, b) => when(b) - when(a) || a.name.localeCompare(b.name)),
    };
  }, [entries]);
  const isEmpty = folders.length + files.length === 0;
  const viewable = files.map(fileFor);
  const openAt = (i: number) => {
    openPreview(viewable, i);
    onOpenFile?.();
  };

  // PC-folder sync: what the row's second line says about a synced folder's files.
  const topSeg = path === "." ? null : path.split("/")[0];
  const syncedNames = new Set(folderSync?.folders.map((f) => f.name) ?? []);
  const base = topSeg && syncedNames.has(topSeg) ? folderSync?.synced[topSeg] : undefined;
  const syncNote = (e: FileEntry): string | null => {
    if (e.isDirectory) return path === "." && syncedNames.has(e.name) ? t("syncedFolder") : null;
    if (!base || !topSeg) return null;
    if (folderSync?.phase === "syncing") return t("statusSyncing");
    const b = base[e.path.startsWith(`${topSeg}/`) ? e.path.slice(topSeg.length + 1) : e.name];
    return b && b.size === e.size ? t("statusSynced") : t("statusPending");
  };

  const enterScope = (next: "workspace" | "shared") => {
    setScope(next);
    setPath(".");
    setEntries([]);
    setError(null);
  };

  const upload = async (list: FileList | File[]) => {
    if (shared) return; // the agent fills the shared store; it has no upload route
    setUploading(true);
    try {
      for (const file of Array.from(list)) {
        const form = new FormData();
        if (target.kind === "chat") form.append("chatId", target.chatId);
        else form.append("projectId", target.projectId);
        form.append("path", path);
        form.append("file", file);
        const res = await fetch("/api/sandbox/files/upload", { method: "POST", body: form });
        if (!res.ok) toast.error(t("uploadFailed", { name: file.name }));
      }
      fetchFiles();
      recheckFiles("gone");
    } finally {
      setUploading(false);
    }
  };

  const remove = async (entry: FileEntry) => {
    try {
      const res = await fetch(`${filesApi}?${scopeQuery}path=${encodeURIComponent(entry.path)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) toast.error(t("deleteFailed"));
      else {
        toast.success(t("deleted"));
        recheckFiles(); // the transcript's chips for it stop looking clickable
      }
    } catch {
      toast.error(t("deleteFailed"));
    }
    fetchFiles();
  };

  // The whole workspace as one archive, named by the server.
  const downloadAll = () => {
    const a = document.createElement("a");
    a.href = `/api/sandbox/files/archive?${query}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const row = (e: FileEntry, i: number) => {
    const kind = fileKind(e.name, e.isDirectory);
    const note = syncNote(e);
    const sub = e.isDirectory
      ? (note ?? tp("kind.folder"))
      : [formatSize(e.size, locale), e.modifiedAt && t("modified", { ago: ago(e.modifiedAt) }), note].filter(Boolean).join(" · ");
    const href = e.isDirectory ? null : downloadUrl(e);
    return (
      <li key={e.path} className="relative">
        <Row
          className="py-1 pr-14 font-normal"
          onClick={() => (e.isDirectory ? setPath(e.path) : openAt(i - folders.length))}
        >
          <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-inner", kind.bg)}>
            <kind.Icon className={cn("size-5", kind.color)} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium" title={e.name}>{e.name}</span>
            <span className="block truncate text-caption tabular-nums text-muted-foreground">{sub}</span>
          </span>
        </Row>
        {href && (
          <ActionMenu
            open={menuFor === e.path}
            onOpenChange={(o) => setMenuFor(o ? e.path : null)}
            title={e.name}
            ariaLabel={t("actions", { name: e.name })}
            contentProps={{ align: "end" }}
            items={[
              { key: "open", icon: <Eye />, label: t("open"), onSelect: () => openAt(i - folders.length) },
              { key: "download", icon: <Download />, label: tp("download"), onSelect: () => window.location.assign(href) },
              { key: "delete", icon: <Trash2 />, label: t("delete"), variant: "destructive", onSelect: () => setPendingDelete(e) },
            ]}
          >
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon" aria-label={t("actions", { name: e.name })} className="absolute right-0 top-1/2 -translate-y-1/2 text-muted-foreground" />}
            >
              <MoreVertical />
            </DropdownMenuTrigger>
          </ActionMenu>
        )}
      </li>
    );
  };
  const downloadUrl = (e: FileEntry) =>
    shared
      ? `/api/sandbox/shared/download?path=${encodeURIComponent(e.path)}`
      : `/api/sandbox/files/download?${query}&path=${encodeURIComponent(e.path)}`;

  const folderName = path === "." ? null : path.split("/").pop();
  const notReady = !!error && error.includes("not found");

  return (
    <div
      className={cn("relative flex min-h-0 flex-col", className)}
      // Dropping files on the list uploads them. stopPropagation: the composer's
      // drop zone listens on `window` and would stage the same files again.
      onDragOver={(e) => {
        if (shared || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setDropping(false);
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      {dropping && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-ring bg-card text-center">
          <Upload className="size-6 text-state-work" aria-hidden />
          <p className="text-ui font-medium">{t("dropHere")}</p>
        </div>
      )}

      <div className="flex min-h-bar shrink-0 items-center gap-1 pl-3">
        <Heading className="min-w-0 flex-1 truncate text-title font-semibold">
          {shared ? t("sharedTitle") : t("title")}
        </Heading>
        {!shared && (
          <>
            {/* sr-only, not hidden: the input stays in the tab order and the label's ring follows its focus. */}
            <input id={uploadId} type="file" multiple className="peer sr-only" onChange={(e) => e.target.files && upload(e.target.files)} />
            <label
              htmlFor={uploadId}
              aria-busy={uploading || undefined}
              className={cn(buttonVariants({ variant: "fill", size: "dense" }), "peer-focus-visible:ring-2 peer-focus-visible:ring-ring")}
            >
              <Upload className={cn(uploading && "animate-pulse motion-reduce:animate-none")} aria-hidden />
              {t("upload")}
            </label>
          </>
        )}
        {!shared && canDownloadAll(folders.length, files.length) && (
          <IconButton label={t("downloadAll")} onClick={downloadAll}>
            <Download />
          </IconButton>
        )}
        {onClose && (
          <IconButton label={t("close")} variant="fill" onClick={onClose}>
            <X />
          </IconButton>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3 pt-1">
        <ul className="flex flex-col gap-0.5">
          {(path !== "." || shared) && (
            <li>
              <Row
                className="font-normal text-muted-foreground"
                onClick={() => (path !== "." ? setPath(path.split("/").slice(0, -1).join("/") || ".") : enterScope("workspace"))}
              >
                <ChevronLeft />
                <span className="truncate">{folderName ?? t("backToFiles")}</span>
              </Row>
            </li>
          )}
          {!shared && path === "." && (
            <li>
              <Row className="py-1 font-normal" onClick={() => enterScope("shared")}>
                <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-inner bg-fill">
                  <FolderSymlink className="text-muted-foreground" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{t("sharedTitle")}</span>
                  <span className="block truncate text-caption text-muted-foreground">{t("sharedHint")}</span>
                </span>
              </Row>
            </li>
          )}
          {!loading && [...folders, ...files].map(row)}
        </ul>

        {loading && isEmpty && (
          <div aria-hidden className="flex flex-col gap-1 px-3 pt-1">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex h-control items-center gap-3">
                <Skeleton className="size-9 shrink-0 rounded-inner" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ))}
          </div>
        )}

        {/* "No workspace yet" is what a new chat looks like, not a failure. */}
        {error ? (
          notReady ? (
            <EmptyState icon={Folder} title={t("notReadyTitle")} hint={t("createHint")} />
          ) : (
            <EmptyState icon={FileWarning} title={t("loadError")} hint={t("loadErrorHint")} detail={error} />
          )
        ) : isEmpty && !loading ? (
          <EmptyState icon={Folder} title={t("emptyTitle")} hint={shared ? undefined : t("emptyHint")} />
        ) : null}
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => !o && setPendingDelete(null)}
        onConfirm={() => pendingDelete && void remove(pendingDelete)}
        title={t("deleteTitle", { name: pendingDelete?.name ?? "" })}
        description={t("deleteBody")}
        confirmLabel={t("delete")}
      />
    </div>
  );
}
