"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { authErrorKey } from "@/lib/auth/client-error";
import { Button } from "@/components/ui/button";

/** The Telegram brand mark (Simple Icons), so the button reads as Telegram at a glance. */
function TelegramGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

/**
 * "Sign in with Telegram": the better-auth genericOAuth redirect to
 * oauth.telegram.org (a plain redirect, not the iframe widget, so no popup or COOP
 * pitfalls). A failure comes back to /login?error=telegram, which the sign-in sheet
 * says inline; a failure before the redirect is said here, under the button.
 */
export function TelegramSignIn({ callbackURL = "/" }: { callbackURL?: string }) {
  const t = useTranslations("auth");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setLoading(true);
    setError(null);
    const { error } = await authClient.signIn.oauth2({ providerId: "telegram", callbackURL, errorCallbackURL: "/login?error=telegram" });
    // On success better-auth navigates away; reaching here means it failed.
    if (error) {
      const key = authErrorKey(error);
      setError(key ? t(`errors.${key}`) : t("telegram.failed"));
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Telegram's hue, darkened: white on the stock #229ED9 is 3.02:1. */}
      <Button type="button" onClick={start} disabled={loading} className="w-full bg-[#1A72A8] text-white hover:bg-[#176FA3]">
        {loading ? <Loader2 className="animate-spin" /> : <TelegramGlyph />}
        {t("telegram.signIn")}
      </Button>
      {error && (
        <p role="alert" className="text-meta text-state-err">
          {error}
        </p>
      )}
    </div>
  );
}

/** "or with email", between the Telegram button and the form. */
export function AuthDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 text-meta text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      {label}
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}
