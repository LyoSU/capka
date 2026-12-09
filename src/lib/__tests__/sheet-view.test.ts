import { describe, it, expect } from "vitest";
import type { SheetCell, SheetModel } from "../sheet-model";
import { colLetter, columnInfo, columnNames, ownTotalsRow, rowFields, rowPrompt, showNumber, viewRows } from "../sheet-view";

const num = (n: number): SheetCell => ({ v: String(n), n });
function sheet(rows: SheetCell[][], header?: string[]): SheetModel {
  return { name: "S", header, rows, widths: rows[0].map(() => 80), tall: [], totalRows: rows.length, totalCols: rows[0].length };
}

describe("viewRows", () => {
  const s = sheet(
    [
      ["Київ", num(30)],
      ["львів", ""],
      ["Одеса", num(5)],
      ["КИЇВСЬКА обл.", num(30)],
      ["Харків", num(100)],
    ],
    ["Місто", "Сума"],
  );

  it("keeps every row in order with no search and no sort", () => {
    expect(viewRows(s, "", null)).toEqual([0, 1, 2, 3, 4]);
    expect(viewRows(s, "   ", null)).toEqual([0, 1, 2, 3, 4]);
  });

  it("filters case-insensitively in Cyrillic, over every cell", () => {
    expect(viewRows(s, "київ", null)).toEqual([0, 3]);
    expect(viewRows(s, "ЛЬВІВ", null)).toEqual([1]);
    expect(viewRows(s, "100", null)).toEqual([4]);
    expect(viewRows(s, "немає", null)).toEqual([]);
  });

  it("sorts a numeric column by value, stable, with blanks last both ways", () => {
    expect(viewRows(s, "", { col: 1, dir: "asc" })).toEqual([2, 0, 3, 4, 1]);
    expect(viewRows(s, "", { col: 1, dir: "desc" })).toEqual([4, 0, 3, 2, 1]);
  });

  it("sorts text by the Ukrainian alphabet, and combines with a search", () => {
    expect(viewRows(s, "", { col: 0, dir: "asc" })).toEqual([0, 3, 1, 2, 4]);
    expect(viewRows(s, "київ", { col: 0, dir: "desc" })).toEqual([3, 0]);
  });

  it("sorts a column mixing numbers and text as text, numbers in natural order", () => {
    const m = sheet([[num(10)], ["b"], [num(9)], ["a"]]);
    expect(viewRows(m, "", { col: 0, dir: "asc" })).toEqual([2, 0, 3, 1]);
  });

  it("finds a merge origin's text and treats covered cells as blank", () => {
    const m = sheet([[{ v: "Група", rs: 2, cs: 1 }, num(2)], [null, num(1)]]);
    expect(viewRows(m, "груп", null)).toEqual([0]);
    expect(viewRows(m, "", { col: 0, dir: "asc" })).toEqual([0, 1]);
  });
});

describe("rowPrompt", () => {
  it("names each filled cell by its header", () => {
    const s = sheet([["Київ", "", num(30)]], ["Місто", "Примітка", "Сума"]);
    expect(rowPrompt(columnNames(s), s.rows[0])).toBe("Місто: Київ; Сума: 30");
    expect(rowFields(columnNames(s), s.rows[0])).toEqual([["Місто", "Київ"], ["Сума", "30"]]);
  });

  it("falls back to column letters, also for a blank header name", () => {
    expect(columnNames(sheet([["a", "b", "c"]]))).toEqual(["A", "B", "C"]);
    expect(columnNames(sheet([["a", "b"]], ["Name", ""]))).toEqual(["Name", "B"]);
    expect(rowPrompt(["A", "B"], ["x", { v: "=SUM(A1)", formula: true }])).toBe("A: x; B: =SUM(A1)");
    expect([colLetter(0), colLetter(25), colLetter(26), colLetter(701), colLetter(702)]).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });

  it("stays one line, so it quotes as one", () => {
    expect(rowPrompt(["A", "B"], ["two\nlines", "x"])).toBe("A: two lines; B: x");
  });

  it("clamps a very wide row", () => {
    const names = Array.from({ length: 200 }, (_, c) => colLetter(c));
    const out = rowPrompt(names, names.map(() => "значення"));
    expect(out).toHaveLength(1500);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("columnInfo and the totals row", () => {
  const pct = (n: number): SheetCell => ({ v: `${Math.round(n * 100)}%`, n });
  const s = sheet(
    [
      ["Київ", num(30), pct(0.09), "a"],
      ["Одеса", num(5), pct(-0.04), "b"],
      ["Разом", num(35), pct(0.05), ""],
    ],
    ["Місто", "Сума", "До жовтня", "Код"],
  );

  it("finds the sheet's own totals row by its label, only in last place", () => {
    expect(ownTotalsRow(s)).toBe(2);
    expect(ownTotalsRow(sheet([["Разом", num(1)], ["Київ", num(1)]], ["Місто", "Сума"]))).toBeNull();
    expect(ownTotalsRow(sheet([["Київ", num(1)], ["Разом", num(1)]]))).toBeNull();
  });

  it("sums plain numbers without the totals row, and never sums percents or text", () => {
    const info = columnInfo(s, 2);
    expect(info[0]).toMatchObject({ numeric: false, total: null });
    expect(info[1]).toMatchObject({ numeric: true, percent: false, max: 30, total: 35 });
    expect(info[2]).toMatchObject({ numeric: true, percent: true, total: null });
    expect(info[3].numeric).toBe(false);
  });

  it("a bare fraction is not a percent: units are never guessed", () => {
    expect(columnInfo(sheet([["a", { v: "-0.06", n: -0.06 }], ["b", { v: "0.1", n: 0.1 }]], ["x", "y"]), null)[1].percent).toBe(false);
  });

  it("shows a negative with a true minus, leaving the file's own format", () => {
    expect(showNumber("-6%")).toBe("−6%");
    expect(showNumber("-0.06")).toBe("−0.06");
    expect(showNumber("1 420 000")).toBe("1 420 000");
  });
});
