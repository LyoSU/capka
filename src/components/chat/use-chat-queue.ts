"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { FileRef } from "@/lib/constants";
import type { ReplyTo } from "@/lib/chat/contracts";

export const QUEUE_PREFIX = "capka:queue:";

/** A message sent but not yet confirmed by the server (the outbox, see useConvSend).
 *  Attachments are already-uploaded refs (eager upload) — no bytes are held here. */
export type QueuedMessage = { id: string; text: string; refs: FileRef[]; replyTo?: ReplyTo };

/**
 * Per-chat outbox, persisted to localStorage so a message the server has not
 * confirmed survives a chat switch, a reload, or a closed tab — the same
 * treatment {@link useChatDraft} gives the composer draft. ChatPanel is mounted
 * with `key={chatId}`, so navigating away unmounts it and would otherwise drop
 * the in-memory outbox on the floor; localStorage outlives the remount.
 *
 * Built on useSyncExternalStore + StorageEvent like the draft hook: a stable
 * empty-array SSR snapshot avoids hydration churn, and writing dispatches a
 * `storage` event so this document re-renders (the native event only crosses
 * tabs) — which also keeps the queue in sync if the chat is open twice.
 */
function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

// useSyncExternalStore compares snapshots by reference and re-reads on every
// render, so getSnapshot MUST return the same array until the data actually
// changes — re-parsing JSON each call hands back a fresh array and spins React
// into an infinite render loop. Cache the parsed value keyed by its raw string;
// a single shared empty array keeps the "nothing queued" snapshot stable too.
const EMPTY: QueuedMessage[] = [];
const cache = new Map<string, { raw: string; parsed: QueuedMessage[] }>();

export function readQueue(key: string): QueuedMessage[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return EMPTY;
  }
  if (!raw) return EMPTY;
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.parsed;
  try {
    const parsed = JSON.parse(raw) as QueuedMessage[];
    cache.set(key, { raw, parsed });
    return parsed;
  } catch {
    return EMPTY;
  }
}

/**
 * Fold a queue this tab computed back onto whatever is stored NOW.
 *
 * `base` is the queue this tab read before computing, `next` what it wants, `stored`
 * what is on disk at the moment of writing. Anything in `stored` that this tab never
 * saw (in neither `base` nor `next`) was written by ANOTHER tab between the two, and
 * a plain `setItem(next)` would erase it — the same chat open twice, one tab
 * enqueueing while the other dequeues, and one person's typed message is gone with
 * no copy anywhere.
 *
 * Deliberately asymmetric: an item this tab still wants is kept even if another tab
 * has since dequeued it. Re-sending is recoverable — the queued id rides into the
 * POST as the message id, so the server's insert no-ops and the drain drops any item
 * it finds already in the transcript — whereas losing typed text is not.
 *
 * NOT a compare-and-swap, and knowingly so. `getItem` and `setItem` here sit in one
 * synchronous block with nothing awaited between them, but localStorage offers no
 * atomic swap across tabs, so two tabs interleaving inside that window can still
 * both observe the same array and the second write erase the first tab's item. The
 * fix that closes it for real is a key per item, which trades this window for a
 * storage-schema change: enumerating keys on every read, a separate sequence field
 * to keep the send order, and a migration for queues already on disk. Declined as
 * the larger risk of the two — the window is microseconds wide and needs the same
 * chat open twice with both tabs typing into it, whereas the guaranteed loss this
 * hook used to have (dequeue before the POST committed) is closed in useConvSend.
 * Recorded here rather than fixed; revisit if the queue ever holds anything a user
 * cannot simply retype.
 */
export function mergeQueue(
  stored: QueuedMessage[],
  base: QueuedMessage[],
  next: QueuedMessage[],
): QueuedMessage[] {
  const seen = new Set([...base, ...next].map((m) => m.id));
  const foreign = stored.filter((m) => !seen.has(m.id));
  // Identity-stable on the common path: no foreign item means `next` is the answer,
  // which keeps the useSyncExternalStore snapshot from churning.
  return foreign.length ? [...next, ...foreign] : next;
}

export function useChatQueue(chatId: string) {
  const key = QUEUE_PREFIX + chatId;

  const queued = useSyncExternalStore(
    subscribe,
    () => readQueue(key),
    () => EMPTY,
  );

  const write = useCallback(
    (next: QueuedMessage[]) => {
      try {
        if (next.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      } catch {}
    },
    [key],
  );

  // Mirrors a useState setter (value OR updater) so it's a drop-in for the old
  // `setQueued`. The updater reads the live stored value — never a stale closure
  // — so concurrent enqueue/remove/drain all compose against the latest queue.
  //
  // Re-read once more at write time and merged: `localStorage.setItem` is a blind
  // whole-array overwrite, so a second tab that wrote between our read and our write
  // would be erased. See {@link mergeQueue}.
  const setQueued = useCallback(
    (next: QueuedMessage[] | ((cur: QueuedMessage[]) => QueuedMessage[])) => {
      const base = readQueue(key);
      const wanted = typeof next === "function" ? next(base) : next;
      write(mergeQueue(readQueue(key), base, wanted));
    },
    [key, write],
  );

  return { queued, setQueued };
}
