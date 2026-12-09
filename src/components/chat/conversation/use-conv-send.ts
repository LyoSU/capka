"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { nanoid } from "nanoid";
import type { FileRef } from "@/lib/constants";
import type { ThinkAmount } from "@/lib/models/thinking";
import { haptic } from "@/lib/haptics";
import { useChatQueue, drainQueue, type QueuedMessage } from "@/components/chat/use-chat-queue";
import type { useAttachments } from "@/components/chat/use-attachments";
import type { useFolderSync } from "@/components/chat/use-folder-sync";
import type { useBackgroundChat } from "@/hooks/use-background-chat";
import type { useChatScroll } from "@/components/chat/use-chat-scroll";

type Chat = ReturnType<typeof useBackgroundChat>;

/**
 * Everything about a message leaving the composer: the direct send, the queue a
 * message joins while a reply is running (drawn as ghosts, drained one by one once the
 * chat frees up), and the steer that folds text into the running turn instead. Lifted
 * out of the panel unchanged — the order of these guards IS the behaviour.
 */
export function useConvSend({
  chatId, chat, model, thinkAmount, input, setInput, clearDraft, attachments, folderSync, scroll, modelGone, failedText,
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
  /** The chat's model is gone: queued messages wait for another one. */
  modelGone: boolean;
  failedText: string;
}) {
  const { messages, isLoading, historyLoaded, sendMessage, awaitingInput, settling } = chat;
  // Messages typed while a reply streams, persisted per chat so they survive a remount.
  const { queued, setQueued } = useChatQueue(chatId);
  const dispatchingRef = useRef(false);
  // Synchronous "a direct send is in flight": `isLoading` flips only on the next
  // commit, and a fast second submit would otherwise race out as a concurrent send.
  const sendingRef = useRef(false);

  const send = async (text: string, refs: FileRef[], id?: string): Promise<boolean> => {
    try {
      // Local folder changes go up first; a sync hiccup never blocks the send.
      await folderSync.pushAll().catch(() => {});
      // Claim the pin for the turn this send creates — as late as possible.
      scroll.current?.armForSend();
      await sendMessage(text, model, refs.length > 0 ? refs : undefined, id, thinkAmount);
      return true;
    } catch (e) {
      // The hook rolled its bubble back: put the words (and files) back in the composer.
      setInput((cur) => [text, cur].filter(Boolean).join("\n\n"));
      attachments.restore(refs);
      toast.error(e instanceof Error ? e.message : failedText);
      return false;
    }
  };
  // Stable sender for in-transcript buttons that speak as the person (manage cards,
  // Continue); returns `send`'s verdict so a failed Continue can re-enable itself.
  const sendRef = useRef(send);
  sendRef.current = send;
  const sendAsUser = useCallback((text: string) => sendRef.current(text, []), []);

  // Steers sent for the running turn, drawn on its rail before the snapshot has them.
  const [pendingSteers, setPendingSteers] = useState<{ id: string; text: string }[]>([]);
  useEffect(() => {
    if (!isLoading) setPendingSteers([]);
  }, [isLoading]);

  // Fold text into the running turn. False when the turn can no longer take it; the
  // caller then queues. The task id is resolved on demand: the turn may not be ours.
  const steer = async (id: string, text: string): Promise<boolean> => {
    try {
      const taskId: string | null = await fetch(`/api/tasks?chatId=${chatId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((task) => (task?.status === "running" ? (task.id as string) : null));
      if (!taskId) return false;
      const res = await fetch(`/api/tasks/${taskId}/steer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, text }),
      });
      if (!res.ok) return false;
      setPendingSteers((cur) => [...cur, { id, text }]);
      scroll.current?.jumpToBottom();
      return true;
    } catch {
      return false;
    }
  };
  // Never into a turn suspended on the person's own decision, nor before history loads.
  const canSteer = isLoading && !awaitingInput && historyLoaded;

  // The composer is never locked by a waiting card (Components: "Завжди вільне й завжди
  // надсилає"). A message the person sends WHILE an ask or approval waits goes past it:
  // the server settles the card in the same commit (an ask as skipped, an approval as
  // undecided — never approved; see `settleMovedPast`) and the message is the next turn,
  // which reads the skipped question and the person's own words. So the typed text is
  // their answer, in their words. Only messages queued BEFORE the card appeared stay
  // parked behind it, since nobody had seen the card when they were written; an
  // explicit send releases them, in the order they were written.
  const lastId = messages.at(-1)?.id ?? null;
  const [passed, setPassed] = useState<string | null>(null);
  const waits = awaitingInput && passed !== lastId;

  const submit = async (opts?: { steer?: boolean }) => {
    const text = input.trim();
    const refs = attachments.readyRefs;
    if ((!text && refs.length === 0) || attachments.hasUploading) return;
    haptic("tap");
    clearDraft();
    attachments.clear();
    if (awaitingInput) setPassed(lastId);
    if (opts?.steer && canSteer && text && refs.length === 0 && (await steer(nanoid(), text))) return;
    // Busy, draining, mid-send or not loaded yet: queue it (nanoid ids ride into the
    // POST, so a double drain collapses server-side) and show it arrive.
    if (!historyLoaded || isLoading || queued.length > 0 || dispatchingRef.current || sendingRef.current) {
      setQueued((q) => [...q, { id: nanoid(), text, refs }]);
      scroll.current?.jumpToBottom();
      return;
    }
    sendingRef.current = true;
    try {
      await send(text, refs);
    } finally {
      sendingRef.current = false;
    }
  };

  // The item being drained: already out of storage, held so its ghost does not blink.
  const [sending, setSending] = useState<QueuedMessage | null>(null);
  // Ghosts drop the instant their real bubble (same id) exists; the drain reads it live.
  const messageIds = useMemo(() => new Set(messages.map((m) => m.id)), [messages]);
  const messageIdsRef = useRef(messageIds);
  messageIdsRef.current = messageIds;
  // Ids drawn as a ghost, so the real bubble solidifies in place.
  const ghostedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const q of queued) ghostedRef.current.add(q.id);
    if (sending) ghostedRef.current.add(sending.id);
  }, [queued, sending]);

  // An open ghost editor parks the drain; so does a reply waiting on a card (or a
  // finished turn whose rows are still on their way back).
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingIdRef = useRef<string | null>(null);
  editingIdRef.current = editingId;
  const awaitingRef = useRef(waits);
  awaitingRef.current = waits || settling;

  useEffect(() => {
    if (!historyLoaded || isLoading || dispatchingRef.current || queued.length === 0) return;
    if (modelGone || editingId || waits || settling) return;
    const batch = queued;
    dispatchingRef.current = true;
    void drainQueue(batch, {
      editing: () => editingIdRef.current !== null,
      awaiting: () => awaitingRef.current,
      committed: () => messageIdsRef.current,
      dequeue: (id) => setQueued((q) => q.filter((m) => m.id !== id)),
      setSending,
      send,
    }).finally(() => { dispatchingRef.current = false; setSending(null); });
    // `modelGone` on purpose: picking a live model is what releases a parked queue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, queued, historyLoaded, editingId, modelGone, waits, settling]);

  return { submit, sendAsUser, steer, canSteer, waits, queued, setQueued, sending, messageIds, ghostedRef, editingId, setEditingId, pendingSteers };
}
