import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { Markdown } from "../markdown";
import { PreviewContext } from "../files/preview-context";
import uk from "../../../../messages/uk.json";

const render = (md: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="uk" messages={uk}>
      <PreviewContext.Provider value={{ open: () => {} }}>
        <Markdown reply chatId="c1">{md}</Markdown>
      </PreviewContext.Provider>
    </NextIntlClientProvider>,
  );

describe("a reply's link to the memory page", () => {
  it("opens the page in place, as a page of the app", () => {
    const html = render("Змінити записи можна на [сторінці пам'яті](/settings/memory).");
    expect(html).toMatch(/<a [^>]*href="\/settings\/memory"/);
    expect(html).not.toMatch(/href="\/settings\/memory"[^>]*target=/);
  });

  it("leaves any other link a checked, new-tab one", () => {
    expect(render("[docs](https://example.com)")).toMatch(/href="https:\/\/example.com\/?"[^>]*target="_blank"/);
  });
});
