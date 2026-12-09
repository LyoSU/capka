"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, ImageOff } from "lucide-react";
import { extOf, fileKind, previewKind, splitFileName, thumbnailable } from "@/lib/file-kinds";
import { formatSize } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { fileQuery, inlineUrl, useFileStatus, type PreviewFile } from "./file-status";
import { usePreview } from "./preview-context";

/**
 * A file card: a fixed-height well with the file's picture, and a caption row
 * beneath it (type glyph, name, one muted line) inside the same card — the
 * Drive / Quick Look shape. One layout shared by the composer, chat history, the
 * AI's delivered files and the files panel, so a file looks the same everywhere.
 * The thumb is a slot — callers pass a sandbox FileThumb or a local object-URL
 * preview (for files not yet uploaded).
 */
export function FileTile({
  thumb, name, folder, size, onClick, href, download, overlay, meta, className,
}: {
  thumb: React.ReactNode;
  name: string;
  /** Captions a folder as a folder (its glyph and "Folder" line). */
  folder?: boolean;
  /** Bytes, when known, for the muted line under the name. */
  size?: number;
  onClick?: () => void;
  href?: string;
  download?: string;
  /** Appended to the muted line under the name (the `+N −M` of a written file).
   *  Part of the control, so it is announced with the tile. */
  meta?: React.ReactNode;
  /** Corner action over the thumbnail (e.g. a remove button in the composer).
   *  Stays OUTSIDE the tile's own control — it is usually a button itself, and a
   *  button inside a button is invalid and unreachable by keyboard. */
  overlay?: React.ReactNode;
  /** Outer width. Defaults to the fixed card the wrapping rows want; a grid
   *  passes `w-full` so the track decides instead. */
  className?: string;
}) {
  const t = useTranslations("chat.preview");
  const locale = useLocale();
  const { Icon, labelKey } = fileKind(name, folder);
  const { head, tail } = splitFileName(name);
  // The filename lives INSIDE the control, which is what gives the control its
  // accessible name — every thumbnail is `alt=""` or `aria-hidden`. It is said
  // once, whole, from the sr-only copy: the visible one is two spans for the
  // middle ellipsis and could be read as two words.
  const body = (
    <>
      <span className="relative block h-[76px] w-full overflow-hidden bg-fill">{thumb}</span>
      <span className="flex items-center gap-2 px-2.5 py-1.5">
        <Icon aria-hidden className={cn("size-4 shrink-0", folder ? "text-muted-foreground" : tintOf(name))} />
        <span className="min-w-0 flex-1">
          <span className="sr-only">{name}</span>
          {/* Middle truncation: the head takes the ellipsis and the extension
              always shows, so `report_v1.docx` and `report_v2.docx` differ. */}
          <span aria-hidden className="flex text-meta leading-5 text-foreground">
            <span className="truncate">{head}</span>
            <span className="shrink-0 whitespace-pre">{tail}</span>
          </span>
          <span className="block truncate text-caption leading-4 text-muted-foreground tabular-nums">
            {/* The size when a listing gave it, else what the file is — never
                both, which does not fit a two-across panel. */}
            {size !== undefined ? formatSize(size, locale) : t(`kind.${labelKey}`)}
            {meta}
          </span>
        </span>
      </span>
    </>
  );
  const control = cn(
    "flex w-full flex-col overflow-hidden rounded-inner bg-card text-left shadow-paper outline-none",
    "transition-[translate,scale,box-shadow] duration-140 ease-strong focus-visible:ring-2 focus-visible:ring-ring",
    (href || onClick) && "cursor-pointer hover:-translate-y-px hover:shadow-float active:scale-[0.98]",
  );

  return (
    <div className={cn("group/tile relative", className ?? "w-[168px] shrink-0")}>
      {href ? (
        <a href={href} download={download} title={name} className={control}>{body}</a>
      ) : onClick ? (
        <button type="button" onClick={onClick} title={name} className={control}>{body}</button>
      ) : (
        <span className={control}>{body}</span>
      )}
      {overlay}
    </div>
  );
}

