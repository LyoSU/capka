import { describe, expect, it } from "vitest";
import { splitReplies, withoutReplies } from "../quick-replies";

describe("splitReplies", () => {
  it("takes the trailing line off and offers its answers", () => {
    expect(splitReplies("Зробити таблицю?\n<replies>Так, зроби|Ні, не треба</replies>")).toEqual({
      text: "Зробити таблицю?",
      replies: ["Так, зроби", "Ні, не треба"],
    });
  });

  it("leaves text without a marker untouched, byte for byte", () => {
    for (const t of ["Готово.\n", "a < b", "x <br> y", ""]) expect(splitReplies(t)).toEqual({ text: t, replies: [] });
  });

  it("never draws a line still being written", () => {
    expect(withoutReplies("Так?\n<replies>Так, зр")).toBe("Так?");
    expect(withoutReplies("Так?\n<repl")).toBe("Так?");
    expect(withoutReplies("Так?\n<")).toBe("Так?");
  });

  it("caps at three short, distinct answers and needs at least two", () => {
    expect(splitReplies("?<replies>a|b|a|c|d</replies>").replies).toEqual(["a", "b", "c"]);
    expect(splitReplies("?<replies>Так</replies>").replies).toEqual([]);
    expect(splitReplies(`?<replies>Так|${"дуже ".repeat(10)}</replies>`).replies).toEqual([]);
    expect(splitReplies("?<replies> Так ,  зроби | Ні </replies>").replies).toEqual(["Так , зроби", "Ні"]);
  });

  it("strips every line but offers only the last", () => {
    expect(splitReplies("<replies>a|b</replies>Далі?\n<replies>c|d</replies>")).toEqual({ text: "Далі?", replies: ["c", "d"] });
  });
});
