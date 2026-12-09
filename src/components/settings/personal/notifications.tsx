"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { BellDot } from "lucide-react";
import { toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { Group, SettingRow } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import { SettingsNote } from "@/components/settings/shell";
import { useTelegramLink } from "@/components/settings/telegram-link";
import { useIsAdmin } from "@/hooks/use-is-admin";

/**
 * Where Capka tells you things. Only real controls are rows: copying questions and
 * approvals to a linked Telegram (honoured in `mainConversationOrigin`), and the
 * automations, each of which decides for itself when and where it reports. That a
 * waiting branch is marked in the app is not a choice, so it is said once as a note.
 */
export default function NotificationsSection() {
  const t = useTranslations("settings.notifications");
  const { link, setPrompts } = useTelegramLink();
  const isAdmin = useIsAdmin();
  const go = (href: string, label: string) => (
    <Link href={href} replace className={buttonVariants({ variant: "fill", size: "dense" })}>
      {label}
    </Link>
  );
  const toggle = async (on: boolean) => {
    if (!(await setPrompts(on))) toast.error(t("saveFailed"));
  };

  return (
    <>
      <Group>
        {link?.linked ? (
          <SettingRow
            title={t("telegram")}
            hint={link.username ? t("telegramOnAs", { username: link.username }) : t("telegramOn")}
            onLabelClick={() => toggle(!link.prompts)}
            control={<Switch aria-label={t("telegram")} checked={link.prompts} onCheckedChange={toggle} />}
          />
        ) : link?.botUsername ? (
          <SettingRow title={t("telegram")} hint={t("telegramOff")} control={go("/settings/connectors#telegram", t("connect"))} />
        ) : link && isAdmin ? (
          <SettingRow title={t("telegram")} hint={t("telegramSetup")} control={go("/admin/rules", t("setup"))} />
        ) : null}
        <SettingRow title={t("automations")} hint={t("automationsHint")} control={go("/settings/automations", t("open"))} />
      </Group>
      <SettingsNote icon={BellDot}>
        <p className="font-medium">{t("decision")}</p>
        <p className="text-muted-foreground">{t("decisionHint")}</p>
      </SettingsNote>
    </>
  );
}
