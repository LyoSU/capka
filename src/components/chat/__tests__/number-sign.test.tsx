import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { Markdown } from "../markdown";
import en from "../../../../messages/en.json";

const render = (text: string) =>
  renderToStaticMarkup(<NextIntlClientProvider locale="en" messages={en}><Markdown>{text}</Markdown></NextIntlClientProvider>);

describe("a number and its percent sign", () => {
  it("are held together in prose and in a table", () => {
    const html = render("Зросла на 12 % за квартал.\n\n| Канал | Частка |\n|---|---:|\n| Онлайн | 41 % |\n");
    expect(html).toContain("12 %");
    expect(html).toContain("41 %");
    expect(html).not.toMatch(/\d %/);
  });

  it("leave code untouched", () => {
    expect(render("Run `printf '12 %'`")).toContain("12 %");
  });
});
