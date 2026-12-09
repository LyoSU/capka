"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { fileStatusFromHttp, type FileStatus } from "@/lib/chat/file-status";

/** A file the viewer can open. `path` plus its workspace address (a chat's own
 *  workspace via `chatId`, or a project's shared one via `projectId` — exactly one)
 *  locate it on the controller; `shared` is the per-user shared store. */
/** `text`: a document held in memory (a long reply as .md, a reply's table as .csv), not a workspace file — read as is, downloaded as itself. */
export type PreviewFile = { path: string; name: string; chatId?: string; projectId?: string; shared?: boolean; text?: string };

/** The workspace-address query fragment for a file (`projectId=…` or `chatId=…`). */
export function fileQuery(f: PreviewFile): string {
  return f.projectId ? `projectId=${encodeURIComponent(f.projectId)}` : `chatId=${encodeURIComponent(f.chatId ?? "")}`;
}

export function inlineUrl(f: PreviewFile) {
  return f.shared
    ? `/api/sandbox/shared/download?path=${encodeURIComponent(f.path)}&inline=1`
    : `/api/sandbox/files/download?${fileQuery(f)}&path=${encodeURIComponent(f.path)}&inline=1`;
}
export function downloadUrl(f: PreviewFile) {
  if (f.text != null) return `data:text/${/\.csv$/i.test(f.name) ? "csv" : "markdown"};charset=utf-8,${encodeURIComponent(f.text)}`;
  return f.shared
    ? `/api/sandbox/shared/download?path=${encodeURIComponent(f.path)}`
    : `/api/sandbox/files/download?${fileQuery(f)}&path=${encodeURIComponent(f.path)}`;
}

// One shared, cached status probe for a workspace file — the single source of
// truth for "does this file exist / can it be opened", used by the viewers, the
// inline `/workspace/…` chips and the result cards so all three agree. It fetches
// only the headers (the body is cancelled at once) and maps the response through
// the same classifier everywhere (fileStatusFromHttp).
//
// Positive results are remembered for PRESENT_TTL_MS: a known file is not re-probed
// on every streamed token, but one deleted later stops looking clickable once the
// entry lapses. A "gone" verdict is remembered for GONE_TTL_MS, until the workspace may
// have changed (any `recheckFiles`, which runs after every turn that touched files), or
// until the person comes back to the tab (another tab, Telegram or an automation may
// have re-created the file): a project whose files were cleared used to send one 404
// per card on every render that remounted a card. Both memories hold at most
// MAX_REMEMBERED files, the oldest dropped first.
//
// recheckFiles is how the page says the workspace may have changed: after a turn
// that could remove a file every mounted chip asks again; after any other tool turn
// ("gone") only the chips showing a missing file do. Chips naming one file share
// one request.
const PRESENT_TTL_MS = 30_000;
const GONE_TTL_MS = 60_000;
const MAX_REMEMBERED = 500;
const presentFiles = new Map<string, number>();
const goneFiles = new Map<string, number>();
const remember = (m: Map<string, number>, key: string) => {
  m.delete(key);
  m.set(key, Date.now());
  if (m.size > MAX_REMEMBERED) m.delete(m.keys().next().value!);
};
const recalls = (m: Map<string, number>, ttl: number) => (key: string) => {
  const at = m.get(key);
  if (at !== undefined && Date.now() - at < ttl) return true;
  m.delete(key);
  return false;
};
const isPresent = recalls(presentFiles, PRESENT_TTL_MS);
const isGone = recalls(goneFiles, GONE_TTL_MS);
// `\0` written as an escape, never a raw byte: a literal NUL once made git treat the
// whole file as binary, which quietly took it out of every diff.
const fileStatusKey = (f: PreviewFile) => `${f.projectId ?? f.chatId}\0${f.path}`;

