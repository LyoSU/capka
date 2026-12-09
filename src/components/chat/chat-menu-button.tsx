"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { subscribeEvents } from "@/lib/event-stream";
import { ChatContextMenu, type ChatItem } from "./chat-context-menu";

/**
 * A conversation's name in its header — itself the way into the chat's menu (rename,
 * share, pin, move, export…), like a document title. Every item already exists on
 * the branch list's row menu and this is the same component; the panel has no row
 * to borrow, so it fetches one on the first open. The NAME needs no fetch: the page
 * renders it, and `chat:title` keeps it live when the generated title lands.
 * An edit says so on the window (`chat:changed`) so the lists re-read.
 */
export function ChatMenuButton({ chatId, initialTitle, main }: { chatId: string; initialTitle?: string | null; main?: boolean }) {
  const t = useTranslations("chat");
  const [chat, setChat] = useState<ChatItem | null>(null);
  const [title, setTitle] = useState(initialTitle ?? null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  // Set while a first fetch is in flight, so the click that started it still ends
  // with its surface open rather than silently doing nothing.
  const want = useRef<"menu" | "share" | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/chats/${chatId}`);
      if (!res.ok) return;
      const row = (await res.json()) as ChatItem;
      setChat(row);
      // A main is called what it is, whatever its row's title says; keep the page's name.
      if (!main) setTitle(row.title);
      if (want.current === "menu") setMenuOpen(true);
      if (want.current === "share") setShareOpen(true);
      want.current = null;
    } catch {
      // The button simply doesn't open. Nothing was changed and nothing was lost,
      // so a toast here would be noise about an action the user can just repeat.
    }
  }, [chatId, main]);

  // A new chat opens with no name; the row gets its placeholder when the first
  // turn is queued, and the sidebar re-reads on `task:start` to show it. Do the
  // same here, so the header changes at the same moment instead of waiting for the
  // generated title after the turn.
  useEffect(
    () =>
      subscribeEvents({
        onMessage: (event) => {
          const d = event as { type?: string; chatId?: string; title?: string };
          if (d.type === "chat:title" && d.chatId === chatId && d.title) setTitle(d.title);
          else if (d.type === "task:start" && d.chatId === chatId) void load();
        },
      }),
    [chatId, load],
  );

  const show = (what: "menu" | "share") => {
    if (!chat) {
      want.current = what;
      void load();
    } else if (what === "menu") setMenuOpen(true);
    else setShareOpen(true);
  };

  const onUpdate = useCallback(() => {
    void load();
    window.dispatchEvent(new CustomEvent("chat:changed", { detail: { id: chatId } }));
  }, [load, chatId]);

  const name = title || t("untitled");

  return (
    <>
      <Button
        ref={titleRef}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`${name} — ${t("menu.options")}`}
        onClick={() => show("menu")}
        className="min-w-0 max-w-full shrink justify-start gap-1 px-3 text-read font-semibold aria-expanded:bg-fill"
      >
        <span className="truncate">{name}</span>
        <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
      </Button>
      {chat && (
        <ChatContextMenu
          chat={chat}
          onUpdate={onUpdate}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          shareOpen={shareOpen}
          onShareOpenChange={setShareOpen}
          showTrigger={false}
          contentProps={{
            anchor: titleRef,
            side: "bottom",
            align: "start",
            sideOffset: 8,
            className: "w-auto",
          }}
        />
      )}
    </>
  );
}
