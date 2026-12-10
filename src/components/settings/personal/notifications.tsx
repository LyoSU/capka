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
import { ReplyAlertRows } from "@/components/settings/personal/reply-alerts";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useIsMobile } from "@/hooks/use-mobile";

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
  const mobile = useIsMobile();
  // A row whose action is a link: at the row's end on a wide screen; under the
  // words on a phone, so the title keeps its line instead of wrapping against it.
  const linkRow = (title: string, hint: string, href: string, label: string) => {
    const go = (
      <Link href={href} replace className={buttonVariants({ variant: "fill", size: "dense" })}>
        {label}
      </Link>
    );
    return <SettingRow title={title} hint={hint} control={mobile ? undefined : go}>{mobile ? go : undefined}</SettingRow>;
  };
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
          linkRow(t("telegram"), t("telegramOff"), "/settings/connectors#telegram", t("connect"))
        ) : link && isAdmin ? (
          linkRow(t("telegram"), t("telegramSetup"), "/admin/rules", t("setup"))
        ) : null}
        <ReplyAlertRows />
        {linkRow(t("automations"), t("automationsHint"), "/settings/automations", t("open"))}
      </Group>
      <SettingsNote icon={BellDot}>
        <p className="font-medium">{t("decision")}</p>
        <p className="text-muted-foreground">{t("decisionHint")}</p>
      </SettingsNote>
    </>
  );
}
