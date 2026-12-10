import { describe, expect, it } from "vitest";
import { plainSnippet } from "@/lib/plain-snippet";

describe("plainSnippet", () => {
  it("drops Markdown marks and keeps the words", () => {
    expect(plainSnippet("## Звіт\n- **Виручка** зросла на `12%`")).toBe("Звіт Виручка зросла на 12%");
  });
  it("shows a link as its words and a sandbox path as its file name", () => {
    expect(plainSnippet("Ось [таблиця](https://x.y/z) і /workspace/out/q3 report.xlsx")).toBe("Ось таблиця і q3 report.xlsx");
    expect(plainSnippet("Файл /workspace/out/<<звіт>>.docx готовий")).toBe("Файл <<звіт>>.docx готовий");
  });
  it("strips list markers from a list flattened onto one line", () => {
    expect(plainSnippet("Готово, файли:  - звіт.md - <<Звіт>> за квартал\n- ще один")).toBe("Готово, файли: звіт.md · <<Звіт>> за квартал ще один");
    expect(plainSnippet("Ціна 10 - 12 грн")).toBe("Ціна 10 - 12 грн");
  });
  it("keeps the match marks and flattens a table row", () => {
    expect(plainSnippet("| Північ | <<1 204>> |\n|---|---|")).toBe("Північ · <<1 204>>");
  });
});
