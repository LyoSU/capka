"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { Button, IconButton, buttonVariants } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ReaderSectionsProvider, useReaderSections, type ReaderSections } from "../reader-sections";
import { downloadUrl, type PreviewFile } from "../files/file-status";
import { Viewer, scrollsItself } from "./viewer";

/**
 * The reader: ONE surface with one glass bar floating over its top edge —
 * the document's sections as chips (or its name), paging through the reply's
 * files, download, and the way out. Everything lies on the one paper surface and
 * passes under the bar as it scrolls: text, tables, pictures, and a PDF's or an
 * office document's pages, which are that paper continued — never a framed page
 * inside a white panel. The same sheet docked beside the conversation and
 * full-window.
 */
export function Reader({ files, index, onIndex, onClose, closeLabel, extra, phone, title, selectionBar, onAsk, className }: {
  files: PreviewFile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  closeLabel: string;
  /** Controls before Download (full-window / back to the column). */
  extra?: React.ReactNode;
  /** The phone's shape: a round back at the start, the sections on their own row. */
  phone?: boolean;
  /** The element the file name is, so a dialog can make it its title. */
  title?: React.ElementType;
  selectionBar?: (fileName: string) => React.ReactNode;
  onAsk?: (prompt: string) => void;
  className?: string;
}) {
  const file = files[index];
  const many = files.length > 1;
  const go = useCallback((delta: number) => onIndex((index + delta + files.length) % files.length), [index, files.length, onIndex]);

  // The arrows page through the set, the way Quick Look does — unless a text field
  // or a zoomed picture has them.
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? "")) return;
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many, go]);

  // The bar's height is the paper's top margin: measured, because on a phone the
  // sections take a second row.
  const barRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(76);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTop(el.offsetTop + el.offsetHeight + 12));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const own = scrollsItself(file);
  return (
    <div className={cn("relative h-full min-h-0 overflow-hidden bg-card", className)} style={{ "--reader-top": `${top}px` } as React.CSSProperties}>
      <ReaderSectionsProvider>
        <div ref={barRef} className="absolute inset-x-2.5 top-[calc(10px+env(safe-area-inset-top))] z-20">
          <Bar file={file} index={index} count={files.length} go={go} onClose={onClose} closeLabel={closeLabel} extra={extra} phone={phone} title={title} />
        </div>
        <div aria-hidden className="edge-fade-t z-10" style={{ "--edge": "var(--card)", height: top } as React.CSSProperties} />
        {/* Keyed by path, so switching files remounts the viewer cleanly. */}
        <div key={file.path} className={own ? "absolute inset-x-0 bottom-0" : "h-full overflow-y-auto overscroll-contain"} style={own ? { top } : { paddingTop: top }}>
          <Viewer file={file} onClose={onClose} onPage={many ? go : undefined} selectionBar={selectionBar?.(file.name)} onAsk={onAsk} />
        </div>
      </ReaderSectionsProvider>
    </div>
  );
}

