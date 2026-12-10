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
