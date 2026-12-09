"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Github } from "lucide-react";
import { SettingsPage } from "@/components/settings/shell";
import { Group, Section, SettingRow } from "@/components/ui/group";

const REPO_URL = "https://github.com/LyoSU/capka";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ThemeSwitcher } from "@/components/layout/theme-switcher";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { TelegramLinkCard } from "@/components/settings/telegram-link-card";
import { UsageLimitCard } from "@/components/settings/usage-limit-card";
import { authClient } from "@/lib/auth-client";

function AccountSection() {
  const t = useTranslations("settings.general");
  const tc = useTranslations("common");
  const { data: session, isPending, refetch } = authClient.useSession();
  const user = session?.user;

  // `null` means "not edited yet — follow the session". Once the user types,
  // `name` holds a string and the input stops tracking the session. No effect,
  // no sync races: the field is derived state layered over the source of truth.
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = name ?? user?.name ?? "";
  const dirty = name !== null && name !== (user?.name ?? "");

  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      toast.error(t("nameRequired"));
      return;
    }
    setSaving(true);
    const { error } = await authClient.updateUser({ name: trimmed });
    setSaving(false);
    if (error) {
      toast.error(t("nameSaveFailed"));
      return;
    }
    setName(null); // hand control back to the (now-updated) session
    await refetch();
    toast.success(t("nameSaved"));
  };

  return (
    <Section title={t("account")} description={t("accountDesc")}>
      <Group>
        <SettingRow title={t("name")} labelFor="account-name">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="account-name"
              value={value}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("namePlaceholder")}
              disabled={isPending}
              className="max-w-xs"
            />
            {dirty && (
              <Button size="default" onClick={save} disabled={saving}>{tc("save")}</Button>
            )}
          </div>
        </SettingRow>
        {/* Read-only, so a sentence rather than a greyed-out field that looks broken. */}
        {user?.email && <SettingRow title={t("email")} hint={<span className="break-all">{user.email}</span>} />}
      </Group>
    </Section>
  );
}

export default function GeneralSettingsPage() {
  const tLang = useTranslations("language");
  const t = useTranslations("settings.general");
  // The build-time package.json version never moves (release versioning lives
  // in git tags), so fetch the version actually stamped into this running
  // image (CAPKA_VERSION) instead of hardcoding a stale number.
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/version")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setVersion(d?.version ?? null))
      .catch(() => {});
  }, []);

  return (
    <SettingsPage title={t("title")} description={t("subtitle")}>
      {/* Account — personal identity, every role */}
      <AccountSection />

      <Section title={t("appearance")} description={t("appearanceDesc")}>
        <Group>
          <SettingRow title={t("theme")} control={<ThemeSwitcher />} />
          <SettingRow title={tLang("label")} control={<LanguageSwitcher />} />
        </Group>
      </Section>

      {/* Personal budget status — renders itself away when there is nothing to
          report. Visible to every role. */}
      <UsageLimitCard />

      {/* Personal Telegram linking — open to every role; the bot token itself is
          configured by an admin in Settings → Integrations. */}
      <TelegramLinkCard />

      {/* About — open-source attribution. Every role sees it; the source link
          and license are public anyway. */}
      <Section title={t("about")} description={t("aboutDesc")}>
      <div className="space-y-1.5 text-meta">
        <p className="text-muted-foreground">
          {t.rich("openSource", {
            license: (chunks) => (
              <a
                href={`${REPO_URL}/blob/master/LICENSE`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline underline-offset-4"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
        <p className="text-muted-foreground">
          {t.rich("author", {
            author: (chunks) => (
              <a
                href="https://github.com/LyoSU"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline underline-offset-4"
              >
                {chunks}
              </a>
            ),
          })}
        </p>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-2 font-medium text-foreground underline underline-offset-4"
        >
          <Github className="size-4" />
          {t("sourceCode")}
        </a>
        {version && <p className="text-caption text-muted-foreground">{t("version", { version })}</p>}
      </div>
      </Section>
    </SettingsPage>
  );
}
