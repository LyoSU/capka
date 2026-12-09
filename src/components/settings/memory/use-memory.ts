"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseAgentProfile, type AgentProfile } from "@/lib/agents/profile";
import type { ScopeView } from "@/lib/vault/memory-page";

/**
 * The memory page's data: every scope the person can see, and the archive's deadline as
 * the server computed it. `reload` has many callers (each delete, undo, keep) firing in
 * quick succession, so a newer read aborts the older one — an older response can never
 * land second and overwrite it, and an aborted read never reports a failure.
 */
export function useMemoryPage() {
  const [data, setData] = useState<{ scopes: ScopeView[]; archiveExpiresAt: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    inFlight.current?.abort();
    const ac = new AbortController();
    inFlight.current = ac;
    try {
      const res = await fetch("/api/memory", { signal: ac.signal });
      if (!res.ok) throw new Error();
      const d: { scopes?: ScopeView[]; archiveExpiresAt?: string } = await res.json();
      setFailed(false);
      setData({ scopes: d.scopes ?? [], archiveExpiresAt: d.archiveExpiresAt ?? "" });
    } catch {
      if (!ac.signal.aborted) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => inFlight.current?.abort();
  }, [reload]);

  return { data, failed, reload };
}

/**
 * The person's own memory switch, and the organisation's ceiling over it. Only the memory
 * bit is ever sent: the endpoint merges the patch over the stored profile, and refuses
 * the other fields. Optimistic, rolled back when the server says no.
 */
export function useMemorySwitch(onFail: () => void) {
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [lockedOff, setLockedOff] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/me/agent-profile", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setProfile(parseAgentProfile(d.profile));
        setLockedOff(d.ceiling?.capabilities?.memory === false);
      })
      .catch(() => {});
    return () => ac.abort();
  }, []);

  const set = (on: boolean) => {
    if (!profile) return;
    const prev = profile;
    setProfile({ ...profile, capabilities: { ...profile.capabilities, memory: on } });
    fetch("/api/me/agent-profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capabilities: { memory: on } }),
    })
      .then((r) => {
        if (!r.ok) throw new Error();
      })
      .catch(() => {
        setProfile(prev);
        onFail();
      });
  };

  return { on: !!profile?.capabilities.memory && !lockedOff, ready: profile !== null, lockedOff, set };
}
