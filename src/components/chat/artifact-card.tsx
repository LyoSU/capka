"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Row } from "@/components/ui/row";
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

/** What a produced file shows and does, for the card and the list row alike: its
 *  title and kind line, whether it is open beside the conversation, and how it
 *  opens. A Word or PowerPoint file is converted ahead so opening it later does
 *  not wait. Null while the file is gone. */
function useArtifact(file: PreviewFile, viewable: PreviewFile[], live?: boolean) {
  const t = useTranslations("chat.artifact");
  const tk = useTranslations("chat.preview.kind");
  const { open } = usePreview();
  // No argument: reads which file is docked without offering to host it.
  const dock = usePreviewDock();
  const status = useFileStatus(file, !live);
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
  const kind = fileKind(file.name);
  const shown = dock?.state?.files[dock.state.index];
  const beside = !!shown && shown.path === file.path && shown.chatId === file.chatId;
  const format = artifactSubtitleKey(file.name);
  const label = tk(kind.labelKey);
  const dot = file.name.lastIndexOf(".");
  const at = viewable.findIndex((v) => v.path === file.path);
  return {
    kind,
    beside,
    title: dot > 0 ? file.name.slice(0, dot) : file.name,
    subtitle: beside ? t("openBeside") : !format ? label : STANDALONE.has(format) ? t(`format.${format}`) : `${label} · ${t(`format.${format}`)}`,
    // The row's caption: just the format ("Excel", "PDF") where there is one.
    format: beside ? t("openBeside") : format ? t(`format.${format}`) : label,
    hint: t("open", { name: file.name }),
    open: () => open(at >= 0 ? viewable : [file], Math.max(at, 0)),
  };
}

/**
 * One file the reply produced, as a compact paper card: the type square, the name,
 * what kind of file it is; the whole card is the way in (nothing beside the text
 * squeezes it). While the file is open in the column beside the conversation the
 * card says so and carries a ring.
 */
export function ArtifactCard({ file, viewable, live, meta }: { file: PreviewFile; viewable: PreviewFile[]; live?: boolean; meta?: ReactNode }) {
  const a = useArtifact(file, viewable, live);
  if (!a) return null;
  return (
    <Card
      render={<button type="button" />}
      data-workspace-file={file.path}
      onClick={a.open}
      title={a.hint}
      aria-current={a.beside ? "true" : undefined}
      className={cn(
        "flex w-full max-w-md cursor-pointer items-center gap-3.5 p-2.5 pr-4 text-left outline-offset-2",
        a.beside && "ring-2 ring-state-work",
      )}
    >
      <span aria-hidden className={cn("flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-tile", a.kind.bg)}>
        {a.kind.labelKey === "image" ? <FileThumb file={file} className="size-full" /> : <a.kind.Icon className={cn("size-7", a.kind.color)} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-semibold text-foreground">{a.title}</span>
        <span className="block truncate text-meta text-muted-foreground">
          {a.subtitle}
          {meta}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-faint" />
    </Card>
  );
}

/** One file as a 44px row of the compact list: glyph, name, kind, chevron. */
function ArtifactRow({ file, viewable, live }: { file: PreviewFile; viewable: PreviewFile[]; live?: boolean }) {
  const a = useArtifact(file, viewable, live);
  if (!a) return null;
  return (
    <div role="listitem">
      <Row data-workspace-file={file.path} onClick={a.open} title={a.hint} aria-current={a.beside ? "true" : undefined} className={cn("gap-3", a.beside && "text-state-work")}>
        <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-chip", a.kind.bg)}>
          <a.kind.Icon className={cn("size-4", a.kind.color)} />
        </span>
        <span className="min-w-0 flex-1 truncate">{a.title}</span>
        <span className="max-w-[40%] shrink-0 truncate text-meta font-normal text-muted-foreground">{a.format}</span>
        <ChevronRight aria-hidden className="size-4 text-faint" />
      </Row>
    </div>
  );
}

/** Files as one paper card of 44px rows — the Dense "many files" list. */
export function ArtifactList({ paths, chatId, viewable, live, className }: { paths: string[]; chatId: string; viewable: PreviewFile[]; live?: boolean; className?: string }) {
  return (
    <Card className={cn("w-full max-w-md p-1.5", className)}>
      <div role="list" className="flex flex-col">
        {paths.map((p) => (
          <ArtifactRow key={p} file={{ path: p, name: p.split("/").pop() || p, chatId }} viewable={viewable} live={live} />
        ))}
      </div>
    </Card>
  );
}

/** Tier one as a stack of cards: the first three, then "N more files", which opens
 *  the rest as a compact list — a turn that made twelve files still reads as an
 *  answer, not a directory. */
export function ArtifactCards({ paths, chatId, viewable, live, meta }: { paths: string[]; chatId: string; viewable: PreviewFile[]; live?: boolean; meta: (path: string) => ReactNode }) {
  const t = useTranslations("chat.artifact");
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  // The button that expanded the list is gone, so focus lands on the first row it revealed.
  useEffect(() => {
    if (all) list.current?.querySelector<HTMLElement>("[role=listitem] button")?.focus();
  }, [all]);
  return (
    <div ref={list} className="flex flex-col gap-2">
      {paths.slice(0, 3).map((p, i) => (
        // Staggered pop, capped at four steps: past ~240ms the last card is just late.
        <div key={p} className="animate-pop-in" style={{ animationDelay: `${Math.min(i, 4) * 60}ms` }}>
          <ArtifactCard file={{ path: p, name: p.split("/").pop() || p, chatId }} viewable={viewable} live={live} meta={meta(p)} />
        </div>
      ))}
      {paths.length > 3 &&
        (all ? (
          <ArtifactList paths={paths.slice(3)} chatId={chatId} viewable={viewable} live={live} className="animate-pop-in" />
        ) : (
          <Button variant="fill" className="w-full max-w-md" onClick={() => setAll(true)}>
            {t("more", { count: paths.length - 3 })}
          </Button>
        ))}
    </div>
  );
}
