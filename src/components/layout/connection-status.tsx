"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { getConnection, getServerConnection, subscribeConnection } from "@/lib/event-stream";

/** How long the stream must stay down before anyone is told: a dev-server bounce
 *  or a Wi-Fi hand-off comes back well inside it. */
const SHOW_AFTER_MS = 3_000;

const CHUNK_FAILED = /ChunkLoadError|Loading chunk|Failed to load chunk|dynamically imported module/;

/**
 * One quiet line over the shell, never a row that pushes the conversation: "no
 * connection" while the live stream is down, else "a new version is ready" once
 * the server runs a different build (or this page's code can no longer load).
 * Reloading is only ever the person's click — a reply streaming or a half-typed
 * message is never thrown away behind their back.
 */
export function ConnectionStatus() {
  const t = useTranslations("common");
  const { down, stale } = useSyncExternalStore(subscribeConnection, getConnection, getServerConnection);
  const [showDown, setShowDown] = useState(false);
  const [chunkFailed, setChunkFailed] = useState(false);

  useEffect(() => {
    if (!down) {
      setShowDown(false);
      return;
    }
    const timer = setTimeout(() => setShowDown(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [down]);

  // A deploy removes the old build's chunks, so the first lazy import after it
  // fails — the page needs a reload whether or not a ping noticed yet.
  useEffect(() => {
    const check = (reason: unknown) => {
      // Offline, a chunk fails to load for want of a network, not of a build.
      if (!navigator.onLine || getConnection().down) return;
      const e = reason as { name?: string; message?: string } | null;
      if (CHUNK_FAILED.test(`${e?.name} ${e?.message}`)) setChunkFailed(true);
    };
    const onError = (e: ErrorEvent) => check(e.error ?? e);
    const onRejection = (e: PromiseRejectionEvent) => check(e.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  const line = showDown ? "down" : stale || chunkFailed ? "stale" : null;

  return (
    // Always mounted, so a screen reader hears the line arrive (a live region
    // added together with its text is often not announced).
    // Phones: below the top bar, never over its buttons.
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[4.25rem] z-40 flex justify-center px-3 md:top-3">
      {line && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-card py-1.5 pr-1.5 pl-4 text-meta text-muted-foreground shadow-float motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
          {line === "down" ? (
            <span className="py-0.5 pr-2.5">{t("connectionLost")}</span>
          ) : (
            <>
              <span>{t("newVersion")}</span>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-full bg-primary px-3 py-0.5 font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("reloadPage")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