function Bar({ file, index, count, go, onClose, closeLabel, extra, phone, title: Title = "p" }: {
  file: PreviewFile;
  index: number;
  count: number;
  go: (delta: number) => void;
  onClose: () => void;
  closeLabel: string;
  extra?: React.ReactNode;
  phone?: boolean;
  title?: React.ElementType;
}) {
  const t = useTranslations("chat.preview");
  const sections = useReaderSections();
  // The document's name as its title, as the card in the conversation shows it:
  // without the extension, cut at the end; the full file name is the tooltip.
  const dot = file.name.lastIndexOf(".");
  const name = (
    <Title className="min-w-0 flex-1 truncate px-3 text-ui font-semibold" title={file.name}>
      {dot > 0 ? file.name.slice(0, dot) : file.name}
    </Title>
  );
  const paging = count > 1 && (
    <>
      <span className="shrink-0 px-1 text-caption tabular-nums text-muted-foreground">{index + 1}/{count}</span>
      <IconButton label={t("prev")} size="icon-dense" onClick={() => go(-1)}><ChevronLeft /></IconButton>
      <IconButton label={t("next")} size="icon-dense" onClick={() => go(1)}><ChevronRight /></IconButton>
    </>
  );
  const download = (
    <Hint label={t("download")}>
      <a href={downloadUrl(file)} download={file.name} aria-label={t("download")} className={buttonVariants({ variant: phone ? "glass" : "ghost", size: "icon" })}>
        <Download />
      </a>
    </Hint>
  );

  // On a phone a document with sections says its name once, as its own title:
  // the bar keeps the sections (and the paging, when there is a set). The chips
  // row is solid, so the text passing under it never shows between the chips.
  if (phone)
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <IconButton label={closeLabel} variant="glass" onClick={onClose}><ChevronLeft /></IconButton>
          {sections && !paging ? (
            <>
              <Title className="sr-only">{file.name}</Title>
              <Chips {...sections} className="flex-1 rounded-full bg-popover p-1 shadow-float" />
            </>
          ) : (
            <div className={cn("glass flex min-h-control min-w-0 items-center rounded-full pr-1", sections ? "ml-auto pl-1" : "flex-1")}>
              {sections ? <Title className="sr-only">{file.name}</Title> : name}
              {paging}
            </div>
          )}
          {download}
        </div>
        {sections && paging && <Chips {...sections} className="rounded-bar bg-popover p-1 shadow-float" />}
      </div>
    );

  return (
    <div className="glass flex min-h-bar items-center gap-0.5 rounded-bar p-1">
      {sections ? (
        <>
          <Title className="sr-only">{file.name}</Title>
          <Chips {...sections} className="mr-2 flex-1" />
        </>
      ) : (
        name
      )}
      {paging}
      {extra}
      {download}
      <IconButton label={closeLabel} onClick={onClose}><X /></IconButton>
    </div>
  );
}

/** A document's sections as chips; the one being read is solid and kept in view.
 *  A long label ends in an ellipsis (the whole of it is the tooltip), and the row
 *  scrolls sideways, fading at whichever edge it continues past, so a chip is never
 *  cut hard against the controls. */
function Chips({ labels, current, go, className }: ReaderSections & { className?: string }) {
  const t = useTranslations("chat.preview");
  const nav = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = nav.current;
    if (el) setEdges({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  }, []);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [measure, labels]);
  useEffect(() => {
    const el = nav.current;
    const chip = el?.children[current] as HTMLElement | undefined;
    if (!el || !chip) return;
    const right = chip.offsetLeft + chip.offsetWidth + 24 - el.clientWidth;
    if (chip.offsetLeft < el.scrollLeft || right > chip.offsetLeft) el.scrollLeft = chip.offsetLeft;
    else if (right > el.scrollLeft) el.scrollLeft = right;
  }, [current]);
  return (
    <nav
      ref={nav}
      aria-label={t("contents")}
      onScroll={measure}
      className={cn("flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none]", className)}
      // The fade clears fully half a rem short of the edge, so no sliver of a label stands against the controls.
      style={edges.start || edges.end ? { maskImage: `linear-gradient(to right, ${edges.start ? "transparent 0.5rem, #000 3.5rem" : "#000"}, ${edges.end ? "#000 calc(100% - 3.5rem), transparent calc(100% - 0.5rem)" : "#000"})` } : undefined}
    >
      {labels.map((label, i) => (
        <Button
          key={i}
          variant="ghost"
          size="dense"
          aria-current={i === current ? "true" : undefined}
          onClick={() => go(i)}
          title={label}
          className="h-control max-w-56 shrink-0 text-muted-foreground aria-current:bg-primary aria-current:text-primary-foreground"
        >
          <span className="min-w-0 truncate">{label}</span>
        </Button>
      ))}
    </nav>
  );
}