const probes = new Map<string, Promise<FileStatus>>();
// A workspace file is looked up in its folder's listing, not fetched: a missing file
// then answers 200 without it rather than a 404 the browser logs as an error on every
// load. Files of one folder asked together share one listing. A listing cut at the
// controller's cap proves nothing about a file not in it: that one is fetched (null).
const listings = new Map<string, Promise<{ status: number; names?: string[]; truncated?: boolean }>>();
async function listed(f: PreviewFile): Promise<FileStatus | null> {
  if (f.shared || (f.path.startsWith("/") && !f.path.startsWith("/workspace/"))) return null;
  const rel = f.path.replace(/^\/workspace\//, "");
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ".";
  const key = `${fileQuery(f)}&path=${encodeURIComponent(dir)}`;
  let listing = listings.get(key);
  if (!listing) {
    listing = fetch(`/api/sandbox/files?${key}`).then(async (r) => {
      const body = r.ok ? ((await r.json()) as { entries?: { name: string }[]; truncated?: boolean }) : undefined;
      return { status: r.status, names: body && (body.entries?.map((e) => e.name) ?? []), truncated: body?.truncated };
    });
    listings.set(key, listing);
    void listing.finally(() => listings.delete(key)).catch(() => {});
  }
  const { status, names, truncated } = await listing;
  if (!names) return fileStatusFromHttp(status);
  return names.includes(rel.slice(rel.lastIndexOf("/") + 1)) ? "ok" : truncated ? null : "gone";
}
let checks = 0;
const checkListeners = new Set<() => void>();
const onRecheck = (l: () => void) => { checkListeners.add(l); return () => { checkListeners.delete(l); }; };
const checkGeneration = () => checks;
const goneListeners = new Set<() => void>();
const changeListeners = new Set<() => void>();

/** Any recheck at all — the files list's count listens here. */
export function onFilesChanged(l: () => void) {
  changeListeners.add(l);
  return () => { changeListeners.delete(l); };
}

/** The workspace may have changed: forget what is known present and have every
 *  mounted file chip ask again — or, with "gone", only those showing a missing file. */
export function recheckFiles(only?: "gone") {
  for (const l of changeListeners) l();
  if (only) return reviveGone();
  goneFiles.clear();
  presentFiles.clear();
  probes.clear(); // one in flight may have started before the change
  listings.clear();
  checks += 1;
  for (const l of checkListeners) l();
}

function reviveGone() {
  goneFiles.clear();
  for (const l of goneListeners) l();
}

/** Once, the first time a file is missing: coming back to the tab asks again. */
let waking = false;
function wakeOnReturn() {
  if (waking || typeof document === "undefined") return;
  waking = true;
  const wake = () => { if (document.visibilityState !== "hidden") reviveGone(); };
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
}

/** A workspace file's status. `enabled` gates the probe off while a reply still
 *  streams — a file about to be written must not flash "missing" — and reports "ok"
 *  meanwhile. "checking" until the first probe settles. */
export function useFileStatus(file: PreviewFile, enabled = true): "checking" | FileStatus {
  const key = fileStatusKey(file);
  const [status, setStatus] = useState<"checking" | FileStatus>(() => (isPresent(key) ? "ok" : isGone(key) ? "gone" : "checking"));
  const generation = useSyncExternalStore(onRecheck, checkGeneration, checkGeneration);
  const [revived, setRevived] = useState(0);
  useEffect(() => {
    if (status !== "gone") return;
    const l = () => setRevived((n) => n + 1);
    goneListeners.add(l);
    return () => { goneListeners.delete(l); };
  }, [status]);
  // Keyed by chat+path, not by `file` (a fresh object every render).
  useEffect(() => {
    if (!enabled || isPresent(key)) return;
    if (isGone(key)) { setStatus("gone"); return; }
    let alive = true;
    void probeFile(file).then((result) => { if (alive) setStatus(result); });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `file` is derivable from `key`; depending on it would re-fire every render
  }, [key, enabled, generation, revived]);
  return enabled ? status : "ok";
}

/** Is this file still there? `gone` means forget a stored path; `temporary` means
 *  the controller is momentarily away and the path is still good. A positive answer
 *  is remembered, and callers asking about one file at once share one request. */
export function probeFile(file: PreviewFile): Promise<FileStatus> {
  const key = fileStatusKey(file);
  if (isGone(key)) return Promise.resolve("gone");
  let probe = probes.get(key);
  if (!probe) {
    probe = (async (): Promise<FileStatus> => {
      try {
        let verdict = await listed(file);
        if (!verdict) {
          const res = await fetch(inlineUrl(file));
          void res.body?.cancel().catch(() => {});
          verdict = fileStatusFromHttp(res.status);
        }
        if (verdict === "ok") remember(presentFiles, key);
        if (verdict === "gone") { remember(goneFiles, key); wakeOnReturn(); }
        return verdict;
      } catch {
        return "temporary"; // network blip — retryable, not a hard miss
      }
    })();
    const own = probe;
    probes.set(key, own);
    void own.finally(() => { if (probes.get(key) === own) probes.delete(key); });
  }
  return probe;
}
