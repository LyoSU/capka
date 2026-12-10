"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, RefreshCw, Sparkles } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { extOf, fileKind, previewKind } from "@/lib/file-kinds";
import { formatSize } from "@/lib/constants";
import { useChatDraft } from "../use-chat-draft";
import { downloadUrl, fileQuery, inlineUrl, type PreviewFile } from "../files/file-status";
import { BinaryFileThumb } from "../files/file-thumbs";
import { ImageViewer } from "./image-viewer";
import { HtmlViewer, TextViewer } from "./text-viewers";
import { UnavailableNotice, ViewerLoading, bytesNotice, useFileBytes, type Bytes } from "./load";

// pdf.js and SheetJS are big and only these viewers need them: each loads on the
// first open of its kind, never with the chat.
const PdfDocument = dynamic(() => import("../viewers/pdf-document"), { ssr: false, loading: () => <ViewerLoading /> });
const SheetTable = dynamic(() => import("../viewers/sheet-table"), { ssr: false, loading: () => <ViewerLoading /> });

// Read whole into memory to be drawn here, so capped; past these it is a download.
const MAX_PDF_BYTES = 60 * 1024 * 1024;
const MAX_SHEET_BYTES = 25 * 1024 * 1024;
// LibreOffice on a cold start takes seconds, a big deck tens of them. Past this
// the wait is not a preview any more.
const CONVERT_TIMEOUT_MS = 45_000;

/** Whether a file's viewer scrolls itself (pages, a table, a picture, a page in a
 *  frame, code) rather than lying on the reader's paper as text. */
export function scrollsItself(file: PreviewFile): boolean {
  const kind = previewKind(file.name);
  if (kind === "markdown") return false;
  if (kind === "text") return extOf(file.name) !== "txt";
  return kind !== null;
}

export function Viewer({ file, onClose, onPage, selectionBar, onAsk }: {
  file: PreviewFile;
  onClose: () => void;
  /** Present only when there is more than one file to page between. */
  onPage?: (delta: number) => void;
  /** The highlight-to-quote bar, built by a host that has a composer to fill. */
  selectionBar?: React.ReactNode;
  /** Fills the composer with a question about part of the file (a table row). */
  onAsk?: (prompt: string) => void;
}) {
  const kind = previewKind(file.name);
  if (kind === "image") return <ImageViewer file={file} onPage={onPage} />;
  if (kind === "pdf") return <PdfViewer file={file} selectionBar={selectionBar} />;
  // A document converts in the workspace's sandbox; the shared store has none.
  if (kind === "office" && !file.shared) return <OfficeViewer file={file} selectionBar={selectionBar} />;
  if (kind === "sheet") return <SheetViewer file={file} selectionBar={selectionBar} onAsk={onAsk} />;
  if (kind === "html") return <HtmlViewer file={file} />;
  if (kind === "markdown" || kind === "text") return <TextViewer file={file} markdown={kind === "markdown"} selectionBar={selectionBar} />;
  // No viewer for this format: the pane says so and offers the ways out.
  return <UnsupportedViewer file={file} onClose={onClose} />;
}

/** A PDF, drawn in-app by pdf.js (phones have no viewer of their own to frame). */
function PdfViewer({ file, selectionBar }: { file: PreviewFile; selectionBar?: React.ReactNode }) {
  const bytes = useFileBytes(inlineUrl(file), MAX_PDF_BYTES);
  if (bytes.state === "loading") return <ViewerLoading />;
  if (bytes.state === "ok") return <PdfDocument data={bytes.data} selectionBar={selectionBar} />;
  return <UnavailableNotice state={bytesNotice(bytes)} file={file} />;
}

/**
 * A Word, PowerPoint, OpenDocument or RTF file, converted to PDF in the
 * workspace's sandbox (the pipeline that draws its card keeps the PDF) and shown
 * in the PDF viewer. A failure is a calm sentence and the download; an admin also
 * gets the reason, which the route sends to nobody else.
 */
