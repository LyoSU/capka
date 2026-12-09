"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { ThemeSwitcher } from "@/components/layout/theme-switcher";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { useBilling } from "@/hooks/use-billing";
import { authClient } from "@/lib/auth-client";

const REPO_URL = "https://github.com/LyoSU/capka";

/** The name follows the session until edited; Save appears only on a real change. */
function NameRow() {
  const t = useTranslations("settings.general");
  const tc = useTranslations("common");
  const { data: session, isPending, refetch } = authClient.useSession();
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = name ?? session?.user.name ?? "";
  const dirty = name !== null && name.trim() !== (session?.user.name ?? "");

  const save = async () => {
    if (!value.trim()) return toast.error(t("nameRequired"));
    setSaving(true);
    const { error } = await authClient.updateUser({ name: value.trim() });
    setSaving(false);
    if (error) return toast.error(t("nameSaveFailed"));
    setName(null);
    await refetch();
    toast.success(t("nameSaved"));
  };

  return (
    <>
      <SettingRow title={t("name")} labelFor="account-name">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) save();
          }}
        >
          <Input id="account-name" value={value} onChange={(e) => setName(e.target.value)} placeholder={t("namePlaceholder")} disabled={isPending} />
          {dirty && <Button type="submit" disabled={saving}>{tc("save")}</Button>}
        </form>
      </SettingRow>
      {session?.user.email && <SettingRow title={t("email")} hint={<span className="break-all">{session.user.email}</span>} />}
    </>
  );
}

/** The person's own budget, in percent only — money is an admin number. Absent for
 *  anyone no shared-key cap applies to. */
function LimitRows() {
  const t = useTranslations("settings.limits");
  const { billing } = useBilling();
  if (!billing?.onSharedKey) return null;
  const capped = billing.limits?.windows.filter((w) => w.limit) ?? [];
  return (
    <Section title={t("title")} footnote={capped.length ? t("hint") : undefined}>
      <Group>
        {capped.length === 0 ? (
          <SettingRow title={t("turns30d", { turns: billing.turns30d })} />
        ) : (
          capped.map((w) => {
            const pct = Math.min(999, Math.round((w.committed / w.limit!) * 100));
            const reserved = Math.round((w.reserved / w.limit!) * 100);
            return (
              <SettingRow
                key={w.window}
                title={t(`window.${w.window}`)}
                hint={reserved > 0 ? t("reservedPct", { pct: reserved }) : undefined}
                warning={pct >= 100 ? t("reached") : undefined}
                control={<Value>{t("usedPct", { pct })}</Value>}
              />
            );
          })
        )}
      </Group>
    </Section>
  );
}

export default function GeneralSection() {
  const t = useTranslations("settings.general");
  const tLang = useTranslations("language");
  // The version stamped into the running image, not package.json's.
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/version")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setVersion(d?.version ?? null))
      .catch(() => {});
  }, []);

  const link = (href: string) =>
    function ExternalLink(chunks: React.ReactNode) {
      return (
        <a href={href} target="_blank" rel="noreferrer" className="font-medium text-foreground underline underline-offset-4">
          {chunks}
        </a>
      );
    };

  return (
    <>
      <Group>
        <NameRow />
      </Group>
      <Section title={t("appearance")}>
        <Group>
          <SettingRow title={t("theme")} control={<ThemeSwitcher />} />
          <SettingRow title={tLang("label")} control={<LanguageSwitcher />} />
        </Group>
      </Section>
      <LimitRows />
      <Section
        title={t("about")}
        footnote={
          <>
            {t.rich("openSource", { license: link(`${REPO_URL}/blob/master/LICENSE`) })} {t.rich("author", { author: link("https://github.com/LyoSU") })}
          </>
        }
      >
        <Group>
          <SettingRow
            title={t("aboutDesc")}
            hint={version ? t("version", { version }) : undefined}
            control={
              <a href={REPO_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "fill", size: "dense" })}>
                {t("sourceCode")}
              </a>
            }
          />
        </Group>
      </Section>
    </>
  );
}
