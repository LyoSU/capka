"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { authErrorKey } from "@/lib/auth/client-error";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

/** The official Telegram brand mark (Simple Icons), brand-blue, so the button
 *  reads instantly as "Telegram" without pulling in an icon font. */
function TelegramGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

/**
 * "Sign in with Telegram" — kicks off the better-auth genericOAuth redirect to
 * oauth.telegram.org. A plain redirect (not the iframe widget), so there are no
 * COOP/popup pitfalls. Renders nothing until we know it's enabled, so a
 * half-configured instance never shows a dead button.
 */
export function TelegramSignIn({ enabled, callbackURL = "/" }: { enabled: boolean | null; callbackURL?: string }) {
  const t = useTranslations("auth");
  const [loading, setLoading] = useState(false);

  if (!enabled) return null;

  const start = async () => {
    setLoading(true);
    const { error } = await authClient.signIn.oauth2({
      providerId: "telegram",
      callbackURL,
      errorCallbackURL: "/login?error=telegram",
    });
    // On success better-auth redirects away; reaching here means it failed.
    if (error) {
      const key = authErrorKey(error);
      toast.error(key ? t(`errors.${key}`) : t("telegram.failed"));
      setLoading(false);
    }
  };

  return (
    <Button
      type="button"
      onClick={start}
      disabled={loading}
      size="default"
      // Telegram's hue, darkened: white on the stock #229ED9 is 3.02:1.
      className="w-full bg-[#1A72A8] text-white hover:bg-[#176FA3]"
    >
      {loading ? <Loader2 className="animate-spin" /> : <TelegramGlyph />}
      {t("telegram.signIn")}
    </Button>
  );
}

/** A subtle "or" divider between the Telegram button and the email form. */
export function AuthDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-px flex-1 bg-border" />
      <span className="text-meta text-muted-foreground">{label}</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}