/** The caption glyph's colour: by type only, so a row of files sorts itself at a
 *  glance — sheets green, documents blue, PDFs red, decks orange, the rest muted. */
export function tintOf(name: string): string {
  const ext = extOf(name);
  if (["xlsx", "xls", "ods", "csv", "tsv"].includes(ext)) return "text-emerald-600 dark:text-emerald-400";
  if (["docx", "doc", "odt", "rtf"].includes(ext)) return "text-blue-600 dark:text-blue-400";
  if (ext === "pdf") return "text-red-600 dark:text-red-400";
  if (["pptx", "ppt", "odp", "key"].includes(ext)) return "text-orange-600 dark:text-orange-400";
  return "text-muted-foreground";
}

/**
 * A sandbox-backed file tile: real thumbnail, Quick Look on click (paging
 * through `viewable`), download fallback for non-previewable kinds. For files
 * addressable on the controller by chatId + path.
 */
export function SandboxFileTile({
  file, viewable, overlay, meta, size, verify, live, className,
}: {
  file: PreviewFile;
  /** The set to page through with ←/→. Need not contain `file` — see below. */
  viewable: PreviewFile[];
  overlay?: React.ReactNode;
  /** Forwarded to FileTile: the line under the name. */
  meta?: React.ReactNode;
  /** Forwarded to FileTile: bytes, when the caller has a listing. */
  size?: number;
  /** Forwarded to FileTile: `w-full` inside a grid, otherwise the fixed square. */
  className?: string;
  /** Probe existence and grey the tile out if the file isn't there — for the
   *  AI's referenced artifacts (a named path may never have been created). Off
   *  for user attachments, which always exist. */
  verify?: boolean;
  /** While the reply still streams, stay optimistic — don't flash "missing". */
  live?: boolean;
}) {
  const { open } = usePreview();
  const tw = useTranslations("chat.workspace");
  const status = useFileStatus(file, !!verify && !live);
  if (status === "gone") {
    // A phantom artifact: the model named this file but it isn't in the
    // workspace. Show a muted, non-clickable tile rather than a dead link.
    return (
      <span title={tw("notCreated")} className="opacity-60">
        <FileTile thumb={<MissingThumb className="h-full w-full" />} name={file.name} overlay={overlay} className={className} />
      </span>
    );
  }

  // Every file opens Quick Look, including formats with no viewer — those land on
  // the "can't show this" pane (see the Viewer dispatcher). Previously a
  // non-previewable tile was a bare `<a download>`, so clicking a .xlsx in the grid
  // started an unannounced download while the same file in the list view did
  // nothing at all.
  //
  // `viewable` may legitimately not contain this file — message.tsx builds it from
  // previewable kinds only — and findIndex would then return -1, which the provider
  // clamps to 0 and opens a DIFFERENT file than the one clicked. So fall back to a
  // set of one rather than requiring every call site to widen its list.
  const at = viewable.findIndex((v) => v.path === file.path);
  return (
    <FileTile
      thumb={<FileThumb file={file} className="h-full w-full" />}
      name={file.name}
      size={size}
      overlay={overlay}
      meta={meta}
      className={className}
      onClick={() => open(at >= 0 ? viewable : [file], Math.max(at, 0))}
    />
  );
}

/**
 * The visual tile for a file: a real image thumbnail, a peek of text content,
 * or the typed icon — the macOS-Finder feel, decided once here so every file
 * surface looks the same. `className` sets the size and rounding.
 */
export function FileThumb({ file, className }: { file: PreviewFile; className?: string }) {
  const kind = previewKind(file.name);

  if (kind === "image") return <ImageThumb file={file} className={className} />;
  // Office documents and PDFs: their first page, rendered in the sandbox, over the
  // typed sheet that stays as the fallback (no running sandbox, a failed render).
  if (!file.shared && thumbnailable(file.name)) return <DocThumb key={file.path} file={file} className={className} />;
  // Everything that is not an image: the typed sheet with its extension on a
  // badge. A .csv used to get a different tile from a .xlsx sitting next to it
  // — the csv rendered the first 600 characters of itself at 4px, which at tile
  // size is grey noise, and put a network read behind every tile in the grid to
  // fetch it. Two files whose names differ and whose contents differ looked
  // like the same smudge; the sheet at least says CSV.
  return <BinaryFileThumb name={file.name} className={className} />;
}

