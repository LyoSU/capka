"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { Mode } from "./use-connectors";

export interface Skill {
  id: string;
  name: string;
  description: string | null;
  scope: "system" | "user" | "project";
  enabled: boolean;
  mine: boolean;
  /** Its plugin is gone: nothing can use it and nothing else manages it, so it is listed
   *  only to be deleted. */
  orphaned?: boolean;
}

/**
 * The skill library. A person's own skill, or a shared one muted for themselves, goes
 * through `/api/skills`; in the admin window a shared skill's switch is the org's
 * (`/api/admin/skills`).
 */
export function useSkills(mode: Mode) {
  const t = useTranslations("settings.skills");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/skills");
      setFailed(!r.ok);
      if (r.ok) setSkills((await r.json()).skills ?? []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (s: Skill, enabled: boolean) => {
    const flip = (on: boolean) => setSkills((list) => list.map((x) => (x.id === s.id ? { ...x, enabled: on } : x)));
    flip(enabled);
    const url = s.mine || mode === "personal" ? "/api/skills" : "/api/admin/skills";
    const r = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: s.id, enabled }) });
    if (!r.ok) {
      flip(!enabled);
      toast.error(t("toggleFailed"));
    }
  };

  const remove = async (s: Skill) => {
    const r = await fetch(`${s.mine ? "/api/skills" : "/api/admin/skills"}?id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
    if (!r.ok) return void toast.error(t("deleteFailed"));
    setSkills((list) => list.filter((x) => x.id !== s.id));
    toast.success(t("deleted", { name: s.name }));
  };

  /** A .zip with a SKILL.md: `system` shares it with everyone (admins only). */
  const upload = async (file: File, scope: "user" | "system") => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (scope === "system") form.append("scope", "system");
      const r = await fetch(scope === "system" ? "/api/admin/skills" : "/api/skills", { method: "POST", body: form });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) return void toast.error(t("addFailed"));
      toast.success(t("addSuccess", { name: d.name ?? "" }));
      await load();
    } catch {
      toast.error(t("addFailed"));
    } finally {
      setUploading(false);
    }
  };

  const canDelete = (s: Skill) => s.mine || mode === "admin";

  return { skills, loading, failed, uploading, reload: load, toggle, remove, upload, canDelete };
}
