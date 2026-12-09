"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { Group, SettingRow } from "@/components/ui/group";
import { StateGlyph } from "@/components/ui/status-pill";
import { useTelegramLink } from "@/components/settings/telegram-link";

/**
 * Where Capka tells you things. Only what the product really does is shown, as
 * statements rather than switches nobody reads: a branch waiting on you is marked in
 * the app, a linked Telegram gets the questions and approvals of your conversations,
 * and each automation says for itself when and where it reports. Per-event switches
 * and quiet hours have no backend yet.
 */
export default function NotificationsSection() {
  const t = useTranslations("settings.notifications");
  const { link } = useTelegramLink();
  const go = (href: string, label: string) => (
    <Link href={href} replace className={buttonVariants({ variant: "fill", size: "dense" })}>
      {label}
    </Link>
  );
  const telegramHint = !link
    ? undefined
    : link.linked
      ? link.username
        ? t("telegramOnAs", { username: link.username })
        : t("telegramOn")
      : link.botUsername
        ? t("telegramOff")
        : t("telegramUnavailable");

  return (
    <Group>
      <SettingRow title={t("decision")} hint={t("decisionHint")} />
      <SettingRow
        title={t("telegram")}
        leading={link?.linked ? <StateGlyph state="done" className="text-state-done" /> : undefined}
        hint={telegramHint}
        control={link && (link.linked || link.botUsername) ? go("/settings/connectors#telegram", t(link.linked ? "change" : "connect")) : null}
      />
      <SettingRow title={t("automations")} hint={t("automationsHint")} control={go("/settings/automations", t("open"))} />
    </Group>
  );
}
