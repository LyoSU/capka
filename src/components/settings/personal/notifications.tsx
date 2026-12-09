"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { Group, SettingRow } from "@/components/ui/group";
import { StatusPill } from "@/components/ui/status-pill";
import { useTelegramLink } from "@/components/settings/telegram-link";

/**
 * Where Capka tells you things. Only what the product really does is shown: a branch
 * waiting on you is marked in the app, a linked Telegram gets the questions and
 * approvals of your conversations, and each automation says for itself when and
 * where it reports. Per-event switches and quiet hours have no backend yet.
 */
export default function NotificationsSection() {
  const t = useTranslations("settings.notifications");
  const { link } = useTelegramLink();
  const go = (href: string, label: string) => (
    <Link href={href} replace className={buttonVariants({ variant: "fill", size: "dense" })}>
      {label}
    </Link>
  );

  return (
    <Group>
      <SettingRow title={t("inApp")} hint={t("inAppHint")} control={<StatusPill state="done">{t("always")}</StatusPill>} />
      <SettingRow
        title={t("telegram")}
        hint={link?.linked ? t("telegramOn") : t("telegramOff")}
        control={link?.linked ? <StatusPill state="done">{t("on")}</StatusPill> : link ? go("/settings/connectors#telegram", t("connect")) : null}
      />
      <SettingRow title={t("automations")} hint={t("automationsHint")} control={go("/settings/automations", t("open"))} />
    </Group>
  );
}
