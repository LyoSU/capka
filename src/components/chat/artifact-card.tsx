"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { extOf, fileKind, previewKind } from "@/lib/file-kinds";
import { FileThumb, giveThumbSlot, takeThumbSlot, useFileStatus, usePreview, usePreviewDock, type PreviewFile } from "./file-preview";

const FORMATS: Record<string, string[]> = {
  word: ["docx", "doc", "odt", "rtf"],
  excel: ["xlsx", "xls", "ods"],
  powerpoint: ["pptx", "ppt", "odp"],
  pdf: ["pdf"],
  csv: ["csv", "tsv"],
  text: ["md", "markdown", "txt"],
  web: ["html", "htm"],
};

/** The format leaf under `chat.artifact.format` for a file name, or null when the
 *  kind alone says enough ("Code", "Archive"). */
export function artifactSubtitleKey(name: string): string | null {
  const ext = extOf(name);
  if (fileKind(name).labelKey === "image") return "image";
  return Object.keys(FORMATS).find((k) => FORMATS[k].includes(ext)) ?? null;
}

// A format that names the thing on its own; the rest read "Document · Word".
const STANDALONE = new Set(["pdf", "web", "image", "powerpoint"]);

// Office documents converted once per page load, right after the turn, so opening
// one later does not wait on LibreOffice — and works once the sandbox has idled out.
const prewarmed = new Set<string>();

/**
 * One file the reply produced, as a paper card: the type square, the name in full
 * (it wraps, never clips), what kind of file it is, and the way in. While the file
 * is open in the column beside the conversation the card says so and carries a ring.
 */
export function ArtifactCard({ file, viewable, live, meta }: { file: PreviewFile; viewable: PreviewFile[]; live?: boolean; meta?: ReactNode }) {
  const t = useTranslations("chat.artifact");
  const tk = useTranslations("chat.preview.kind");
  const { open } = usePreview();
  // No argument: reads which file is docked without offering to host it.
  const dock = usePreviewDock();
  const status = useFileStatus(file, !live);
  const kind = fileKind(file.name);
  const office = previewKind(file.name) === "office";

  // A chat's file or a project's: the route resolves either to its workspace.
  const where = file.projectId ? `projectId=${encodeURIComponent(file.projectId)}` : file.chatId && `chatId=${encodeURIComponent(file.chatId)}`;
  useEffect(() => {
    const key = `${where}\0${file.path}`;
    if (live || status !== "ok" || !office || !where || prewarmed.has(key)) return;
    prewarmed.add(key);
    void takeThumbSlot().then(() =>
      fetch(`/api/sandbox/files/pdf?${where}&path=${encodeURIComponent(file.path)}`)
        .then((r) => r.body?.cancel())
        .catch(() => {})
        .finally(giveThumbSlot),
    );
  }, [live, status, office, where, file.path]);

  if (status === "gone") return null;

  const shown = dock?.state?.files[dock.state.index];
  const beside = !!shown && shown.path === file.path && shown.chatId === file.chatId;
  const format = artifactSubtitleKey(file.name);
  const label = tk(kind.labelKey);
  const subtitle = beside ? t("openBeside") : !format ? label : STANDALONE.has(format) ? t(`format.${format}`) : `${label} · ${t(`format.${format}`)}`;
  const dot = file.name.lastIndexOf(".");
  const title = dot > 0 ? file.name.slice(0, dot) : file.name;
  const at = viewable.findIndex((v) => v.path === file.path);

  return (
    <button
      type="button"
      onClick={() => open(at >= 0 ? viewable : [file], Math.max(at, 0))}
      title={t("open", { name: file.name })}
      aria-current={beside ? "true" : undefined}
      className={cn(
        "flex min-h-[68px] w-full items-center gap-3 rounded-menu bg-card px-3 py-2.5 text-left shadow-paper outline-hidden transition-colors hover:bg-fill focus-visible:ring-2 focus-visible:ring-ring active:bg-fill-strong motion-reduce:transition-none",
        beside && "ring-2 ring-state-work",
      )}
    >
      <span aria-hidden className={cn("flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-row", kind.bg)}>
        {kind.labelKey === "image" ? <FileThumb file={file} className="size-full" /> : <kind.Icon className={cn("size-6", kind.color)} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold text-foreground [overflow-wrap:anywhere]">{title}</span>
        <span className="mt-0.5 block text-meta text-muted-foreground">
          {subtitle}
          {meta}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** Tier one as a stack of cards: the first three, then "N more files" for the rest —
 *  a turn that made twelve files still reads as an answer, not a directory. */
export function ArtifactCards({ paths, chatId, viewable, live, meta }: { paths: string[]; chatId: string; viewable: PreviewFile[]; live?: boolean; meta: (path: string) => ReactNode }) {
  const t = useTranslations("chat.artifact");
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  // The button that expanded the list is gone, so focus lands on the first card it revealed.
  useEffect(() => {
    if (all) list.current?.children[3]?.querySelector<HTMLElement>("button")?.focus();
  }, [all]);
  const shown = all ? paths : paths.slice(0, 3);
  return (
    <div ref={list} className="flex flex-col gap-2">
      {shown.map((p, i) => (
        // Staggered pop, capped at four steps: past ~240ms the last card is just late.
        <div key={p} className="animate-pop-in" style={{ animationDelay: `${Math.min(i, 4) * 60}ms` }}>
          <ArtifactCard file={{ path: p, name: p.split("/").pop() || p, chatId }} viewable={viewable} live={live} meta={meta(p)} />
        </div>
      ))}
      {!all && paths.length > 3 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="min-h-11 self-start rounded-chip px-1 text-meta text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("more", { count: paths.length - 3 })}
        </button>
      )}
    </div>
  );
}
