"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { connectorBody, looksLikeUrl, nameFromCommand, nameFromHost, slugify, startSignIn, type AuthMethod, type ConnectorDraft } from "./connector-form";

export type Mode = "admin" | "personal";
export type ProbeStatus = "ok" | "unauthorized" | "unreachable" | "needs_login";
export interface Health { status: ProbeStatus; toolCount?: number; detail?: string }
export interface Server {
  id: string;
  name: string;
  url: string | null;
  scope: "system" | "user" | "project";
  enabled: boolean;
  authKind: "token" | "oauth";
  transport: "http" | "sse" | "stdio";
  orphaned?: boolean;
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Live connection state per connector id, from the cached server-side probe. */
export function useHealth() {
  const [health, setHealth] = useState<Record<string, Health>>({});
  const [checking, setChecking] = useState(false);
  const check = useCallback(async () => {
    setChecking(true);
    try {
      const r = await fetch("/api/mcp/health");
      if (r.ok) setHealth((await r.json()).health ?? {});
    } catch {
      /* the list still works without it */
    } finally {
      setChecking(false);
    }
  }, []);
  return { health, checking, check };
}

/**
 * The connectors a person sees, and what they may do to them.
 *
 * `personal`: own connectors flip their own flag; a shared one is muted for this person
 * only (`/api/mcp` handles both). `admin`: a shared connector's flag is the org's, through
 * `/api/admin/mcp`. Deleting follows ownership the same way.
 */
export function useConnectors(mode: Mode) {
  const t = useTranslations("settings.connectors");
  const [servers, setServers] = useState<Server[]>([]);
  const [loading, setLoading] = useState(true);
  const { health, checking, check } = useHealth();

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/mcp");
      if (!r.ok) return;
      const list: Server[] = (await r.json()).servers ?? [];
      setServers(list);
      if (list.some((s) => s.enabled)) void check();
    } finally {
      setLoading(false);
    }
  }, [check]);
  useEffect(() => {
    void load();
  }, [load]);

  const adminOwned = (s: Server) => mode === "admin" && s.scope !== "user";

  const toggle = async (s: Server, enabled: boolean) => {
    const flip = (on: boolean) => setServers((list) => list.map((x) => (x.id === s.id ? { ...x, enabled: on } : x)));
    flip(enabled);
    const r = await fetch(adminOwned(s) ? "/api/admin/mcp" : "/api/mcp", json("PATCH", { id: s.id, enabled }));
    // Roll back this one flag only: a whole-list snapshot would undo a neighbour's toggle
    // that resolved while this request was in flight.
    if (!r.ok) {
      flip(!enabled);
      toast.error(t("toggleFailed"));
    } else if (enabled) void check();
  };

  const remove = async (s: Server) => {
    const r = await fetch(`${s.scope === "user" ? "/api/mcp" : "/api/admin/mcp"}?id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
    if (!r.ok) return void toast.error(t("deleteFailed"));
    setServers((list) => list.filter((x) => x.id !== s.id));
    toast.success(t("deleted"));
  };

  const signOut = async (s: Server) => {
    const r = await fetch(`/api/mcp/oauth?serverId=${encodeURIComponent(s.id)}`, { method: "DELETE" });
    if (!r.ok) return void toast.error(t("signOutFailed"));
    toast.success(t("signedOut"));
    void check();
  };

  /** A person may delete their own; an admin, in the admin window, also the shared ones. */
  const canDelete = (s: Server) => s.scope === "user" || mode === "admin";

  return { servers, health, loading, checking, reload: load, toggle, remove, signIn: (s: Server) => startSignIn(s.id), signOut, canDelete };
}

const EMPTY: ConnectorDraft = { kind: "remote", name: "", url: "", method: "none", token: "", clientId: "", clientSecret: "", command: "", env: "" };

/**
 * The "add a connector" form. Pasting a URL is most of the work: once typing settles the
 * server is probed, which preselects the sign-in method, fills the name and says whether it
 * answers. A field the person edited by hand is never overwritten again.
 */
export function useConnectorForm({ canShare, onAdded }: { canShare: boolean; onAdded: () => Promise<void> | void }) {
  const t = useTranslations("settings.connectors");
  const [draft, setDraft] = useState<ConnectorDraft>(EMPTY);
  const [shared, setShared] = useState(true);
  const [probe, setProbe] = useState<Health | null>(null);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState(false);
  const touched = useRef({ name: false, method: false });

  const set = (patch: Partial<ConnectorDraft>) => {
    if ("name" in patch) {
      touched.current.name = true;
      if (patch.name?.trim()) setNameError(false);
    }
    if ("method" in patch) touched.current.method = true;
    if ("url" in patch || "token" in patch || "method" in patch || "kind" in patch) setProbe(null);
    setDraft((d) => ({ ...d, ...patch }));
  };

  const local = draft.kind === "local";
  const { url, command } = draft;

  useEffect(() => {
    if (local || !looksLikeUrl(url)) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setProbing(true);
      try {
        const r = await fetch("/api/mcp/test", { ...json("POST", { url: url.trim() }), signal: ctrl.signal });
        if (!r.ok) return setProbe({ status: "unreachable" });
        const d: Health & { method?: AuthMethod; serverName?: string } = await r.json();
        setProbe({ status: d.status, toolCount: d.toolCount, detail: d.detail });
        const guess = touched.current.name ? null : d.serverName?.trim() || nameFromHost(url);
        setDraft((cur) => ({
          ...cur,
          ...(d.method && !touched.current.method ? { method: d.method } : {}),
          ...(guess ? { name: guess } : {}),
        }));
      } catch {
        /* aborted or offline: the manual choice stands */
      } finally {
        setProbing(false);
      }
    }, 600);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [url, local]);

  // A local connector's name comes straight from its command, no network needed.
  useEffect(() => {
    if (!local || touched.current.name) return;
    const guess = nameFromCommand(command);
    if (guess) setDraft((d) => ({ ...d, name: guess }));
  }, [command, local]);

  /** Re-probe with the token, for a server that wants one. */
  const test = async () => {
    setProbing(true);
    try {
      const body: Record<string, unknown> = { url: url.trim() };
      if (draft.token.trim()) body.headers = { Authorization: `Bearer ${draft.token.trim()}` };
      const r = await fetch("/api/mcp/test", json("POST", body));
      setProbe(r.ok ? await r.json() : { status: "unreachable" });
    } catch {
      setProbe({ status: "unreachable" });
    } finally {
      setProbing(false);
    }
  };

  const reset = () => {
    setDraft(EMPTY);
    setShared(true);
    setProbe(null);
    setNameError(false);
    touched.current = { name: false, method: false };
  };

  const ready = local ? command.trim().length > 0 : looksLikeUrl(url);

  /** Resolves true when added. An OAuth connector goes straight on to its sign-in. */
  const submit = async (): Promise<boolean> => {
    if (!ready) return false;
    // The one field auto-fill can miss: point at it rather than leave a dead button.
    if (!slugify(draft.name)) {
      setNameError(true);
      return false;
    }
    setSaving(true);
    try {
      // Local (sandbox) connectors are always shared and admin-made; a remote one is shared
      // when an admin leaves the switch on, otherwise private to whoever added it.
      const endpoint = local || (canShare && shared) ? "/api/admin/mcp" : "/api/mcp";
      const r = await fetch(endpoint, json("POST", connectorBody(draft)));
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(t("addFailed"));
        return false;
      }
      toast.success(t("added"));
      reset();
      await onAdded();
      if (d.authKind === "oauth" && d.id) startSignIn(d.id);
      return true;
    } finally {
      setSaving(false);
    }
  };

  return { draft, set, shared, setShared, probe, probing, saving, nameError, ready, slug: slugify(draft.name), test, reset, submit };
}
