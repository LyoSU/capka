import { describe, it, expect } from "vitest";
import type { SheetCell, SheetModel } from "../sheet-model";
import { cellNumber, colLetter, columnInfo, columnMark, columnNames, localNumber, ownTotalsRow, readNumber, rowFields, rowPrompt, showNumber, tableCsv, viewRows } from "../sheet-view";
import { parseSheetFile } from "../sheet-model";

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

describe("what adds up, and numbers in the reader's locale", () => {
  const col = (name: string, cells: SheetCell[]) => columnInfo(sheet(cells.map((c) => ["r", c]), ["Name", name]), null)[1];

  it("sums only a column named as an amount or a count, never a rate, price, change, id or year", () => {
    expect(col("Виручка", [num(1000), num(3919)])).toMatchObject({ sum: true, total: 4919 });
    expect(col("Замовлення", [num(140), num(136)]).sum).toBe(true);
    expect(col("Продажі, ₴", [num(1), num(2)]).sum).toBe(true);
    for (const name of ["Зміна", "Середній чек, ₴", "Ціна за од.", "Rate", "ID", "Рік", "Код", "", "Доставка", "Q3"])
      expect(col(name, [num(10), num(20)]), name).toMatchObject({ sum: false, total: null });
    expect(col("Сума", [num(2024), num(2025)]).sum).toBe(false);
  });

  it("never groups a year or a code", () => {
    expect(col("Рік", [num(2024), num(2025)]).group).toBe(false);
    expect(col("Сума", [num(1000), num(3919)]).group).toBe(true);
  });

  it("re-sets a number in the locale, keeping decimals, percent and an explicit plus", () => {
    expect(cellNumber({ v: "3919", n: 3919 }, "uk")).toBe("3\u00a0919");
    expect(cellNumber({ v: "-0.06", n: -0.06 }, "uk")).toBe("\u22120,06");
    expect(cellNumber({ v: "1.2%", n: 0.012 }, "uk")).toBe("1,2%");
    expect(cellNumber({ v: "+31%", n: 0.31 }, "uk")).toBe("+31%");
    expect(cellNumber({ v: "1,234.50", n: 1234.5 }, "en")).toBe("1,234.50");
    expect(cellNumber({ v: "2024", n: 2024 }, "uk", false)).toBe("2024");
    // What the text does not plainly hold is shown as written.
    expect(cellNumber({ v: "3 714 \u20b4", n: 3714 }, "uk")).toBe("3 714 \u20b4");
    expect(cellNumber({ v: "01.02.26", n: 46054 }, "uk")).toBe("01.02.26");
    expect(localNumber(831920, "uk", 0)).toBe("831\u00a0920");
  });
});

