"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { buttonVariants } from "@/components/ui/button-variants";
import "./globals.css";

/**
 * Last resort, for an error in the root layout itself. It replaces that layout, so
 * there is no i18n provider, theme script or font here: the copy is inlined in both
 * languages and picked from the browser, and the colours are the light theme's,
 * written out so the page is readable even if the stylesheet is what broke.
 */
const COPY = {
  en: { title: "Something went wrong", message: "Capka ran into an unexpected problem. Reload the page to try again.", retry: "Reload" },
  uk: { title: "Щось пішло не так", message: "Capka натрапила на неочікувану помилку. Перезавантажте сторінку, щоб спробувати ще раз.", retry: "Перезавантажити" },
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

  const lang = typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("uk") ? "uk" : "en";
  const t = COPY[lang];

  return (
    <html lang={lang}>
      <body style={{ background: "#F3F5F8", color: "#16161A" }} className="bg-background font-sans text-foreground">
        <main className="flex min-h-dvh items-center justify-center p-4">
          <div role="alert" className="flex w-full max-w-md flex-col gap-6 rounded-dialog bg-card p-6 shadow-paper sm:p-8" style={{ background: "#FFF" }}>
            <div className="flex flex-col gap-1.5">
              <h1 className="text-page font-semibold">{t.title}</h1>
              <p className="text-body text-muted-foreground" style={{ color: "#55555E" }}>
                {t.message}
              </p>
            </div>
            <button type="button" onClick={unstable_retry ?? reset ?? (() => window.location.reload())} className={buttonVariants({ className: "w-full" })}>
              {t.retry}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
