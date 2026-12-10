import { withoutReplies } from "@/lib/chat/quick-replies";
import { replyTextFrom } from "@/lib/chat/steps";

/**
 * A desktop notification and a soft chime when something the person waits on lands
 * while Capka is in the background: a reply finished or failed, or the assistant
 * asked a question or needs an approval — in a conversation or a branch.
 *
 * Fed by the dashboard's one event subscription (BranchListProvider), so every
 * Capka tab sees every event; three rules keep that to one announcement:
 *  - nothing while any Capka tab has focus, or is visible on that conversation —
 *    the tab title, favicon and sidebar already say it there (asked over a
 *    BroadcastChannel, answered from each tab's live state, so nothing goes stale);
 *  - one tab wins the event: a Web Lock held for HOLD_MS, else a localStorage mark;
 *  - `tag` per conversation, so a repeat replaces the last notification.
 *
 * Not announced: a turn the person stopped (finish `cancelled`), a quiet automation
 * run, and completions of turns nobody here is waiting on — automation, Telegram and
 * background-job turns (their asks, approvals and failures still are). The choice is
 * per device, in localStorage: it is a browser permission, and off by default.
 * Real Web Push (a closed tab) is out of scope.
 */

export type AlertPrefs = { on: boolean; chime: boolean; text: boolean };
export type Permission = NotificationPermission | "unsupported";
type Kind = "done" | "failed" | "ask" | "approval";
type Event = { type?: string; chatId?: string; messageId?: string; taskId?: string; toolCallId?: string; status?: string };
export type AlertContext = {
  /** The conversation this tab shows. */
  activeChatId: string | null;
  /** The conversation's name, in plain words (`alertTitle`). */
  title: (chatId: string) => string | Promise<string>;
  strings: Record<Kind, string>;
  open: (chatId: string, messageId?: string) => void;
};

const PREFS_KEY = "capka:reply-alerts";
const CLAIM_KEY = "capka:reply-alerts:claimed";
const DEFAULTS: AlertPrefs = { on: false, chime: true, text: true };
/** Event keys a tab remembers; oldest dropped past this. */
const SEEN_MAX = 200;
/** How long another tab's answer to "is anyone looking?" is waited for. */
const ASK_MS = 150;
/** The winner keeps the event's lock this long, so a tab that reads the event late still loses. */
const HOLD_MS = 30_000;
/** Turns whose completion is announced; others' only when they need the person. */
const WAITED_ON = new Set(["web", "branch"]);

// ---- Preferences (per device) -------------------------------------------------

const watchers = new Set<() => void>();
let cached: { raw: string | null; prefs: AlertPrefs } | null = null;

export function readPrefs(): AlertPrefs {
  let raw: string | null = null;
  try { raw = localStorage.getItem(PREFS_KEY); } catch { /* storage blocked */ }
  if (cached?.raw === raw) return cached.prefs;
  let prefs = DEFAULTS;
  try { prefs = { ...DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<AlertPrefs>) : {}) }; } catch { /* corrupt: defaults */ }
  cached = { raw, prefs };
  return prefs;
}
export const serverPrefs = () => DEFAULTS;

export function writePrefs(next: Partial<AlertPrefs>) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...next })); } catch { /* storage blocked */ }
  for (const w of watchers) w();
}

/** For useSyncExternalStore: prefs and permission, here and from other tabs. */
export function subscribePrefs(watcher: () => void): () => void {
  watchers.add(watcher);
  window.addEventListener("storage", watcher);
  return () => {
    watchers.delete(watcher);
    window.removeEventListener("storage", watcher);
  };
}

export const permission = (): Permission =>
  typeof Notification === "undefined" ? "unsupported" : Notification.permission;

/** The switch's own click: the one place permission is asked for (and the chime's
 *  audio unlocked — both need this user gesture). */
export async function enableAlerts(): Promise<Permission> {
  primeChime();
  let p = permission();
  if (p === "default") {
    try { p = await Notification.requestPermission(); } catch { p = permission(); }
  }
  writePrefs({ on: p === "granted" });
  return p;
}

