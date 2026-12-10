import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { replyLayout, replySegments } from "../conversation/reply-doc";
import { branchRuns } from "../conversation/use-conv-effects";
import { digestAfter, repeatedReports, shownBranches } from "../conversation/conv-digest";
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

const kind = (l: ReturnType<typeof replyLayout>) => (l.doc ? "doc" : l.segments.some((x) => x.kind === "table") ? "table" : "bubble");
const STUB = `Ось короткий підсумок **квартальних показників**, які ви просили.\n\n${TABLE}\n\nЩоб перерахувати це самостійно:\n\n${CODE}\n\n${LIST}\n\nСкажіть, якщо потрібен графік.`;
const LONG = `Коротко: все гаразд.\n\n${"Довге пояснення. ".repeat(90)}\n\nА ще ось:\n\n${TABLE}`;
const HEADED = `## Порівняння постачальників\n\n${"Текст розділу. ".repeat(12)}\n\n## Висновок\n\n${"Ще текст. ".repeat(10)}\n\n${CODE}`;
const TABLE_FIRST = `${TABLE}\n\n${"Пояснення до таблиці. ".repeat(70)}\n\n# не заголовок у тексті`;

describe("replyLayout", () => {
  it("a short answer stays a bubble", () => {
    expect(kind(replyLayout("Найвигідніший — «Агро-Захід»: дешевший на 7%, везе за два дні."))).toBe("bubble");
  });

  it("a table, code and a list that stay short: bubbles around one table card, no document", () => {
    const l = replyLayout(STUB);
    expect(l.doc).toBeNull();
    expect(l.segments.map((x) => x.kind)).toEqual(["prose", "table", "prose"]);
  });

  it("the second heading starts the document, titled by the first", () => {
    const l = replyLayout(HEADED);
    expect(l.doc?.title).toBe("Порівняння постачальників");
    expect(l.segments.map((x) => x.text.trim().split("\n")[0])).toEqual(["## Порівняння постачальників"]);
  });

  it("past the length, the next block starts the document; what came before stays", () => {
    const l = replyLayout(LONG);
    expect(l.doc).not.toBeNull();
    expect(l.segments[0].text.startsWith("Коротко: все гаразд.")).toBe(true);
    expect(l.segments.some((x) => x.kind === "table")).toBe(false);
  });

  it("a heading-like line inside code is code: no title, no cut", () => {
    expect(replyLayout(`Ось:\n\n\`\`\`python\n# Порахувати\n## ще\nprint(1)\n\`\`\``).doc).toBeNull();
  });
});

