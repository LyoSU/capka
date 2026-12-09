import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/** The ask card's options: one shared single-choice control, toggles for several-of. */
const ASK = "src/components/chat/ask-card.tsx";

describe("ask card options", () => {
  const ask = readFileSync(ASK, "utf8");

  it("a single choice goes through the shared Choice rows", () => {
    expect(ask).toMatch(/<Choice\b/);
  });

  it("a multi-select keeps a state per row — several can be on at once", () => {
    expect(ask).toMatch(/aria-pressed=\{on\}/);
  });
});
