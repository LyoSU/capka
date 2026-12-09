import { read, SSF, utils, type CellObject, type WorkSheet } from "xlsx";

/**
 * A spreadsheet reduced to what the in-app table draws: formatted text per cell,
 * merges as spans, column widths in pixels. Built in a Web Worker from a file the
 * user (or the agent) put in the workspace, so it is plain data — structured-clone
 * safe — and capped: a preview is for looking, Download is for working.
 */
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLS = 200;
// A column the file gives no width (every CSV column, many generated xlsx) is
// sized to its content: the longest text in the first rows, at the table's 14px
// type, plus the cell padding. A fixed default cut "12500.50" to "12500..." while
// "9800.00" beside it fitted.
const SAMPLE_ROWS = 200;
const CHAR_PX = 9;
const CELL_PAD_PX = 24;

/** A plain string for an ordinary cell; an object only where there is more to say:
 *  `n`, the value of a number (right-aligned, sorted by value); `formula`, a formula
 *  the file keeps no result for, shown as its text and never evaluated; a merge
 *  origin's spans. `null` is a cell a merge covers. */
export type SheetCell = string | { v: string; n?: number; formula?: true; rs?: number; cs?: number } | null;

export type SheetModel = {
  name: string;
  /** The first row's text when it reads as column names (see `detectHeader`);
   *  `rows` then starts below it. */
  header?: string[];
  rows: SheetCell[][];
  /** Pixel width per shown column. Its length is the shown column count. */
  widths: number[];
  /** Merge origins as [row, rowSpan], for windowing: a merged block whose origin
   *  scrolled above the window still has to be drawn from that origin. */
  tall: [number, number][];
  /** The sheet's real size, so a cap can say what it left out. */
  totalRows: number;
  totalCols: number;
};

/** The value of a CSV cell written as a number, in the forms this audience types:
 *  "1 420 000", "12,5", "1,234.56", "−4%". The text stays what is shown; the value
 *  only sorts and aligns. Undefined for what merely looks numeric: an ID or code
 *  with a leading zero ("007"), a date ("01.02.2023", "1.2.2023"), a phone
 *  ("+380 67 123 45 67"), a bare "+5". */
export function parseNumber(text: string): number | undefined {
  const m = /^([-+−]?)([\d   .,]*\d)(%?)$/.exec(text.trim());
  if (!m) return;
  const [, sign, body, pct] = m;
  const dots = body.split(".").length - 1;
  const commas = body.split(",").length - 1;
  // Both marks: the later one is the decimal. One mark once: the decimal ("12,5"
  // in Ukrainian, "12.5" in English). One mark repeated: thousands ("1.234.567").
  const dec = dots && commas ? body[Math.max(body.lastIndexOf("."), body.lastIndexOf(","))] : dots === 1 ? "." : commas === 1 ? "," : "";
  const at = dec ? body.lastIndexOf(dec) : body.length;
  const int = body.slice(0, at);
  const frac = body.slice(at + 1);
  const group = /\D/.exec(int)?.[0];
  if (group ? !int.split(group).every((g, i) => (i ? g.length === 3 : g.length <= 3) && /^\d+$/.test(g)) : !/^\d+$/.test(int)) return;
  if (/^0\d/.test(int) || (dec && !/^\d+$/.test(frac)) || (sign === "+" && !dec && !pct)) return;
  const n = Number(int.replace(/\D/g, "") + (dec ? `.${frac}` : ""));
  return sign === "-" || sign === "−" ? -n : n;
}

/** Whether the first row names the columns: at least two filled cells, every one
 *  plain text that is not a number, no merge in it, and data below it. A wrong
 *  "no" only falls back to the letters view, which is always a true reading. */
export function detectHeader(rows: SheetCell[][]): boolean {
  if (rows.length < 2) return false;
  let filled = 0;
  for (const cell of rows[0]) {
    if (typeof cell !== "string") return false;
    if (cell.trim() === "") continue;
    if (parseNumber(cell) !== undefined) return false;
    filled++;
  }
  return filled >= 2;
}

/** CSV/TSV bytes as text. UTF-8 first; a file that is not valid UTF-8 is far more
 *  likely an Excel export in the Windows Cyrillic code page than anything else this
 *  audience produces, so that is the one fallback. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

/** A cell as the file formats it. SheetJS's formatter throws on a date format
 *  with bare dots ("dd.mm.yyyy", the usual Ukrainian one) and leaves `w` unset,
 *  so such a date showed as its serial (46023). The same format with the dots
 *  escaped formats fine, so that is tried before giving up on the raw value. */
