"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, FileText } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Markdown } from "@/components/chat/markdown";

/**
 * A long reply as one document card (Dense mockup): the whole card is the action and
 * opens the reply in a reading sheet — one paper page with the prose on it, the way the
 * reader shows a file. The text is the reply itself, so nothing is fetched.
 */
export function ReplyDocCard({ text, title, words, chatId }: { text: string; title: string | null; words: number; chatId?: string }) {
  const t = useTranslations("chat.reply");
  const [open, setOpen] = useState(false);
  const name = title ?? t("docTitle");
  return (
    <>
      <Card
        render={<button type="button" onClick={() => setOpen(true)} />}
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="wide" className="gap-4 p-3 sm:p-4">
          <DialogTitle className="px-3 pt-2 pr-14">{name}</DialogTitle>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-card bg-card px-5 py-6 shadow-paper sm:px-10">
            <div className="doc-prose chat-prose mx-auto max-w-2xl text-read">
              <Markdown chatId={chatId}>{text}</Markdown>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
