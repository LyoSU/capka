import { describe, it, expect } from "vitest";
import { linkNeedsConfirm } from "@/lib/link-safety";

describe("linkNeedsConfirm", () => {
  it.each([
    ["https://example.com", "https://example.com"],
    ["https://example.com/", "https://example.com"],
    ["https://example.com", "example.com"],
    ["https://www.example.com/docs", "www.example.com/docs"],
    ["https://example.com/docs/page", "example.com"],
    ["https://Example.com/Docs", "example.com/Docs"],
    ["http://localhost:3000/x", "localhost:3000"],
    ["https://uk.wikipedia.org/wiki/%D0%9A%D0%B8%D1%97%D0%B2", "https://uk.wikipedia.org/wiki/\u041a\u0438\u0457\u0432"],
  ])("opens %s shown as %s directly", (href, text) => {
    expect(linkNeedsConfirm(href, text)).toBe(false);
  });

  it.each([
    // Descriptive text: where it goes is not on screen.
    ["https://example.com/docs", "the documentation"],
    // Text that is itself a different address.
    ["https://evil.example", "https://bank.com"],
    ["https://evil.example", "bank.com"],
    ["https://bank.com.evil.example", "bank.com"],
    ["https://example.com/a", "https://example.com/b"],
    // Userinfo in front of the host.
    ["https://bank.com@evil.example", "https://bank.com@evil.example"],
    ["https://user:pw@example.com", "user:pw@example.com"],
    // Punycode / mixed-script hosts, however they are written.
    ["https://xn--pypal-4ve.com", "xn--pypal-4ve.com"],
    ["https://p\u0430ypal.com", "p\u0430ypal.com"],
    ["https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444", "\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444"],
    ["https://sub.xn--80ak6aa92e.com/path", "sub.xn--80ak6aa92e.com/path"],
    // The parser rewrites a backslash, whitespace or control character: the text is
    // checked against where the browser goes, and such an href always asks.
    ["https://evil.io\\@bank.com", "https://evil.io\\@bank.com"],
    ["https://evil.io\\@bank.com", "evil.io\\@bank.com"],
    ["https://example.com/a b", "https://example.com/a%20b"],
    ["https://example.com/a\tb", "https://example.com/a\tb"],
    ["https://exa\nmple.com", "https://exa\nmple.com"],
    ["https://example.com\u0000", "https://example.com"],
    ["https://example.com/\u007f", "https://example.com/\u007f"],
    // Not http(s), unparseable, or no text at all.
    ["mailto:a@b.c", "mailto:a@b.c"],
    ["ftp://example.com", "ftp://example.com"],
    ["javascript:alert(1)", "javascript:alert(1)"],
    ["/relative/path", "/relative/path"],
    ["not a url", "not a url"],
    ["https://example.com", ""],
    ["https://example.com", "   "],
  ])("asks before opening %s shown as %s", (href, text) => {
    expect(linkNeedsConfirm(href, text)).toBe(true);
  });
});
