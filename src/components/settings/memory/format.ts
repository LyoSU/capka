import type { FactSource } from "@/lib/vault/memory-page";

/**
 * The memory section's pure helpers, kept out of the components so vitest (node, no
 * renderer) can reach them. The translator always gets VALUES, never a pre-built
 * string: Ukrainian declines the words around a date differently from English.
 */

/** One day in the reader's language, the single date format on the page. */
export function formatDay(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", { day: "numeric", month: "long" }).format(new Date(iso));
}

type T = (key: string, values?: Record<string, string | number | Date>) => string;

/** Where a fact came from, as one plain sentence. */
export function formatSource(source: FactSource, locale: string, t: T): string {
  const day = (iso: string) => formatDay(iso, locale);
  switch (source.kind) {
    case "chat":
      return t("fromChat", { chat: source.main ? t("mainConversation") : source.chatTitle ?? t("untitledChat"), date: day(source.at) });
    case "chats":
      return t("fromChats", { count: source.count, chat: source.latest.main ? t("mainConversation") : source.latest.chatTitle ?? t("untitledChat"), date: day(source.latest.at) });
    case "legacy":
      return t("fromLegacy");
    case "unknown":
      return t("fromUnknown");
  }
}

/** The conversation a fact came from, when there still is one. */
export function chatHref(source: FactSource): string | null {
  if (source.kind === "chat") return `/chat/${source.chatId}`;
  if (source.kind === "chats") return `/chat/${source.latest.chatId}`;
  return null;
}

/** How many rules a space's manifest carries (`model-view.ts`); rules past it do not act. */
export const RULES_IN_PROMPT = 25;

/**
 * The default topic's STORED title. `topics.ts` creates it from `TOPIC_LABELS.general`,
 * which is English on purpose (it is prompt structure), and the page projection carries
 * no key, so the title is the only way to know it. Shown localized; a person's own
 * topic that happens to be named this way reads the same in either language.
 */
export const DEFAULT_TOPIC_TITLE = "General";
