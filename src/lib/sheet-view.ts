import type { SheetCell, SheetModel } from "./sheet-model";

/** What the table shows of a sheet: the rows a search keeps, in a column's order.
 *  Pure, so the viewer stays a renderer and the rules are tested here. */

export type SheetSort = { col: number; dir: "asc" | "desc" } | null;

export function colLetter(c: number): string {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export const cellText = (cell: SheetCell): string => (cell == null ? "" : typeof cell === "string" ? cell : cell.v);

/** The column names a person reads: the header row's, else the sheet's letters. */
export function columnNames(sheet: SheetModel): string[] {
  return sheet.widths.map((_, c) => sheet.header?.[c] || colLetter(c));
}

/** A column sorts by value when every filled cell in it is a number. */
export function isNumericColumn(rows: SheetCell[][], c: number): boolean {
  let any = false;
  for (const row of rows) {
    const cell = row[c];
    if (cellText(cell) === "") continue;
    if (typeof cell !== "object" || cell?.n === undefined) return false;
    any = true;
  }
  return any;
}

// Each row's text, lowercased once per sheet rather than once per keystroke.
// Keyed by the sheet object, so it goes when the sheet does.
const haystacks = new WeakMap<SheetModel, string[]>();
const collator = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });

/** Indices into `sheet.rows`: those containing `query` (case-insensitive, any
 *  script), ordered by `sort` — stable, with empty cells last either way. */
export function viewRows(sheet: SheetModel, query: string, sort: SheetSort): number[] {
  const q = query.trim().toLocaleLowerCase("uk");
  let out = sheet.rows.map((_, i) => i);
  if (q) {
    let hay = haystacks.get(sheet);
    if (!hay) haystacks.set(sheet, (hay = sheet.rows.map((row) => row.map(cellText).join("\n").toLocaleLowerCase("uk"))));
    out = out.filter((i) => hay[i].includes(q));
  }
  if (!sort) return out;
  const numeric = isNumericColumn(sheet.rows, sort.col);
  const keys = sheet.rows.map((row) => {
    const cell = row[sort.col];
    if (numeric) return typeof cell === "object" ? cell?.n : undefined;
    return cellText(cell).trim() || undefined;
  });
  const sign = sort.dir === "asc" ? 1 : -1;
  return out.sort((a, b) => {
    const x = keys[a];
    const y = keys[b];
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
    return sign * (numeric ? (x as number) - (y as number) : collator.compare(x as string, y as string));
  });
}

/** A row's filled cells, each with its column's name. */
export function rowFields(names: string[], row: SheetCell[], show: (cell: SheetCell, c: number) => string = cellText): [string, string][] {
  return names.flatMap((name, c) => {
    const v = show(row[c], c).trim();
    return v ? [[name, v] as [string, string]] : [];
  });
}

const PROMPT_MAX = 1500;

/** A row as one line for the composer: "Column: value; …", clamped so a 200-column
 *  row does not become the whole message. One line, so it quotes as one. */
export function rowPrompt(names: string[], row: SheetCell[]): string {
  const s = rowFields(names, row).map(([k, v]) => `${k}: ${v}`).join("; ").replace(/\s+/g, " ");
  return s.length > PROMPT_MAX ? `${s.slice(0, PROMPT_MAX - 1)}…` : s;
}

// Ukrainian (and Russian) "total" labels, escaped — Cyrillic lives in messages/*.json only — then English.
const TOTAL_LABEL = /^(\u0440\u0430\u0437\u043e\u043c|\u0432\u0441\u044c\u043e\u0433\u043e|\u0443\u0441\u044c\u043e\u0433\u043e|\u043f\u0456\u0434\u0441\u0443\u043c\u043e\u043a|\u0438\u0442\u043e\u0433\u043e|\u0432\u0441\u0435\u0433\u043e|total|totals|grand total|sum)(?=$|[\s:.,])/i;

