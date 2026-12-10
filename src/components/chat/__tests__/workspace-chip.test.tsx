import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { Markdown } from "../markdown";
import { PreviewContext } from "../files/preview-context";
import en from "../../../../messages/en.json";

const render = (text: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <PreviewContext.Provider value={{ open: () => {} }}>
        <Markdown reply chatId="c1">{text}</Markdown>
      </PreviewContext.Provider>
    </NextIntlClientProvider>,
  );

describe("a file named in a reply", () => {
  it("is named for a person, never by its sandbox path", () => {
    const html = render("Done: /workspace/notes.txt");
    expect(html).toContain('aria-label="Open notes.txt"');
    expect(html).not.toContain("/workspace");
  });

  it("says which folder it sits in, in words", () => {
    const html = render("Done: `/workspace/reports/march.xlsx`");
    expect(html).toContain('aria-label="Open march.xlsx from the reports folder"');
    expect(html).not.toContain("/workspace");
  });
});

describe("a reply's own file called by its bare name", () => {
  const chips = (text: string, files: string[]) => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en}>
        <PreviewContext.Provider value={{ open: () => {} }}>
          <Markdown reply chatId="c1" files={files}>{text}</Markdown>
        </PreviewContext.Provider>
      </NextIntlClientProvider>,
    );
    return { html, files: [...html.matchAll(/data-workspace-file="([^"]*)"/g)].map((m) => m[1]) };
  };

  it("is a chip, with Cyrillic, spaces and the guillemets left outside", () => {
    const { html, files } = chips("Файл «нотатка-1.txt» готовий, і Звіт про продажі.md теж.", ["нотатка-1.txt", "Звіт про продажі.md"]);
    expect(files).toEqual(["нотатка-1.txt", "Звіт про продажі.md"]);
    expect(html).toContain("«<button");
    expect(html).toMatch(/<\/button>»/);
  });

  it("as a whole inline code too, and by its path", () => {
    expect(chips("Відкрийте `звіт.xlsx` або дані/звіт.csv.", ["звіт.xlsx", "дані/звіт.csv"]).files).toEqual(["звіт.xlsx", "дані/звіт.csv"]);
  });

  it("only when it is one of the reply's files, never by its extension", () => {
    expect(chips("Ось інше.txt і нотатка-1.txt", ["нотатка-1.txt"]).files).toEqual(["нотатка-1.txt"]);
  });

  it("the longest name wins when one is the start of another", () => {
    expect(chips("Готові звіт.md і звіт.md.bak", ["звіт.md", "звіт.md.bak"]).files).toEqual(["звіт.md", "звіт.md.bak"]);
  });

  it("not inside a longer word, a path, an address or a link's own words", () => {
    const { files } = chips("ab-звіт.md, /tmp/звіт.md, https://example.com/звіт.md, [звіт.md](https://example.com) і пошта a@звіт.md", ["звіт.md"]);
    expect(files).toEqual([]);
  });

  it("an ambiguous bare name stays text; its path is a chip", () => {
    expect(chips("Оновив звіт.md і січень/звіт.md", ["січень/звіт.md", "лютий/звіт.md"]).files).toEqual(["січень/звіт.md"]);
  });

  it("never inside a fenced code block", () => {
    expect(chips("```\ncat звіт.md\n```", ["звіт.md"]).files).toEqual([]);
  });
});
