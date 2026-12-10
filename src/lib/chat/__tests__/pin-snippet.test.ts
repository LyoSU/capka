import { describe, it, expect } from "vitest";
import { pinSnippet } from "../pin-snippet";
import { toUIMessages } from "../presenter";
import en from "../../../../messages/en.json";
import uk from "../../../../messages/uk.json";

describe("pinSnippet", () => {
  it("strips markdown to one line of plain text", () => {
    expect(pinSnippet("## Plan\n\n- **Call** the [bank](https://x.y) about `Q3`\n> quoted ~~old~~ <b>new</b>")).toEqual({
      text: "Plan Call the bank about Q3 quoted old new",
    });
  });

  it("cuts long text with an ellipsis", () => {
    const { text } = pinSnippet("word ".repeat(100));
    expect(text.length).toBe(140);
    expect(text.endsWith("…")).toBe(true);
  });

  it("leaves code and tables out, naming them when nothing else is left", () => {
    expect(pinSnippet("Run this:\n```py\nprint(1)\n```")).toEqual({ text: "Run this:" });
    expect(pinSnippet("```py\nprint(1)\n```")).toEqual({ text: "", kind: "code" });
    expect(pinSnippet("| a | b |\n|---|---|\n| 1 | 2 |")).toEqual({ text: "", kind: "table" });
    expect(pinSnippet("")).toEqual({ text: "" });
  });

  it("names a files-only message by its first file", () => {
    expect(pinSnippet("", [{ name: "Звіт.xlsx" }, { name: "b.pdf" }])).toEqual({ text: "Звіт.xlsx" });
    expect(pinSnippet("See this", [{ name: "Звіт.xlsx" }])).toEqual({ text: "See this" });
  });

  it("shows a sandbox path as its bare file name", () => {
    expect(pinSnippet("Saved to /workspace/plan.md and `/workspace/out/report.docx`")).toEqual({ text: "Saved to plan.md and report.docx" });
    expect(pinSnippet("[the plan](/workspace/plan.md)")).toEqual({ text: "the plan" });
  });

  it("names files sent alone by the first, past the words the composer put in for them", () => {
    const auto = [en.chat.hook.processFiles, uk.chat.hook.processFiles];
    expect(pinSnippet(uk.chat.hook.processFiles, [{ name: "Звіт.xlsx" }], auto)).toEqual({ text: "Звіт.xlsx" });
    expect(pinSnippet(en.chat.hook.processFiles, [{ name: "Звіт.xlsx" }], auto)).toEqual({ text: "Звіт.xlsx" });
    // Typed by the person, or with no file to name: the words stay.
    expect(pinSnippet(`${uk.chat.hook.processFiles} швидко`, [{ name: "Звіт.xlsx" }], auto)).toEqual({ text: `${uk.chat.hook.processFiles} швидко` });
    expect(pinSnippet(uk.chat.hook.processFiles, [], auto)).toEqual({ text: uk.chat.hook.processFiles });
  });
});

describe("presenter", () => {
  const row = (pinnedAt: Date | null) => ({ id: "m", role: "user", content: "hi", metadata: null, createdAt: new Date(), platform: "web", pinnedAt });
  it("carries the pinned state", () => {
    expect(toUIMessages([row(new Date())])[0].metadata.pinned).toBe(true);
    expect(toUIMessages([row(null)])[0].metadata.pinned).toBeUndefined();
  });
});
