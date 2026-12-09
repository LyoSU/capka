import { describe, expect, it } from "vitest";
import { channelColors } from "../channel";

const at = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, createdAt: `2026-01-${String(i + 1).padStart(2, "0")}` }));

describe("channelColors", () => {
  it("gives no two projects the same colour while free ones remain", () => {
    expect(new Set(Object.values(channelColors(at(7)))).size).toBe(7);
  });

  it("starts reusing colours only once all are taken", () => {
    expect(new Set(Object.values(channelColors(at(9)))).size).toBe(7);
  });

  it("keeps an older project's colour when a newer one is added", () => {
    const before = channelColors(at(3));
    const after = channelColors(at(4));
    for (const id of Object.keys(before)) expect(after[id]).toBe(before[id]);
  });
});
