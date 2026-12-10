"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Copy } from "lucide-react";
import { IconButton } from "@/components/ui/button";
import { previewSrcDoc } from "@/lib/chat/html-preview";
import { extOf } from "@/lib/file-kinds";
import { columnMark, readNumber } from "@/lib/sheet-view";
import { copyToClipboard } from "@/lib/clipboard";
import { Markdown } from "../markdown";
import { usePublishSections } from "../reader-sections";
import type { PreviewFile } from "../files/file-status";
import { UnavailableNotice, ViewerLoading, useFileText } from "./load";

/** An HTML file as a page. The source is a tab away ("open in a new tab" serves it
 *  as text), so the reader shows only the page. */
export function HtmlViewer({ file }: { file: PreviewFile }) {
  const loaded = useFileText(file);

  if (loaded.state === "loading")
    return <ViewerLoading />;
  if (loaded.state !== "ok") return <UnavailableNotice state={loaded.state} file={file} />;

  return (
    // Scripts run, in an opaque origin (no allow-same-origin): they cannot reach
    // our cookies, storage or this window. previewSrcDoc's policy stops them
    // connecting anywhere, submitting a form or framing a page. No popups either:
    // a window the frame opens is a top-level page, so a navigation in it to this
    // app carries the person's session cookie — a way to make requests as them.
    // srcDoc sidesteps the download route's script-blocking CSP, which applies to
    // navigations, not to text we fetched and inject here.
    <iframe
      title={file.name}
      srcDoc={previewSrcDoc(loaded.text)}
      sandbox="allow-scripts"
      className="block h-full w-full border-0 bg-white"
    />
  );
}

export function TextViewer({ file, markdown, selectionBar }: {
  file: PreviewFile;
  markdown: boolean;
  selectionBar?: React.ReactNode;
}) {
  const loaded = useFileText(file);

  if (loaded.state === "loading")
    return <ViewerLoading />;
  if (loaded.state !== "ok") return <UnavailableNotice state={loaded.state} file={file} />;

  // `data-preview-text` is the mark the highlight-to-quote bar reads, written
  // literally the way `data-answer` is on a reply's prose — the selector that
  // pairs with it lives with the bar, in selection-actions.tsx.
  if (markdown) return <MarkdownDocument text={loaded.text} title={file.name.replace(/\.[^.]+$/, "")} selectionBar={selectionBar} />;
  // Plain text is a document, not code: the reader's type, wrapped, no gutter.
  if (extOf(file.name) === "txt")
    return (
      <div className="chat-prose doc-prose whitespace-pre-wrap px-6 pb-16 md:px-10" data-preview-text="">
        {loaded.text}
        {selectionBar}
      </div>
    );
  return (
    <div className="h-full" data-preview-text="">
      <CodeViewer name={file.name} text={loaded.text} />
      {selectionBar}
    </div>
  );
}

/**
 * A Markdown document at reading size (Reader): a large title — the document's own
 * h1, else its name — then its h2 sections as the reader's contents chips, with
 * "Overview" for what comes before the first. Streamdown renders in stages (plugins
 * load asynchronously), so the headings are read again whenever the rendered tree
 * changes, a beat after it settles; the same pass marks each table's number
 * columns, which then sit on one line, right-aligned. The current section is the
 * last one scrolled past the bar.
 */
function MarkdownDocument({ text, title, selectionBar }: { text: string; title: string; selectionBar?: React.ReactNode }) {
  const t = useTranslations("chat.preview");
  const ref = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const [heads, setHeads] = useState<{ els: HTMLElement[]; labels: string[] | null }>({ els: [], labels: null });
  const [current, setCurrent] = useState(0);
  const overview = t("overview");
  // The name stands in as the title only when the text has none of its own.
  const lines = text.split("\n");
  const named = !lines.some((l) => /^#\s+\S/.test(l)) && lines.find((l) => /^#{2,4}\s+\S/.test(l))?.replace(/^#+\s+/, "").replace(/[*_`]/g, "").trim() !== title;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      markNumbers(el);
      const all = (sel: string) => [...el.querySelectorAll<HTMLElement>(sel)].filter((h) => h.textContent?.trim());
      let els = all("h2");
      if (els.length === 0) els = all("h1").slice(1);
      els.forEach((h, i) => (h.id = `${prefix}h${i}`));
      // What stands before the first section (the title, a lead) is a section too.
      if (els.length && els[0] !== el.querySelector("h1, h2, h3, p, ul, ol, table, pre, blockquote")) els = [el, ...els];
      const labels = els.map((h) => (h === el ? overview : h.textContent!.trim()));
      setHeads((prev) => (prev.labels?.join("\n") === labels.join("\n") && prev.els.every((h, i) => h === els[i]) ? prev : { els, labels: labels.length ? labels : null }));
    };
    const mo = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(read, 120);
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    read();
    return () => {
      mo.disconnect();
      clearTimeout(timer);
    };
  }, [prefix, overview]);

  useEffect(() => {
    const scroller = ref.current?.parentElement;
    if (!scroller || heads.els.length === 0) return;
    let frame = 0;
    const track = () => {
      frame = 0;
      // Past the bar; at the very end, the last heading on screen — a short
      // closing section can never reach the line. Only once actually scrolled:
      // a document that fits on screen sits at its end and its start at once,
      // and the tab must name what is at the top.
      const box = scroller.getBoundingClientRect();
      const end = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const line = end ? box.bottom : box.top + parseFloat(getComputedStyle(scroller).paddingTop) + 12;
      let at = 0;
      heads.els.forEach((h, i) => {
        if (h.getBoundingClientRect().top <= line) at = i;
      });
      setCurrent(at);
    };
    const onScroll = () => (frame ||= requestAnimationFrame(track));
    scroller.addEventListener("scroll", onScroll, { passive: true });
    track();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [heads]);

  const go = useCallback(
    (i: number) => {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // The reader's own scroller, never scrollIntoView: that also scrolls every
      // clipped ancestor, the conversation's row among them.
      const h = heads.els[i];
      const scroller = ref.current?.parentElement;
      if (!h || !scroller) return;
      const top = h === ref.current ? 0 : h.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - parseFloat(getComputedStyle(scroller).paddingTop);
      scroller.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
    },
    [heads],
  );
  usePublishSections(heads.labels, current, go);

  return (
    <div ref={ref} className="chat-prose doc-prose px-6 pb-16 pt-4 md:px-10" data-preview-text="">
      {named && <h1>{title}</h1>}
      <Markdown>{text}</Markdown>
      {selectionBar}
    </div>
  );
}

