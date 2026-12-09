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
export function rowFields(names: string[], row: SheetCell[]): [string, string][] {
  return names.flatMap((name, c) => {
    const v = cellText(row[c]).trim();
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

/** What a numeric column is, read only from the cells' own text: a column whose
 *  every number is written with "%" is a percent column (the workbook's format put
 *  it there, or the person typed it); nothing is ever inferred from a bare value. */
export type ColumnInfo = { numeric: boolean; percent: boolean; min: number; max: number; total: number | null };

/** The sheet's own totals row — its last row, when the first cell names it
 *  ("Разом", "Total") — or null. Shown pinned at the foot, out of search and sort. */
export function ownTotalsRow(sheet: SheetModel): number | null {
  const last = sheet.rows.length - 1;
  if (!sheet.header || last < 1) return null;
  return TOTAL_LABEL.test(cellText(sheet.rows[last][0]).trim()) ? last : null;
}

/** Per column: numeric or not, percent or not, its range (for inline bars) and its sum (for a computed totals row — never for percents, which do not add). */
export function columnInfo(sheet: SheetModel, skip: number | null): ColumnInfo[] {
  const rows = skip === null ? sheet.rows : sheet.rows.filter((_, i) => i !== skip);
  return sheet.widths.map((_, c) => {
    const numeric = c > 0 && isNumericColumn(rows, c);
    if (!numeric) return { numeric, percent: false, min: 0, max: 0, total: null };
    let percent = true;
    let min = Infinity;
    let max = -Infinity;
    let total = 0;
    for (const row of rows) {
      const cell = row[c];
      if (typeof cell !== "object" || cell?.n === undefined) continue;
      if (!cell.v.trim().endsWith("%")) percent = false;
      min = Math.min(min, cell.n);
      max = Math.max(max, cell.n);
      total += cell.n;
    }
    return { numeric, percent, min, max, total: percent ? null : total };
  });
}

/** A number's text as the table shows it: the file's own formatting, with a true
 *  minus sign in place of the hyphen. */
export const showNumber = (text: string) => text.replace(/^-(?=[\d.,])/, "−");
