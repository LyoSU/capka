"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, FileX } from "lucide-react";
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
 *  not wait. `gone`: the workspace no longer has it — asked once (the shared probe
 *  remembers the answer), said calmly in the file's place. */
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

  const kind = fileKind(file.name);
  const shown = dock?.state?.files[dock.state.index];
  const beside = !!shown && shown.path === file.path && shown.chatId === file.chatId;
  const format = artifactSubtitleKey(file.name);
  const label = tk(kind.labelKey);
  const dot = file.name.lastIndexOf(".");
  const at = viewable.findIndex((v) => v.path === file.path);
  return {
    gone: status === "gone",
    kind,
    beside,
    title: dot > 0 ? file.name.slice(0, dot) : file.name,
    subtitle: beside ? t("openBeside") : !format ? label : STANDALONE.has(format) ? t(`format.${format}`) : `${label} · ${t(`format.${format}`)}`,
    hint: t("open", { name: file.name }),
    open: () => open(at >= 0 ? viewable : [file], Math.max(at, 0)),
  };
}

/** A file that is no longer in the workspace: one quiet line in its place. */
function GoneFile({ name }: { name: string }) {
  const t = useTranslations("chat.artifact");
  return (
    <p data-edge="" className="flex min-h-control w-full max-w-md items-center gap-2.5 px-1 text-meta text-muted-foreground">
      <FileX aria-hidden className="size-4 shrink-0 text-faint" />
      <span className="min-w-0 truncate">{t("gone", { name })}</span>
    </p>
  );
}

/**
 * One file the reply produced, as a paper card (Components, "Результат"): the type
 * square, the name, what kind of file it is; the whole card is the way in. While the
 * file is open beside the conversation the card says so and carries a ring.
 */
export function ArtifactCard({ file, viewable, live, meta, updated }: { file: PreviewFile; viewable: PreviewFile[]; live?: boolean; meta?: ReactNode; updated?: string }) {
  const a = useArtifact(file, viewable, live);
  if (a.gone) return <GoneFile name={file.name} />;
  return (
    <Card
      render={<button type="button" />}
      data-workspace-file={file.path}
      data-edge=""
      onClick={a.open}
      title={a.hint}
      aria-current={a.beside ? "true" : undefined}
      className={cn(
        "animate-pop-in flex w-full max-w-md cursor-pointer items-center gap-3.5 p-2.5 pr-4 text-left outline-offset-2",
        a.beside && "ring-2 ring-state-work",
      )}
    >
      <span aria-hidden className={cn("flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-tile", a.kind.bg)}>
        {a.kind.labelKey === "image" ? <FileThumb file={file} className="size-full" /> : <a.kind.Icon className={cn("size-7", a.kind.color)} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-semibold text-foreground">{a.title}</span>
        <span className="block truncate text-meta text-muted-foreground">
          {/* An earlier reply's file changed again says so in place of its kind (the square shows the kind). */}
          {updated && !a.beside ? updated : a.subtitle}
          {meta}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-faint" />
    </Card>
  );
}

/** One file as a row of the compact card: the tinted type square and the full name. */
function ArtifactRow({ file, viewable, live, updated }: { file: PreviewFile; viewable: PreviewFile[]; live?: boolean; updated?: boolean }) {
  const t = useTranslations("chat.artifact");
  const a = useArtifact(file, viewable, live);
  const square = <span aria-hidden className={cn("grid size-6 shrink-0 place-items-center rounded-chip", a.gone ? "bg-fill" : a.kind.bg)}><a.kind.Icon className={cn("size-3.5", a.gone ? "text-faint" : a.kind.color)} /></span>;
  if (a.gone) {
    return (
      <div role="listitem" className="flex min-h-control items-center gap-2.5 px-2.5 text-ui text-muted-foreground">
        {square}
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <span className="shrink-0 text-meta text-faint">{t("goneShort")}</span>
      </div>
    );
  }
  return (
    <div role="listitem">
      <Row data-workspace-file={file.path} onClick={a.open} title={a.hint} aria-current={a.beside ? "true" : undefined} className={cn("gap-2.5 px-2.5 font-normal", a.beside && "text-state-work")}>
        {square}
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        {a.beside ? <span className="shrink-0 text-meta text-state-work">{t("openBeside")}</span> : updated && <span className="shrink-0 text-meta text-muted-foreground">{t("updatedShort")}</span>}
      </Row>
    </div>
  );
}

/** Several files as ONE compact card (Dense, "Багато файлів"): four names, then
 *  "Ще N файлів" inside the card, which lays the rest out in place. */
export function FilesCard({ paths, chatId, viewable, live, updated }: { paths: string[]; chatId: string; viewable: PreviewFile[]; live?: boolean; updated?: Set<string> }) {
  const t = useTranslations("chat.artifact");
  const [all, setAll] = useState(false);
  const folded = !all && paths.length > 4;
  const list = useRef<HTMLDivElement>(null);
  // The button that expanded the list is gone, so focus lands on the first row it revealed.
  useEffect(() => {
    if (all) list.current?.querySelectorAll<HTMLElement>("[role=listitem] button")[4]?.focus();
  }, [all]);
  return (
    <Card data-edge="" className="animate-pop-in flex w-full max-w-md flex-col p-1.5">
      <div ref={list} role="list" className="flex flex-col">
        {(folded ? paths.slice(0, 4) : paths).map((p) => (
          <ArtifactRow key={p} file={{ path: p, name: p.split("/").pop() || p, chatId }} viewable={viewable} live={live} updated={updated?.has(p)} />
        ))}
      </div>
      {folded && (
        <Row className="text-muted-foreground" onClick={() => setAll(true)}>
          {t("more", { count: paths.length - 4 })}
        </Row>
      )}
    </Card>
  );
}