/** What a numeric column is, read only from its cells' own text and its header:
 *  `percent` when every number is written with "%" (nothing is inferred from a bare
 *  value); `sum` only for a column whose header names an amount or a count and
 *  nothing per-unit, running, relative or itself a total — a wrong total is worse
 *  than none, so an unnamed column, a rate, a price, a change, a balance, a running
 *  total, an id or a year is never added up; `group` is whether
 *  thousands are grouped (never in a year or a code); `frac` the most decimals the
 *  file shows, for the computed total. */
export type ColumnInfo = { numeric: boolean; percent: boolean; sum: boolean; group: boolean; frac: number; min: number; max: number; total: number | null };

// Header words, matched as word prefixes, escaped (Cyrillic lives in messages/*.json only).
const SUM_WORDS = "\u0441\u0443\u043c \u0432\u0438\u0440\u0443\u0447\u043a \u043f\u0440\u043e\u0434\u0430\u0436 \u0434\u043e\u0445\u0456\u0434 \u0434\u043e\u0445\u043e\u0434 \u0432\u0438\u0442\u0440\u0430\u0442 \u0432\u0438\u0434\u0430\u0442 \u043a\u0456\u043b\u044c\u043a \u0437\u0430\u043c\u043e\u0432\u043b\u0435\u043d \u043e\u0431\u0441\u044f\u0433 \u0431\u044e\u0434\u0436\u0435\u0442 \u043e\u043f\u043b\u0430\u0442 \u043f\u043b\u0430\u0442\u0456\u0436 \u043f\u043b\u0430\u0442\u0435\u0436 \u043f\u0440\u0438\u0431\u0443\u0442 \u043f\u043e\u0434\u0430\u0442\u043a \u043f\u043e\u0434\u0430\u0442\u043e\u043a \u0437\u0430\u0440\u043f\u043b\u0430\u0442 \u0432\u0430\u0440\u0442\u0456\u0441\u0442 \u043d\u0430\u0434\u0445\u043e\u0434\u0436\u0435\u043d \u0441\u043e\u0431\u0456\u0432\u0430\u0440\u0442\u0456\u0441\u0442 \u043d\u0430\u0440\u0430\u0445\u043e\u0432\u0430\u043d \u043f\u0440\u0435\u043c\u0456 \u0437\u0430\u0431\u043e\u0440\u0433\u043e\u0432\u0430\u043d \u0433\u043e\u0434\u0438\u043d \u0448\u0442\u0443\u043a amount revenue sales income cost expense spend spent qty quantity count orders units volume budget payment profit tax salary fee hours".split(" ");
const NO_SUM_WORDS = "\u0441\u0435\u0440\u0435\u0434\u043d avg average mean median \u0446\u0456\u043d \u0446\u0435\u043d price rate \u0441\u0442\u0430\u0432\u043a \u043a\u0443\u0440\u0441 \u0432\u0456\u0434\u0441\u043e\u0442 percent pct \u0447\u0430\u0441\u0442\u043a share \u0437\u043c\u0456\u043d change delta \u0440\u0456\u0441\u0442 growth \u043f\u0440\u0438\u0440\u0456\u0441\u0442 ratio \u043a\u043e\u0435\u0444 \u0440\u0435\u0439\u0442\u0438\u043d\u0433 rating score \u0431\u0430\u043b \u0447\u0435\u043a margin \u043c\u0430\u0440\u0436 per \u0434\u0430\u0442 date \u043c\u0456\u0441\u044f\u0446 month \u0432\u0456\u043a age total subtotal sum running cumul balanc yoy mom qoq \u03b4 \u0440\u0430\u0437\u043e\u043c \u043f\u0456\u0434\u0441\u0443\u043c \u0432\u0441\u044c\u043e\u0433\u043e \u0443\u0441\u044c\u043e\u0433\u043e \u043d\u0430\u043a\u043e\u043f\u0438\u0447 \u0437\u0430\u043b\u0438\u0448 \u0431\u0430\u043b\u0430\u043d\u0441 \u0441\u0430\u043b\u044c\u0434\u043e".split(" ");
const NO_GROUP_WORDS = "\u0440\u0456\u043a \u0440\u043e\u043a year id \u043a\u043e\u0434 code \u043d\u043e\u043c\u0435\u0440 no \u0442\u0435\u043b\u0435\u0444\u043e\u043d phone \u0456\u043d\u0434\u0435\u043a\u0441 index zip".split(" ");
const hits = (name: string, stems: string[]) =>
  name.toLocaleLowerCase("uk").split(/[^\p{L}\p{N}]+/u).some((w) => w && stems.some((s) => w.startsWith(s)));

