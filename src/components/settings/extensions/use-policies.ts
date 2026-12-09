"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import type { PolicyScope } from "@/lib/governance/types";

export type Effect = "allow" | "deny" | "ask";
export type CapabilityType = "skill" | "connector";
export interface Policy {
  id: string;
  scope: PolicyScope;
  capabilityType: CapabilityType;
  capabilityKey: string;
  effect: Effect;
  userId: string | null;
  projectId: string | null;
  userName: string | null;
  userEmail: string | null;
  projectName: string | null;
}
export interface Capability { capabilityType: CapabilityType; capabilityKey: string; description?: string | null }
export interface Member { id: string; name: string | null; email: string | null }
interface RawProject { id: string; name: string; ownerId: string; ownerName: string | null }
export interface Project extends RawProject { label: string }
export interface AuditEntry { id: string; action: string; detail: Record<string, unknown>; actorName: string | null; actorEmail: string | null; createdAt: string | null }

const same = (a: Capability) => (p: Policy) => p.capabilityType === a.capabilityType && p.capabilityKey === a.capabilityKey;
const post = (body: unknown) => fetch("/api/admin/policies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const drop = (id: string) => fetch(`/api/admin/policies?id=${encodeURIComponent(id)}`, { method: "DELETE" });

/**
 * Who may use which skill or connector. The default is ALLOW, and it is the absence of a
 * row: a capability nobody ruled on has no policy at all, which is why going back to Allow
 * deletes the org-wide row instead of writing an explicit one.
 */
export function usePolicies() {
  const t = useTranslations("settings.permissions");
  const [inventory, setInventory] = useState<Capability[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [rawProjects, setProjects] = useState<RawProject[]>([]);
  const [loading, setLoading] = useState(true);
  const meId = authClient.useSession().data?.user?.id;

  const load = useCallback(async () => {
    try {
      // Projects come from the policies route (org-wide) — /api/projects is the asker's own.
      const [p, u] = await Promise.all([fetch("/api/admin/policies"), fetch("/api/admin/users")]);
      if (p.ok) {
        const d = await p.json();
        setPolicies(d.policies ?? []);
        setInventory(d.inventory ?? []);
        setProjects(d.projects ?? []);
      }
      if (u.ok) {
        const d = await u.json();
        setMembers(Array.isArray(d) ? d : (d.users ?? []));
      }
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // A project carries its owner only when that tells two apart or it is not the admin's own.
  const projects: Project[] = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of rawProjects) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
    return rawProjects.map((p) => ({
      ...p,
      label: p.ownerName && ((counts.get(p.name) ?? 0) > 1 || p.ownerId !== meId) ? `${p.name} (${p.ownerName})` : p.name,
    }));
  }, [rawProjects, meId]);

  const orgRule = (c: Capability) => policies.find((p) => p.scope === "system" && same(c)(p));
  const exceptions = (c: Capability) => policies.filter((p) => p.scope !== "system" && same(c)(p));
  const forCapability = (c: Capability) => policies.filter(same(c));

  const run = async (req: Promise<Response>) => {
    if (!(await req).ok) return void toast.error(t("saveFailed"));
    await load();
  };

  const setOrgRule = async (c: Capability, effect: Effect) => {
    const existing = orgRule(c);
    if (effect === "allow") {
      // Re-choosing the default must stay a no-op; it is the absence of a row.
      if (existing) await run(drop(existing.id));
      return;
    }
    await run(post({ capabilityType: c.capabilityType, capabilityKey: c.capabilityKey, effect, scope: "system" }));
  };

  const addException = (c: Capability, scope: "user" | "project", subjectId: string, effect: Effect) =>
    run(post({ capabilityType: c.capabilityType, capabilityKey: c.capabilityKey, effect, scope, ...(scope === "user" ? { userId: subjectId } : { projectId: subjectId }) }));

  const removeException = (id: string) => run(drop(id));

  return { inventory, loading, members, projects, orgRule, exceptions, forCapability, setOrgRule, addException, removeException };
}

/** One capability's own policy history, filtered in SQL: a recent-events window fished
 *  client-side goes blank once busier subjects push past it. */
export function useCapabilityHistory(c: Capability) {
  const [history, setHistory] = useState<AuditEntry[]>([]);
  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({ targetType: c.capabilityType, targetKey: c.capabilityKey, limit: "50" });
    fetch(`/api/admin/audit?${q}`)
      .then((r) => (r.ok ? r.json() : { entries: [] }))
      .then((d) => {
        if (live) setHistory((d.entries ?? []).filter((a: AuditEntry) => a.action.startsWith("policy.")));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [c.capabilityType, c.capabilityKey]);
  return history;
}
