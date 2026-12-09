"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { clearClientModelsCache } from "@/components/chat/model-picker";

export interface ProviderConfig {
  id: string;
  provider: string;
  defaultModel: string | null;
  baseUrl: string | null;
  isActive: boolean | null;
  shared: boolean | null;
  label: string | null;
  iconSlug: string | null;
  apiStyle: string | null;
  workspaceId?: string | null;
  /** Whether a key is stored, and its last four characters — never the key. */
  hasKey?: boolean;
  keyHint?: string | null;
}

type Patch = Partial<Pick<ProviderConfig, "isActive" | "defaultModel" | "iconSlug" | "shared" | "apiStyle">>;

/**
 * The caller's own connections (`/api/settings/providers` is scoped to the session's
 * user), with every mutation the list offers. Each change is applied on screen first
 * and rolled back to the server's truth if it does not stick; the models cache is
 * dropped after every write because each one can change what the picker offers.
 */
export function useProviders() {
  const t = useTranslations("settings.connections");
  const [configs, setConfigs] = useState<ProviderConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  // Live mirror, so a drag can read the current order without a state-updater side effect.
  const ref = useRef<ProviderConfig[]>([]);
  useEffect(() => {
    ref.current = configs;
  }, [configs]);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/providers");
      if (!res.ok) throw new Error();
      setConfigs(await res.json());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  const put = useCallback(
    async (body: Record<string, unknown>) => {
      const res = await fetch("/api/settings/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
      clearClientModelsCache();
      if (res?.ok) return true;
      reload();
      return false;
    },
    [reload],
  );

  const update = useCallback(
    async (id: string, patch: Patch, okMessage?: string) => {
      setConfigs((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      const { isActive, ...rest } = patch;
      const ok = await put({ id, ...rest, ...(isActive !== undefined ? { enabled: isActive } : {}) });
      if (!ok) toast.error(t("toggleError"));
      else if (okMessage) toast.success(okMessage);
    },
    [put, t],
  );

  const remove = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/settings/providers?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
      if (!res?.ok) return void toast.error(t("removeError"));
      clearClientModelsCache();
      setConfigs((prev) => prev.filter((c) => c.id !== id));
      toast.success(t("removed"));
    },
    [t],
  );

  const commitOrder = useCallback(async () => {
    if (!(await put({ order: ref.current.map((c) => c.id) }))) toast.error(t("reorderError"));
  }, [put, t]);

  /** Move one connection to another slot. A drag moves on screen and saves on release
   *  (`commitOrder`); a keypress saves straight away (`save`). */
  const move = useCallback(
    (id: string, to: number, save?: boolean) => {
      const prev = ref.current;
      const from = prev.findIndex((c) => c.id === id);
      if (from < 0 || to < 0 || to >= prev.length || to === from) return;
      const next = [...prev];
      next.splice(to, 0, ...next.splice(from, 1));
      ref.current = next;
      setConfigs(next);
      if (save) commitOrder();
    },
    [commitOrder],
  );

  return { configs, ref, loading, error, reload, update, remove, move, commitOrder };
}
