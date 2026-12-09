"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Copy, Send } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { Button, IconButton, buttonVariants } from "@/components/ui/button";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { StateGlyph } from "@/components/ui/status-pill";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useIsMobile } from "@/hooks/use-mobile";
import { copyToClipboard } from "@/lib/clipboard";

type Link = { linked: boolean; username: string | null; botUsername: string | null; prompts: boolean };

/** The person's Telegram link state, from the role-open endpoint (never the admin
 *  token read). Shared with Notifications, which also owns the copy-to-Telegram switch. */
export function useTelegramLink() {
  const [link, setLink] = useState<Link | null>(null);
  const refresh = useCallback(async () => {
    const res = await fetch("/api/settings/telegram/link").catch(() => null);
    if (res?.ok) {
      const d = await res.json();
      setLink({ linked: !!d.linked, username: d.username ?? null, botUsername: d.botUsername ?? null, prompts: d.prompts !== false });
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  /** Turn copying questions and approvals to Telegram on or off; optimistic, put back
   *  if the server refuses. */
  const setPrompts = useCallback(async (prompts: boolean) => {
    setLink((l) => (l ? { ...l, prompts } : l));
    const res = await fetch("/api/settings/telegram/link", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompts }),
    }).catch(() => null);
    if (!res?.ok) {
      setLink((l) => (l ? { ...l, prompts: !prompts } : l));
      return false;
    }
    return true;
  }, []);
  return { link, refresh, setPrompts };
}

/**
 * Linking the person's own Telegram chat to their account, with a one-time code
 * (Telegram's login cannot link an email account: its address is synthetic). The bot
 * itself is an admin setting.
 */
export function TelegramLink() {
  const t = useTranslations("settings.integrations");
  const isAdmin = useIsAdmin();
  const { link, refresh } = useTelegramLink();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mobile = useIsMobile();

  const generate = async () => {
    setBusy(true);
    const res = await fetch("/api/settings/telegram/link", { method: "POST" }).catch(() => null);
    setBusy(false);
    if (res?.ok) setCode((await res.json()).code);
    else toast.error(t("generateFailed"));
  };

  const unlink = async () => {
    setBusy(true);
    const res = await fetch("/api/settings/telegram/link", { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast.error(t("link.unlinkFailed"));
    toast.success(t("link.unlinked"));
    refresh();
  };

  const bot = link?.botUsername;
  // At the row's end on a wide screen; under the words on a phone, where these long
  // labels would squeeze the title into a column.
  const action = link?.linked ? (
    <Button variant="fill" size="dense" onClick={unlink} disabled={busy}>
      {t("link.changeAccount")}
    </Button>
  ) : code ? null : (
    <Button variant="fill" size="dense" onClick={generate} disabled={busy || !bot}>
      {t("link.generateCode")}
    </Button>
  );
  const deepLink = bot && code ? `https://t.me/${bot}?start=${code}` : null;

  return (
    <Section title="Telegram">
      <Group>
        <SettingRow
          id="telegram"
          leading={link?.linked ? <StateGlyph state="done" className="text-state-done" /> : undefined}
          title={t("link.title")}
          hint={link?.linked ? (link.username ? t("link.linkedAs", { username: link.username }) : t("link.linked")) : t("link.desc")}
          warning={link && !link.linked && !bot ? (isAdmin ? `${t("link.configureFirstAdmin")} ${t("link.configureFirstAdminLink")}` : t("link.configureFirstUser")) : undefined}
          control={mobile ? undefined : action}
        >
          {(mobile && action) || (code && !link?.linked) ? (
            <>
              {mobile && action}
              {code && !link?.linked && (
            <div className="flex flex-col gap-3">
              {deepLink && (
                <>
                  <p className="text-meta text-muted-foreground">{t("link.openBotHint")}</p>
                  <a href={deepLink} target="_blank" rel="noopener noreferrer" className={buttonVariants({ className: "self-start" })}>
                    <Send />
                    {t("link.openBot", { username: bot ?? "" })}
                  </a>
                  <div className="flex items-center gap-3">
                    <div className="rounded-inner bg-white p-2">
                      <QRCodeSVG value={deepLink} size={120} marginSize={1} />
                    </div>
                    <p className="text-meta text-muted-foreground">{t("link.scanQr")}</p>
                  </div>
                </>
              )}
              <p className="text-meta text-muted-foreground">{deepLink ? t("link.orManually") : t("link.sendCommand")}</p>
              <div className="flex items-center gap-2">
                <code className="flex h-control min-w-0 flex-1 items-center rounded-row bg-fill px-4 font-mono text-ui">/link {code}</code>
                <IconButton
                  label={t("link.copyCommand")}
                  variant="fill"
                  onClick={async () => {
                    if (await copyToClipboard(`/link ${code}`)) toast.success(t("copied"));
                  }}
                >
                  <Copy />
                </IconButton>
              </div>
              <p className="text-caption text-muted-foreground">{t("link.codeExpires")}</p>
              <Button
                variant="fill"
                className="self-start"
                onClick={() => {
                  setCode(null);
                  refresh();
                }}
              >
                {t("link.doneRefresh")}
              </Button>
            </div>
          )}
            </>
          ) : null}
        </SettingRow>
      </Group>
    </Section>
  );
}