/** Marks the cells of each table column whose every filled body cell is a number
 *  (see readNumber; an ambiguous "1,234" keeps a column text unless the column's
 *  own cells settle the mark) with `data-num`, and a percent's sign with
 *  `data-sign`. Display only. */
function markNumbers(root: HTMLElement) {
  for (const table of root.querySelectorAll("table")) {
    const rows = [...table.rows];
    const body = rows.slice(1);
    const cols = Math.max(0, ...rows.map((r) => r.cells.length));
    for (let c = 1; c < cols; c++) {
      const texts = body.map((r) => r.cells[c]?.textContent?.trim() ?? "").filter(Boolean);
      const mark = columnMark(texts);
      const nums = texts.map((x) => readNumber(x, mark));
      if (!texts.length || nums.some((n) => !n)) continue;
      const pct = nums.every((n) => n!.pct);
      for (const r of rows) {
        const cell = r.cells[c];
        if (!cell) continue;
        cell.dataset.num = "";
        const n = pct && r !== rows[0] ? readNumber(cell.textContent?.trim() ?? "", mark)?.n : undefined;
        if (n) cell.dataset.sign = n > 0 ? "+" : "-";
      }
    }
  }
}

// Lazy, shared Shiki highlighter import — same off-critical-path trick markdown.tsx
// uses for its plugins, so the chat bundle stays small until the viewer opens.
let highlightPromise: Promise<(code: string, lang: string) => Promise<string>> | null = null;
function loadHighlighter() {
  highlightPromise ??= import("shiki").then((shiki) => (code: string, lang: string) =>
    shiki.codeToHtml(code, {
      lang,
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: "light",
    }).catch(() =>
      // Unknown grammar → fall back to plain text rather than throwing.
      shiki.codeToHtml(code, {
        lang: "text",
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: "light",
      }),
    ),
  );
  return highlightPromise;
}

function CodeViewer({ name, text }: { name: string; text: string }) {
  const t = useTranslations("chat.preview");
  const [html, setHtml] = useState<string | null>(null);
  const lang = extOf(name) || "text";

  const selectAllCode = (element: HTMLDivElement) => {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const codeViewerProps = {
    tabIndex: 0,
    role: "region",
    "aria-label": t("codeViewer"),
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      // A plain div never receives keyboard events. Focus it on interaction so
      // Ctrl/Cmd+A operates on the open file, not on the page behind the dialog.
      event.currentTarget.focus({ preventScroll: true });
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selectAllCode(event.currentTarget);
      }
    },
  };

  useEffect(() => {
    let alive = true;
    loadHighlighter()
      .then((hl) => hl(text, lang))
      .then((h) => alive && setHtml(h))
      .catch(() => alive && setHtml(null));
    return () => {
      alive = false;
    };
  }, [text, lang]);

  return (
    // The copy button sits OUTSIDE the scrolling element on purpose — inside it,
    // it would scroll away from a long file, which is exactly when it's wanted.
    <div className="relative h-full">
      <CopyButton text={text} />
      {html === null ? (
        // Until Shiki arrives (or if it fails), show the raw text — never a blank pane.
        <div {...codeViewerProps} className="ql-plain h-full overflow-auto p-4 text-caption leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <pre>{text}</pre>
        </div>
      ) : (
        // Safe: this HTML is produced by Shiki, which HTML-escapes the file's text
        // before wrapping it in <span> tags — the markup is generated, not
        // user-authored (same pattern Streamdown already uses to render code in
        // chat). No raw file HTML is ever interpreted, so no sanitizer is needed.
        // eslint-disable-next-line react/no-danger -- `html` is Shiki output: Shiki HTML-escapes the file text before wrapping it in <span>s, so no raw file HTML is ever interpreted (see note above).
        <div {...codeViewerProps} className="ql-code h-full overflow-auto text-caption leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}

/**
 * Copy the whole open file.
 *
 * Markdown rendered in this same overlay gives every fenced block its own copy
 * button, so a three-line snippet quoted inside a README could be copied while
 * the 400-line source file it came from could not. Ctrl/Cmd+A works, but only
 * once you know the pane takes focus first.
 */
function CopyButton({ text }: { text: string }) {
  const t = useTranslations("chat.preview");
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(id);
  }, [done]);
  return (
    <IconButton
      label={done ? t("copied") : t("copy")}
      variant="glass"
      className="absolute right-3 top-3 z-10"
      onClick={() => void copyToClipboard(text).then((ok) => ok && setDone(true))}
    >
      {done ? <Check className="text-state-done" /> : <Copy />}
    </IconButton>
  );
}
