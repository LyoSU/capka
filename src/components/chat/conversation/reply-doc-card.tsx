"use client";

import { useTranslations } from "next-intl";
import { ChevronRight, FileText } from "lucide-react";
import { Card } from "@/components/ui/card";
import { usePreview } from "@/components/chat/file-preview";

/**
 * A long reply as one document card (Dense mockup): the whole card is the action and
 * opens the reply in the reader, the same paper sheet a file opens in. The text is the
 * reply itself, so nothing is fetched; the reader's download saves it as Markdown.
 */
export function ReplyDocCard({ text, title, words, chatId }: { text: string; title: string | null; words: number; chatId?: string }) {
  const t = useTranslations("chat.reply");
  const { open } = usePreview();
  const name = title ?? t("docTitle");
  return (
    <Card
      render={<button type="button" onClick={() => open([{ path: `${name}.md`, name: `${name}.md`, chatId, text }], 0)} />}
      className="mt-1 flex w-full max-w-md items-center gap-3 p-3 text-left"
    >
      <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-tile bg-state-work-surface text-state-work">
        <FileText className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-semibold text-foreground">{name}</span>
        <span className="block text-meta text-muted-foreground">{t("docMeta", { minutes: Math.max(1, Math.round(words / 200)) })}</span>
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
    </Card>
  );
}
