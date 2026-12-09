"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Download, FileWarning, ImageOff, RefreshCw } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fileStatusFromHttp } from "@/lib/chat/file-status";
import { downloadUrl, inlineUrl, type PreviewFile } from "../files/file-status";

// Text is read whole into memory, so it is capped; past it the file is a download.
const MAX_TEXT_BYTES = 1024 * 1024;

export type Notice = "gone" | "temporary" | "error" | "too-large";

export type Bytes =
  | { state: "loading" }
  | { state: "ok"; data: ArrayBuffer }
  | { state: "too-large" }
  // `status` 0 is a network failure or the timeout; `reason` is only ever sent to an admin.
  | { state: "failed"; status: number; reason?: string };

/** A file's bytes for a viewer that draws them itself, with the verdicts every
 *  viewer gives (404 "gone", 5xx "temporary") and a size cap checked before the
 *  body is read when the server says how big it is. */
export function useFileBytes(url: string | null, maxBytes: number, timeoutMs?: number, attempt = 0): Bytes {
  const [bytes, setBytes] = useState<Bytes>({ state: "loading" });
  useEffect(() => {
    // No url: the bytes are already in memory, and the caller has them.
    if (url === null) return;
    let alive = true;
    const ctrl = new AbortController();
    const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : undefined;
    setBytes({ state: "loading" });
    (async () => {
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { reason?: unknown } | null;
          if (alive) setBytes({ state: "failed", status: res.status, reason: typeof body?.reason === "string" ? body.reason : undefined });
          return;
        }
        if (Number(res.headers.get("Content-Length") || 0) > maxBytes) {
          await res.body?.cancel().catch(() => {});
          if (alive) setBytes({ state: "too-large" });
          return;
        }
        const data = await res.arrayBuffer();
        if (alive) setBytes(data.byteLength > maxBytes ? { state: "too-large" } : { state: "ok", data });
      } catch {
        if (alive) setBytes({ state: "failed", status: 0 });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [url, maxBytes, timeoutMs, attempt]);
  return bytes;
}

/** A failed fetch as the notice every viewer shows. */
export function bytesNotice(b: Exclude<Bytes, { state: "loading" | "ok" }>): Notice {
  if (b.state === "too-large") return "too-large";
  if (b.status === 0) return "temporary";
  const fs = fileStatusFromHttp(b.status);
  return fs === "ok" ? "error" : fs;
}

export type Loaded = { state: "loading" } | { state: Notice } | { state: "ok"; text: string };

export function useFileText(file: PreviewFile): Loaded {
  const [loaded, setLoaded] = useState<Loaded>(file.text != null ? { state: "ok", text: file.text } : { state: "loading" });
  useEffect(() => {
    if (file.text != null) return setLoaded({ state: "ok", text: file.text });
    let alive = true;
    setLoaded({ state: "loading" });
    (async () => {
      try {
        const res = await fetch(inlineUrl(file));
        // A workspace is scratch space: a 404 is "no longer here", not a failure.
        if (res.status === 404) {
          await res.body?.cancel().catch(() => {});
          if (alive) setLoaded({ state: "gone" });
          return;
        }
        if (!res.ok) throw new Error("fetch failed");
        if (Number(res.headers.get("Content-Length") || 0) > MAX_TEXT_BYTES) {
          await res.body?.cancel().catch(() => {});
          if (alive) setLoaded({ state: "too-large" });
          return;
        }
        const text = await res.text();
        if (alive) setLoaded({ state: "ok", text });
      } catch {
        if (alive) setLoaded({ state: "error" });
      }
    })();
    return () => {
      alive = false;
    };
  }, [file]);
  return loaded;
}

/** The sheet while a file is fetched: lines of text in the reading measure. */
export function ViewerLoading() {
  return (
    <div aria-hidden className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-6 pt-4 md:px-10">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

/** A file that could not be shown, said as its cause: gone for good, briefly
 *  away, too big to read here, or a plain failure. One shape for every viewer. */
export function UnavailableNotice({ state, file }: { state: Notice; file?: PreviewFile }) {
  const t = useTranslations("chat.preview");
  const Icon = state === "temporary" ? RefreshCw : state === "too-large" ? FileWarning : ImageOff;
  const msg = state === "gone" ? t("gone") : state === "temporary" ? t("temporary") : state === "too-large" ? t("tooLarge") : t("loadError");
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <Icon className="size-8 text-faint" aria-hidden />
      <p className="max-w-xs text-ui text-muted-foreground">{msg}</p>
      {state === "too-large" && file && (
        <a href={downloadUrl(file)} download={file.name} className={buttonVariants({ variant: "fill" })}>
          <Download />
          {t("download")}
        </a>
      )}
    </div>
  );
}
