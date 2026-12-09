"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { PluginReview, PolicyOutlook } from "@/components/settings/plugin-review";
import { useHealth } from "./use-connectors";

interface Item { id: string; name: string; enabled: boolean }
export interface InstalledPlugin {
  id: string;
  pluginName: string;
  displayName: string | null;
  version: string | null;
  /** The git commit this install is pinned to, and its date. */
  commitSha: string | null;
  commitDate: string | null;
  author: string | null;
  homepage: string | null;
  enabledState: "on" | "off" | "mixed";
  scope: string;
  /** A personal install this person owns: theirs to manage without being an admin. */
  mine: boolean;
  /** This person has hidden the shared plugin for themselves. */
  mutedByMe: boolean;
  notes: string[];
  /** Set while an apply is in flight or was left unfinished. Until it clears NONE of the
   *  plugin's connectors or skills reach a run, so the row has to say so. */
  applyState: { status: "applying" | "failed"; kind: "install" | "upgrade" | "retry" } | null;
  skills: Item[];
  connectors: (Item & { transport: string })[];
}

/** GET /api/extensions/preview: the target commit and, when it moved, the files it touched. */
export interface UpgradePreview {
  changed: boolean;
  fromSha: string | null;
  to: { sha: string; date: string | null; message: string | null };
  diff?: { added: string[]; removed: string[]; modified: string[] };
  touchesConnectors?: boolean;
}

/** GET /api/extensions/review: what the update will be able to REACH — the decision. The
 *  file diff above is provenance; this is what is consented to, bound to one commit. */
export interface ReviewPayload {
  review: PluginReview;
  policies: PolicyOutlook[];
  targetSha: string;
}

type Dispositions = Record<string, "keep" | "delete">;
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** May this person browse and install plugins (admins always, members when allowed)? */
export function useInstallCapability() {
  const [cap, setCap] = useState<{ isAdmin: boolean; canInstall: boolean } | null>(null);
  useEffect(() => {
    fetch("/api/extensions/capability")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCap(d ?? { isAdmin: false, canInstall: false }))
      .catch(() => setCap({ isAdmin: false, canInstall: false }));
  }, []);
  return cap;
}

/**
 * Installed plugins, each managed as one unit, and the two-step update: preview first, and
 * only after the review is in hand does applying move the pin — to the EXACT commit that was
 * reviewed, never whatever the branch points at by then.
 */
