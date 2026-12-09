"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Loader2, Link2, Copy, Check, Send } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { Badge } from "@/components/ui/badge";
import { Hint } from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { copyToClipboard } from "@/lib/clipboard";

/**
 * Personal Telegram account linking — visible to every role. The bot *token* is
 * an org-level admin setting (Settings → Integrations); linking your own chat to
 * your own account is personal, so this card lives wherever a user can reach it
 * (Settings → General) and only ever touches the role-open
 * /api/settings/telegram/link endpoints — never the admin token read.
 */
export function TelegramLinkCard() {
  const t = useTranslations("settings.integrations");
  const isAdmin = useIsAdmin();

  const [linked, setLinked] = useState(false);
  const [linkUsername, setLinkUsername] = useState<string | null>(null);
  const [botUsername, setBotUsername] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [codeExpiry, setCodeExpiry] = useState<string | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [linkLoading, setLinkLoading] = useState(true);
  const [unlinking, setUnlinking] = useState(false);
  // No "link via Telegram login" button: better-auth's /oauth2/link requires the
  // signed-in email to equal the one the provider returns, and Telegram's is always
  // the synthetic tg<id>@telegram.local, so it failed for every email account. The
  // one-time /link code below is the linking path.

  const fetchLinkStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/telegram/link");
      if (res.ok) {
        const data = await res.json();
        setLinked(data.linked);
        setLinkUsername(data.username);
        setBotUsername(data.botUsername ?? null);
      }
    } finally {
      setLinkLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLinkStatus();
  }, [fetchLinkStatus]);

  const handleGenerateCode = async () => {
    setGeneratingCode(true);
    try {
      const res = await fetch("/api/settings/telegram/link", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setLinkCode(data.code);
        setCodeExpiry(data.expiresAt);
      } else {
        toast.error(t("generateFailed"));
      }
    } finally {
      setGeneratingCode(false);
    }
  };

  const handleUnlink = async () => {
    setUnlinking(true);
    try {
      const res = await fetch("/api/settings/telegram/link", { method: "DELETE" });
      if (res.ok) {
        setLinked(false);
        setLinkUsername(null);
        setLinkCode(null);
        toast.success(t("link.unlinked"));
      } else {
        toast.error(t("link.unlinkFailed"));
      }
    } finally {
      setUnlinking(false);
    }
  };

  const handleCopyCode = async () => {
    if (linkCode) {
      if (!(await copyToClipboard(`/link ${linkCode}`))) return;
      setCopied(true);
      toast.success(t("copied"));
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    // Heading outside the card, card at SettingsGroup geometry (see shell.tsx).
    // The heading stays in this component rather than moving to the consumer's
    // SettingsSection, because that page doesn't wrap this card in one.
    <section className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-body font-semibold">{t("link.title")}</h3>
        <p className="text-meta leading-relaxed text-muted-foreground">{t("link.desc")}</p>
      </div>

      {linkLoading ? (
        <div className="flex items-center gap-2 text-meta text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("link.checkingStatus")}
        </div>
      ) : linked ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 border-y py-4">
            <Link2 className="size-4 text-state-done" />
            <span className="text-meta">
              {linkUsername ? t("link.linkedAs", { username: linkUsername }) : t("link.linked")}
            </span>
            <Badge variant="neutral" className="ml-auto text-caption">
              {t("link.connected")}
            </Badge>
          </div>
          <Button variant="ghost" size="dense" onClick={handleUnlink} disabled={unlinking}>
            {unlinking && <Loader2 className="animate-spin" />}
            {t("link.changeAccount")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {linkCode ? (
            <div className="space-y-3 rounded-card bg-card p-4 shadow-paper">
              {botUsername ? (
                <>
                  <p className="text-meta text-muted-foreground">{t("link.openBotHint")}</p>
                  <a
                    href={`https://t.me/${botUsername}?start=${linkCode}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(buttonVariants(), "w-full")}
                  >
                    <Send className="mr-2 size-4" />
                    {t("link.openBot", { username: botUsername })}
                  </a>
                  <div className="flex flex-col items-center gap-2 pt-1">
                    <div className="rounded-inner bg-white p-3">
                      <QRCodeSVG
                        value={`https://t.me/${botUsername}?start=${linkCode}`}
                        size={148}
                        marginSize={2}
                      />
                    </div>
                    <p className="text-caption text-muted-foreground">{t("link.scanQr")}</p>
                  </div>
                  <Separator />
                  <p className="text-caption text-muted-foreground">{t("link.orManually")}</p>
                </>
              ) : (
                <p className="text-meta text-muted-foreground">{t("link.sendCommand")}</p>
              )}
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-chip bg-fill px-3 py-2 text-meta font-mono">
                  /link {linkCode}
                </code>
                <Hint label={copied ? t("copied") : t("link.copyCommand")}>
                  <Button
                    variant="fill"
                    size="icon-dense"
                    className="shrink-0"
                    onClick={handleCopyCode}
                  >
                    {copied ? <Check /> : <Copy />}
                  </Button>
                </Hint>
                <span role="status" aria-live="polite" className="sr-only">{copied ? t("copied") : ""}</span>
              </div>
              {codeExpiry && (
                <p className="text-caption text-muted-foreground">{t("link.codeExpires")}</p>
              )}
              <Button
                variant="ghost"
                size="dense"
                onClick={() => {
                  setLinkCode(null);
                  fetchLinkStatus();
                }}
              >
                {t("link.doneRefresh")}
              </Button>
            </div>
          ) : (
            <Button
              variant="fill"
              onClick={handleGenerateCode}
              disabled={generatingCode || !botUsername}
            >
              {generatingCode && <Loader2 className="animate-spin" />}
              <Link2 />
              {t("link.generateCode")}
            </Button>
          )}
          {!botUsername && (
            <p className="text-caption text-muted-foreground">
              {isAdmin ? (
                <>
                  {t("link.configureFirstAdmin")}{" "}
                  <Link href="/settings/agent#telegram-bot" className="font-medium text-foreground hover:underline">
                    {t("link.configureFirstAdminLink")}
                  </Link>
                </>
              ) : (
                t("link.configureFirstUser")
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
