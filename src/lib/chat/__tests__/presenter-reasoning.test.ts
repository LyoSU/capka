import { describe, it, expect } from "vitest";
import { toUIMessages } from "../presenter";

const row = {
  id: "a1", role: "assistant", content: "Готово.", createdAt: new Date(0), platform: "web",
  metadata: { status: "completed", parts: [{ type: "reasoning", text: "SECRET THOUGHT" }, { type: "text", text: "Готово." }] },
};

describe("toUIMessages reasoning", () => {
  it("serves no thinking to a person who has it hidden", () => {
    const [m] = toUIMessages([row], {}, { reasoning: false });
    expect(m.parts).toEqual([{ type: "text", text: "Готово." }]);
    expect(JSON.stringify(m)).not.toContain("SECRET THOUGHT");
  });

  it("keeps it when shown, and for the model's own view (the default)", () => {
    expect(toUIMessages([row], {}, { reasoning: true })[0].parts[0]).toEqual({ type: "reasoning", text: "SECRET THOUGHT" });
    expect(toUIMessages([row])[0].parts[0]).toEqual({ type: "reasoning", text: "SECRET THOUGHT" });
  });
});