/** The sheet's own totals row — its last row, when the first cell names it
 *  ("Разом", "Total") — or null. Shown pinned at the foot, out of search and sort. */
export function ownTotalsRow(sheet: SheetModel): number | null {
  const last = sheet.rows.length - 1;
  if (!sheet.header || last < 1) return null;
  return TOTAL_LABEL.test(cellText(sheet.rows[last][0]).trim()) ? last : null;
}

/** Per column: what it is (see ColumnInfo), its range (for inline bars) and, when it
 *  adds up, its sum (for a computed totals row), without the sheet's own totals row. */
export function columnInfo(sheet: SheetModel, skip: number | null): ColumnInfo[] {
  const rows = skip === null ? sheet.rows : sheet.rows.filter((_, i) => i !== skip);
  return sheet.widths.map((_, c) => {
    const numeric = c > 0 && isNumericColumn(rows, c);
    const name = sheet.header?.[c] ?? "";
    if (!numeric) return { numeric, percent: false, sum: false, group: false, frac: 0, min: 0, max: 0, total: null };
    let percent = true;
    let years = true;
    let frac = 0;
    let min = Infinity;
    let max = -Infinity;
    let total = 0;
    for (const row of rows) {
      const cell = row[c];
      if (typeof cell !== "object" || cell?.n === undefined) continue;
      if (!cell.v.trim().endsWith("%")) percent = false;
      if (!Number.isInteger(cell.n) || cell.n < 1900 || cell.n > 2100) years = false;
      frac = Math.max(frac, readCell(cell)?.frac ?? 0);
      min = Math.min(min, cell.n);
      max = Math.max(max, cell.n);
      total += cell.n;
    }
    const group = !years && !hits(name, NO_GROUP_WORDS);
    const sum = !percent && group && !/[%#\u2116]/.test(name) && !hits(name, NO_SUM_WORDS) && hits(name, SUM_WORDS);
    return { numeric, percent, sum, group, frac, min, max, total: sum ? total : null };
  });
}

/** A number's text as the table shows it: the file's own formatting, with a true
 *  minus sign in place of the hyphen. */
export const showNumber = (text: string) => text.replace(/^-(?=[\d.,])/, "\u2212");

const formats = new Map<string, Intl.NumberFormat>();
/** A value in the reader's locale — its grouping and decimal mark, a true minus —
 *  with `frac` decimals and, for a change written "+5%", the plus kept. */
export function localNumber(n: number, locale: string, frac: number, o: { group?: boolean; plus?: boolean; pct?: boolean } = {}): string {
  const key = `${locale}|${frac}|${o.group !== false}|${!!o.plus}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat(locale, { minimumFractionDigits: frac, maximumFractionDigits: frac, useGrouping: o.group !== false, signDisplay: o.plus ? "exceptZero" : "auto" })));
  return f.format(n).replace(/-/g, "\u2212") + (o.pct ? "%" : "");
}

/** A cell's text read as the number it holds — under whichever decimal mark gives the
 *  cell's own value ("1,234" is 1234 or 1.234) — or undefined when it does not plainly
 *  hold it. xlsx keeps 1.2% as 0.012; the text's own number is what is returned. */
function readCell(cell: { v: string; n?: number }) {
  const n = cell.n;
  if (n === undefined) return;
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
  return [readNumber(cell.v, "."), readNumber(cell.v, ",")].find((r) => r && (same(r.n, n) || (r.pct && same(r.n, n * 100))));
}

/** A number cell for display: its own text re-set in the reader's locale ("3919" →
 *  "3 919", "-0.06" → "−0,06" in Ukrainian), keeping the file's decimals, percent
 *  and explicit plus. Display only — the value is the cell's. Anything the text does
 *  not certainly hold as that number (a currency, a date, an odd format) is shown as
 *  the file wrote it: a wrong number is worse than an unformatted one. */
export function cellNumber(cell: { v: string; n?: number }, locale: string, group = true): string {
  const r = readCell(cell);
  return r ? localNumber(r.n, locale, r.frac, { group, plus: r.plus, pct: r.pct }) : showNumber(cell.v);
}

/** The parts of a number written as this audience writes it — "1 420 000", "12,5",
 *  "1,234.56", "−4%", "+31%". Undefined for what merely looks numeric: an ID or code
 *  with a leading zero ("007"), a date ("01.02.2023"), a phone ("+380 67 123 45 67"),
 *  a bare "+5" — and for "1,234" or "1.234", which is a thousand and more in one
 *  locale and a little over one in another, unless `mark` says which is decimal
 *  (see columnMark). */
export function readNumber(text: string, mark?: "." | ","): { n: number; frac: number; pct: boolean; plus: boolean } | undefined {
  const m = /^([-+\u2212]?)([\d \u00a0\u202f.,]*\d)(%?)$/.exec(text.trim());
  if (!m) return;
  const [, sign, body, pct] = m;
  const dots = body.split(".").length - 1;
  const commas = body.split(",").length - 1;
  // Both marks: the later one is the decimal. One mark once: the decimal ("12,5"
  // in Ukrainian, "12.5" in English). One mark repeated: thousands ("1.234.567").
  let dec = dots && commas ? body[Math.max(body.lastIndexOf("."), body.lastIndexOf(","))] : dots === 1 ? "." : commas === 1 ? "," : "";
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(body)) {
    if (!mark) return;
    if (mark !== dec) dec = "";
  }
  const at = dec ? body.lastIndexOf(dec) : body.length;
  const int = body.slice(0, at);
  const frac = body.slice(at + 1);
  const group = /\D/.exec(int)?.[0];
  if (group ? !int.split(group).every((g, i) => (i ? g.length === 3 : g.length <= 3) && /^\d+$/.test(g)) : !/^\d+$/.test(int)) return;
  if (/^0\d/.test(int) || (dec && !/^\d+$/.test(frac)) || (sign === "+" && !dec && !pct)) return;
  const n = Number(int.replace(/\D/g, "") + (dec ? `.${frac}` : ""));
  return { n: sign === "-" || sign === "\u2212" ? -n : n, frac: dec ? frac.length : 0, pct: !!pct, plus: sign === "+" };
}

/** The decimal mark a column's own cells prove — "12,5", "1,234.50", "1,234,567" —
 *  or undefined when none does or they disagree, so its "1,234"s stay text. */
export function columnMark(texts: string[]): "." | "," | undefined {
  const seen = new Set<string>();
  for (const t of texts) {
    const marks = t.replace(/[^.,]/g, "");
    const r = marks && readNumber(t);
    if (!r) continue;
    const last = marks[marks.length - 1];
    seen.add(r.frac ? last : last === "." ? "," : ".");
  }
  return seen.size === 1 ? ([...seen][0] as "." | ",") : undefined;
}

/** A rendered table (a reply's markdown table) as CSV, so the reader can open it as
 *  a sheet: header and body cells' text, quoted where needed (RFC 4180), and a cell a
 *  spreadsheet would run as a formula ("=…", "+…", "@…") prefixed with ' unless it is
 *  a plain number ("-0,06", "+31%"). */
export function tableCsv(table: HTMLTableElement): string {
  const q = (t: string) => {
    const s = /^[=+\-@\t\r]/.test(t) && !readNumber(t, ".") ? `'${t}` : t;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [...table.rows].map((tr) => [...tr.cells].map((td) => q((td.textContent ?? "").trim())).join(",")).join("\r\n");
}
