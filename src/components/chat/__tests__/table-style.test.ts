import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Tables and code blocks in a reply read as part of the answer, not as widgets
 * (Dense, Components). None of this is visible to types or lint, so the rules are
 * pinned here.
 */
const css = readFileSync("src/app/globals.css", "utf8");
const markdown = readFileSync("src/components/chat/markdown.tsx", "utf8");

function rule(selector: string): string {
  const i = css.indexOf(selector);
  expect(i, `rule for ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", i);
  return css.slice(open, css.indexOf("}", open));
}

describe("markdown tables", () => {
  it("carry no control strip; a reply's table is its own card", () => {
    expect(markdown).toMatch(/table: false/);
    expect(markdown).toMatch(/reply \? \{ \.\.\.base, table: ReplyTable \}/);
  });

  it("the header is a rule under the labels, not a band behind them", () => {
    expect(rule('[data-streamdown="table-header"] {')).toMatch(/background:\s*transparent/);
  });

  it("cells line up their digits and keep values whole", () => {
    const cells = rule('[data-streamdown="table-header-cell"],\n[data-streamdown="table-cell"] {');
    expect(cells).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(cells).toMatch(/overflow-wrap:\s*normal/);
  });

  it("in a reply the first column stays put on the card's paper while the rest scrolls", () => {
    const pinned = rule('[data-reply-table] [data-streamdown="table-header-cell"]:first-child,\n[data-reply-table] [data-streamdown="table-cell"]:first-child {');
    expect(pinned).toMatch(/position:\s*sticky/);
    expect(pinned).toMatch(/background:\s*var\(--card\)/);
  });

  it("shows three rows in the conversation; the rest open in the reader", () => {
    expect(markdown).toMatch(/const TABLE_ROWS = 3;/);
    expect(rule('[data-reply-table][data-clip] [data-streamdown="table-row"]:nth-child(n + 4) {')).toMatch(/display:\s*none/);
  });
});

describe("code blocks", () => {
  it("are a calm well with no line numbers", () => {
    expect(markdown).toMatch(/lineNumbers=\{false\}/);
    const block = rule('[data-streamdown="code-block"] {');
    expect(block).toMatch(/background:\s*var\(--fill\)/);
    expect(block).toMatch(/border:\s*none/);
    expect(rule('[data-streamdown="code-block-body"] {')).toMatch(/font-family:\s*var\(--font-mono\)/);
  });

  it("copy is a dense control that grows to 44px on touch, out of the way at rest where a hover exists", () => {
    expect(rule('[data-streamdown="code-block-actions"] > button,')).toMatch(/width:\s*2\.25rem/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\[data-streamdown="code-block-actions"\] > button,\s*\[data-streamdown="mermaid-block-actions"\] > button \{\s*width: 2\.75rem;/);
    expect(css).toMatch(/@media \(hover: hover\) \{\s*\[data-streamdown="code-block-actions"\],\s*\[data-streamdown="mermaid-block-actions"\] \{\s*opacity: 0;/);
  });
});