function OfficeViewer({ file, selectionBar }: { file: PreviewFile; selectionBar?: React.ReactNode }) {
  const t = useTranslations("chat.preview");
  const isAdmin = useIsAdmin();
  const [attempt, setAttempt] = useState(0);
  const bytes = useFileBytes(`/api/sandbox/files/pdf?${fileQuery(file)}&path=${encodeURIComponent(file.path)}`, MAX_PDF_BYTES, CONVERT_TIMEOUT_MS, attempt);

  if (bytes.state === "ok") return <PdfDocument data={bytes.data} selectionBar={selectionBar} />;
  if (bytes.state === "failed" && bytes.status === 404) return <UnavailableNotice state="gone" />;
  if (bytes.state === "loading")
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <BinaryFileThumb name={file.name} className="paper-sheen size-24 rounded-menu" />
        <p className="text-ui text-muted-foreground" role="status">{t("preparing")}</p>
      </div>
    );
  // 503 (no running sandbox, another conversion holding it) and a timeout are
  // worth another try; a document LibreOffice cannot open is not.
  const retry = bytes.state === "failed" && (bytes.status === 0 || bytes.status >= 500);
  const reason = bytes.state === "failed" ? bytes.reason : undefined;
  return (
    <Fallback file={file} text={retry ? t("officeRetry") : t("officeFailed")} note={isAdmin && reason ? t("adminReason", { reason }) : undefined}>
      {retry && (
        <Button variant="fill" onClick={() => setAttempt((a) => a + 1)}>
          <RefreshCw />
          {t("tryAgain")}
        </Button>
      )}
    </Fallback>
  );
}

/** A spreadsheet (xlsx, xls, ods, csv, tsv) as a table, parsed in the browser. */
/** A table held in memory (a reply's markdown table, as CSV) opens the same way. */
function SheetViewer({ file, selectionBar, onAsk }: { file: PreviewFile; selectionBar?: React.ReactNode; onAsk?: (prompt: string) => void }) {
  const mem = useMemo(() => (file.text != null ? new TextEncoder().encode(file.text).buffer : null), [file.text]);
  const fetched = useFileBytes(mem ? null : inlineUrl(file), MAX_SHEET_BYTES);
  const bytes: Bytes = mem ? { state: "ok", data: mem } : fetched;
  if (bytes.state === "loading") return <ViewerLoading />;
  if (bytes.state === "ok")
    return <SheetTable data={bytes.data} ext={extOf(file.name)} downloadHref={downloadUrl(file)} fileName={file.name} selectionBar={selectionBar} onAsk={onAsk} />;
  return <UnavailableNotice state={bytesNotice(bytes)} file={file} />;
}

/**
 * A format with no viewer (zip, video, audio, a document in the shared store).
 * The sandbox can usually produce a version that does open here, so the second
 * way out fills the message box — never a silent conversion — and the person
 * presses send themselves.
 */
function UnsupportedViewer({ file, onClose }: { file: PreviewFile; onClose: () => void }) {
  const t = useTranslations("chat.preview");
  const locale = useLocale();
  const { labelKey } = fileKind(file.name);
  const [size, setSize] = useState<number | null>(null);
  const { setDraft } = useChatDraft(file.chatId ?? "");
  // Header-only probe for the size: worth knowing before downloading.
  useEffect(() => {
    let alive = true;
    void fetch(inlineUrl(file))
      .then(async (res) => {
        await res.body?.cancel().catch(() => {});
        const len = Number(res.headers.get("Content-Length") || 0);
        if (alive && len > 0) setSize(len);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [file]);

  return (
    <Fallback file={file} text={t("noPreview")} note={`${t(`kind.${labelKey}`)}${size !== null ? ` · ${formatSize(size, locale)}` : ""} — ${t("noPreviewHint")}`}>
      {file.chatId && (
        <Button
          variant="fill"
          onClick={() => {
            // Appended, never overwriting a half-typed message.
            setDraft((cur) => (cur.trim() ? `${cur.trim()}\n\n` : "") + t("askConvertPrompt", { name: file.name }));
            onClose();
            toast.success(t("askConvertDone"));
          }}
        >
          <Sparkles />
          {t("askConvert")}
        </Button>
      )}
    </Fallback>
  );
}

function Fallback({ file, text, note, children }: { file: PreviewFile; text: string; note?: string; children?: React.ReactNode }) {
  const t = useTranslations("chat.preview");
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <BinaryFileThumb name={file.name} className="size-24 rounded-menu" />
      <p className="max-w-sm text-ui font-medium">{text}</p>
      {note && <p className="max-w-sm text-meta text-muted-foreground">{note}</p>}
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <a href={downloadUrl(file)} download={file.name} className={buttonVariants()}>
          <Download />
          {t("download")}
        </a>
        {children}
      </div>
    </div>
  );
}
