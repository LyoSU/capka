import { describe, it, expect } from "vitest";
import { shownReply } from "../shown-reply";

const tool = { type: "tool-call" };
const result = { type: "tool-result" };
const text = (t: string) => ({ type: "text", text: t });

describe("shownReply", () => {
  it("the words after the last step, not what was said on the way", () => {
    const parts = [text("Передаю це окремій гілці."), tool, result, text("Гілку запущено, звіт буде за хвилину.")];
    const content = "Передаю це окремій гілці.\n\nГілку запущено, звіт буде за хвилину.";
    expect(shownReply(content, "completed", parts)).toBe("Гілку запущено, звіт буде за хвилину.");
  });

  it("a table is skipped for the prose around it, the replies line dropped", () => {
    const reply = "| Канал | Виручка |\n|---|---|\n| Сайт | 120 |\n\n**Сайт** дав найбільше.\n\n<replies>Так|Ні</replies>";
    expect(shownReply(reply, "completed", [tool, result, text(reply)])).toBe("Сайт дав найбільше.");
  });

  it("a reply that is only a table or code has no line", () => {
    expect(shownReply("| a | b |\n|---|---|\n| 1 | 2 |", "completed", null)).toBeNull();
    expect(shownReply("```py\nprint(1)\n```", "completed", null)).toBeNull();
  });

  it("without parts (an old row) or while running, the content", () => {
    expect(shownReply("## Звіт\n\nГотово", null, null)).toBe("Звіт Готово");
    expect(shownReply("Раніше", "running", [text("Пишу…")])).toBe("Раніше");
  });

  it("a completed turn with nothing after its last step keeps its last words", () => {
    expect(shownReply("Створюю файл.", "completed", [text("Створюю файл."), tool, result])).toBe("Створюю файл.");
  });
});
