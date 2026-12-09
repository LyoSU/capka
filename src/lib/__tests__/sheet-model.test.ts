import { describe, it, expect } from "vitest";
import { utils, write } from "xlsx";
import { MAX_SHEET_COLS, MAX_SHEET_ROWS, detectHeader, parseNumber, parseSheetFile } from "../sheet-model";

/** A workbook built here, written to real xlsx bytes and read back through the
 *  same path the viewer's worker takes. */
function xlsx(sheets: Record<string, ReturnType<typeof utils.aoa_to_sheet>>): Uint8Array {
  const wb = utils.book_new();
  for (const [name, ws] of Object.entries(sheets)) utils.book_append_sheet(wb, ws, name);
  return new Uint8Array(write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
const csv = (text: string) => parseSheetFile(new TextEncoder().encode(text), "csv")[0];

describe("parseSheetFile", () => {
  it("keeps every sheet, formatted values, merges and column widths", () => {
    const ws = utils.aoa_to_sheet([
      ["Quarterly report", null, null],
      ["Item", "Qty", "Price"],
      ["Pens", 12, 1.5],
    ]);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }];
    ws["!cols"] = [{ wpx: 150 }, { wch: 10 }];
    ws["C3"].z = "0.00";
    const [first, second] = parseSheetFile(xlsx({ Summary: ws, Empty: utils.aoa_to_sheet([]) }), "xlsx");

    expect(first.name).toBe("Summary");
    // A merged title row is not a header: the letters view, merge intact.
    expect(first.header).toBeUndefined();
    expect(first.rows[0]).toEqual([{ v: "Quarterly report", rs: 1, cs: 3 }, null, null]);
    expect(first.rows[1]).toEqual(["Item", "Qty", "Price"]);
    // Numbers as the file formats them, with their value to sort and align by.
    expect(first.rows[2]).toEqual(["Pens", { v: "12", n: 12 }, { v: "1.50", n: 1.5 }]);
    // The file's widths in Excel's character unit, drawn at the table's 14px type
    // (wider than SheetJS's own pixels, which assume a narrower font); a column
    // with no width is sized to its content.
    expect(first.widths).toEqual([230, 102, 72]);
    expect(first.tall).toEqual([]);
    expect([first.totalRows, first.totalCols]).toEqual([3, 3]);

    expect(second).toMatchObject({ name: "Empty", rows: [], widths: [] });
  });

  it("takes a first row of names as the header, and keeps it out of the rows", () => {
    const ws = utils.aoa_to_sheet([["Region", "Amount"], ["North", 5], ["South", 7], [null, 3]]);
    ws["!merges"] = [{ s: { r: 2, c: 0 }, e: { r: 3, c: 0 } }];
    const [s] = parseSheetFile(xlsx({ S: ws }), "xlsx");
    expect(s.header).toEqual(["Region", "Amount"]);
    expect(s.rows.map((r) => r[0])).toEqual(["North", { v: "South", rs: 2, cs: 1 }, null]);
    // A merge's row is counted from the first data row, as `rows` is.
    expect(s.tall).toEqual([[1, 2]]);
    expect(s.totalRows).toBe(4);
  });

  it("shows a formula the file keeps no result for as its text, flagged", () => {
    // openpyxl writes formulas without a cached value; they showed as blank.
    const ws = utils.aoa_to_sheet([["Item", "Sum"], ["a", 1], ["b", 2]]);
    ws["B4"] = { t: "n", f: "SUM(B2:B3)" } as never;
    ws["!ref"] = "A1:B4";
    const [s] = parseSheetFile(xlsx({ S: ws }), "xlsx");
    expect(s.rows[2][1]).toEqual({ v: "=SUM(B2:B3)", formula: true });
  });

  it("formats a dotted date format SheetJS's formatter refuses", () => {
    // "dd.mm.yyyy" throws inside SheetJS, which then leaves the cell unformatted
    // and the table showed the serial (46023) instead of the date.
    const ws = utils.aoa_to_sheet([["Date"], [new Date(Date.UTC(2026, 0, 1, 12))]], { cellDates: true });
    ws["A2"].z = "dd.mm.yyyy";
    const [s] = parseSheetFile(xlsx({ S: ws }), "xlsx");
    expect(s.rows[1][0]).toMatchObject({ v: "01.01.2026" });
  });

  it("records a tall merge so a window that starts inside it can start at its origin", () => {
    const ws = utils.aoa_to_sheet([["Group", "a"], [null, "b"], [null, "c"]]);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 2, c: 0 } }];
    const [s] = parseSheetFile(xlsx({ S: ws }), "xlsx");
    expect(s.rows.map((r) => r[0])).toEqual([{ v: "Group", rs: 3, cs: 1 }, null, null]);
    expect(s.tall).toEqual([[0, 3]]);
  });

  it("caps rows and columns and says how big the sheet really is", () => {
    const rows = MAX_SHEET_ROWS + 50;
    const ws = utils.aoa_to_sheet(Array.from({ length: rows }, (_, r) => [`r${r}`]));
    utils.sheet_add_aoa(ws, [["far"]], { origin: { r: 0, c: MAX_SHEET_COLS + 9 } });
    // A merge running past the cap is cut at it, not dropped.
    ws["!merges"] = [{ s: { r: MAX_SHEET_ROWS - 1, c: 0 }, e: { r: MAX_SHEET_ROWS + 10, c: 0 } }];
    const [s] = parseSheetFile(xlsx({ Big: ws }), "xlsx");
    expect(s.rows).toHaveLength(MAX_SHEET_ROWS);
    expect(s.widths).toHaveLength(MAX_SHEET_COLS);
    expect(s.totalRows).toBe(rows);
    expect(s.totalCols).toBe(MAX_SHEET_COLS + 10);
    expect(s.rows[MAX_SHEET_ROWS - 1][0]).toBe(`r${MAX_SHEET_ROWS - 1}`); // a 1x1 remainder is a plain cell
    expect(s.tall).toEqual([]);
  });

  it("shows CSV cells as written, with a value only for real numbers", () => {
    const s = csv("﻿id,date,amount,change,phone\n01,1/2/2023,\"1,5\",−4%,+380 67 123 45 67\n7,01.02.2023,1 420 000,\"12,5\",067 123 45 67\n");
    expect(s.header).toEqual(["id", "date", "amount", "change", "phone"]); // the BOM is not part of the first name
    expect(s.rows[0]).toEqual(["01", "1/2/2023", { v: "1,5", n: 1.5 }, { v: "−4%", n: -4 }, "+380 67 123 45 67"]);
    expect(s.rows[1]).toEqual([{ v: "7", n: 7 }, "01.02.2023", { v: "1 420 000", n: 1420000 }, { v: "12,5", n: 12.5 }, "067 123 45 67"]);
  });

  it("sizes columns without a width to their content, within bounds", () => {
    const s = csv("amount,note,x\n9800.00,short,1\n12500.50," + "a".repeat(80) + ",2\n");
    const [amount, note, x] = s.widths;
    expect(amount).toBeGreaterThanOrEqual(8 * 9); // "12500.50" fits whole
    expect(note).toBe(320); // a long cell is capped, not a 900px column
    expect(x).toBe(72); // a one-character column keeps a usable minimum
    expect(s.rows[1][0]).toEqual({ v: "12500.50", n: 12500.5 });
  });

  it("reads TSV, and a CSV in the Windows Cyrillic code page", () => {
    const [tsv] = parseSheetFile(new TextEncoder().encode("a\tb\n1\t2\n"), "tsv");
    expect(tsv.header).toEqual(["a", "b"]);
    // A Ukrainian word in windows-1251: not valid UTF-8, so the fallback decodes it.
    const cp1251 = new Uint8Array([0xcd, 0xe0, 0xe7, 0xe2, 0xe0, 0x2c, 0x78, 0x0a]);
    expect(parseSheetFile(cp1251, "csv")[0].rows[0]).toEqual([String.fromCharCode(0x41d, 0x430, 0x437, 0x432, 0x430), "x"]);
  });
});

