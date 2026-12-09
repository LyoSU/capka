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
