import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { replyDoc, replySegments } from "../conversation/reply-doc";
import { Markdown } from "../markdown";
import { PreviewContext } from "../files/preview-context";
import uk from "../../../../messages/uk.json";

const TABLE = "| Регіон | Q1 |\n|---|---:|\n| Північ | 1 204 |\n| Південь | 980 |\n| Схід | 2 340 |\n| Захід | 640 |";
const CODE = "```python\nimport pandas as pd\nprint(pd)\n```";
const LIST = "1. Схід лишається найбільшим\n2. Захід росте найшвидше\n3. Південь — весняна акція";

describe("replySegments", () => {
  it("lifts a table out of the prose around it", () => {
    const s = replySegments(`Ось перші рядки.\n\n${TABLE}\n\nСкажіть, якщо потрібен графік.`);
    expect(s.map((x) => x.kind)).toEqual(["prose", "table", "prose"]);
    expect(s[1].text).toBe(TABLE);
  });

  it("a pipe line inside a code block is code, not a table", () => {
    const fenced = "```\n| a | b |\n|---|---|\n| 1 | 2 |\n```";
    expect(replySegments(fenced)).toEqual([{ kind: "prose", text: fenced }]);
  });

  it("a lone pipe row without its rule is prose", () => {
    expect(replySegments("| not a table |").map((x) => x.kind)).toEqual(["prose"]);
  });
});

describe("replyDoc", () => {
  it("a short answer stays a bubble", () => {
    expect(replyDoc("Найвигідніший — «Агро-Захід»: дешевший на 7%, везе за два дні.")).toBeNull();
  });

  it("a lead and one table stay in the conversation (the table gets its own card)", () => {
    expect(replyDoc(`Ось перші рядки, які ви просили, щоб порівняти регіони за кварталами.\n\n${TABLE}\n\nНайбільший — Схід, найшвидше росте Захід, тож варто підтримати Південь.`)).toBeNull();
  });

  it("a table with code and a list is a document, led by its first plain paragraph", () => {
    const lead = "Ось короткий підсумок квартальних показників, які ви просили.";
    const d = replyDoc(`${lead}\n\n${TABLE}\n\nЩоб перерахувати це самостійно:\n\n${CODE}\n\n${LIST}\n\nСкажіть, якщо потрібен графік.`);
    expect(d).not.toBeNull();
    expect(d!.lead).toBe(lead);
  });

  it("two headings make a document, titled by the first", () => {
    const text = `## Порівняння постачальників\n\n${"Текст розділу. ".repeat(12)}\n\n## Висновок\n\n${"Ще текст. ".repeat(10)}`;
    expect(replyDoc(text)?.title).toBe("Порівняння постачальників");
    expect(replyDoc(text)?.lead).toBeNull();
  });

  it("a long reply is a document", () => {
    expect(replyDoc(`Коротко: все гаразд.\n\n${"Довге пояснення. ".repeat(90)}`)?.lead).toBe("Коротко: все гаразд.");
  });
});

describe("a reply's table card", () => {
  const rows = (n: number) => ["| Регіон | Продажі |", "|---|---:|", ...Array.from({ length: n }, (_, i) => `| Р${i} | ${i} |`)].join("\n");
  const render = (n: number) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="uk" messages={uk}>
        <PreviewContext.Provider value={{ open: () => {} }}>
          <Markdown reply>{rows(n)}</Markdown>
        </PreviewContext.Provider>
      </NextIntlClientProvider>,
    );

  it("shows three rows and opens the rest", () => {
    const html = render(240);
    expect(html).toContain("data-reply-table");
    expect(html).toContain("data-clip");
    expect(html).toContain("Відкрити таблицю · 240 рядків");
  });

  it("a short table is shown whole, with nothing to open", () => {
    const html = render(3);
    expect(html).not.toContain("data-clip");
    expect(html).not.toContain("Відкрити таблицю");
  });
});
