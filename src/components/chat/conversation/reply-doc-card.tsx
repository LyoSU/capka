"use client";

import { useTranslations } from "next-intl";
import { ChevronRight, FileText } from "lucide-react";
import { Card } from "@/components/ui/card";
import { StateGlyph } from "@/components/ui/status-pill";
import { usePreview, useOpenBeside } from "@/components/chat/file-preview";
import { cn } from "@/lib/utils";

/**
 * A long reply as one document card (Dense mockup): the whole card is the action and
 * opens the reply in the reader, the same paper sheet a file opens in. The text is the
 * reply itself, so nothing is fetched; the reader's download saves it as Markdown.
 *
 * `live`: the reply is still being written into it — the same card, same size, with a
 * working ring and "Пишеться…" in place of the reading time, and nothing to open yet
 * (a reader opened now would hold half a document).
 */
export function ReplyDocCard({ text, title, words, chatId, live }: { text: string; title: string | null; words: number; chatId?: string; live?: boolean }) {
  const t = useTranslations("chat.reply");
  const ta = useTranslations("chat.artifact");
  const { open } = usePreview();
  const name = title ?? t("docTitle");
  const file = { path: `${name}.md`, name: `${name}.md`, chatId, text };
  const beside = useOpenBeside(file);
  return (
    <Card
      data-edge=""
      aria-busy={live || undefined}
      aria-current={beside ? "true" : undefined}
      render={live ? undefined : <button type="button" onClick={() => open([file], 0)} />}
      className={cn("mt-1 flex w-full max-w-md items-center gap-3 p-3 text-left", beside && "ring-2 ring-state-work")}
    >
      <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-tile bg-state-work-surface text-state-work">
        <FileText className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-semibold text-foreground">{name}</span>
        <span className="block truncate text-meta text-muted-foreground">
          {live ? t("docWriting") : beside ? ta("openBeside") : t("docMeta", { minutes: Math.max(1, Math.round(words / 200)) })}
        </span>
      </span>
      {live ? (
        <StateGlyph state="work" className="size-5 shrink-0 text-state-work" />
      ) : (
        <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      )}
    </Card>
  );
}
