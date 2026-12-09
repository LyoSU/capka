"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

export type RegistrationMode = "open" | "approval" | "closed";
type Config = {
  telegram: { enabledToggle: boolean; ready: boolean; clientId: string; hasClientSecret: boolean; redirectUri: string };
  registrationMode: RegistrationMode;
  emailSignupEnabled: boolean;
};

/**
 * How people get in: registration mode, e-mail sign-up and the Telegram login.
 * Every field of POST /api/admin/auth-config is optional, so a switch commits on its
 * own (and is put back if the server refuses), while the two Telegram credentials wait
 * for an explicit Save — they only mean something once typed in full.
 */
export function useAuthConfig() {
  const t = useTranslations("settings.authentication");
  const [config, setConfig] = useState<Config | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/auth-config").catch(() => null);
    if (res?.ok) setConfig(await res.json());
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const post = (body: Record<string, unknown>) =>
    fetch("/api/admin/auth-config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then((r) => r.ok)
      .catch(() => false);

  /** One switch or choice: shown at once, put back if it did not stick. */
  const set = async (patch: Partial<Pick<Config, "registrationMode" | "emailSignupEnabled">> & { enabled?: boolean }) => {
    if (!config) return;
    const before = config;
    const { enabled, ...rest } = patch;
    setConfig({ ...config, ...rest, telegram: enabled === undefined ? config.telegram : { ...config.telegram, enabledToggle: enabled } });
    if (!(await post(patch))) {
      setConfig(before);
      toast.error(t("saveFailed"));
    }
  };

  const saveCredentials = async (clientId: string, clientSecret: string) => {
    const ok = await post({ clientId: clientId.trim(), ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}) });
    if (!ok) {
      toast.error(t("saveFailed"));
      return false;
    }
    toast.success(t("saved"));
    await load();
    return true;
  };

  return { config, set, saveCredentials };
}