// ---- Chime ----------------------------------------------------------------------

let audio: AudioContext | null = null;

/** Create/resume the context inside a user gesture (autoplay policy). */
export function primeChime() {
  try {
    audio ??= new AudioContext();
    void audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

/** Two soft sine notes, ~250ms. Silent, never throwing, when audio cannot play. */
export function chime() {
  try {
    if (!audio || audio.state !== "running") return;
    const t0 = audio.currentTime;
    for (const [freq, at] of [[660, 0], [880, 0.12]]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.05, t0 + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.13);
      osc.connect(gain).connect(audio.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + 0.14);
    }
  } catch { /* stay silent */ }
}

// ---- What to say ------------------------------------------------------------------

export function alertKind(d: Event): Kind | null {
  if (d.type === "task:ask") return "ask";
  if (d.type === "task:tool-approval") return "approval";
  if (d.type !== "task:finish") return null;
  // `cancelled` is the person's own Stop.
  return d.status === "completed" ? "done" : d.status === "failed" ? "failed" : null;
}

/** The reply's beginning as plain text: markdown, code, links' targets and file
 *  paths dropped, at most `max` characters. */
export function snippet(md: string, max = 120): string {
  const plain = md
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|~~|\*|`)(\S(?:.*?\S)?)\1/g, "$2")
    .replace(/(^|\s)(?:~?\/|\.{1,2}\/|[A-Za-z]:\\|sandbox:|file:)\S*/g, "$1")
    .replace(/[|`*#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(plain);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : plain;
}

type Row = { id: string; role: string; parts?: { type: string; text?: string }[]; metadata?: { platform?: string; taskStatus?: string; quiet?: unknown } };

/** From a finished turn (`GET /api/chat?messageId=`): skip it, or the reply's text. */
export function readTurn(rows: Row[], messageId: string): { skip: boolean; text: string } {
  const reply = rows.find((r) => r.id === messageId);
  const asked = rows.find((r) => r.role === "user");
  const meta = reply?.metadata;
  const skip = !!meta?.quiet
    // Stopped on a card: the ask/approval event already said so.
    || meta?.taskStatus === "awaiting_approval" || meta?.taskStatus === "awaiting_answer"
    || !WAITED_ON.has(asked?.metadata?.platform ?? "web");
  // The reply as the transcript draws it: the words after its last step, not the
  // sentences it said on its way there (replyTextFrom), without a quick-replies line.
  const parts = reply?.parts ?? [];
  const shown = parts.slice(replyTextFrom(parts, meta?.taskStatus, false));
  const text = withoutReplies(shown.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n"));
  return { skip, text };
}

/** Who a conversation is to the person: a main is its channel (the project's name, or
 *  "Home" for their own), a branch its own title. `chat` null: it could not be read. */
export function alertTitle(
  chat: { kind: string; title: string | null; projectId: string | null; projectName?: string | null } | null,
  s: { home: string; untitled: string; fallback: string },
): string {
  if (!chat) return s.fallback;
  if (chat.kind !== "main") return chat.title || s.untitled;
  return chat.projectId ? chat.projectName || s.fallback : s.home;
}

// ---- One announcer per event, across tabs -----------------------------------------

const focused = () => document.visibilityState === "visible" && document.hasFocus();

/** The tab-side half. One per dashboard page; `get` reads that tab's live state. */
export function createReplyAlerts(get: () => AlertContext) {
  const seen = new Set<string>();
  const remember = (k: string) => {
    seen.add(k);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
  };
  // One per conversation (its tag), dropped when the person comes back.
  const shown = new Map<string, Notification>();
  const closeAll = () => {
    for (const n of shown.values()) n.close();
    shown.clear();
  };

  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("capka-reply-alerts");
  const onChannel = (e: MessageEvent) => {
    const d = e.data as { q?: string; back?: boolean } | null;
    if (d?.back) closeAll();
    if (d?.q) channel?.postMessage({ a: d.q, focused: focused(), visible: document.visibilityState === "visible", chatId: get().activeChatId });
  };
  channel?.addEventListener("message", onChannel);

  const onReturn = () => {
    if (document.visibilityState !== "visible") return;
    closeAll();
    channel?.postMessage({ back: true });
  };
  // Audio may only start after a gesture; the page's first one after a reload counts.
  const onGesture = () => { if (readPrefs().on && readPrefs().chime) primeChime(); };
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("focus", onReturn);
  window.addEventListener("pointerdown", onGesture, { once: true });
  window.addEventListener("keydown", onGesture, { once: true });

  /** Is another tab focused, or visible on this conversation? */
  const othersLooking = (chatId: string) => new Promise<boolean>((resolve) => {
    if (!channel) return resolve(false);
    const q = `${Math.random()}`;
    let looking = false;
    const on = (e: MessageEvent) => {
      const d = e.data as { a?: string; focused?: boolean; visible?: boolean; chatId?: string | null };
      if (d?.a === q && (d.focused || (d.visible && d.chatId === chatId))) looking = true;
    };
    channel.addEventListener("message", on);
    channel.postMessage({ q });
    setTimeout(() => {
      channel.removeEventListener("message", on);
      resolve(looking);
    }, ASK_MS);
  });

  const claim = (key: string) => new Promise<boolean>((resolve) => {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (locks?.request) {
      locks.request(`capka-reply-alert:${key}`, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise((r) => setTimeout(r, HOLD_MS)) : undefined;
      }).catch(() => resolve(true));
      return;
    }
    // Not atomic across tabs, but the per-conversation tag folds a rare double into one.
    try {
      const prev = JSON.parse(localStorage.getItem(CLAIM_KEY) ?? "[]") as string[];
      if (prev.includes(key)) return resolve(false);
      localStorage.setItem(CLAIM_KEY, JSON.stringify([...prev, key].slice(-50)));
    } catch { /* storage blocked: announce */ }
    resolve(true);
  });

  async function handle(d: Event) {
    // A continuation (the person answered the card) writes the same reply row.
    if (d.type === "task:start" && d.messageId) seen.delete(`card:${d.messageId}`);
    const kind = alertKind(d);
    if (!kind || !d.chatId) return;
    const key = [d.type, d.chatId, d.messageId, d.toolCallId, d.taskId].map((v) => v ?? "").join(":");
    if (seen.has(key)) return;
    remember(key);
    if (kind === "ask" || kind === "approval") remember(`card:${d.messageId}`);
    // A turn that stops on a card also finishes "completed"; the card was the news.
    else if (kind === "done" && seen.has(`card:${d.messageId}`)) return;

    const prefs = readPrefs();
    if (!prefs.on || permission() !== "granted" || focused()) return;
    if (document.visibilityState === "visible" && get().activeChatId === d.chatId) return;
    if (await othersLooking(d.chatId)) return;
    if (!(await claim(key))) return;

    const ctx = get();
    let body = ctx.strings[kind];
    if (kind === "done" && d.messageId) {
      const rows = await fetch(`/api/chat?chatId=${encodeURIComponent(d.chatId)}&messageId=${encodeURIComponent(d.messageId)}`)
        .then((r) => (r.ok ? (r.json() as Promise<Row[]>) : null))
        .catch(() => null);
      if (rows) {
        const turn = readTurn(rows, d.messageId);
        if (turn.skip) return;
        if (prefs.text) body = snippet(turn.text) || body;
      }
    }
    const chatId = d.chatId;
    const title = await ctx.title(chatId);
    if (focused()) return;

    try {
      const n = new Notification(title, { body, tag: `capka:${chatId}`, icon: "/icon-192.png" });
      n.onclick = () => {
        window.focus();
        ctx.open(chatId, d.messageId);
        n.close();
      };
      shown.get(chatId)?.close();
      shown.set(chatId, n);
    } catch {
      // Android Chrome only shows notifications through a service worker.
      return;
    }
    if (prefs.chime && document.visibilityState !== "visible") chime();
  }

  return {
    handle,
    dispose() {
      channel?.removeEventListener("message", onChannel);
      channel?.close();
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    },
  };
}
