import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { AskCard } from "../ask-card";
import uk from "../../../../messages/uk.json";

const form = { title: "Q", fields: [{ id: "f", label: "Період", type: "text" }] } as never;
const render = (value: Record<string, unknown>) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="uk" messages={uk}>
      <AskCard messageId="m1" form={form} value={value as never} state="output-available" />
    </NextIntlClientProvider>,
  );

describe("a settled question", () => {
  it("says the conversation moved on when nobody answered it", () => {
    const html = render({ action: "skip", values: {}, movedPast: true });
    expect(html).toContain(uk.chat.ask.notAnswered);
    expect(html).not.toContain(uk.chat.ask.skipped);
  });

  it("still says Skipped when the person pressed it", () => {
    expect(render({ action: "skip", values: {} })).toContain(uk.chat.ask.skipped);
  });
});

// The sheet portals, which a static render does not reach: draw its content in place.
vi.mock("@/components/ui/sheet", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  return { Sheet: Pass, SheetContent: Pass, SheetTitle: Pass };
});
import { MessageDetails } from "../message-details";
const details = (estimated?: boolean, isAdmin = true) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="uk" messages={uk}>
      <MessageDetails open onOpenChange={() => {}} createdAt="2026-12-10T10:00:00Z" isAdmin={isAdmin}
        details={{ model: "m", usage: { input: 10, output: 5, cached: 0, estimated } }} />
    </NextIntlClientProvider>,
  );

describe("a stopped turn's details", () => {
  it("says the figures are estimates, to an admin", () => {
    expect(details(true)).toContain(uk.chat.details.estimated);
    expect(details(undefined)).not.toContain(uk.chat.details.estimated);
    expect(details(true, false)).not.toContain(uk.chat.details.estimated);
  });
});
