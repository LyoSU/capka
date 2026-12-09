"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { X, RotateCw, Loader2, TextCursorInput } from "lucide-react";
import { BinaryFileThumb, FileThumb, usePreview, type PreviewFile } from "./file-preview";
import { isPastedText } from "./composer/paste";
import type { AttachedFile } from "./chat-input";
import { Button, IconButton } from "@/components/ui/button";
import { fileKind, previewKind, splitFileName, thumbnailable } from "@/lib/file-kinds";
import { formatSize } from "@/lib/constants";
import { cn } from "@/lib/utils";

/**
 * The files staged for one message, as fill pills: a small picture, the name
 * (middle-truncated so the extension always shows; the full name is the button's
 * title and accessible name) with its kind, and the ways to open, retry or
 * remove it. Wraps instead of scrolling sideways, capped so many files never push
 * the text box off the screen.
 *
 * Shared by the composer and both message editors: one picture of a
 * half-uploaded file, not three.
 */
export function AttachmentTray({
  files, chatId, onRemove, onRetry, onInsertText, className,
}: {
  files: AttachedFile[];
  chatId: string;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  /** Puts a pasted-text chip's content back into the text box as editable text. */
  onInsertText?: (af: AttachedFile) => void;
  className?: string;
}) {
  const t = useTranslations("chat.input");
  const tp = useTranslations("chat.preview");
  const { open } = usePreview();
  if (files.length === 0) return null;

  // Ready files open in Quick Look and page among each other with ←/→.
  const ready: PreviewFile[] = files.flatMap((af) => (af.status === "ready" && af.ref ? [{ path: af.ref.name, name: af.ref.name, chatId }] : []));

  return (
    <ul className={cn("flex max-h-40 flex-wrap gap-2 overflow-y-auto scrollbar-thin", className)}>
      {files.map((af) => {
        const pf = ready.find((r) => r.path === af.ref?.name);
        const { head, tail } = splitFileName(af.name);
        const failed = af.status === "error";
        const size = af.file?.size;
        const name = (
          <span className="min-w-0 flex-1 text-left">
            <span className="flex text-meta font-medium text-foreground">
              <span className="truncate">{head}</span>
              <span className="shrink-0 whitespace-pre">{tail}</span>
            </span>
            <span className={cn("block truncate text-caption font-normal", failed ? "text-state-err" : "text-muted-foreground")}>
              {failed ? t("uploadFailedShort") : `${tp(`kind.${fileKind(af.name).labelKey}`)}${size !== undefined ? ` · ${formatSize(size)}` : ""}`}
            </span>
          </span>
        );
        return (
          <li key={af.id} className="flex h-14 max-w-full min-w-0 animate-pop-in items-center gap-1 rounded-tile bg-fill p-1.5 sm:max-w-72">
            <span className="relative size-11 shrink-0 overflow-hidden rounded-inner bg-card">
              <ChipThumb af={af} file={pf} />
              {af.status === "uploading" && (
                <span aria-hidden className="absolute inset-0 grid place-items-center bg-card/60">
                  <Loader2 className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none" />
                </span>
              )}
            </span>
            {pf ? (
              <Button variant="ghost" title={af.name} aria-label={af.name} onClick={() => open(ready, ready.indexOf(pf))} className="h-11 min-w-0 flex-1 justify-start rounded-row px-2">
                {name}
              </Button>
            ) : (
              <span title={af.name} className="flex min-w-0 flex-1 px-2">
                <span className="sr-only">{af.name}</span>
                {name}
              </span>
            )}
            {failed && (
              <IconButton size="icon-dense" label={t("retryUpload", { name: af.name })} onClick={() => onRetry(af.id)}>
                <RotateCw />
              </IconButton>
            )}
            {/* A paste that became a file keeps a way back to plain text. */}
            {onInsertText && isPastedText(af) && (
              <IconButton size="icon-dense" label={t("pastedAsTextHint")} onClick={() => onInsertText(af)}>
                <TextCursorInput />
              </IconButton>
            )}
            <IconButton size="icon-dense" label={t("remove", { name: af.name })} onClick={() => onRemove(af.id)}>
              <X />
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}

/** One object URL per File, made and revoked in an effect and set on the node, so a
 *  discarded render cannot leak it and StrictMode cannot revoke it under the <img>. */
function LocalImage({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (ref.current) ref.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={ref} alt="" className="size-full object-cover" />;
}

/** A photo as itself, a document's first page when the sandbox can draw it, else the typed sheet. */
function ChipThumb({ af, file }: { af: AttachedFile; file?: PreviewFile }) {
  const [page, setPage] = useState<"loading" | "ok" | "none">("loading");
  if (af.file?.type.startsWith("image/")) return <LocalImage file={af.file} />;
  if (file && previewKind(file.name) === "image") return <FileThumb file={file} className="size-full" />;
  const sheet = <BinaryFileThumb name={af.name} className="size-full" />;
  if (!file || !thumbnailable(file.name) || page === "none") return sheet;
  return (
    <>
      {sheet}
      {/* Over the sheet, so a page that never comes leaves the sheet showing. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/sandbox/files/thumbnail?chatId=${encodeURIComponent(file.chatId ?? "")}&path=${encodeURIComponent(file.path)}`}
        alt=""
        loading="lazy"
        onLoad={() => setPage("ok")}
        onError={() => setPage("none")}
        className={cn("absolute inset-0 size-full bg-white object-cover object-top transition-opacity duration-200 dark:brightness-[.92]", page === "ok" ? "opacity-100" : "opacity-0")}
      />
    </>
  );
}