// At most two page renders in flight from this page: each can hold a connection
// for seconds while LibreOffice works, and HTTP/1.1 gives a page six in total.
const THUMB_RETRY_MS = [5_000, 15_000, 30_000];
let thumbSlots = 2;
const thumbWaiters: (() => void)[] = [];
export function takeThumbSlot(): Promise<void> {
  if (thumbSlots > 0) {
    thumbSlots--;
    return Promise.resolve();
  }
  return new Promise((resolve) => thumbWaiters.push(resolve));
}
export function giveThumbSlot() {
  const next = thumbWaiters.shift();
  if (next) next();
  else thumbSlots++;
}

/** First page of a document as its tile, asked for only once the tile is near
 *  the viewport. Drawn as a sheet of paper peeking out of the well — fit to the
 *  page width, top of the page, the bottom fading into the well — so it reads as
 *  "a document", not as text to squint at. A sheet shows its top-left cells with
 *  the right edge fading too; a deck shows its whole first slide. Until the
 *  picture lands (a cold LibreOffice takes seconds) the paper is blank with the
 *  type glyph on it and a slow sheen; if it never lands, the glyph stays. */
function DocThumb({ file, className }: { file: PreviewFile; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const holding = useRef(false);
  const [src, setSrc] = useState<string | null>(null);
  const [shown, setShown] = useState<"loading" | "ok" | "failed">("loading");
  // A first message in a new chat asks before the sandbox exists (the route answers
  // 204). The tile shows its typed icon meanwhile and asks again a few times, later
  // each time, so the page lands once the turn has started the sandbox.
  const [attempt, setAttempt] = useState(0);
  const url = `/api/sandbox/files/thumbnail?${fileQuery(file)}&path=${encodeURIComponent(file.path)}${attempt ? `&r=${attempt}` : ""}`;
  const ext = extOf(file.name);
  const slide = ["pptx", "ppt", "odp"].includes(ext);
  const sheet = ["xlsx", "xls", "ods"].includes(ext);
  const { Icon } = fileKind(file.name);

  const release = useCallback(() => {
    if (!holding.current) return;
    holding.current = false;
    giveThumbSlot();
  }, []);

  useEffect(() => {
    const delay = THUMB_RETRY_MS[attempt];
    if (shown !== "failed" || delay === undefined) return;
    const timer = setTimeout(() => {
      setSrc(null);
      setShown("loading");
      setAttempt(attempt + 1);
    }, delay);
    return () => clearTimeout(timer);
  }, [shown, attempt]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let cancelled = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        io.disconnect();
        void takeThumbSlot().then(() => {
          holding.current = true;
          if (cancelled) release();
          else setSrc(url);
        });
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      cancelled = true;
      io.disconnect();
      release();
    };
  }, [url, release]);

  return (
    <div ref={boxRef} className={cn("relative overflow-hidden", className)}>
      {/* No picture (yet): the same typed tile the other kinds get, not a blank sheet. */}
      {shown === "failed" ? <BinaryFileThumb name={file.name} className="absolute inset-0" /> : (
      <div
        className={cn(
          "absolute overflow-hidden bg-card shadow-paper",
          // A slide is a whole object, centred; a page is cut by the well's floor.
          slide ? "inset-x-0 top-2.5 mx-auto aspect-video h-[56px] rounded-mark" : "inset-x-2.5 top-2.5 -bottom-px rounded-t-mark",
          // A sheet goes on to the right as well: its edge fades into the well.
          sheet && "[mask-image:linear-gradient(to_right,#000_80%,transparent)]",
          shown === "loading" && "paper-sheen",
        )}
      >
        <Icon aria-hidden className={cn("absolute left-1/2 size-6 -translate-x-1/2 opacity-60", slide ? "top-1/2 -translate-y-1/2" : "top-4", tintOf(file.name))} />
        {src && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            onLoad={() => { release(); setShown("ok"); }}
            onError={() => { release(); setShown("failed"); }}
            className={cn(
              "absolute inset-0 h-full w-full bg-white transition-opacity duration-200 ease-out dark:brightness-[.92]",
              slide ? "object-contain" : sheet ? "object-cover object-left-top" : "object-cover object-top",
              shown === "ok" ? "opacity-100" : "opacity-0",
            )}
          />
        )}
      </div>
      )}
      {/* The floor of the well: the page slides under it rather than ending. */}
      {!slide && shown !== "failed" && <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-fill to-transparent" />}
    </div>
  );
}