describe("while it streams, a reply only grows into its final shape", () => {
  it("a table grows row by row: the row still being written is held back", () => {
    const s = replySegments(`Ось:\n\n${TABLE}\n| Центр | 7`, true);
    expect(s.map((x) => x.kind)).toEqual(["prose", "table"]);
    expect(s[1].text).toBe(TABLE);
  });

  it("a header still waiting for its rule is not shown as raw pipes", () => {
    const s = replySegments("Ось:\n\n| Регіон | Q1 |\n", true);
    expect(s.map((x) => [x.kind, x.text.trim()])).toEqual([["prose", "Ось:"]]);
  });

  // Every prefix of the final text, character by character: what is on screen is a
  // prefix of what will be. Earlier segments are final as they are; only the last one
  // may still grow; once the document card is there the part above it never changes;
  // and the kind goes only bubble → table card → document, never back.
  // A list after a table: its bare marker (`-`, `1.`) is held too, or it would show as
  // a bubble below the card and vanish the moment it turns out to name a file.
  const LISTED = `Ось:\n\n${TABLE}\n\n- /workspace/a.csv\n1. \`/workspace/b.docx\`\n- Схід росте`;
  // The demo stub's `#files` reply, verbatim: path items that carry a description stay
  // prose, and the one being written must never take the finished one above it back.
  const FILES = "Готово, я підготував чотири файли:\n\n- `/workspace/Звіт про продажі.md` — короткий звіт із висновками;\n- `/workspace/Продажі Q3.csv` — сирі дані по місяцях;\n- `/workspace/Продажі Q3.xlsx` — та сама таблиця для Excel;\n- `/workspace/Підсумок Q3.pdf` — підсумок на одну сторінку.\n\nВідкрийте будь-який, щоб переглянути.";
  it.each([["stub", STUB, false], ["long", LONG, false], ["headed", HEADED, false], ["table first", TABLE_FIRST, false], ["list after a table", LISTED, false], ["files after a table", LISTED, true], ["files reply", FILES, true]])("%s", (_, text, files) => {
    const done = replyLayout(text, { files });
    const order = ["bubble", "table", "doc"];
    let prev = "bubble";
    let shown = 0;
    let before: string[] = [];
    for (let n = 1; n <= text.length; n++) {
      const l = replyLayout(text.slice(0, n), { live: n < text.length, files });
      const k = kind(l);
      expect(order.indexOf(k), `${n}`).toBeGreaterThanOrEqual(order.indexOf(prev));
      if (k === "doc") expect(kind(done)).toBe("doc");
      prev = k;
      if (l.doc) { expect(l.segments, `${n}`).toEqual(done.segments); continue; }
      // A segment once shown never goes away.
      expect(l.segments.length, `${n}: ${JSON.stringify(text.slice(n - 12, n))}`).toBeGreaterThanOrEqual(shown);
      shown = l.segments.length;
      l.segments.forEach((s, i) => {
        // Never an empty bubble: every segment shows a word or a number, not only markup.
        expect(s.text, `${n}`).toMatch(/[\p{L}\p{N}]/u);
        expect(s.kind, `${n}`).toBe(done.segments[i].kind);
        if (i < l.segments.length - 1) expect(s.text, `${n}`).toBe(done.segments[i].text);
        else expect(done.segments[i].text.startsWith(s.text.replace(/\n+$/, "")), `${n}: ${JSON.stringify(s.text.slice(-40))}`).toBe(true);
        // A shown segment's text never gets shorter: what it showed one step ago it still shows.
        if (before[i] !== undefined) expect(s.text.startsWith(before[i]), `${n}: ${JSON.stringify(before[i].slice(-40))}`).toBe(true);
      });
      before = l.segments.map((s) => s.text.replace(/\n+$/, ""));
    }
  });

  // Stop at any character: the row is then held (laid out `live`) on the text the server
  // kept, which is never shorter than what streamed. Whatever was on screen in the last
  // streamed frame is still there — every segment, each at least as long — and an
  // unfinished table line never shows as raw pipes. The finished layout of the same text
  // is what the frozen row used to get, and it did show them.
  it("a stop at any point keeps everything the last streamed frame showed", () => {
    for (let n = 1; n < STUB.length; n++) {
      const seen = replyLayout(STUB.slice(0, n), { live: true }).segments;
      for (const m of [n, n + 1, n + 7, n + 40].filter((m) => m < STUB.length)) {
        const held = replyLayout(STUB.slice(0, m), { live: true }).segments;
        expect(held.length, `${n}→${m}`).toBeGreaterThanOrEqual(seen.length);
        seen.forEach((s, i) => expect(held[i].text.startsWith(s.text.replace(/\n+$/, "")), `${n}→${m}: ${JSON.stringify(s.text.slice(-30))}`).toBe(true));
        expect(held.filter((s) => s.kind === "prose").some((s) => /^\s*\|/m.test(s.text)), `${n}→${m}`).toBe(false);
      }
    }
    const cut = STUB.slice(0, STUB.indexOf("| Північ") + 4);
    expect(replyLayout(cut).segments.some((s) => s.kind === "prose" && /^\| Пі/m.test(s.text))).toBe(true);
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

  it("the digest stands at the end of what was there on arrival, never between a message and its reply", () => {
    const m = [mine("u1"), reply("a1"), notice("n"), reply("r")];
    expect(digestAfter(m, false)).toBe(3); // after the last reply
    expect(digestAfter([...m, mine("u2")], false)).toBe(3); // above the person's unanswered message
    expect(digestAfter([...m, mine("u2"), reply("a2")], true)).toBe(3); // above the turn still being written
    expect(digestAfter([mine("u1")], false)).toBe(-1); // at the very top
    expect(digestAfter([], false)).toBe(-1);
  });

  it("one branch, one line: a report right under the reply that started it draws none, and the digest skips what is shown", () => {
    const start = (id: string, branchId: string) => ({ id, role: "assistant", parts: [{ type: "tool-start_branch", output: { branchId, title: "Звіт" } }] });
    const report = (id: string, ...ids: string[]) => ({ id, role: "user", metadata: { jobNotice: { outcome: "branch", branches: ids.map((b) => ({ id: b, title: "Звіт" })) } } });
    const direct = [mine("u"), start("a", "b1"), report("n", "b1"), reply("r")];
    expect(repeatedReports(direct).get("n")).toEqual(new Set(["b1"]));
    // Something said in between: the report is introduced by its line again.
    const apart = [mine("u"), start("a", "b1"), mine("u2"), reply("a2"), report("n", "b1"), reply("r")];
    expect(repeatedReports(apart).size).toBe(0);
    // Only the branches that reply started.
    expect(repeatedReports([start("a", "b1"), report("n", "b1", "b2")]).get("n")).toEqual(new Set(["b1"]));
    expect(shownBranches([...apart, report("n2", "b3")])).toEqual(new Set(["b1", "b3"]));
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