function cellText(cell: CellObject | undefined): string {
  if (!cell) return "";
  if (cell.w != null) return cell.w;
  if (cell.v == null) return "";
  if (typeof cell.v === "number" && typeof cell.z === "string") {
    try {
      return SSF.format(cell.z.replace(/(?<!\\)\./g, "\\."), cell.v);
    } catch {
      // still unparseable: the raw value below
    }
  }
  return String(cell.v);
}

export function parseSheetFile(bytes: Uint8Array, ext: string): SheetModel[] {
  const delimited = ext === "csv" || ext === "tsv";
  const wb = delimited
    // `raw`: a CSV cell is shown as written, not re-read as a date or a number.
    ? read(decodeText(bytes), { type: "string", raw: true, dense: true, sheetRows: MAX_SHEET_ROWS })
    // `cellStyles` is what makes SheetJS read column widths. Formulas are read as
    // text, for the cells the file keeps no result for (openpyxl writes those).
    : read(bytes, { type: "array", dense: true, sheetRows: MAX_SHEET_ROWS, cellStyles: true, cellFormula: true, cellHTML: false });
  return wb.SheetNames.map((name) => sheetModel(name, wb.Sheets[name], delimited));
}

export function sheetModel(name: string, ws: WorkSheet, delimited = false): SheetModel {
  const ref = ws["!ref"];
  if (!ref) return { name, rows: [], widths: [], tall: [], totalRows: 0, totalCols: 0 };
  const range = utils.decode_range(ref);
  // `sheetRows` trims `!ref` to what was read and keeps the real size here.
  const full = utils.decode_range((ws["!fullref"] as string | undefined) ?? ref);
  const totalRows = full.e.r + 1;
  const totalCols = full.e.c + 1;
  // From A1, as a spreadsheet app shows it, so row numbers and letters stay true.
  const nRows = Math.min(range.e.r + 1, MAX_SHEET_ROWS);
  const nCols = Math.min(range.e.c + 1, MAX_SHEET_COLS);
  const data = (ws["!data"] ?? []) as (CellObject | undefined)[][];

  const rows: SheetCell[][] = [];
  for (let r = 0; r < nRows; r++) {
    const src = data[r] ?? [];
    const row: SheetCell[] = new Array(nCols);
    for (let c = 0; c < nCols; c++) {
      const cell = src[c];
      const v = cellText(cell);
      const n = cell?.t === "n" && typeof cell.v === "number" ? cell.v : delimited && v ? parseNumber(v) : undefined;
      row[c] = n !== undefined ? { v, n } : cell?.v == null && cell?.f ? { v: `=${cell.f}`, formula: true } : v;
    }
    rows.push(row);
  }

  const tall: [number, number][] = [];
  for (const m of ws["!merges"] ?? []) {
    const { r, c } = m.s;
    if (r >= nRows || c >= nCols) continue;
    const rs = Math.min(m.e.r, nRows - 1) - r + 1;
    const cs = Math.min(m.e.c, nCols - 1) - c + 1;
    if (rs < 1 || cs < 1 || (rs === 1 && cs === 1)) continue;
    const origin = rows[r][c] ?? "";
    for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs; cc++) rows[rr][cc] = null;
    rows[r][c] = { ...(typeof origin === "string" ? { v: origin } : origin), rs, cs };
    if (rs > 1) tall.push([r, rs]);
  }

  const cols = ws["!cols"] ?? [];
  const widths = Array.from({ length: nCols }, (_, c) => {
    const col = cols[c];
    // A width in Excel's own unit (characters of its default font) at this
    // table's 14px type: SheetJS's own pixels assume a narrower font and cut a
    // date like 01.01.2026 that Excel shows whole.
    const chars = col?.width ?? col?.wch;
    const px = chars != null ? chars * CHAR_PX + 5 : (col?.wpx ?? null);
    if (px != null) return Math.round(Math.min(480, Math.max(44, px)));
    let longest = 0;
    for (let r = 0; r < Math.min(nRows, SAMPLE_ROWS); r++) {
      const cell = rows[r][c];
      // A merged block spans several columns; its text says nothing about this one.
      if (cell === null || (typeof cell === "object" && (cell.cs ?? 1) > 1)) continue;
      longest = Math.max(longest, (typeof cell === "string" ? cell : cell.v).length);
    }
    return Math.round(Math.min(320, Math.max(72, longest * CHAR_PX + CELL_PAD_PX)));
  });

  // Widths are measured with the first row in, so a column fits its own name.
  if (!detectHeader(rows)) return { name, rows, widths, tall, totalRows, totalCols };
  const header = (rows[0] as string[]).map((h) => h.trim());
  return { name, header, rows: rows.slice(1), widths, tall: tall.map(([r, rs]) => [r - 1, rs]), totalRows, totalCols };
}
