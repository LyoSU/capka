import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { ChatMessage } from "../message";
import { toUIMessages } from "@/lib/chat/presenter";
import en from "../../../../messages/en.json";
import uk from "../../../../messages/uk.json";

/** A compaction checkpoint reads as "Earlier, in brief". (Its dated header and the
 *  "rules still apply" line sit in the closed panel, which server markup leaves out.) */
const render = (locale: "en" | "uk") => {
  const [message] = toUIMessages([{
    id: "cp", role: "assistant", content: "", createdAt: new Date("2026-03-14T12:00:00Z"), platform: "web",
    metadata: { status: "completed", compaction: { summary: "## Objective\n- the Q3 report", summarizedUpTo: "a1" } },
  }]);
  // eslint-disable-next-line react/no-children-prop
  return renderToStaticMarkup(createElement(NextIntlClientProvider, {
    locale, timeZone: "UTC", messages: locale === "uk" ? uk : en,
    children: createElement(ChatMessage, { message } as never),
  }));
};

describe("compaction divider", () => {
  it("names the recap in plain words, in both languages, as a focusable control", () => {
    expect(render("en")).toContain(en.chat.message.compacted);
    expect(render("uk")).toContain(uk.chat.message.compacted);
    expect(render("en")).toContain("focus-visible:ring-2");
    expect(render("en")).not.toContain("Context compressed");
  });
});
