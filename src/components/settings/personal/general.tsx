"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { ThemeSwitcher } from "@/components/layout/theme-switcher";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { useBilling } from "@/hooks/use-billing";
import { authClient } from "@/lib/auth-client";
import { ACCENTS, type Accent } from "@/lib/accent";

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

const subscribeNever = () => () => {};

/** Six preset swatches, a native radio group (arrow keys, one tab stop). The root
 *  layout put the saved preset on <html> before first paint; a pick re-sets that
 *  attribute at once and then persists, so the whole app recolours instantly. */
function AccentPicker() {
  const t = useTranslations("settings.general");
  const saved = useSyncExternalStore(
    subscribeNever,
    () => document.documentElement.dataset.accent ?? "graphite",
    () => "graphite",
  );
  const [picked, setPicked] = useState<string | null>(null);
  const value = picked ?? saved;

  const pick = async (next: Accent) => {
    const previous = value;
    setPicked(next);
    document.documentElement.dataset.accent = next;
    const res = await fetch("/api/settings/accent", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accent: next }),
    }).catch(() => null);
    if (res?.ok) return;
    setPicked(previous);
    document.documentElement.dataset.accent = previous;
    toast.error(t("accentSaveFailed"));
  };

  return (
    <div role="radiogroup" aria-label={t("accent")} className="-mt-2 -ml-2 flex flex-wrap">
      {ACCENTS.map((id) => (
        <label key={id} className="grid size-control cursor-pointer place-items-center rounded-full has-focus-visible:outline-2 has-focus-visible:outline-ring">
          <input
            type="radio"
            name="accent"
            value={id}
            checked={value === id}
            onChange={() => pick(id)}
            aria-label={t(`accents.${id}`)}
            className="peer sr-only"
          />
          <span
            data-accent={id}
            aria-hidden
            className="size-7 rounded-full bg-(--accent) outline-offset-2 transition-[outline-color] peer-checked:outline-2 peer-checked:outline-(--accent)"
          />
        </label>
      ))}
    </div>
  );
}

/** Whether chat shows the model's thinking. Starts at what they see now — their own
 *  earlier choice, else the admin default — and a flip becomes their own choice. */
function ReasoningRow() {
  const t = useTranslations("settings.general");
  const [show, setShow] = useState<boolean | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/settings/reasoning", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => typeof d?.show === "boolean" && setShow(d.show))
      .catch(() => {});
    return () => ac.abort();
  }, []);
  const flip = async (next: boolean) => {
    setShow(next);
    const res = await fetch("/api/settings/reasoning", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ show: next }),
    }).catch(() => null);
    if (res?.ok) return;
    setShow(!next);
    toast.error(t("showReasoningSaveFailed"));
  };
  return (
    <SettingRow
      id="show-reasoning"
      title={t("showReasoning")}
      hint={t("showReasoningHint")}
      onLabelClick={show === null ? undefined : () => flip(!show)}
      control={<Switch checked={!!show} disabled={show === null} onCheckedChange={flip} />}
    />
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
        <a href={href} target="_blank" rel="noreferrer" className="hit inline-block underline underline-offset-4 hover:text-foreground">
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
          {/* Under its title, not beside it: six 44px targets do not fit beside a label on a phone. */}
          <SettingRow title={t("accent")}>
            <AccentPicker />
          </SettingRow>
          <SettingRow title={tLang("label")} control={<LanguageSwitcher />} />
          <ReasoningRow />
        </Group>
      </Section>
      <LimitRows />
      {/* About, as a quiet foot rather than a setting: nothing here is changed. */}
      <footer className="flex flex-col gap-0.5 px-4 pt-2 text-caption text-muted-foreground">
        <p>{version ? `Capka · ${t("version", { version })}` : "Capka"}</p>
        {/* A 44px line on touch: wrapped, the links' 44px targets would overlap. */}
        <p className="pointer-coarse:leading-[2.75rem]">
          {t.rich("openSource", { license: link(`${REPO_URL}/blob/master/LICENSE`) })} {link(REPO_URL)(t("sourceCode"))} ·{" "}
          {t.rich("author", { author: link("https://github.com/LyoSU") })}
        </p>
      </footer>
    </>
  );
}
