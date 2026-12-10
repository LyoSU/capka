"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { nanoid } from "nanoid";
import type { FileRef } from "@/lib/constants";
import type { ReplyTo } from "@/lib/chat/contracts";
import type { ThinkAmount } from "@/lib/models/thinking";
import { haptic } from "@/lib/haptics";
import { useChatQueue } from "@/components/chat/use-chat-queue";
import { useDraftReply } from "@/components/chat/use-chat-draft";
import type { useAttachments } from "@/components/chat/use-attachments";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import { refusal, type useBackgroundChat } from "@/hooks/use-background-chat";
import type { useChatScroll } from "@/components/chat/use-chat-scroll";

type Chat = ReturnType<typeof useBackgroundChat>;

/** A message the person sent that the transcript does not show from the server yet:
 *  on its way (`sending`), saved but not loaded back (`saved`), or not sent (`failed`,
 *  with a retry). `anchor` is the reply it was sent into, drawn at that reply's tail;
 *  `""` is a reply on its way that has no row yet (the latest reply, once it has). */
export type OutboxItem = { id: string; text: string; refs: FileRef[]; replyTo?: ReplyTo; anchor: string | null; state: "sending" | "saved" | "failed" };

/** Every message id the server has shown back: rows, and what running replies took in
 *  or hold (`steers`, `inbox`). An outbox item drops the moment its id is here. */
export function serverIds(messages: { id: string; metadata?: Record<string, unknown> }[]): Set<string> {
  const ids = new Set<string>();
  for (const m of messages) {
    ids.add(m.id);
    for (const key of ["steers", "inbox"] as const) {
      for (const s of (m.metadata?.[key] as { id: string }[] | undefined) ?? []) ids.add(s.id);
    }
  }
  return ids;
}

/**
 * Everything about a message leaving the composer. Enter always sends, at once: the
 * server places it (into the running reply, or as the next turn — see placeMessage),
 * so there is no queue here. What is kept on this side is only what the server does
 * not show yet; a message that could not reach the server stays as a failed bubble,
 * in localStorage too, with a retry, and is retried when the network comes back.
 */
