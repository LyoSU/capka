"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

export type Tier = {
  id: string;
  name: string;
  limit5h: string | null;
  limitWeek: string | null;
  limitMonth: string | null;
  isDefault: boolean | null;
};

export type AdminUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  createdAt: string | null;
  cost30d: number;
  lastActivityAt: string | null;
  turns30d: number;
  exceptionsCount: number;
  tierId: string | null;
  telegramConnected: boolean;
};

/** Everyone on the instance and the spend tiers, with the account actions an admin
 *  takes on them. `mutate` sends a change and mirrors it on screen once it stuck. */
export function usePeople() {
  const t = useTranslations("settings.usersPage");
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/admin/users")
      .then((r) => {
        if (r.status === 403) throw new Error("forbidden");
        if (!r.ok) throw new Error("load");
        return r.json();
      })
      .then((d) => {
        setUsers(d.users ?? []);
        setTiers(d.tiers ?? []);
      })
      .catch((e) => setError(e.message === "forbidden" ? t("adminRequired") : t("loadError")))
      .finally(() => setLoading(false));
  }, [t]);

  const mutate = useCallback(
    async (userId: string, body: Record<string, unknown>, patch: Partial<AdminUser>, ok: string) => {
      const res = await fetch("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...body }),
      }).catch(() => null);
      if (!res?.ok) {
        toast.error(t("actionFailed"));
        return false;
      }
      setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, ...patch } : u)));
      toast.success(ok);
      return true;
    },
    [t],
  );

  /** Deletes the account (rejecting a request is the same call). */
  const remove = useCallback(
    async (userId: string) => {
      const res = await fetch(`/api/admin/users?userId=${encodeURIComponent(userId)}`, { method: "DELETE" }).catch(() => null);
      if (!res?.ok) {
        toast.error(t("actionFailed"));
        return false;
      }
      setUsers((prev) => prev.filter((u) => u.id !== userId));
      toast.success(t("removed"));
      return true;
    },
    [t],
  );

  /** The month cap that applies to a person: their tier, else the default tier. */
  const monthCap = useCallback(
    (u: AdminUser): number | null => {
      const raw = (tiers.find((x) => x.id === u.tierId) ?? tiers.find((x) => x.isDefault))?.limitMonth;
      const n = raw == null ? NaN : Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : null;
    },
    [tiers],
  );

  return { users, tiers, loading, error, mutate, remove, monthCap };
}