export function usePlugins() {
  const t = useTranslations("settings.skills.installed");
  const tReview = useTranslations("settings.skills.installed.review");
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const { health, check } = useHealth();
  const [upgrade, setUpgrade] = useState<{ plugin: InstalledPlugin; preview: UpgradePreview } | null>(null);
  const [derived, setDerived] = useState<ReviewPayload | null>(null);
  const [dispositions, setDispositions] = useState<Dispositions>({});

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/extensions");
      if (r.ok) setPlugins((await r.json()).plugins ?? []);
      else toast.error(t("loadError"));
      void check();
    } catch {
      toast.error(t("loadError"));
    } finally {
      setLoading(false);
    }
  }, [t, check]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, req: () => Promise<Response>, ok?: string) => {
    setBusy(id);
    try {
      const r = await req();
      if (!r.ok) return void toast.error(t("actionFailed"));
      if (ok) toast.success(ok);
      await load();
    } catch {
      toast.error(t("actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const setEnabled = (p: InstalledPlugin, enabled: boolean) => act(p.id, () => fetch("/api/extensions", json("PATCH", { installId: p.id, enabled })));
  /** A member cannot manage a shared plugin, but can hide it for themselves. */
  const setMuted = (p: InstalledPlugin, muted: boolean) => act(p.id, () => fetch("/api/extensions", json("PATCH", { installId: p.id, muted })));
  const uninstall = (p: InstalledPlugin) => act(p.id, () => fetch(`/api/extensions?installId=${encodeURIComponent(p.id)}`, { method: "DELETE" }), t("uninstalled"));

  const checkUpdate = async (p: InstalledPlugin) => {
    setBusy(p.id);
    try {
      const r = await fetch(`/api/extensions/preview?installId=${encodeURIComponent(p.id)}`);
      const preview = (await r.json().catch(() => ({}))) as UpgradePreview;
      if (!r.ok) return void toast.error(t("previewFailed"));
      if (!preview.changed) return void toast.success(t("upToDate"));
      setUpgrade({ plugin: p, preview });
      setDispositions({});
      setDerived(null);
      // Bound to the SAME commit the file diff describes, so the two halves of the dialog
      // cannot be about different versions.
      const rr = await fetch(`/api/extensions/review?installId=${encodeURIComponent(p.id)}&targetSha=${encodeURIComponent(preview.to.sha)}`);
      if (rr.ok) setDerived((await rr.json()) as ReviewPayload);
    } catch {
      toast.error(t("previewFailed"));
    } finally {
      setBusy(null);
    }
  };

  /** No fallback to the old pin-moving route: that made the gate optional exactly when the
   *  review had not loaded. Apply stays disabled until one is in hand. */
  const applyUpdate = async () => {
    const payload = derived;
    const p = upgrade?.plugin;
    if (!payload || !p) return;
    setUpgrade(null);
    setDerived(null);
    setBusy(p.id);
    try {
      const r = await fetch(
        "/api/extensions/review",
        json("POST", { installId: p.id, targetSha: payload.targetSha, reviewHash: payload.review.reviewHash, dispositions }),
      );
      if (r.ok) return void toast.success(t("updated"));
      const d = (await r.json().catch(() => ({}))) as { error?: string; review?: PluginReview; policies?: PolicyOutlook[] };
      if (r.status === 409 && d.review) {
        // Something moved while the operator read. Re-open with the FRESH review the server
        // already sent; asking again would only widen the same window.
        toast.error(tReview(d.error === "blocked" ? "cannotApply" : "staleTitle"));
        setUpgrade({ plugin: p, preview: { changed: true, fromSha: p.commitSha, to: { sha: payload.targetSha, date: null, message: null } } });
        setDerived({ review: d.review, policies: d.policies ?? [], targetSha: payload.targetSha });
        return;
      }
      toast.error(d.error === "failed" ? tReview("applyFailed") : t("actionFailed"));
    } catch {
      toast.error(t("actionFailed"));
    } finally {
      setBusy(null);
      await load();
    }
  };

  return {
    plugins,
    health,
    loading,
    busy,
    reload: load,
    setEnabled,
    setMuted,
    uninstall,
    checkUpdate,
    upgrade: upgrade && { ...upgrade, derived, dispositions },
    setDisposition: (key: string, value: "keep" | "delete") => setDispositions((d) => ({ ...d, [key]: value })),
    closeUpgrade: () => setUpgrade(null),
    applyUpdate,
  };
}

export interface Marketplace { id: string; url?: string; name: string; owner: string | null; pluginCount?: number }
export interface CatalogItem {
  name: string;
  description: string;
  author: string | null;
  category?: string | null;
  homepage: string | null;
  installable: boolean;
  installed: boolean;
}

/**
 * Marketplaces and one catalog at a time. `admin` manages the list itself
 * (`/api/admin/marketplaces`); a member only browses what the admin connected
 * (`/api/extensions/browse`).
 */
export function useCatalog(admin: boolean) {
  const t = useTranslations("settings.marketplace");
  const [markets, setMarkets] = useState<Marketplace[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);

  const loadMarkets = useCallback(async () => {
    try {
      const r = await fetch(admin ? "/api/admin/marketplaces" : "/api/extensions/browse");
      if (r.ok) setMarkets((await r.json()).marketplaces ?? []);
    } finally {
      setLoading(false);
    }
  }, [admin]);
  useEffect(() => {
    void loadMarkets();
  }, [loadMarkets]);

  // Only the latest request may write: opening A then B must never show A's plugins under
  // B, where Install would post B's id with A's plugin name.
  const req = useRef<AbortController | null>(null);
  const loadItems = useCallback(
    async (id: string) => {
      req.current?.abort();
      const mine = (req.current = new AbortController());
      setItemsLoading(true);
      try {
        const url = admin ? `/api/admin/marketplaces/catalog?id=${encodeURIComponent(id)}` : `/api/extensions/browse?marketplaceId=${encodeURIComponent(id)}`;
        const r = await fetch(url, { signal: mine.signal });
        if (r.ok) {
          const list = (await r.json()).items ?? [];
          if (!mine.signal.aborted) setItems(list);
        }
      } catch {
        /* aborted by a newer request, or offline */
      } finally {
        if (req.current === mine) setItemsLoading(false);
      }
    },
    [admin],
  );

  const open = (id: string | null) => {
    setSelected(id);
    setItems([]);
    if (id) void loadItems(id);
  };

  const add = async (url: string) => {
    const r = await fetch("/api/admin/marketplaces", json("POST", { url: url.trim() }));
    if (!r.ok) return void toast.error(t("addFailed"));
    toast.success(t("added"));
    await loadMarkets();
    return true;
  };

  const refresh = async (id: string) => {
    const r = await fetch("/api/admin/marketplaces/refresh", json("POST", { id }));
    if (!r.ok) return void toast.error(t("refreshFailed"));
    toast.success(t("refreshed"));
    await loadMarkets();
    if (selected === id) void loadItems(id);
  };

  const remove = async (id: string) => {
    const r = await fetch(`/api/admin/marketplaces?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!r.ok) return void toast.error(t("removeFailed"));
    toast.success(t("removed"));
    if (selected === id) setSelected(null);
    await loadMarkets();
  };

  const uninstall = async (pluginName: string) => {
    if (!selected) return;
    const r = await fetch(
      `/api/admin/marketplaces/install?marketplaceId=${encodeURIComponent(selected)}&pluginName=${encodeURIComponent(pluginName)}`,
      { method: "DELETE" },
    );
    if (!r.ok) return void toast.error(t("uninstallFailed"));
    toast.success(t("uninstalled"));
    await loadItems(selected);
  };

  return {
    markets,
    loading,
    selected,
    open,
    items,
    itemsLoading,
    reloadItems: () => (selected ? loadItems(selected) : undefined),
    add,
    refresh,
    remove,
    uninstall,
  };
}

/** The GitHub token every marketplace fetch uses. Write-only: the UI learns only whether
 *  one is stored. It cannot be set by asking in chat — it would sit in the transcript. */
export function useGithubToken() {
  const t = useTranslations("settings.marketplace");
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/admin/marketplaces/token")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setConfigured(!!d?.configured))
      .catch(() => setConfigured(false));
  }, []);
  const save = async (token: string) => {
    const r = await fetch("/api/admin/marketplaces/token", json("POST", { token }));
    if (!r.ok) return void toast.error(t("tokenSaveFailed"));
    setConfigured(true);
    toast.success(t("tokenSaved"));
    return true;
  };
  const clear = async () => {
    const r = await fetch("/api/admin/marketplaces/token", { method: "DELETE" });
    if (!r.ok) return void toast.error(t("tokenClearFailed"));
    setConfigured(false);
    toast.success(t("tokenCleared"));
  };
  return { configured, save, clear };
}