export function useConvSend({
  chatId, chat, model, thinkAmount, input, setInput, clearDraft, attachments, folderSync, scroll, failedText,
}: {
  chatId: string;
  chat: Chat;
  model: string;
  thinkAmount: ThinkAmount;
  input: string;
  setInput: (v: string | ((cur: string) => string)) => void;
  clearDraft: () => void;
  attachments: ReturnType<typeof useAttachments>;
  folderSync: ReturnType<typeof useFolderSync>;
  /** The scroll engine, created after this hook; read only in callbacks. */
  scroll: RefObject<ReturnType<typeof useChatScroll>["actions"] | null>;
  failedText: string;
}) {
  const tHook = useTranslations("chat.hook");
  const { messages, isLoading, sendMessage, reload } = chat;
  // Unconfirmed sends, persisted per chat: a reload or a closed tab never loses one.
  const { queued: stored, setQueued: setStored } = useChatQueue(chatId);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [reply, setReply] = useDraftReply(chatId);

  const putBack = (text: string, refs: FileRef[], e: unknown) => {
    setInput((cur) => [text, cur].filter(Boolean).join("\n\n"));
    attachments.restore(refs);
    toast.error(e instanceof Error ? e.message : failedText);
  };
  const keepFailed = (item: Omit<OutboxItem, "state">) => {
    setItems((cur) => [...cur.filter((x) => x.id !== item.id), { ...item, state: "failed" }]);
    setStored((q) => (q.some((x) => x.id === item.id) ? q : [...q, { id: item.id, text: item.text, refs: item.refs, replyTo: item.replyTo }]));
  };

  // The ordinary send: an optimistic row of its own, as before.
  const send = async (text: string, refs: FileRef[], id = nanoid(), replyTo?: ReplyTo): Promise<boolean> => {
    try {
      // Local folder changes go up first; a sync hiccup never blocks the send.
      await folderSync.pushAll().catch(() => {});
      // Claim the pin for the turn this send creates — as late as possible.
      scroll.current?.armForSend();
      const placed = await sendMessage(text, model, refs.length > 0 ? refs : undefined, id, thinkAmount, replyTo);
      // It went into the reply still running (it started or stopped meanwhile).
      if (placed) setItems((cur) => [...cur, { id, text, refs, replyTo, anchor: "", state: "saved" }]);
      setStored((q) => q.filter((x) => x.id !== id));
      return true;
    } catch (e) {
      if ((e as { offline?: boolean }).offline) keepFailed({ id, text, refs, replyTo, anchor: null });
      else putBack(text, refs, e);
      return false;
    }
  };
  // Stable sender for in-transcript buttons that speak as the person (manage cards,
  // Continue); returns `send`'s verdict so a failed Continue can re-enable itself.
  const sendRef = useRef(send);
  sendRef.current = send;
  const sendAsUser = useCallback((text: string) => sendRef.current(text, []), []);

  // A send while a reply is running: drawn at that reply's tail at once, and the
  // server folds it in at the next step, or keeps it for the turn after.
  const sendInto = async (item: Omit<OutboxItem, "state">) => {
    setItems((cur) => [...cur.filter((x) => x.id !== item.id), { ...item, state: "sending" }]);
    setStored((q) => (q.some((x) => x.id === item.id) ? q : [...q, { id: item.id, text: item.text, refs: item.refs, replyTo: item.replyTo }]));
    scroll.current?.jumpToBottom();
    try {
      await folderSync.pushAll().catch(() => {});
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId, model, thinkAmount,
          userMessage: item.text || tHook("processFiles"),
          userMessageId: item.id,
          attachedFiles: item.refs.length ? item.refs : undefined,
          replyTo: item.replyTo,
        }),
      });
      if (!res.ok) throw await refusal(res, tHook);
      const { placed } = (await res.json()) as { placed?: string };
      setItems((cur) => cur.map((x) => (x.id === item.id ? { ...x, state: "saved" } : x)));
      setStored((q) => q.filter((x) => x.id !== item.id));
      // The turn ended first: it is a turn of its own, a row after the reply.
      if (!placed) reload();
    } catch (e) {
      if (e instanceof TypeError) return keepFailed(item);
      setItems((cur) => cur.filter((x) => x.id !== item.id));
      setStored((q) => q.filter((x) => x.id !== item.id));
      putBack(item.text, item.refs, e);
    }
  };

  // The reply a send goes into: the one streaming now, or the one about to.
  const last = messages.at(-1);
  const anchor = !isLoading ? null : last?.role === "assistant" ? last.id : "";
  const route = (item: Omit<OutboxItem, "state" | "anchor">) =>
    anchor !== null ? sendInto({ ...item, anchor }) : send(item.text, item.refs, item.id, item.replyTo);

  const submit = async () => {
    const text = input.trim();
    const refs = attachments.readyRefs;
    if ((!text && refs.length === 0) || attachments.hasUploading) return;
    haptic("tap");
    clearDraft();
    attachments.clear();
    const replyTo = reply ?? undefined;
    setReply(null);
    await route({ id: nanoid(), text, refs, replyTo });
  };

  const retry = (id: string) => {
    const item = items.find((x) => x.id === id) ?? stored.find((x) => x.id === id);
    if (!item) return;
    setItems((cur) => cur.filter((x) => x.id !== id));
    void route({ id, text: item.text, refs: item.refs, replyTo: item.replyTo });
  };
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const onRetry = useCallback((id: string) => retryRef.current(id), []);

  // Back online: what failed goes again, in the order it was written.
  useEffect(() => {
    const again = () => {
      for (const x of [...items.filter((i) => i.state === "failed"), ...stored.filter((s) => !items.some((i) => i.id === s.id))]) retryRef.current(x.id);
    };
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [items, stored]);

  // What the server shows back retires the item here, and its stored copy.
  const seen = useMemo(() => serverIds(messages), [messages]);
  useEffect(() => {
    if (stored.some((s) => seen.has(s.id))) setStored((q) => q.filter((x) => !seen.has(x.id)));
  }, [seen, stored, setStored]);
  // Stored but not sent by this mount (a reload, a closed tab): not sent, as far as we know.
  const outbox = useMemo(() => [
    ...items,
    ...stored.filter((s) => !items.some((i) => i.id === s.id)).map((s) => ({ ...s, anchor: null, state: "failed" as const })),
  ].filter((x) => !seen.has(x.id)), [items, stored, seen]);

  return { submit, sendAsUser, outbox, onRetry, reply, setReply };
}
