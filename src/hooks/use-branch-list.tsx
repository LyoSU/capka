"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { subscribeEvents } from "@/lib/event-stream";
import { alertTitle, createReplyAlerts, type AlertContext } from "@/lib/reply-alerts";
import { resolveBranchState } from "@/lib/branches/state";
import type { BranchState } from "@/lib/branches/types";
import { deriveTabState } from "@/lib/tab-state";
import { useTabState } from "@/hooks/use-tab-state";

/** Why a branch is stopped waiting for a person, derived server-side from its last
 *  message (GET /api/chats). Nothing is stored: the user's next message becomes
 *  the last message, so answering is what clears it. */
type Attention = { kind: "approval" | "ask" | "failed"; since: string };

/** One conversation branch as GET /api/chats lists it. */
export type BranchItem = {
  id: string;
  // "main" only on the bucket's rows for a main conversation (see `mains`).
  kind?: string;
  title: string | null;
  projectId: string | null;
  // Set when the agent of that main conversation started this branch (start_branch).
  parentChatId?: string | null;
  // The owning project's name (LEFT JOIN) — the project chip. Null for loose branches.
  projectName?: string | null;
  pinned: boolean | null;
  archived: boolean | null;
  updatedAt: string | null;
  source: string | null;
  visibility: string | null;
  shareToken: string | null;
  // An assistant reply landed since the user last opened it (chats.lastReadAt).
  unread?: boolean;
  // A task is queued/generating right now. Seeded by the API, kept live by SSE.
  running?: boolean;
  // Stopped on an approval card, a question, or a failure — only a person moves it.
  attention?: Attention | null;
  // The last reply failed, even once seen (then `attention` is gone): the card still says so.
  failed?: boolean;
  // The person stopped the last reply: the card says so rather than "Done".
  stopped?: boolean;
  // A main's rows only (`channels`): the start of its last reply, Markdown and all.
  lastReply?: string | null;
  // A failed branch's error category (errors.llm.<key>), localized client-side; never the stored English sentence.
  lastErrorCategory?: string | null;
};

/** The state a row shows, read from `running`/`attention`, which SSE flips in place
 *  between refetches. */
export const branchState = (c: BranchItem): BranchState =>
  resolveBranchState({ attention: c.attention, running: !!c.running });

