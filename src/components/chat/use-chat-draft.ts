"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ReplyTo } from "@/lib/chat/contracts";

/** Exported so the command palette can seed a new chat's draft (Tab on a search). */
export const DRAFT_PREFIX = "capka:draft:";
const REPLY_PREFIX = "capka:draft-reply:";
/** Chat ids with a stored draft, least recently written first: what eviction reads. */
const INDEX_KEY = "capka:draft-index";
/** The bound on what drafts keep on this device: the most recent conversations, and a
 *  total size. Past either, the oldest OTHER drafts go; the one being written never is,
 *  since localStorage is its only copy and cutting it would cut the person's text. */
export const MAX_DRAFTS = 30;
export const MAX_DRAFT_CHARS = 200_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/**
 * Notes `chatId` as just written (or gone, when `present` is false) and drops the
 * oldest other drafts past {@link MAX_DRAFTS} or {@link MAX_DRAFT_CHARS}. Drafts saved
 * before the index existed join it as the oldest.
 */
export function touchDraft(store: Store, chatId: string, present: boolean): void {
  let order: string[];
  try {
    order = JSON.parse(store.getItem(INDEX_KEY) ?? "[]");
    if (!Array.isArray(order)) order = [];
  } catch {
    order = [];
  }
  const stray: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    const id = k?.startsWith(DRAFT_PREFIX) ? k.slice(DRAFT_PREFIX.length) : k?.startsWith(REPLY_PREFIX) ? k.slice(REPLY_PREFIX.length) : null;
    if (id && !order.includes(id) && !stray.includes(id)) stray.push(id);
  }
  order = [...stray, ...order].filter((id) => id !== chatId);
  if (present) order.push(chatId);
  const size = (id: string) => (store.getItem(DRAFT_PREFIX + id)?.length ?? 0) + (store.getItem(REPLY_PREFIX + id)?.length ?? 0);
  let total = order.reduce((n, id) => n + size(id), 0);
  while (order.length > 1 && order[0] !== chatId && (order.length > MAX_DRAFTS || total > MAX_DRAFT_CHARS)) {
    const id = order.shift()!;
    total -= size(id);
    store.removeItem(DRAFT_PREFIX + id);
    store.removeItem(REPLY_PREFIX + id);
  }
  if (order.length) store.setItem(INDEX_KEY, JSON.stringify(order));
  else store.removeItem(INDEX_KEY);
}

/**
 * Per-chat composer draft, persisted to localStorage so a typed-but-unsent
 * message survives a reload, a closed tab, or a failed send. Built on the same
 * useSyncExternalStore + StorageEvent pattern as the workspace panel's view
 * preference: a stable SSR snapshot ("") means the controlled <textarea> never
 * trips a hydration mismatch, and the value adopts the stored draft on the client
 * with no flash. localStorage is the single source of truth, so `setDraft`'s
 * updater form reads the live value — no stale closure on the async
 * restore-after-failure path.
 *
 * An empty draft removes its key rather than storing "", so chats the user only
 * glanced at leave no stale entry. Writing dispatches a `storage` event so this
 * document re-renders (the native event only fires across tabs) — which also
 * keeps the same chat's draft in sync if it's open in two tabs. Bounded by
 * {@link touchDraft}.
 */
function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/** One stored string per chat under `prefix`, written through the bound. */
function useStoredString(prefix: string, chatId: string) {
  const key = prefix + chatId;
  const value = useSyncExternalStore(subscribe, () => read(key), () => "");
  const write = useCallback(
    (next: string) => {
      try {
        if (next) localStorage.setItem(key, next);
        else localStorage.removeItem(key);
        touchDraft(localStorage, chatId, !!(read(DRAFT_PREFIX + chatId) || read(REPLY_PREFIX + chatId)));
        window.dispatchEvent(new StorageEvent("storage", { key }));
      } catch {}
    },
    [key, chatId],
  );
  return { value, key, write };
}

export function useChatDraft(chatId: string) {
  const { value: draft, key, write } = useStoredString(DRAFT_PREFIX, chatId);

  // Mirrors the useState setter (value OR updater) so it's a drop-in for the old
  // `setInput`. The updater reads from localStorage — always current — so the
  // async restore path can prepend to whatever the user typed since.
  const setDraft = useCallback(
    (next: string | ((cur: string) => string)) => {
      write(typeof next === "function" ? next(read(key)) : next);
    },
    [key, write],
  );

  const clearDraft = useCallback(() => write(""), [write]);

  return { draft, setDraft, clearDraft };
}

/** The quote a draft answers (Reply on a bubble), kept beside the draft's text so it
 *  survives the same reload or trip away. A `useState` pair. */
export function useDraftReply(chatId: string): [ReplyTo | null, (next: ReplyTo | null) => void] {
  const { value, write } = useStoredString(REPLY_PREFIX, chatId);
  // Memoised on the stored string: the composer focuses itself when the quote changes.
  const reply = useMemo(() => {
    try {
      return value ? (JSON.parse(value) as ReplyTo) : null;
    } catch {
      return null;
    }
  }, [value]);
  const set = useCallback((next: ReplyTo | null) => write(next ? JSON.stringify(next) : ""), [write]);
  return [reply, set];
}
