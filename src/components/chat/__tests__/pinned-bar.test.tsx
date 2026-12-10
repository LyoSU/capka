import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { PinnedBar, pinAt } from "../conversation/pinned-bar";
import { ChatMessage } from "../message";
import uk from "../../../../messages/uk.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

const wrap = (node: React.ReactNode) => renderToStaticMarkup(<NextIntlClientProvider locale="uk" messages={uk}>{node}</NextIntlClientProvider>);
const pins = [{ id: "a", text: "Перший" }, { id: "b", text: "", kind: "code" as const }, { id: "c", text: "Третій" }];

describe("pinAt", () => {
  it("shows the newest first, then each one pinned before it, round again", () => {
    let shown: string | null = null;
    const seen: string[] = [];
    for (let k = 0; k < 4; k++) {
      const { i, next } = pinAt(pins, shown);
      seen.push(pins[i].id);
      shown = next;
    }
    expect(seen).toEqual(["c", "b", "a", "c"]);
  });

  it("falls back to the newest when the shown pin is gone", () => {
    expect(pinAt(pins, "gone").i).toBe(2);
  });
});

describe("PinnedBar", () => {
  it("is a button named by its snippet, with the place among several and an unpin", () => {
    const html = wrap(<PinnedBar pins={pins} onJump={() => {}} onUnpin={() => {}} />);
    expect(html).toContain(`aria-label="Закріплене повідомлення 3 з 3: Третій"`);
    expect(html).toContain(">3 з 3<");
    expect(html).toContain(`aria-label="${uk.conversation.pins.unpin}"`);
    expect(html).toContain("truncate");
  });

  it("says no place for a single pin, and a plain label for a code-only message", () => {
    const html = wrap(<PinnedBar pins={[pins[1]]} onJump={() => {}} onUnpin={() => {}} />);
    expect(html).toContain(`aria-label="Закріплене повідомлення: ${uk.conversation.pins.code}"`);
    expect(html).not.toContain(" з ");
  });

  it("draws nothing without pins", () => {
    expect(wrap(<PinnedBar pins={[]} onJump={() => {}} onUnpin={() => {}} />)).toBe("");
  });

  it("says the bound with a correct Ukrainian plural", () => {
    expect(uk.conversation.pins.limit).toContain("many {# повідомлень}");
  });
});

describe("pin actions on a bubble", () => {
  const msg = (role: "user" | "assistant") => ({ id: "m1", role, parts: [{ type: "text", text: "Привіт" }], metadata: {} }) as never;
  const render = (role: "user" | "assistant", pinned: boolean, onPin?: () => void) =>
    wrap(<ChatMessage message={msg(role)} chatId="c1" pinned={pinned} onPin={onPin} />);

  it("offers Pin, or Unpin once pinned, on the person's bubble and on a reply", () => {
    for (const role of ["user", "assistant"] as const) {
      expect(render(role, false, () => {})).toContain(`aria-label="${uk.chat.message.pin}"`);
      expect(render(role, true, () => {})).toContain(`aria-label="${uk.chat.message.unpin}"`);
      expect(render(role, false)).not.toContain(`aria-label="${uk.chat.message.pin}"`);
    }
  });
});