describe("a number whose mark could be either", () => {
  const csv = (text: string) => parseSheetFile(new TextEncoder().encode(text), "csv")[0];

  it("reads a lone mark before exactly three digits only when told which mark is decimal", () => {
    for (const s of ["1,234", "1,000", "1.234", "-1,234"]) expect(readNumber(s), s).toBeUndefined();
    expect(readNumber("1,234", ",")?.n).toBe(1.234);
    expect(readNumber("1,234", ".")?.n).toBe(1234);
    expect(readNumber("1.234", ",")?.n).toBe(1234);
    // The hint never overrides what the text says itself.
    expect(readNumber("12,5", ".")?.n).toBe(12.5);
    expect(readNumber("1,234.50", ",")?.n).toBe(1234.5);
  });

  it("reads what is unambiguous, and leaves the rest as text", () => {
    expect(readNumber("1 234")?.n).toBe(1234);
    expect(readNumber("1 234")?.n).toBe(1234);
    expect(readNumber("1 234")?.n).toBe(1234);
    expect(readNumber("−0,06")).toEqual({ n: -0.06, frac: 2, pct: false, plus: false });
    expect(readNumber("1,5")?.n).toBe(1.5);
    expect(readNumber("12,50")).toMatchObject({ n: 12.5, frac: 2 });
    expect(readNumber("0,123")?.n).toBe(0.123);
    expect(readNumber("1234,567")?.n).toBe(1234.567);
    for (const s of ["(500)", "2024-01", "3e5", "1'234"]) expect(readNumber(s), s).toBeUndefined();
  });

  it("decides a column's decimal mark only from unambiguous evidence in it", () => {
    expect(columnMark(["1,234", "2,500"])).toBeUndefined();
    expect(columnMark(["1,234", "1,234.50"])).toBe(".");
    expect(columnMark(["1,234", "1,234,567"])).toBe(".");
    expect(columnMark(["1.234", "1.234.567"])).toBe(",");
    expect(columnMark(["1,234", "12,5"])).toBe(",");
    expect(columnMark(["1,234", "1,2345"])).toBe(",");
    expect(columnMark(["Revenue", "1,234", "1 420 000", ""])).toBeUndefined();
    expect(columnMark(["12,5", "3.25"])).toBeUndefined(); // the column contradicts itself
  });

  it("an ambiguous column is shown as written and never summed", () => {
    const s = csv('Name,Revenue\na,"1,234"\nb,"2,500"\n');
    expect(s.rows.map((r) => r[1])).toEqual(["1,234", "2,500"]);
    expect(columnInfo(s, null)[1]).toMatchObject({ numeric: false, sum: false, total: null });
    const uk = csv('Name,Revenue\na,1.234\nb,2.500\n');
    expect(uk.rows.map((r) => r[1])).toEqual(["1.234", "2.500"]);
    expect(columnInfo(uk, null)[1].total).toBeNull();
  });

  it("a column that proves its mark is read by it", () => {
    const en = csv('Name,Revenue\na,"1,234"\nb,"2,500.75"\n');
    expect(en.rows.map((r) => r[1])).toEqual([{ v: "1,234", n: 1234 }, { v: "2,500.75", n: 2500.75 }]);
    expect(columnInfo(en, null)[1]).toMatchObject({ sum: true, total: 3734.75, frac: 2 });
    expect(cellNumber({ v: "1,234", n: 1234 }, "uk")).toBe("1 234");
    const uk = csv('Name,Revenue\na,1.234\nb,1.234.567\n');
    expect(uk.rows.map((r) => r[1])).toEqual([{ v: "1.234", n: 1234 }, { v: "1.234.567", n: 1234567 }]);
    const dec = csv('Name,Revenue\na,"1,234"\nb,"12,5"\n');
    expect(dec.rows[0][1]).toEqual({ v: "1,234", n: 1.234 });
  });

  it("a mixed column keeps its unambiguous numbers, shows the rest as written, and is not summed", () => {
    const s = csv('Name,Revenue\na,"1,234"\nb,"12,5"\nc,3.25\n');
    expect(s.rows.map((r) => r[1])).toEqual(["1,234", { v: "12,5", n: 12.5 }, { v: "3.25", n: 3.25 }]);
    expect(columnInfo(s, null)[1]).toMatchObject({ numeric: false, total: null });
  });

  it("re-sets a cell only when its text certainly holds its value", () => {
    // xlsx keeps the real value; the text's mark is whichever one gives it.
    expect(cellNumber({ v: "1,234", n: 1234 }, "en")).toBe("1,234");
    expect(cellNumber({ v: "1,234", n: 1.234 }, "en")).toBe("1.234");
    expect(cellNumber({ v: "1,234", n: 5 }, "uk")).toBe("1,234");
  });
});

describe("what never adds up", () => {
  const col = (name: string) => columnInfo(sheet([["r", num(10)], ["s", num(20)]], ["Name", name]), null)[1];

  it("not a running figure, a change, a share, a total of others, or a bare currency", () => {
    for (const name of ["Running total", "Cumulative revenue", "Balance", "Revenue YoY", "Revenue MoM", "Sales QoQ", "Δ Revenue", "ΔRevenue", "Revenue growth", "Revenue share",
      "Total", "Sum", "Subtotal", "Разом", "Підсумок", "Всього", "Накопичено", "Залишок", "Баланс", "$", "₴", "USD"])
      expect(col(name), name).toMatchObject({ sum: false, total: null });
    expect(col("Revenue, $")).toMatchObject({ sum: true, total: 30 });
  });
});

describe("tableCsv", () => {
  const table = (cells: string[]) => ({ rows: [{ cells: cells.map((textContent) => ({ textContent })) }] }) as unknown as HTMLTableElement;

  it("defuses a cell a spreadsheet would run as a formula, never a number", () => {
    expect(tableCsv(table(["=1+1", "+cmd", "-x", "@SUM(A1)", "=a,b"]))).toBe(`'=1+1,'+cmd,'-x,'@SUM(A1),"'=a,b"`);
    expect(tableCsv(table(["-0,06", "+31%", "-1,234", "−5", "plain"]))).toBe(`"-0,06",+31%,"-1,234",−5,plain`);
  });
});