/** The thumbnail for a referenced file that isn't in the workspace — a muted
 *  warning glyph, so a phantom artifact reads as "not here" at a glance. */
function MissingThumb({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center justify-center bg-fill/20", className)}>
      <AlertTriangle className="h-1/3 w-1/3 text-muted-foreground/30" aria-hidden />
    </div>
  );
}

/**
 * The thumbnail for a file with no in-app preview: a folded-corner sheet tinted
 * in the file type's accent color, with the extension on a badge — the
 * macOS/Drive look. All-SVG so the same glyph stays crisp from a 36px row to an
 * 88px tile. Shared by the chat tiles, the composer, and the workspace panel.
 */
export function BinaryFileThumb({ name, className }: { name: string; className?: string }) {
  const { color, badge } = fileKind(name);
  const ext = (extOf(name) || "file").slice(0, 4).toUpperCase();
  // Longer extensions get a smaller label so it never spills past the badge.
  const fontSize = ext.length <= 2 ? 10 : ext.length === 3 ? 8 : 6.5;
  return (
    <div className={cn("flex items-center justify-center bg-fill/30", className)}>
      <svg viewBox="0 0 40 48" fill="none" aria-hidden className={cn("h-[68%] w-auto", color)}>
        {/* sheet */}
        <path
          d="M9.5 3.5H25L33 11.5V42a2.5 2.5 0 0 1-2.5 2.5h-21A2.5 2.5 0 0 1 7 42V6a2.5 2.5 0 0 1 2.5-2.5Z"
          fill="currentColor" fillOpacity="0.12"
          stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" strokeLinejoin="round"
        />
        {/* folded corner */}
        <path d="M25 3.5 33 11.5h-5.5A2.5 2.5 0 0 1 25 9V3.5Z" fill="currentColor" fillOpacity="0.3" />
        {/* Extension badge. Filled from `badge`, not from the sheet's
            `currentColor`: this rect is the one place the accent carries WHITE
            text, and the accent's own step is ~3.4:1 behind white — legible
            enough for a glyph, not for a word. */}
        <rect x="3.5" y="25" width="26" height="13" rx="3" className={badge} />
        <text
          x="16.5" y="31.6" textAnchor="middle" dominantBaseline="central"
          fontSize={fontSize} fontWeight="700" letterSpacing="0.4" fill="#fff"
        >
          {ext}
        </text>
      </svg>
    </div>
  );
}

/**
 * Image thumbnail with a graceful fallback. A bare <img> renders the browser's
 * broken-image glyph when the file is gone or the controller is down; instead we
 * catch the load error and show a neutral "image unavailable" placeholder. The
 * full reason (gone vs temporary) is surfaced in Quick Look — see ImageViewer.
 */
function ImageThumb({ file, className }: { file: PreviewFile; className?: string }) {
  const [failed, setFailed] = useState(false);

  if (failed)
    return (
      <div className={cn("flex items-center justify-center bg-fill/30", className)}>
        <ImageOff className="h-1/3 w-1/3 text-muted-foreground/30" aria-hidden />
      </div>
    );

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={inlineUrl(file)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn("object-cover", className)}
    />
  );
}
