"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import "./globals.css";

/**
 * Last-resort boundary for errors in the root layout itself. It replaces the
 * root layout, so there is no i18n provider, theme script, or fonts here — the
 * copy is inlined in both languages and picked from the browser locale. Keep it
 * dependency-free and guaranteed-readable.
 */
const COPY = {
  en: {
    title: "Something went wrong",
    message: "The app ran into an unexpected problem. Please reload the page.",
    retry: "Reload",
  },
  uk: {
    title: "Щось пішло не так",
    message: "Застосунок зіткнувся з неочікуваною помилкою. Перезавантажте сторінку.",
    retry: "Перезавантажити",
  },
} as const;

export default function GlobalError({
  error,
  unstable_retry,
  reset,
}: {
  error: Error & { digest?: string };
  unstable_retry?: () => void;
  reset?: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const isUk =
    typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("uk");
  const lang = isUk ? "uk" : "en";
  const t = COPY[lang];
  const retry = unstable_retry ?? reset ?? (() => window.location.reload());

  return (
    <html lang={lang}>
      <body
        style={{ background: "#F3F5F8", color: "#16161A" }}
        className="bg-background text-foreground"
      >
        <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-5 p-6 text-center">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold">{t.title}</h1>
            <p className="mx-auto max-w-sm text-sm" style={{ color: "#55555E" }}>{t.message}</p>
          </div>
          <button
            type="button"
            onClick={retry}
            className="inline-flex h-11 items-center justify-center rounded-full bg-foreground px-5 text-[15px] font-semibold text-background"
          >
            {t.retry}
          </button>
        </div>
      </body>
    </html>
  );
}