describe("detectHeader", () => {
  it("needs two or more names of plain text above some data", () => {
    expect(detectHeader([["Name", "Total"], ["a", { v: "1", n: 1 }]])).toBe(true);
    expect(detectHeader([["Name", "", "Total"], ["a", "", "b"]])).toBe(true);
    expect(detectHeader([["Name", "Total"]])).toBe(false); // nothing below it
    expect(detectHeader([])).toBe(false);
    expect(detectHeader([["Name"], ["a"]])).toBe(false); // a single column
    expect(detectHeader([["2024", "2025"], ["a", "b"]])).toBe(false); // numbers as text
    expect(detectHeader([[{ v: "1", n: 1 }, "Total"], ["a", "b"]])).toBe(false);
    expect(detectHeader([[{ v: "Title", rs: 1, cs: 2 }, null], ["a", "b"]])).toBe(false); // a merged title
  });
});

describe("parseNumber", () => {
  it("reads the number forms people type", () => {
    expect(parseNumber("1 420 000")).toBe(1420000);
    expect(parseNumber("1 420 000,50")).toBe(1420000.5);
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("12.5")).toBe(12.5);
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,56")).toBe(1234.56);
    expect(parseNumber("1.234.567")).toBe(1234567);
    expect(parseNumber("−4%")).toBe(-4);
    expect(parseNumber("-0,5")).toBe(-0.5);
    expect(parseNumber("+12,5%")).toBe(12.5);
    expect(parseNumber("0")).toBe(0);
  });

  it("leaves IDs, dates, phones and codes as text", () => {
    for (const s of ["007", "01", "01.02.2023", "1.2.2023", "2023-01-02", "12:30", "+380 67 123 45 67", "067 123 45 67", "+5", "1 23 456", "12a", "", "1,2,3"])
      expect(parseNumber(s), s).toBeUndefined();
  });
});
