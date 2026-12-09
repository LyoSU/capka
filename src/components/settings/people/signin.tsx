"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, IconButton } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { copyToClipboard } from "@/lib/clipboard";
import type { useAuthConfig } from "./use-auth-config";

/** How people get in: who may register, by e-mail, and the Telegram login with the
 *  credentials it needs folded under its switch. `id="signin"` is the old
 *  Authentication page's address. */
export function SignInSection({ auth }: { auth: ReturnType<typeof useAuthConfig> }) {
  const t = useTranslations("settings.authentication");
  const { config, set, saveCredentials } = auth;
  const [clientId, setClientId] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!config) return null;

  const tg = config.telegram;
  const id = clientId ?? tg.clientId;
  const dirty = id.trim() !== tg.clientId || !!secret.trim();
  const ready = tg.enabledToggle && !!id.trim() && (tg.hasClientSecret || !!secret.trim());
  const toggleTelegram = () => set({ enabled: !tg.enabledToggle });

  return (
    <Section title={t("sectionTitle")} description={t("sectionDesc")}>
      <Group>
        <SettingRow id="signin" title={t("mode.title")} hint={t("mode.desc")}>
          <Choice
            value={config.registrationMode}
            onChange={(registrationMode) => set({ registrationMode })}
            label={t("mode.title")}
            options={(["open", "approval", "closed"] as const).map((key) => ({ key, label: t(`mode.${key}.label`), hint: t(`mode.${key}.desc`) }))}
          />
        </SettingRow>
        <SettingRow
          title={t("email.title")}
          hint={t("email.desc")}
          warning={!config.emailSignupEnabled && !ready ? t("email.deadEndWarning") : undefined}
          onLabelClick={() => set({ emailSignupEnabled: !config.emailSignupEnabled })}
          control={
            <Switch
              checked={config.emailSignupEnabled}
              onCheckedChange={(v) => set({ emailSignupEnabled: v })}
              aria-label={t("email.toggleAria")}
            />
          }
        />
        <SettingRow
          title={t("telegram.title")}
          hint={tg.enabledToggle ? t("telegram.botFatherHint") : t("telegram.desc")}
          onLabelClick={toggleTelegram}
          control={
            <div className="flex items-center gap-3">
              {tg.enabledToggle && (
                <StatusPill state={ready ? "done" : "need"} className="max-sm:hidden">
                  {ready ? t("telegram.active") : t("telegram.incomplete")}
                </StatusPill>
              )}
              <Switch checked={tg.enabledToggle} onCheckedChange={toggleTelegram} aria-label={t("telegram.toggleAria")} />
            </div>
          }
        >
          {tg.enabledToggle && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tg-client-id">{t("telegram.clientId")}</Label>
                <Input id="tg-client-id" value={id} onChange={(e) => setClientId(e.target.value)} placeholder="8521897198" />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tg-client-secret">{t("telegram.clientSecret")}</Label>
                <Input
                  id="tg-client-secret"
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={tg.hasClientSecret ? t("telegram.secretStored") : t("telegram.secretPlaceholder")}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("telegram.redirectUri")}</Label>
                <div className="flex items-center gap-2">
                  <code className="flex h-control min-w-0 flex-1 items-center truncate rounded-row bg-fill px-4 font-mono text-meta">{tg.redirectUri}</code>
                  <IconButton
                    label={copied ? t("copied") : t("copyRedirect")}
                    variant="fill"
                    onClick={async () => {
                      if (!(await copyToClipboard(tg.redirectUri))) return;
                      setCopied(true);
                      toast.success(t("copied"));
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? <Check /> : <Copy />}
                  </IconButton>
                </div>
                <p className="text-caption text-muted-foreground">{t("telegram.redirectHint")}</p>
              </div>
              {dirty && (
                <div className="flex items-center justify-end gap-3">
                  <p className="text-meta text-state-need">{t("unsavedCredentials")}</p>
                  <Button
                    size="dense"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      if (await saveCredentials(id, secret)) {
                        setSecret("");
                        setClientId(null);
                      }
                      setSaving(false);
                    }}
                  >
                    {saving && <Loader2 className="animate-spin" />}
                    {t("save")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </SettingRow>
      </Group>
    </Section>
  );
}
