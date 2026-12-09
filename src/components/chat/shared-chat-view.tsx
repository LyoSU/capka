"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { MessagesSquare } from "lucide-react";
import { toast } from "sonner";

import { ChatMessage } from "@/components/chat/message";
import { PreviewProvider } from "@/components/chat/file-preview";
import { EmptyState } from "@/components/ui/empty-state";
import { ClawMark } from "@/components/brand/claw-mark";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";

/**
 * Read-only render of a published conversation. Reuses ChatMessage with no
 * interaction handlers and no chatId — which disables editing, forking,
 * attachment tiles and workspace-link resolution by construction, so nothing
 * here can reach the owner's authed endpoints. A signed-in visitor gets a
 * "clone into my account" action; everyone else gets a sign-in prompt.
 */
export function SharedChatView({
  title,
  token,
  messages,
  canClone,
}: {
  title: string | null;
  token: string;
  messages: unknown[];
  canClone: boolean;
}) {
  const t = useTranslations("chat.share");
  const tc = useTranslations("chat");
  const router = useRouter();
  const [cloning, setCloning] = useState(false);

  async function clone() {
    setCloning(true);
    try {
      const res = await fetch("/api/chats/clone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) throw new Error("clone failed");
      const { id } = (await res.json()) as { id: string };
      router.push(`/chat/${id}`);
    } catch {
      toast.error(t("cloneFailed"));
      setCloning(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="glass sticky top-3 z-10 mx-3 flex min-h-[52px] items-center gap-2 rounded-bar px-2">
        <Link href="/" aria-label="Capka" className="flex size-11 shrink-0 items-center justify-center rounded-full text-foreground">
          <ClawMark className="size-6" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-read font-semibold">{title || tc("untitled")}</h1>
          <p className="text-caption text-muted-foreground">{t("readOnly")}</p>
        </div>
        {canClone ? (
          <Button size="default" onClick={clone} disabled={cloning}>
            {cloning ? t("cloning") : t("clone")}
          </Button>
        ) : (
          <Link href="/login" className={buttonVariants({ variant: "fill", size: "default" })}>
            {/* The full label does not fit beside a title on a phone. */}
            <span className="sm:hidden">{t("signIn")}</span>
            <span className="max-sm:hidden">{t("signInToClone")}</span>
          </Link>
        )}
      </header>

      {/* The reader, for a long reply's document card: it opens over the page here. */}
      <PreviewProvider>
        <main className="flex-1 overflow-y-auto pb-24 pt-6">
          <div className="mx-auto max-w-3xl lg:max-w-4xl">
            {/* A conversation can be published before anything is said in it, and
                the header alone over blank space reads as a page that failed. */}
            {messages.length === 0 && <EmptyState icon={MessagesSquare} title={t("noMessages")} />}
            {/* Capka's own notice rows say nothing here: no branch link line on a public
                page (the reply that relays the report stays). */}
            {messages.filter((m) => !(m as { metadata?: { jobNotice?: unknown } }).metadata?.jobNotice).map((m) => {
              const msg = m as { id: string; role: string };
              return (
                <div key={msg.id} data-role={msg.role}>
                  <ChatMessage message={msg as never} />
                </div>
              );
            })}
          </div>
        </main>
      </PreviewProvider>
    </div>
  );
}
