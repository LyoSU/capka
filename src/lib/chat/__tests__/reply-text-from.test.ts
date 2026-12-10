import { describe, expect, it } from "vitest";
import { replyTextFrom } from "../steps";

const text = (t: string) => ({ type: "text", text: t });
const tool = { type: "dynamic-tool" };
// Shown words for a row, as the reply draws them.
const shown = (parts: { type: string; text?: string }[], status?: string, live = false) =>
  parts.slice(replyTextFrom(parts, status, live)).flatMap((p) => (p.type === "text" ? [p.text] : []));

describe("replyTextFrom", () => {
  const six = [text("Створю шість файлів."), tool, text("Файл 1 готовий."), tool, text("Усі шість файлів створено.")];

  it("shows only the words after the last step of a finished turn", () => {
    expect(shown(six, "completed")).toEqual(["Усі шість файлів створено."]);
    // Legacy rows carry no status: same rule.
    expect(shown(six, undefined)).toEqual(["Усі шість файлів створено."]);
  });

  it("shows nothing while the turn runs, live or as a stored running snapshot", () => {
    expect(shown(six, "completed", true)).toEqual([]);
    expect(shown(six, "running")).toEqual([]);
    expect(shown([text("Привіт")], "running")).toEqual([]);
  });

  it("a stopped turn shows none of the words the person saw only in the typing line", () => {
    expect(shown(six, "cancelled")).toEqual([]);
    expect(shown([text("Половина відповіді")], "cancelled")).toEqual([]);
  });

  it("a turn with no steps is its words", () => {
    expect(shown([text("Відповідь")], "completed")).toEqual(["Відповідь"]);
  });

  it("a completed turn that ended on a step keeps its last words", () => {
    expect(shown([text("Створю файл."), tool, text("Готово, ще один."), tool], "completed")).toEqual(["Готово, ще один."]);
    expect(shown([tool], "completed")).toEqual([]);
  });

  it("a turn waiting on a card shows nothing before it: the continuation writes after it", () => {
    expect(shown([text("Уточню:"), { type: "tool-ask" }], "awaiting_answer")).toEqual([]);
    expect(shown([text("Видалю файл."), tool], "awaiting_approval")).toEqual([]);
  });

  it("a failed turn shows what it wrote after its last step", () => {
    expect(shown([text("Створю."), tool, text("Частина")], "failed")).toEqual(["Частина"]);
  });
});
