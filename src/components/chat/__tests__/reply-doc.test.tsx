import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { replyDoc, replyLayout, replySegments } from "../conversation/reply-doc";
import { branchRuns } from "../conversation/use-conv-effects";
import { digestIndex } from "../conversation/conv-digest";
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

describe("while it streams, a reply takes its final shape", () => {
  it("a table grows row by row: the row still being written is held back", () => {
    const s = replySegments(`Ось:\n\n${TABLE}\n| Центр | 7`, true);
    expect(s.map((x) => x.kind)).toEqual(["prose", "table"]);
    expect(s[1].text).toBe(TABLE);
  });

  it("a header still waiting for its rule is not shown as raw pipes", () => {
    const s = replySegments("Ось:\n\n| Регіон | Q1 |\n", true);
    expect(s.map((x) => [x.kind, x.text.trim()])).toEqual([["prose", "Ось:"]]);
  });

  it("the shape it streams in is the shape it ends in", () => {
    const text = `Ось короткий підсумок квартальних показників, які ви просили.\n\n${TABLE}\n\nЩоб перерахувати це самостійно:\n\n${CODE}\n\n${LIST}\n\nСкажіть, якщо потрібен графік.`;
    const live = replyLayout(text, { live: true });
    const done = replyLayout(text, { live: false });
    expect(live.doc?.lead).toBe(done.doc?.lead);
    expect(live.segments).toEqual(done.segments);
  });

  it("a files-only reply is never folded into a document card; its paths become the files card", () => {
    const paths = Array.from({ length: 8 }, (_, i) => `- \`/workspace/Звіт за ${i} місяць.docx\``).join("\n");
    const l = replyLayout(`Готово. Ось файли:\n\n${paths}`, { files: true });
    expect(l.doc).toBeNull();
    expect(l.segments.map((x) => [x.kind, x.text.trim()])).toEqual([["prose", "Готово. Ось файли:"]]);
  });

  it("files: only prose path items leave; every other line stays once, code byte-identical", () => {
    // [block, dropped?] — fenced and indented code keep their path lines and blank runs.
    const blocks: [string, boolean][] = [
      ["- /workspace/a.csv", true], ["1. `/workspace/b c.docx`", true], ["Готово, ось файли.", false], ["", false],
      ["```yaml\nvol:\n  - /workspace/data\n```", false], ["~~~~py\ndef a():\n    pass\n\n\ndef b(): pass\n~~~~", false],
      ["    - /workspace/in-code", false],
    ];
    const nb = (s: string) => s.split("\n").filter((l) => l.trim());
    let seed = 7;
    for (let k = 0; k < 2000; k++) {
      const picked = Array.from({ length: 1 + (k % 6) }, () => blocks[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % blocks.length]);
      const text = picked.map((b) => b[0]).join(k % 2 ? "\n\n" : "\n\n\n");
      const out = replyLayout(text, { files: true }).segments.map((s) => s.text).join("\n");
      expect(nb(out), text).toEqual(picked.filter((b) => !b[1]).flatMap((b) => nb(b[0])));
      for (const [b] of picked) if (/^[`~]{3}/.test(b)) expect(out, text).toContain(b);
    }
    // While streaming, a fence not yet closed is still code.
    expect(replyLayout("Ось:\n\n```sh\n- /workspace/x\n\n\n", { live: true, files: true }).segments[0].text).toContain("- /workspace/x\n\n\n");
  });
});

describe("a main conversation's shape", () => {
  const notice = (id: string) => ({ id, role: "user", metadata: { jobNotice: { outcome: "branch" } } });
  const reply = (id: string) => ({ id, role: "assistant" });
  const mine = (id: string, createdAt?: string) => ({ id, role: "user", metadata: { createdAt } });

  it("consecutive branch reports fold after the first, each with its relayed reply", () => {
    const m = [mine("u"), reply("a"), notice("n1"), reply("r1"), notice("n2"), reply("r2"), notice("n3"), reply("r3"), mine("u2")];
    expect([...branchRuns(m, false)]).toEqual([[4, ["n2", "r2", "n3", "r3"]]]);
  });

  it("a lone report is not folded, and the message being written never is", () => {
    const m = [notice("n1"), reply("r1"), mine("u"), notice("n2"), reply("r2"), notice("n3"), reply("r3")];
    expect(branchRuns(m, false).size).toBe(1);
    expect(branchRuns(m, true).size).toBe(0);
  });

  it("the digest sits at the top of what arrived unseen, never below the person's last message", () => {
    const rows = [{ c: { id: "b", updatedAt: "2026-12-09T10:00:00Z" }, g: "done" }] as never;
    const m = [mine("u1", "2026-12-09T09:00:00Z"), reply("a1"), { ...notice("n"), metadata: { jobNotice: { outcome: "branch" }, createdAt: "2026-12-09T10:00:01Z" } }, reply("r"), mine("u2", "2026-12-09T11:00:00Z")];
    expect(digestIndex(rows, m)).toBe(2);
    expect(digestIndex(rows, m.slice(0, 2))).toBe(0); // nothing newer: above the last own turn
    expect(digestIndex([], m)).toBe(-1);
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