// Mirror the server's ORDER BY (pinned DESC, updatedAt DESC, id DESC) so a merged
// page lands exactly where the cursor would have put it.
function sortChats(list: BranchItem[]): BranchItem[] {
  return [...list].sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    if (ta !== tb) return tb - ta;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

// Incoming rows overwrite by id (server fields are authoritative) and already-loaded
// older pages are kept, so an SSE head refresh never drops what "show more" loaded.
function mergeChats(prev: BranchItem[], incoming: BranchItem[]): BranchItem[] {
  const map = new Map(prev.map((c) => [c.id, c]));
  for (const c of incoming) map.set(c.id, { ...map.get(c.id), ...c });
  return sortChats([...map.values()]);
}

type BranchList = {
  chats: BranchItem[];
  /** False until the first page has answered — the skeleton, not the empty state. */
  loaded: boolean;
  /** Keyset cursor for the next page; null once everything is loaded. */
  nextCursor: string | null;
  loadingMore: boolean;
  loadMore: () => void;
  /** Replace the list with a fresh first page — after a pin/archive/delete, where
   *  rows must drop out and a merge cannot remove them. */
  reload: () => void;
  /** The main conversation on screen (at / or /projects/<id>, which carry no chat id):
   *  read on open and counted in the tab like the open branch. */
  setOpenMain: (main: { id: string; running: boolean } | null) => void;
  /** The person's main conversations (theirs and their projects') that stopped for
   *  them — from the "needs you" bucket, never mixed into `chats`. */
  mains: BranchItem[];
  /** Every main conversation (the person's own and each project's), with its last
   *  reply — what the nav says under a channel's name. Read with the bucket. */
  channels: BranchItem[];
  /** The open main's agent-started branches, archived too (its cards), patched live
   *  like the list; `at` is when the read began, so a card younger than it does not
   *  take its absence for a deletion. Null until read, or with no main open. */
  started: { rows: BranchItem[]; at: number } | null;
  /** Marks these branches read at once, as opening each would; resolves to the undo
   *  (null when the mark did not reach the server, nothing changed). */
  markAllRead: (ids: string[]) => Promise<(() => Promise<void>) | null>;
};

const BranchListContext = createContext<BranchList | null>(null);

/** The person's branches, shared by the sidebar's "needs you" dot, the /branches
 *  page and the branches panel beside a main conversation. */
export function useBranchList(): BranchList {
  const ctx = useContext(BranchListContext);
  if (!ctx) throw new Error("useBranchList outside BranchListProvider");
  return ctx;
}

/** The same list, or null outside the dashboard (a published conversation's page). */
export const useBranchListIfAny = () => useContext(BranchListContext);

const page = (cursor?: string | null) =>
  fetch(`/api/chats${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`).then(async (r) =>
    r.ok
      ? { rows: (await r.json()) as BranchItem[], cursor: r.headers.get("X-Next-Cursor") }
      : { rows: [] as BranchItem[], cursor: null },
  );

/**
 * One list, one event subscription and one mark-read for the whole dashboard. Also
 * drives the tab (title, favicon, app badge) — the only way to notice a branch from
 * another tab or app, so it carries the same state the rows do.
 */
export function BranchListProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [chats, setChats] = useState<BranchItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [openMain, setOpenMain] = useState<{ id: string; running: boolean } | null>(null);
  const [channels, setChannels] = useState<BranchItem[]>([]);
  // The mains stopped for the person: the bucket's own share of the channels.
  const mains = channels.filter((c) => c.attention);
  const [started, setStarted] = useState<BranchList["started"]>(null);
  const openMainId = openMain?.id;
  const activeChatId = pathname.startsWith("/chat/") ? pathname.split("/")[2] : openMain?.id ?? null;
  // A reply finished in the open branch while this tab was in the background.
  const [doneWhileAway, setDoneWhileAway] = useState(false);
  // Branches whose reply finished elsewhere during this page session — what the tab
  // counts (see deriveTabState). Opening a branch takes it out again.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) setDoneWhileAway(false); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Branches whose mark-read POST is still in flight. A refresh that races the POST
  // would report them unread again and flash the dot, so the flag is forced off for
  // these until the POST settles; afterwards the server is authoritative again.
  const pendingReadRef = useRef<Set<string>>(new Set());
  const reconcileReads = useCallback((rows: BranchItem[]): BranchItem[] => {
    const pending = pendingReadRef.current;
    if (pending.size === 0) return rows;
    // A failed reply is cleared by opening the branch, exactly like unread (the
    // server applies the same lastReadAt rule), so the in-flight override covers it.
    return rows.map((r) =>
      pending.has(r.id) && (r.unread || r.attention?.kind === "failed")
        ? { ...r, unread: false, attention: r.attention?.kind === "failed" ? null : r.attention }
        : r,
    );
  }, []);

  // The "needs you" bucket, fetched separately because the list is paginated and a
  // branch that stopped for a person can sit pages down. Purely ADDITIVE: resolving
  // one writes a message, which bumps it onto the first page where the head refresh
  // is authoritative — and the SSE task:start below clears it the same second.
  const refreshAttention = useCallback(() => {
    return fetch("/api/chats?attention=true&mains=all")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: BranchItem[]) => {
        // Every main comes back each time, so they replace the last answer.
        setChannels(reconcileReads(rows.filter((r) => r.kind === "main")));
        setChats((prev) => mergeChats(prev, reconcileReads(rows.filter((r) => r.kind !== "main"))));
      })
      .catch(() => {});
  }, [reconcileReads]);

  const reload = useCallback(() => {
    page()
      .then(({ rows, cursor }) => {
        setChats(sortChats(reconcileReads(rows)));
        setNextCursor(cursor);
      })
      .catch(() => {})
      .finally(() => {
        // After the reset, not before: a reset REPLACES the list, so a bucket
        // response that arrived first would be discarded by it. Loaded once the
        // bucket has answered too, so a branch waiting for the person is in the
        // list's first paint rather than pushing every group down a moment later.
        void refreshAttention().finally(() => setLoaded(true));
      });
  }, [reconcileReads, refreshAttention]);

  // Head refresh: merge the first page in — new branches, reordering, fresh
  // unread/running/title — keeping older loaded pages and the cursor.
  const refreshHead = useCallback(() => {
    page()
      .then(({ rows }) => setChats((prev) => mergeChats(prev, reconcileReads(rows))))
      .catch(() => {});
    // Not `loaded`: the mount's reload says that, once the waiting bucket is in too.
  }, [reconcileReads]);

  const loadMore = useCallback(() => {
    if (loadingMoreRef.current || !nextCursor) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    page(nextCursor)
      .then(({ rows, cursor }) => {
        setChats((prev) => mergeChats(prev, reconcileReads(rows)));
        setNextCursor(cursor);
      })
      .catch(() => {})
      .finally(() => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, [nextCursor, reconcileReads]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Kept apart from `chats`: it holds archived rows, which the lists must not show.
  const refreshStarted = useCallback(() => {
    if (!openMainId) return setStarted(null);
    const at = Date.now();
    fetch(`/api/chats?parent=${encodeURIComponent(openMainId)}&archived=all`)
      .then((r) => (r.ok ? r.json() : null))
      .then((rows: BranchItem[] | null) => rows && setStarted({ rows: reconcileReads(rows), at }))
      .catch(() => {});
  }, [openMainId, reconcileReads]);
  useEffect(() => { refreshStarted(); }, [refreshStarted]);

  // Navigation → merge-refresh.
  const refreshHeadRef = useRef(refreshHead);
  useEffect(() => { refreshHeadRef.current = refreshHead; }, [refreshHead]);
  useEffect(() => {
    refreshHeadRef.current();
  }, [pathname]);

  // Persist "read" on open. The branch is marked pending FIRST (synchronously) so the
  // refresh this same navigation triggers can't resurrect a not-yet-committed unread
  // flag; reconcileReads forces it off until the POST settles.
  const markRead = useCallback((id: string) => {
    const pending = pendingReadRef.current;
    pending.add(id);
    setFresh((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    // Opening is what retires a failure from the bucket; do it locally now, since the
    // branch may sit outside the loaded page.
    const seen = (list: BranchItem[]) => list.map((c) => (c.id === id && c.attention?.kind === "failed" ? { ...c, attention: null } : c));
    setChats(seen);
    setChannels(seen);
    fetch(`/api/chats/${id}/read`, { method: "POST" })
      .catch(() => {})
      .finally(() => { pending.delete(id); });
  }, []);
  // Many at once ("Mark all as reviewed"): the same pending guard while the POST runs;
  // the server answers each one's previous lastReadAt, which is what the undo puts back.
  const markAllRead = useCallback(async (ids: string[]) => {
    const pending = pendingReadRef.current;
    const flip = (unread: boolean) => setChats((list) => list.map((c) => (ids.includes(c.id) ? { ...c, unread } : c)));
    ids.forEach((id) => pending.add(id));
    setFresh((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    flip(false);
    const r = await fetch("/api/chats/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) }).catch(() => null);
    ids.forEach((id) => pending.delete(id));
    if (!r?.ok) {
      flip(true);
      return null;
    }
    const { previous } = (await r.json()) as { previous: Record<string, string | null> };
    refreshHead();
    return async () => {
      flip(true);
      await fetch("/api/chats/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restore: previous }) }).catch(() => {});
      refreshHead();
    };
  }, [refreshHead]);
  // The SSE handler (set up once) reads the live active branch / markRead via refs.
  const activeChatIdRef = useRef(activeChatId);
  useEffect(() => { activeChatIdRef.current = activeChatId; }, [activeChatId]);
  const markReadRef = useRef(markRead);
  useEffect(() => { markReadRef.current = markRead; }, [markRead]);
  useEffect(() => {
    if (!activeChatId) return;
    markRead(activeChatId);
  }, [activeChatId, markRead]);

  // Keep the list live: a new branch reaches the DB only once its first message is
  // sent (no route change then), and titles are generated after a turn finishes.
  const refreshAttentionRef = useRef(refreshAttention);
  useEffect(() => { refreshAttentionRef.current = refreshAttention; }, [refreshAttention]);
  const refreshStartedRef = useRef(refreshStarted);
  useEffect(() => { refreshStartedRef.current = refreshStarted; }, [refreshStarted]);
  useEffect(() => {
    const alerts = createReplyAlerts(() => alertRef.current!);
    let debounce: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        refreshHeadRef.current();
        // The bucket too: an optimistic flip below only covers rows already loaded.
        refreshAttentionRef.current();
        refreshStartedRef.current();
      }, 400);
    };
    const patch = (cid: string, fields: Partial<BranchItem>) => {
      const apply = (prev: BranchItem[]) => prev.map((c) => (c.id === cid ? { ...c, ...fields } : c));
      setChats(apply);
      setChannels(apply);
      setStarted((s) => s && { ...s, rows: apply(s.rows) });
    };
    const unsubscribe = subscribeEvents({
      onMessage: (event) => {
        const d = event as { type?: string; chatId?: string; title?: string; status?: string };
        // Background-tab notification (decides for itself whether to say anything).
        void alerts.handle(d);
        if (d.type === "chat:title" && d.chatId && d.title) {
          // Swapped in place: no refetch, and it lands even outside the loaded page.
          patch(d.chatId, { title: d.title });
        } else if ((d.type === "task:tool-approval" || d.type === "task:ask") && d.chatId) {
          // Suspended on a card only a person can clear: flip the mark on now —
          // waiting a debounce for it is what "nobody noticed" looks like.
          patch(d.chatId, { attention: { kind: d.type === "task:ask" ? "ask" : "approval", since: new Date().toISOString() } });
          refresh();
        } else if (d.type === "task:start" && d.chatId) {
          // A started task also means the person answered whatever was waiting.
          patch(d.chatId, { running: true, attention: null, stopped: false });
          refresh();
        } else if (d.type === "task:finish" && d.chatId) {
          const cid = d.chatId;
          // A failure is the third thing only a person can clear — except in the
          // branch being watched, where the error card is already on screen.
          patch(cid, {
            running: false,
            // Set and cleared here too, or a retry that succeeds reads "failed" until the next refetch.
            failed: d.status === "failed",
            stopped: d.status === "cancelled",
            ...(d.status === "failed" && cid !== activeChatIdRef.current
              ? { attention: { kind: "failed" as const, since: new Date().toISOString() } }
              : {}),
          });
          if (cid !== activeChatIdRef.current && d.status !== "failed") setFresh((prev) => new Set(prev).add(cid));
          // The reply you just watched complete is read — re-stamp lastReadAt (the
          // open-time stamp predates it) so it doesn't resurface as unread.
          if (cid === activeChatIdRef.current) {
            markReadRef.current(cid);
            // Read on the server, but not by the person if the tab is hidden.
            if (document.hidden) setDoneWhileAway(true);
          }
          refresh();
        } else if (d.type === "new_message") {
          refresh();
        }
      },
    });
    return () => {
      clearTimeout(debounce);
      unsubscribe();
      alerts.dispose();
    };
  }, []);

  // Renamed, pinned, archived or moved from the chat header's own menu.
  useEffect(() => {
    window.addEventListener("chat:changed", reload);
    return () => window.removeEventListener("chat:changed", reload);
  }, [reload]);

  // Keyed by id: the open main's live `running` overrides its bucket row.
  const tabRows = new Map<string, Parameters<typeof deriveTabState>[0][number]>([...chats, ...mains].map((c) => [c.id, c]));
  if (openMain) tabRows.set(openMain.id, { ...tabRows.get(openMain.id), ...openMain });
  useTabState(deriveTabState([...tabRows.values()], { activeChatId, doneWhileAway, fresh }));

  // What a reply notification reads, live, from the subscription set up once above.
  const tn = useTranslations("branches.notify");
  const tc = useTranslations("conversation");
  const tNav = useTranslations("nav");
  const router = useRouter();
  const alertRef = useRef<AlertContext | null>(null);
  useEffect(() => {
    alertRef.current = {
      activeChatId,
      // Read from the server: the loaded lists rarely hold a project's channel.
      title: async (id) => {
        const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const chat = await get(`/api/chats/${encodeURIComponent(id)}`);
        const project = chat?.kind === "main" && chat.projectId ? await get(`/api/projects/${encodeURIComponent(chat.projectId)}`) : null;
        return alertTitle(chat && { ...chat, projectName: project?.name }, { home: tNav("conversation"), untitled: tc("digest.untitled"), fallback: tn("fallbackTitle") });
      },
      strings: { done: tn("done"), failed: tn("failed"), ask: tn("ask"), approval: tn("approval") },
      open: (id, m) => router.push(`/chat/${id}${m ? `?m=${encodeURIComponent(m)}` : ""}`),
    };
  });

  return (
    <BranchListContext.Provider value={{ chats, loaded, nextCursor, loadingMore, loadMore, reload, setOpenMain, mains, channels, started, markAllRead }}>
      {children}
    </BranchListContext.Provider>
  );
}
