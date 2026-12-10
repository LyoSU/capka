import { describe, it, expect } from "vitest";
import { totalTokens } from "../usage";

describe("totalTokens", () => {
  it("counts cache reads inside the total, not beside it", () => {
    // The ledger stores fresh input net of cache reads; Postgres sums arrive as strings.
    const totals = { cost: 1, calls: 3, inputTokens: "1200", cachedInputTokens: "63800", outputTokens: 400 };
    expect(totalTokens(totals)).toBe(65_400);
    expect(totalTokens(totals)).toBeGreaterThanOrEqual(Number(totals.cachedInputTokens));
  });

  it("is zero for an empty period", () => {
    expect(totalTokens({ cost: 0, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })).toBe(0);
  });
});
