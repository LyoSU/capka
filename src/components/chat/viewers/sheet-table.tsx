"use client";

import { memo, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, Rows3, Search, X } from "lucide-react";
import type { SheetCell, SheetModel } from "@/lib/sheet-model";
import { cellNumber, cellText, columnInfo, columnNames, colLetter, localNumber, ownTotalsRow, rowFields, rowPrompt, viewRows, type ColumnInfo, type SheetSort } from "@/lib/sheet-view";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { usePublishSections } from "../reader-sections";
import { ViewerLoading } from "../reader/load";
import { cn } from "@/lib/utils";

/**
 * A spreadsheet as a wide read-only table: a summary line (its size, whether the
 * first row names the columns) with questions to ask about it, horizontal rules
 * only, numbers re-set in the reader's locale with the file's decimals (a percent
 * column coloured by sign), inline bars on the first amount column, and a totals
 * row pinned to the foot — the sheet's own, or one computed for the columns that
 * add up (see columnInfo) and labelled as computed. A row is picked to ask about
 * it; the bar that holds it takes its own room below the table, never over rows. Parsed by SheetJS in a worker (sheet.worker.ts).
 *
 * Rows are windowed by hand: every row is one fixed height, which reduces windowing
 * to two divisions and a spacer row above and below. A merged block whose origin
 * scrolled out of the window starts the window there. Merges are drawn only in the
 * sheet's own order: searched or sorted, a block's rows are no longer neighbours.
 */

const ROW_H = 44;
const OVERSCAN = 8;
// Columns are windowed too past this many (a 200-column export), by this margin in px.
const WIDE_COLS = 30;
const OVERSCAN_PX = 400;
// The px per character columns were sized with (sheet-model.ts): a cell whose text
// may not fit gets its full value as a tooltip.
const CHAR_PX = 9;
// A parse still running after this is a file too big (or too hostile) to preview.
const PARSE_TIMEOUT_MS = 20_000;

type Parsed = { state: "loading" } | { state: "ok"; sheets: SheetModel[] } | { state: "error" | "slow" };

export default function SheetTable({ data, ext, downloadHref, fileName, selectionBar, onAsk }: {
  data: ArrayBuffer;
  ext: string;
  downloadHref: string;
  fileName: string;
  selectionBar?: React.ReactNode;
  /** Puts a prompt in the composer. Without it there is nothing to ask in. */
  onAsk?: (prompt: string) => void;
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

  // The sheets are the reader's section chips; without a reader, tabs under the table.
  const labels = useMemo(() => (parsed.state === "ok" ? parsed.sheets.map((s) => s.name) : null), [parsed]);
  const hosted = usePublishSections(labels, active, setActive);

  if (parsed.state === "loading") return <ViewerLoading />;
  if (parsed.state !== "ok")
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="max-w-xs text-ui text-muted-foreground">{parsed.state === "slow" ? t("sheetTooBig") : t("sheetError")}</p>
        <a href={downloadHref} download={fileName} className="text-ui font-medium text-state-work underline-offset-2 hover:underline">{t("download")}</a>
      </div>
    );

  const sheets = parsed.sheets;
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  return (
    <div className="flex h-full flex-col">
      {/* Keyed by sheet: a tab switch starts at the top-left of the new sheet. */}
      <Grid key={active} sheet={sheet} fileName={fileName} downloadHref={downloadHref} selectionBar={selectionBar} onAsk={onAsk} />
      {!hosted && sheets.length > 1 && (
        <Segmented
          label={t("sheetTabs")}
          value={String(active)}
          onChange={(k) => setActive(Number(k))}
          options={sheets.map((s, i) => ({ key: String(i), label: s.name }))}
          className="m-3 shrink-0 self-start"
        />
      )}
    </div>
  );
}

