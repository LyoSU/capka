import { describe, expect, it } from "vitest";
import { filesShownBefore } from "../updated-files";

const said = (id: string, text: string, touchedFiles?: string[]) => ({ id, role: "assistant", parts: [{ type: "text", text }], metadata: { touchedFiles } });
const asked = (id: string, text: string) => ({ id, role: "user", parts: [{ type: "text", text }] });

describe("filesShownBefore", () => {
  it("marks a file an earlier reply showed, and only that one", () => {
    const m = filesShownBefore([
      said("a", "Here: /workspace/report.docx"),
      asked("u", "change the title in /workspace/notes.md"),
      said("b", "Updated /workspace/report.docx and made /workspace/new.csv"),
    ]);
    expect(m.get("a")).toBeUndefined();
    expect(m.get("b")).toBe("report.docx");
  });

  it("counts files a turn changed without naming them, both ways", () => {
    const m = filesShownBefore([said("a", "Done.", ["out.xlsx"]), said("b", "Again.", ["out.xlsx", "x.txt"]), said("c", "Now /workspace/x.txt")]);
    expect(m.get("b")).toBe("out.xlsx");
    expect(m.get("c")).toBe("x.txt");
  });

  it("ignores a replies line and a person's own mention", () => {
    const m = filesShownBefore([asked("u", "/workspace/a.md"), said("a", "Made /workspace/a.md\n<replies>Yes|No</replies>")]);
    expect(m.size).toBe(0);
  });
});
