"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { subscribeEvents } from "@/lib/event-stream";
import { ChatContextMenu, type ChatItem } from "./chat-context-menu";

/**
 * The chat header's two ends: the conversation's name at the left — itself the way
 * into the chat's menu, like a document title — and Share at the right. `start`
 * and `end` are the panel's own pieces (the sidebar handle, the project badge, the
 * files button), slotted in so the header reads as one row in one order.
 *
 * Every menu action already exists on the branch list's row menu, and this is the
 * same component: the panel simply has no row to borrow the record from, so it
 * fetches one. Lazily, on the first open — the overwhelming majority of chats are
 * read and never administered, and a request per chat load would buy nothing.
 * The NAME needs no fetch: the page renders it, and `chat:title` (the event the
 * branch list swaps its row on) keeps it live when the generated title lands.
 *
 * An edit here changes the row the branch list is showing, so it says so on the
 * window and the list re-reads. A CustomEvent rather than a shared store because
 * the two components have no common owner short of the dashboard layout.
 */
export function ChatMenuButton({
  chatId,
  initialTitle,
  main,
  start,
  end,
}: {
  chatId: string;
  initialTitle?: string | null;
  /** The main conversation: it is never shared, so there is no Share button, and
   *  its menu offers only what a main allows (see ChatContextMenu). */
  main?: boolean;
  start?: ReactNode;
  end?: ReactNode;
}) {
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
      <div className="glass pointer-events-auto flex min-h-[52px] min-w-0 items-center gap-1 rounded-[26px] px-1.5">
        {start}
        <button
          ref={titleRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`${name} — ${t("menu.options")}`}
          onClick={() => show("menu")}
          className="flex h-11 min-w-0 items-center gap-1 rounded-full px-3.5 text-[17px] font-semibold text-foreground hover:bg-hover aria-expanded:bg-hover-strong"
        >
          <span className="truncate">{name}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </div>
      {/* No pill at all when it would hold nothing: a main whose files are open, or
          a branch on a phone (Share lives in the title menu there). */}
      {(end || !main) && (
        <div className={`glass pointer-events-auto flex min-h-[52px] shrink-0 items-center gap-1 rounded-[26px] px-1.5 ${end ? "" : "max-sm:hidden"}`}>
          {end}
          {!main && (
            <Hint label={t("menu.share")}>
              <Button variant="ghost" size="icon-pill" className="hidden text-muted-foreground sm:inline-flex" aria-label={t("menu.share")} onClick={() => show("share")}>
                <Share2 />
              </Button>
            </Hint>
          )}
        </div>
      )}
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
