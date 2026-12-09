"use client";

import { memo, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, Download, Loader2, MessageCircleQuestion, Rows3, Search } from "lucide-react";
import type { SheetCell, SheetModel } from "@/lib/sheet-model";
import { colLetter, columnNames, isNumericColumn, rowFields, rowPrompt, viewRows, type SheetSort } from "@/lib/sheet-view";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { usePublishSections } from "../reader-sections";
import { cn } from "@/lib/utils";

/**
 * A spreadsheet as a read-only table: a header row when the first row names the
 * columns (else the sheet's letters and row numbers), a sticky first column,
 * merged cells, the file's own column widths, values as the file formats them;
 * search, sort by a column, and a row to ask about. Parsed by SheetJS in a worker
 * (see sheet.worker.ts), so the parser and its half-megabyte stay out of every
 * bundle that does not open a spreadsheet.
 *
 * Rows are windowed by hand rather than with a virtualizer library: every row is
 * one fixed height (a cell shows at most two lines; the whole value is its tooltip
 * and the row sheet, which a desktop reaches too), which reduces windowing to two divisions
 * and a spacer row above and below — the only wrinkle, a merged block whose
 * origin scrolled out of the window, is handled by starting the window there.
 * Merges are drawn only in the sheet's own order: searched or sorted, a block's
 * rows are no longer neighbours, so its value stays in its first cell.
 */

const ROW_H = 44;
const OVERSCAN = 8;
// The px per character a column was sized with (sheet-model.ts): a cell whose text
// may not fit its two lines gets its full value as a tooltip.
const CHAR_PX = 9;
// A parse that is still running after this is a file too big (or too hostile) to
// preview; the worker is terminated and Download offered instead.
const PARSE_TIMEOUT_MS = 20_000;
const PILL =
  "glass pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-meta font-medium text-foreground transition-micro active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:active:scale-100";

type Parsed = { state: "loading" } | { state: "ok"; sheets: SheetModel[] } | { state: "error" | "slow" };