function Grid({ sheet, fileName, downloadHref, selectionBar, onAsk }: {
  sheet: SheetModel;
  fileName: string;
  downloadHref: string;
  selectionBar?: React.ReactNode;
  onAsk?: (prompt: string) => void;
}) {
  const t = useTranslations("chat.preview");
  const locale = useLocale();
  const isMobile = useIsMobile();
  const id = useId();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, height: 800, width: 1200 });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SheetSort>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [rowOpen, setRowOpen] = useState(false);

  const header = !!sheet.header;
  const names = useMemo(() => columnNames(sheet), [sheet]);
  const totalsRow = useMemo(() => ownTotalsRow(sheet), [sheet]);
  const info = useMemo(() => columnInfo(sheet, totalsRow), [sheet, totalsRow]);
  // Searching 5000 rows is a few milliseconds; typing is not allowed to wait on it.
  const q = useDeferredValue(query);
  const order = useMemo(() => viewRows(sheet, q, sort).filter((r) => r !== totalsRow), [sheet, q, sort, totalsRow]);
  const plain = !q.trim() && !sort;
  const dataRows = sheet.rows.length - (totalsRow === null ? 0 : 1);
  // Bars on the first amount column, where every value is zero or more.
  const barCol = header ? info.findIndex((c) => c.sum && c.min >= 0 && c.max > 0) : -1;
  const computed = header && totalsRow === null && dataRows > 1 && info.some((c) => c.total !== null);
  const show = (cell: SheetCell, c: number) => (typeof cell === "object" && cell?.n !== undefined ? cellNumber(cell, locale, info[c].group) : cellText(cell));
  // A header column is at least as wide as its longest word plus the sort arrow;
  // the first also fits the computed totals' label, which never wraps.
  const totalLabel = computed ? t("totalComputed") : "";
  const labelW = totalLabel ? Math.min(176, 28 + 8.5 * totalLabel.length) : 0;
  // A number column fits its longest number as shown (re-set in the locale, so
  // "1004000" grows to "1 004 000") and its total: a number is never cut or wrapped.
  // A text column fits its longest value up to 220px (a note keeps wrapping), so a label
  // never wraps when a sort brings its longest value up ("Менеджер 186"). Measured
  // over the data set, never the order: sorting leaves every width where it was.
  const natural = useMemo(
    () =>
      sheet.widths.map((w, c) => {
        const col = info[c];
        let len = col.numeric && col.total !== null ? localNumber(col.total, locale, col.frac, { group: col.group }).length : 0;
        for (const row of sheet.rows.slice(0, 2000)) {
          const cell = row[c];
          if (typeof cell === "object" && cell?.n !== undefined) len = Math.max(len, cellNumber(cell, locale, col.group).length);
          else if (!col.numeric && !(typeof cell === "object" && (cell?.cs ?? 1) > 1)) len = Math.max(len, cellText(cell).length);
        }
        const need = col.numeric ? 30 + CHAR_PX * len : Math.min(220, 30 + CHAR_PX * len);
        const head = header ? Math.min(320, 42 + CHAR_PX * Math.max(...names[c].split(/\s+/).map((x) => x.length))) : 0;
        return Math.max(w, need, head, c === 0 ? labelW : 0);
      }),
    [sheet, header, names, info, locale, labelW],
  );
  const numW = header ? 0 : 24 + 8 * String(sheet.rows.length).length;
  // A phone (PhoneTable) shows the pinned first column, narrowed, and only the
  // columns that fit whole — widened to meet the screen's edge, so the next one
  // starts just past it, under the fade. Sideways, the columns snap by their end:
  // at rest the edge is always between two columns, never through a number.
  const widths = useMemo(() => {
    if (!isMobile || !header) return natural;
    const out = [...natural];
    out[0] = Math.min(out[0], 136);
    let x = out[0];
    let k = 1;
    while (k < out.length && x + out[k] <= view.width) x += out[k++];
    if (k > 1 && k < out.length) for (let c = 1; c < k; c++) out[c] += (view.width - x) / (k - 1);
    return out;
  }, [natural, isMobile, header, view.width]);
  // A merge across columns would lose its origin to the window, so a sheet with
  // one is drawn whole; exports that wide rarely merge.
  const windowCols = useMemo(
    () => sheet.widths.length > WIDE_COLS && !sheet.rows.some((row) => row.some((v) => typeof v === "object" && (v?.cs ?? 1) > 1)),
    [sheet],
  );
  const tableW = numW + widths.reduce((a, b) => a + b, 0);
  // The columns drawn: every one, or the pinned first plus those near the view,
  // with the rest standing in as one empty spanning cell on each side. Memoized
  // so a vertical scroll leaves the rows' props, and so the rows, as they were.
  const cols = useMemo(() => {
    const out: (number | { skip: number })[] = [];
    const pin = header ? 1 : 0;
    let [c0, c1] = [0, widths.length];
    if (windowCols) {
      let x = numW;
      c0 = c1 = widths.length;
      for (let c = 0; c < widths.length; c++) {
        if (c0 === widths.length && x + widths[c] > view.left - OVERSCAN_PX) c0 = c;
        if (x > view.left + view.width + OVERSCAN_PX) {
          c1 = c;
          break;
        }
        x += widths[c];
      }
    }
    for (let c = 0; c < pin; c++) out.push(c);
    c0 = Math.max(c0, pin);
    if (c0 > pin) out.push({ skip: c0 - pin });
    for (let c = c0; c < c1; c++) out.push(c);
    if (c1 < widths.length) out.push({ skip: widths.length - c1 });
    return out;
  }, [header, widths, windowCols, numW, view.left, view.width]);

  const n = order.length;
  const pos = sel === null ? -1 : order.indexOf(sel);
  const picked = !isMobile && pos >= 0;

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView((v) => ({ ...v, height: el.clientHeight, width: el.clientWidth })));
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
      if (el) setView({ top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, width: el.clientWidth });
    });
  };

  // Back on a phone closes the row sheet, not the reader under it.
  useBackDismiss(rowOpen, () => setRowOpen(false));

  if (sheet.rows.length === 0 && !header)
    return <p className="flex flex-1 items-center justify-center p-6 text-ui text-muted-foreground">{t("sheetEmpty")}</p>;

  let start = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
  const end = Math.min(n, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);
  if (plain) for (const [r, rs] of sheet.tall) if (r < start && r + rs > start) start = r;

  const activate = (r: number) => {
    if (isMobile) {
      setSel(r);
      setRowOpen(true);
    } else setSel((s) => (s === r ? null : r));
  };
  // Keeps the row at `p` between the sticky header and the pinned totals.
  const reveal = (p: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const headH = headRef.current?.offsetHeight ?? ROW_H;
    const y = p * ROW_H;
    const bottom = el.clientHeight - headH - (totalsRow !== null || computed ? ROW_H : 0);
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
      e.preventDefault();
      setSel(order[Math.max(pos, 0)]);
      setRowOpen(true);
    }
  };
  const cycleSort = (c: number) => setSort((s) => (s?.col !== c ? { col: c, dir: "asc" } : s.dir === "asc" ? { col: c, dir: "desc" } : null));
  // The shape of a quoted file passage (selection-actions.tsx): which file, the row
  // as a quote, then room to type.
  const askRow = (r: number) => {
    onAsk?.(`${t("rowPromptLead", { name: fileName })}\n> ${rowPrompt(names, sheet.rows[r])}\n\n`);
    setRowOpen(false);
  };
  const rowName = (r: number) => cellText(sheet.rows[r][0]).trim() || t("rowNumber", { n: r + 1 });

  // The questions a table invites before anyone has picked a row.
  const firstNumber = info.findIndex((c) => c.numeric);
  const asks = onAsk && dataRows > 0
    ? [
        { label: t("askSummarize"), prompt: t("askSummarizePrompt", { name: fileName }) },
        ...(header && firstNumber >= 0
          ? [{ label: t("askColumn", { column: names[firstNumber] }), prompt: t("askColumnPrompt", { name: fileName, column: names[firstNumber] }) }]
          : []),
      ]
    : [];
  const cutRows = sheet.totalRows > sheet.rows.length + (header ? 1 : 0);
  const cutCols = sheet.totalCols > sheet.widths.length;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-3.5 pb-3">
        {sheet.rows.length > 0 && (
          <label className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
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
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              aria-label={t("searchTable")}
              placeholder={t("searchTable")}
              className="h-control w-full rounded-full bg-fill pl-10 pr-4 text-body outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        )}
        <p className="order-first w-full text-meta text-muted-foreground" aria-live="polite">
          <span className="font-semibold text-foreground">
            {n === dataRows ? t("rows", { count: n }) : t("rowsOf", { shown: n, total: dataRows })}
            {" × "}
            {t("columns", { count: sheet.widths.length })}
          </span>
          {" · "}
          {header ? t("headerFound") : t("headerNone")}
          {(cutRows || cutCols) && (
            <>
              {" · "}
              {cutRows ? t("sheetCutRows", { shown: sheet.rows.length, total: sheet.totalRows }) : t("sheetCutCols", { shown: sheet.widths.length, total: sheet.totalCols })}{" "}
              <a href={downloadHref} download={fileName} className="font-medium text-state-work underline-offset-2 hover:underline">{t("download")}</a>
            </>
          )}
        </p>
        {/* One line of questions; on a phone it scrolls sideways rather than stacking. */}
        {asks.length > 0 && (
          <div className="scroll-fade-e flex min-w-0 gap-2 overflow-x-auto [scrollbar-width:none] max-sm:-mx-3.5 max-sm:w-[calc(100%+1.75rem)] max-sm:px-3.5">
            {asks.map((a) => (
              <Button key={a.label} variant="fill" size="dense" className="shrink-0" onClick={() => onAsk?.(a.prompt)}>
                {a.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* A wide sheet fades at the edge it continues past, never a clipped stub. */}
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className={cn("relative min-h-0 flex-1 overflow-auto overscroll-contain", isMobile && header && "snap-x snap-mandatory")}
        // On a phone the edge is a column boundary, so the fade stays inside the cell padding.
        // On a wide screen the edge cuts through text: the last 1rem is fully clear, so no
        // glyph stands at the panel's edge and reads as clipped rather than fading.
        style={view.left + view.width < tableW - 1 ? { maskImage: `linear-gradient(to left, ${isMobile && header ? "transparent, #000 0.875rem" : "transparent 1rem, #000 6rem"})` } : undefined}
        data-preview-text=""
      >
        {n === 0 && sheet.rows.length > 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-ui font-semibold">{t("noMatches")}</p>
            <Button variant="fill" onClick={() => setQuery("")}>{t("showAllRows")}</Button>
          </div>
        ) : (
          <table
            role="grid"
            tabIndex={0}
            aria-label={sheet.name}
            aria-rowcount={n + 1}
            aria-activedescendant={pos >= start && pos < end ? `${id}-${sel}` : undefined}
            onKeyDown={onKeyDown}
            className="group/grid min-w-full table-fixed border-separate border-spacing-0 text-ui focus-visible:outline-none"
            style={{ width: tableW }}
          >
            <colgroup>
              {!header && <col style={{ width: numW }} />}
              {widths.map((w, c) => <col key={c} style={{ width: w }} />)}
            </colgroup>
            <thead ref={headRef}>
              <tr aria-rowindex={1}>
                {!header && <td aria-hidden className="sticky left-0 top-0 z-[3] border-b border-border bg-card" />}
                {cols.map((c, i) => typeof c === "object" ? <th key={`s${i}`} aria-hidden colSpan={c.skip} className="sticky top-0 z-[2] border-b border-border bg-card" /> : (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={sort?.col === c ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("sticky top-0 z-[2] border-b border-border bg-card p-0 font-normal", header && c === 0 ? "left-0 z-[3] border-r" : "snap-end")}
                  >
                    <Button
                      variant="ghost"
                      size="dense"
                      onClick={() => cycleSort(c)}
                      title={t("sortBy", { column: names[c] })}
                      className={cn(
                        "w-full gap-1 whitespace-normal rounded-none px-3.5 text-caption font-medium text-muted-foreground [overflow-wrap:anywhere]",
                        !header ? "justify-center" : info[c].numeric ? "justify-end text-right" : "justify-start text-left",
                        sort?.col === c && "text-foreground",
                      )}
                    >
                      {header ? names[c] : colLetter(c)}
                      {sort?.col === c && (sort.dir === "asc" ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden />)}
                    </Button>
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
                    cols={cols}
                    locale={locale}
                    header={header}
                    plain={plain}
                    info={info}
                    barCol={barCol}
                    selected={sel === r}
                    ring={p === Math.max(pos, 0)}
                    // Only a row holding a tall merge depends on where the window ends.
                    cap={plain && row.some((v) => typeof v === "object" && (v?.rs ?? 1) > 1) ? end - p : 0}
                  />
                );
              })}
              {end < n && <tr aria-hidden style={{ height: (n - end) * ROW_H }}><td colSpan={sheet.widths.length + 1} /></tr>}
            </tbody>
            {(totalsRow !== null || computed) && (
              <tfoot>
                <tr>
                  {!header && <td className="sticky bottom-0 left-0 z-[3] border-t border-border bg-card" />}
                  {cols.map((c, i) => {
                    if (typeof c === "object") return <td key={`s${i}`} aria-hidden colSpan={c.skip} className="sticky bottom-0 z-[2] border-t border-border bg-card" />;
                    const col = info[c];
                    const text = totalsRow !== null ? show(sheet.rows[totalsRow][c], c) : c === 0 ? t("totalComputed") : col.total !== null ? localNumber(col.total, locale, col.frac, { group: col.group }) : "";
                    return (
                      <td
                        key={c}
                        className={cn(
                          "sticky bottom-0 z-[2] h-11 truncate border-t border-border bg-card px-3.5 font-semibold",
                          // On a phone the pinned column is narrow: the computed label takes two short lines.
                          c === 0 && (isMobile && totalsRow === null ? "whitespace-normal text-caption" : "overflow-visible whitespace-nowrap"),
                          c === 0 && "left-0 z-[3] border-r",
                          col.numeric && "text-right tabular-nums",
                          c === 0 && totalsRow === null && "font-medium text-muted-foreground",
                        )}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        )}
        {selectionBar}
      </div>

      {/* The picked row, and what to do with it — in its own room under the table, so
          no row and not the totals ever sit beneath it. */}
      {picked && sel !== null && (
        <div className="glass mx-3.5 mb-3.5 mt-2 flex shrink-0 flex-wrap items-center gap-2 rounded-bar p-1.5">
          <Button variant="fill" className="min-w-0 max-w-xs bg-state-work-surface text-state-work hover:bg-state-work-surface" onClick={() => setSel(null)} aria-label={t("unpickRow")}>
            <span className="truncate">{rowName(sel)}</span>
            <X className="size-4" />
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" onClick={() => setRowOpen(true)}>
            <Rows3 />
            {t("showRow")}
          </Button>
          {onAsk && <Button onClick={() => askRow(sel)}>{t("askRow")}</Button>}
        </div>
      )}

      <Sheet open={rowOpen} onOpenChange={setRowOpen}>
        <SheetContent side="bottom" showCloseButton className="gap-3 px-4 sm:mx-auto sm:max-w-lg">
          <SheetTitle className="px-1">{sel !== null ? rowName(sel) : t("rowSheet")}</SheetTitle>
          {sel !== null && (
            <dl className="min-h-0 flex-1 overflow-y-auto rounded-card bg-card px-3.5 shadow-paper">
              {rowFields(names, sheet.rows[sel], show).map(([k, v], i) => (
                <div key={i} className="flex min-h-control items-baseline justify-between gap-4 border-b border-border py-2.5 last:border-b-0">
                  <dt className="max-w-[45%] shrink-0 text-body text-muted-foreground [overflow-wrap:anywhere]">{k}</dt>
                  <dd className="text-right text-body font-medium tabular-nums [overflow-wrap:anywhere]">{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {onAsk && sel !== null && (
            <Button className="h-bar w-full text-body" onClick={() => askRow(sel)}>
              {t("askRow")}
            </Button>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** One table row. Memoized: a scroll re-renders only the rows entering the window. */
const Row = memo(function Row({ id, r, p, row, widths, cols, locale, header, plain, info, barCol, selected, ring, cap }: {
  id: string;
  locale: string;
  r: number;
  p: number;
  row: SheetCell[];
  widths: number[];
  cols: (number | { skip: number })[];
  header: boolean;
  plain: boolean;
  info: ColumnInfo[];
  barCol: number;
  selected: boolean;
  ring: boolean;
  cap: number;
}) {
  // On the pinned cells the tint is an image over the paper, so they stay opaque.
  const tint = "linear-gradient(var(--tint,transparent),var(--tint,transparent))";
  return (
    <tr
      id={id}
      data-r={r}
      aria-rowindex={p + 2}
      aria-selected={selected}
      style={{ height: ROW_H }}
      className={cn("cursor-pointer bg-(--tint)", selected ? "[--tint:var(--state-work-surface)]" : "hover:[--tint:var(--fill)]")}
    >
      {!header && (
        <th scope="row" className="sticky left-0 z-[1] select-none border-b border-border bg-card px-2 text-right text-caption font-normal tabular-nums text-faint" style={{ backgroundImage: tint }}>
          {r + 1}
        </th>
      )}
      {cols.map((c, i) => {
        if (typeof c === "object") return <td key={`s${i}`} aria-hidden colSpan={c.skip} className="border-b border-border" />;
        const v = row[c];
        if (v === null && plain) return null;
        const o = typeof v === "string" ? { v } : (v ?? { v: "" });
        const cs = plain ? o.cs : undefined;
        const rs = plain && o.rs ? Math.min(o.rs, cap) : undefined;
        const col = info[c];
        const bar = c === barCol && o.n !== undefined ? Math.round((o.n / col.max) * 100) : null;
        // Only the pinned first column needs to be opaque; the row's own background
        // shows through every other cell, so most cells paint nothing at all.
        const sticky = header && c === 0 && !(cs && cs > 1);
        return (
          <td
            key={c}
            colSpan={cs}
            rowSpan={rs}
            // The source text, where the cell may cut it or shows it re-set.
            title={o.n !== undefined || o.v.length * CHAR_PX + 24 > (sticky ? 1 : 2) * widths[c] * (cs ?? 1) ? o.v : undefined}
            style={
              sticky
                ? { backgroundImage: tint }
                : bar !== null
                  ? { backgroundImage: `linear-gradient(90deg, var(--state-work-surface) ${bar}%, transparent 0)`, backgroundSize: "100% 20px", backgroundRepeat: "no-repeat", backgroundPosition: "0 50%" }
                  : undefined
            }
            className={cn(
              "border-b border-border px-3.5",
              sticky && "sticky left-0 z-[1] border-r bg-card font-medium",
              o.n !== undefined && "text-right tabular-nums",
              col?.percent && o.n !== undefined && (o.n < 0 ? "text-state-err" : o.n > 0 && "text-state-done"),
              o.formula && "text-muted-foreground",
              rs && rs > 1 && "align-top pt-3",
              ring && "group-focus-visible/grid:shadow-[inset_0_2px_0_var(--ring),inset_0_-2px_0_var(--ring)]",
            )}
          >
            {o.n !== undefined ? (
              <div className="whitespace-nowrap">{cellNumber(o, locale, col.group)}</div>
            ) : (
              <div className={sticky ? "truncate" : "line-clamp-2 [overflow-wrap:anywhere]"}>{o.v}</div>
            )}
          </td>
        );
      })}
    </tr>
  );
});