export default function SheetTable({ data, ext, downloadHref, fileName, selectionBar, onAskRow }: {
  data: ArrayBuffer;
  ext: string;
  downloadHref: string;
  fileName: string;
  selectionBar?: React.ReactNode;
  /** Puts a prompt about one row in the composer. Without it there is no ask. */
  onAskRow?: (prompt: string) => void;
}) {
  const t = useTranslations("chat.preview");
  const [parsed, setParsed] = useState<Parsed>({ state: "loading" });
  const [active, setActive] = useState(0);

  useEffect(() => {
    const worker = new Worker(new URL("./sheet.worker.ts", import.meta.url), { type: "module" });
    const done = (p: Parsed) => {
      clearTimeout(timer);
      worker.terminate();
      setParsed(p);
    };
    const timer = setTimeout(() => done({ state: "slow" }), PARSE_TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<{ ok: boolean; sheets?: SheetModel[] }>) =>
      done(e.data.ok && e.data.sheets ? { state: "ok", sheets: e.data.sheets } : { state: "error" });
    worker.onerror = () => done({ state: "error" });
    const copy = data.slice(0);
    worker.postMessage({ bytes: copy, ext }, [copy]);
    return () => {
      clearTimeout(timer);
      worker.terminate();
    };
  }, [data, ext]);

  // The sheets go to the reader's contents chips when a reader is there to draw
  // them; otherwise they stay as tabs under the table.
  const labels = useMemo(() => (parsed.state === "ok" ? parsed.sheets.map((s) => s.name) : null), [parsed]);
  const hosted = usePublishSections(labels, active, setActive);

  const download = (
    <a href={downloadHref} download={fileName} className="inline-flex min-h-11 items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline">
      <Download className="size-3.5" aria-hidden />
      {t("download")}
    </a>
  );

  if (parsed.state === "loading")
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground/40 motion-reduce:animate-none" />
      </div>
    );
  if (parsed.state !== "ok")
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="max-w-xs text-meta text-muted-foreground">{parsed.state === "slow" ? t("sheetTooBig") : t("sheetError")}</p>
        <p className="text-meta">{download}</p>
      </div>
    );

  const sheets = parsed.sheets;
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  const cutRows = sheet.totalRows > sheet.rows.length + (sheet.header ? 1 : 0);
  const cutCols = sheet.totalCols > sheet.widths.length;
  const shownRows = sheet.rows.length + (sheet.header ? 1 : 0);

  return (
    <div className="flex h-full flex-col">
      {/* Keyed by sheet: a tab switch starts at the top-left of the new sheet. */}
      <Grid
        key={active}
        sheet={sheet}
        fileName={fileName}
        selectionBar={selectionBar}
        onAskRow={onAskRow}
        notice={(cutRows || cutCols) && (
          <p className="flex shrink-0 flex-wrap items-center gap-x-3 px-4 text-meta text-muted-foreground">
            <span className="py-2">
              {cutRows && t("sheetCutRows", { shown: shownRows, total: sheet.totalRows })}
              {cutRows && cutCols && " "}
              {cutCols && t("sheetCutCols", { shown: sheet.widths.length, total: sheet.totalCols })}
            </span>
            {download}
          </p>
        )}
      />
      {!hosted && sheets.length > 1 && (
        <div role="tablist" aria-label={t("sheetTabs")} className="flex shrink-0 gap-1 overflow-x-auto border-t bg-card px-2 py-1.5">
          {sheets.map((s, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                "min-h-11 shrink-0 whitespace-nowrap rounded-tile px-3.5 text-meta transition-micro focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                i === active ? "bg-foreground text-background" : "text-muted-foreground hover:bg-fill hover:text-foreground",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Grid({ sheet, fileName, notice, selectionBar, onAskRow }: {
  sheet: SheetModel;
  fileName: string;
  notice: React.ReactNode;
  selectionBar?: React.ReactNode;
  onAskRow?: (prompt: string) => void;
}) {
  const t = useTranslations("chat.preview");
  const isMobile = useIsMobile();
  const id = useId();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [view, setView] = useState({ top: 0, height: 800 });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SheetSort>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [rowOpen, setRowOpen] = useState(false);

  // Searching 5000 rows is a few milliseconds, typing is not allowed to wait on it.
  const q = useDeferredValue(query);
  const order = useMemo(() => viewRows(sheet, q, sort), [sheet, q, sort]);
  const plain = !q.trim() && !sort;
  const names = useMemo(() => columnNames(sheet), [sheet]);
  const numeric = useMemo(() => sheet.widths.map((_, c) => isNumericColumn(sheet.rows, c)), [sheet]);
  const header = !!sheet.header;
  // A header column is at least as wide as its longest word plus the sort arrow, so
  // a label wraps between words and never mid-word (up to a sensible 320px).
  const widths = useMemo(
    () => sheet.widths.map((w, c) => (header ? Math.max(w, Math.min(320, 42 + CHAR_PX * Math.max(...names[c].split(/\s+/).map((x) => x.length)))) : w)),
    [sheet, header, names],
  );
  const numW = header ? 0 : 24 + 8 * String(sheet.rows.length).length;
  const tableW = numW + widths.reduce((a, b) => a + b, 0);
  const n = order.length;
  const pos = sel === null ? -1 : order.indexOf(sel);
  // Only while the selected row is among the rows shown: a search can hide it.
  const rowBar = !isMobile && pos >= 0;

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView((v) => ({ ...v, height: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = scrollerRef.current;
      if (el) setView({ top: el.scrollTop, height: el.clientHeight });
    });
  };

  // Back on a phone closes the row sheet, not the reader under it.
  useBackDismiss(rowOpen, () => setRowOpen(false));

  if (sheet.rows.length === 0 && !header)
    return <p className="flex flex-1 items-center justify-center p-6 text-meta text-muted-foreground">{t("sheetEmpty")}</p>;

  let start = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
  const end = Math.min(n, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);
  if (plain) for (const [r, rs] of sheet.tall) if (r < start && r + rs > start) start = r;

  const activate = (r: number) => {
    if (isMobile) {
      setSel(r);
      setRowOpen(true);
    } else setSel((s) => (s === r ? null : r));
  };
  // Keeps the row at `p` between the sticky header and the bottom (and the ask
  // button floating over it).
  const reveal = (p: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const headH = headRef.current?.offsetHeight ?? ROW_H;
    const y = p * ROW_H;
    const bottom = el.clientHeight - headH - (isMobile ? 0 : 76);
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW_H > el.scrollTop + bottom) el.scrollTop = y + ROW_H - bottom;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget || n === 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    if (step || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const p = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : Math.min(n - 1, Math.max(0, pos < 0 ? 0 : pos + step!));
      setSel(order[p]);
      reveal(p);
    } else if (e.key === " ") {
      e.preventDefault();
      activate(order[Math.max(pos, 0)]);
    } else if (e.key === "Enter") {
      // The whole row, every value in full, on any screen.
      e.preventDefault();
      setSel(order[Math.max(pos, 0)]);
      setRowOpen(true);
    }
  };
  const cycleSort = (c: number) => {
    setSort((s) => (s?.col !== c ? { col: c, dir: "asc" } : s.dir === "asc" ? { col: c, dir: "desc" } : null));
  };
  const ask = (r: number) => {
    // The shape of a quoted file passage (selection-actions.tsx `fileQuotePrompt`):
    // which file, the row as a quote, then room to type.
    onAskRow?.(`${t("rowPromptLead", { name: fileName })}\n> ${rowPrompt(names, sheet.rows[r])}\n\n`);
    setRowOpen(false);
  };

  const sortIcon = (c: number) =>
    sort?.col === c && (sort.dir === "asc" ? <ArrowUp className="size-3.5 shrink-0" aria-hidden /> : <ArrowDown className="size-3.5 shrink-0" aria-hidden />);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {sheet.rows.length > 0 && (
        <div className="flex shrink-0 items-center gap-3 px-3 pb-2 pt-3">
          <label className="relative min-w-0 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
              }}
              onKeyDown={(e) => {
                // Esc empties the search first; only an empty one lets Esc close the reader.
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              aria-label={t("searchTable")}
              placeholder={t("searchTable")}
              className="h-11 w-full rounded-full bg-fill pl-10 pr-4 text-body placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-meta"
            />
          </label>
          <span className="shrink-0 text-meta tabular-nums text-muted-foreground" aria-live="polite">
            {n === sheet.rows.length ? t("rows", { count: n }) : t("rowsOf", { shown: n, total: sheet.rows.length })}
          </span>
        </div>
      )}
      {notice}
      <div ref={scrollerRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-auto overscroll-contain border-t" data-preview-text="">
        {n === 0 && sheet.rows.length > 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-meta text-muted-foreground">{t("noMatches")}</p>
            <button
              type="button"
              onClick={() => setQuery("")}
              className="min-h-11 rounded-full px-4 text-meta font-medium transition-micro hover:bg-fill focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("showAllRows")}
            </button>
          </div>
        ) : (
          <table
            role="grid"
            tabIndex={0}
            aria-label={sheet.name}
            aria-rowcount={n + 1}
            aria-activedescendant={pos >= start && pos < end ? `${id}-${sel}` : undefined}
            onKeyDown={onKeyDown}
            className="group/grid table-fixed border-separate border-spacing-0 text-meta focus-visible:outline-none"
            style={{ width: tableW }}
          >
            <colgroup>
              {!header && <col style={{ width: numW }} />}
              {widths.map((w, c) => <col key={c} style={{ width: w }} />)}
            </colgroup>
            <thead ref={headRef}>
              <tr aria-rowindex={1}>
                {!header && <td aria-hidden className="sticky left-0 top-0 z-[3] border-b border-r border-border bg-fill" />}
                {sheet.widths.map((_, c) => (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={sort?.col === c ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn(
                      "sticky top-0 z-[2] border-b border-r border-border p-0 text-caption font-normal text-muted-foreground",
                      header ? "bg-card" : "bg-fill",
                      header && c === 0 && "left-0 z-[3]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => cycleSort(c)}
                      title={t("sortBy", { column: names[c] })}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-1 px-3 py-1.5 text-left [overflow-wrap:anywhere] transition-micro hover:bg-fill hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        !header ? "justify-center" : numeric[c] && "justify-end text-right",
                        sort?.col === c && "text-foreground",
                      )}
                    >
                      {header ? names[c] : colLetter(c)}
                      {sortIcon(c)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody
              onClick={(e) => {
                const tr = (e.target as Element).closest<HTMLElement>("tr[data-r]");
                if (tr) activate(Number(tr.dataset.r));
              }}
            >
              {start > 0 && <tr aria-hidden style={{ height: start * ROW_H }}><td colSpan={sheet.widths.length + 1} /></tr>}
              {order.slice(start, end).map((r, i) => {
                const p = start + i;
                const row = sheet.rows[r];
                return (
                  <Row
                    key={r}
                    id={`${id}-${r}`}
                    r={r}
                    p={p}
                    row={row}
                    widths={widths}
                    header={header}
                    plain={plain}
                    selected={sel === r}
                    ring={p === Math.max(pos, 0)}
                    // Only a row holding a tall merge depends on where the window ends.
                    cap={plain && row.some((v) => typeof v === "object" && (v?.rs ?? 1) > 1) ? end - p : 0}
                  />
                );
              })}
              {end < n && <tr aria-hidden style={{ height: (n - end) * ROW_H }}><td colSpan={sheet.widths.length + 1} /></tr>}
            </tbody>
          </table>
        )}
        {selectionBar}
      </div>
      {rowBar && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-[4] flex flex-wrap justify-center gap-2 px-3">
          <button type="button" onClick={() => setRowOpen(true)} className={PILL}>
            <Rows3 className="size-4" aria-hidden />
            {t("showRow")}
          </button>
          {onAskRow && (
            <button type="button" onClick={() => sel !== null && ask(sel)} className={PILL}>
              <MessageCircleQuestion className="size-4" aria-hidden />
              {t("askRow")}
            </button>
          )}
        </div>
      )}
      <Sheet open={rowOpen} onOpenChange={setRowOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] gap-0 rounded-t-panel p-0 pb-[max(env(safe-area-inset-bottom),1rem)] sm:mx-auto sm:max-w-lg">
          <div className="flex justify-center pb-1 pt-2.5" aria-hidden>
            <div className="h-[5px] w-9 rounded-full bg-muted-foreground/30" />
          </div>
          <SheetTitle className="px-5 pb-3 pr-16 pt-1 text-body">{t("rowSheet")}</SheetTitle>
          {sel !== null && (
            <dl className="mx-3 min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-menu bg-card">
              {rowFields(names, sheet.rows[sel]).map(([k, v], i) => (
                <div key={i} className="flex min-h-11 items-baseline justify-between gap-4 px-4 py-2.5">
                  <dt className="max-w-[45%] shrink-0 text-muted-foreground [overflow-wrap:anywhere]">{k}</dt>
                  <dd className="text-right tabular-nums [overflow-wrap:anywhere]">{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {onAskRow && sel !== null && (
            <div className="px-3 pt-3">
              <button
                type="button"
                onClick={() => ask(sel)}
                className="h-[52px] w-full rounded-full bg-foreground text-body font-medium text-background transition-micro active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-reduce:active:scale-100"
              >
                {t("askRow")}
              </button>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** One table row. Memoized: a scroll re-renders only the rows entering the
 *  window, not the 200 cells of every row already in it. */
const Row = memo(function Row({ id, r, p, row, widths, header, plain, selected, ring, cap }: {
  id: string;
  r: number;
  p: number;
  row: SheetCell[];
  widths: number[];
  header: boolean;
  plain: boolean;
  selected: boolean;
  ring: boolean;
  cap: number;
}) {
  return (
    <tr
      id={id}
      data-r={r}
      aria-rowindex={p + 2}
      aria-selected={selected}
      style={{ height: ROW_H }}
      className={cn("cursor-pointer", selected ? "[--tint:var(--state-work-surface)]" : "hover:[--tint:var(--fill)]")}
    >
      {!header && (
        <th scope="row" className="sticky left-0 z-[1] select-none border-b border-r border-border bg-fill bg-[image:linear-gradient(var(--tint,transparent),var(--tint,transparent))] px-2 text-right text-caption font-normal tabular-nums text-muted-foreground">
          {r + 1}
        </th>
      )}
      {row.map((v, c) => {
        if (v === null && plain) return null;
        const o = typeof v === "string" ? { v } : (v ?? { v: "" });
        const cs = plain ? o.cs : undefined;
        const rs = plain && o.rs ? Math.min(o.rs, cap) : undefined;
        return (
          <td
            key={c}
            colSpan={cs}
            rowSpan={rs}
            title={o.v.length * CHAR_PX + 24 > 2 * widths[c] * (cs ?? 1) ? o.v : undefined}
            className={cn(
              "border-b border-r border-border/60 bg-card bg-[image:linear-gradient(var(--tint,transparent),var(--tint,transparent))] px-3",
              header && c === 0 && !(cs && cs > 1) && "sticky left-0 z-[1] border-r-border",
              o.n !== undefined && "text-right tabular-nums",
              o.formula && "text-muted-foreground",
              rs && rs > 1 && "align-top pt-3",
              ring && "group-focus-visible/grid:shadow-[inset_0_2px_0_var(--ring),inset_0_-2px_0_var(--ring)]",
            )}
          >
            <div className="line-clamp-2 [overflow-wrap:anywhere]">{o.v}</div>
          </td>
        );
      })}
    </tr>
  );
});
