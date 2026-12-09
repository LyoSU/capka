"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Plus, Trash2, RefreshCw, Download, Check, Search, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Hint } from "@/components/ui/tooltip";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { PluginIcon } from "@/components/plugin-icon";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { PluginInstallDialog } from "@/components/settings/plugin-install-dialog";
import MembersInstallToggle from "@/components/settings/members-install-toggle";
import GithubTokenField from "@/components/settings/github-token-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Group } from "@/components/ui/group";

interface Marketplace {
  id: string;
  url: string;
  name: string;
  owner: string | null;
  pluginCount: number;
}
interface CatalogItem {
  name: string;
  description: string;
  author: string | null;
  category: string | null;
  homepage: string | null;
  installable: boolean;
  installed: boolean;
}

export function MarketplaceBrowser() {
  const t = useTranslations("settings.marketplace");
  const [markets, setMarkets] = useState<Marketplace[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [addUrl, setAddUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [pendingRemove, setPendingRemove] = useState<Marketplace | null>(null);

  const loadMarkets = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/marketplaces");
      if (res.ok) {
        const list: Marketplace[] = (await res.json()).marketplaces ?? [];
        setMarkets(list);
        setSelected((cur) => cur ?? list[0]?.id ?? null);
      }
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    loadMarkets();
  }, [loadMarkets]);

  // Only the latest request may write: clicking A then B must never show A's
  // plugins under B (Install would then post B's id with A's plugin name).
  const catalogReq = useRef<AbortController | null>(null);
  const loadCatalog = useCallback(async (id: string) => {
    catalogReq.current?.abort();
    const req = (catalogReq.current = new AbortController());
    setCatalogLoading(true);
    try {
      const res = await fetch(`/api/admin/marketplaces/catalog?id=${encodeURIComponent(id)}`, { signal: req.signal });
      if (res.ok) {
        const items = (await res.json()).items ?? [];
        if (!req.signal.aborted) setCatalog(items);
      }
    } catch (err) {
      if (!req.signal.aborted) throw err;
    } finally {
      if (catalogReq.current === req) setCatalogLoading(false);
    }
  }, []);
  useEffect(() => {
    if (selected) loadCatalog(selected);
  }, [selected, loadCatalog]);

  const addMarket = async () => {
    if (!addUrl.trim()) return;
    setAdding(true);
    try {
      const res = await fetch("/api/admin/marketplaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: addUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(t("added"));
        setAddUrl("");
        await loadMarkets();
        setSelected(data.id);
      } else toast.error(t("addFailed"));
    } finally {
      setAdding(false);
    }
  };

  const refresh = async (id: string) => {
    const res = await fetch("/api/admin/marketplaces/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      toast.success(t("refreshed"));
      await loadMarkets();
      if (selected === id) loadCatalog(id);
    } else toast.error(t("refreshFailed"));
  };

  const removeMarket = async (id: string) => {
    const res = await fetch(`/api/admin/marketplaces?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      toast.success(t("removed"));
      if (selected === id) setSelected(null);
      await loadMarkets();
    } else toast.error(t("removeFailed"));
  };

  // Install now goes through the review dialog, which owns the whole round trip. This used to
  // POST `/api/admin/marketplaces/install` directly — and when that endpoint moved behind the
  // consent gate and started returning 410, this button broke: the gate was correct and its
  // caller was not behind it, which is the one direction of that mistake worth having.
  const [pendingInstall, setPendingInstall] = useState<{ marketplaceId: string; pluginName: string } | null>(null);


  const uninstall = async (pluginName: string) => {
    if (!selected) return;
    setBusy(pluginName);
    try {
      const res = await fetch(
        `/api/admin/marketplaces/install?marketplaceId=${encodeURIComponent(selected)}&pluginName=${encodeURIComponent(pluginName)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        toast.success(t("uninstalled"));
        await loadCatalog(selected);
      } else toast.error(t("uninstallFailed"));
    } finally {
      setBusy(null);
    }
  };

  // Search across the selected marketplace's catalog, then group by category.
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? catalog.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.description.toLowerCase().includes(q) ||
            (c.author?.toLowerCase().includes(q) ?? false),
        )
      : catalog;
    const byCat = new Map<string, CatalogItem[]>();
    for (const c of filtered) {
      const cat = c.category?.trim() || t("uncategorized");
      (byCat.get(cat) ?? byCat.set(cat, []).get(cat)!).push(c);
    }
    return [...byCat.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([cat, items]) => ({ cat, items: items.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [catalog, query, t]);

  return (
    <div className="space-y-5">
      <MembersInstallToggle />
      <GithubTokenField />

      {/* Add a marketplace */}
      <div className="flex gap-2">
        <Input
          placeholder={t("urlPlaceholder")}
          value={addUrl}
          onChange={(e) => setAddUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addMarket()}
        />
        <Button size="dense" onClick={addMarket} disabled={adding || !addUrl.trim()}>
          {adding ? <Loader2 className="animate-spin" /> : <Plus />}
          {t("add")}
        </Button>
      </div>

      {loading && (
        <div className="flex justify-center py-8">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      )}

      {!loading && markets.length === 0 && (
        <EmptyState card icon={Store} title={t("empty")} hint={t("emptyHint")} />
      )}

      {/* Marketplace selector */}
      {markets.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {markets.map((m) => (
            <div
              key={m.id}
              className={`flex items-center gap-1 rounded-inner px-2.5 py-1 text-meta shadow-paper transition-micro ${
                selected === m.id ? "bg-fill-strong font-medium" : "text-muted-foreground"
              }`}
            >
              <button onClick={() => setSelected(m.id)} aria-pressed={selected === m.id} className="flex items-center gap-1.5">
                {m.name} <span className="text-caption text-muted-foreground">({m.pluginCount})</span>
              </button>
              <Hint label={t("refresh")}>
                <button onClick={() => refresh(m.id)} className="ml-1 text-muted-foreground hover:text-foreground">
                  <RefreshCw className="size-3" />
                </button>
              </Hint>
              <Hint label={t("remove")}>
                <button onClick={() => setPendingRemove(m)} className="text-muted-foreground hover:text-state-err">
                  <Trash2 className="size-3" />
                </button>
              </Hint>
            </div>
          ))}
        </div>
      )}

      {/* Search */}
      {markets.length > 0 && catalog.length > 0 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} className="pl-8" />
        </div>
      )}

      {/* Catalog grouped by category */}
      {catalogLoading && (
        <div className="flex justify-center py-8">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      )}
      {!catalogLoading &&
        selected &&
        sections.map(({ cat, items }) => (
          <div key={cat} className="space-y-1">
            <p className="text-meta font-medium text-muted-foreground">{cat}</p>
            <Group>
            {items.map((c) => (
              <div key={c.name} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-4">
                <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
                  <PluginIcon name={c.name} size={40} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-words text-body font-medium">{c.name}</span>
                      {c.author && <span className="text-caption text-muted-foreground">{t("by", { author: c.author })}</span>}
                    </div>
                    {c.description && <p className="line-clamp-2 text-caption text-muted-foreground">{c.description}</p>}
                    {!c.installable && <p className="text-caption text-state-need">{t("unsupportedSource")}</p>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {c.installed ? (
                    // The "Installed" badge doubles as the uninstall control — it
                    // looks like a status, so confirm before removing (updates still
                    // go through the Installed tab's review flow, never a click here).
                    <AlertDialog>
                      <AlertDialogTrigger
                        render={
                          <Button variant="ghost" size="default" disabled={busy === c.name}>
                            <Check className="text-state-done" />
                            {t("installedLabel")}
                          </Button>
                        }
                      />
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t("uninstall")}</AlertDialogTitle>
                          <AlertDialogDescription>{t("uninstallConfirm", { name: c.name })}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                          <AlertDialogAction variant="danger" onClick={() => uninstall(c.name)}>{t("uninstall")}</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  ) : (
                    <Button
                      size="default"
                      disabled={!c.installable || busy === c.name}
                      onClick={() => selected && setPendingInstall({ marketplaceId: selected, pluginName: c.name })}
                    >
                      {busy === c.name ? <Loader2 className="animate-spin" /> : <Download />}
                      {t("install")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
            </Group>
          </div>
        ))}
      {!catalogLoading && selected && catalog.length > 0 && sections.length === 0 && (
        <p className="py-6 text-center text-meta text-muted-foreground">{t("noMatches", { query })}</p>
      )}

      <ConfirmDialog
        open={pendingRemove !== null}
        onOpenChange={(open) => { if (!open) setPendingRemove(null); }}
        onConfirm={() => { if (pendingRemove) removeMarket(pendingRemove.id); }}
        title={t("removeTitle", { name: pendingRemove?.name ?? "" })}
        description={t("removeConfirm")}
        confirmLabel={t("remove")}
      />

      {/* The consent screen. `system` scope: this is the admin catalog, and an org-wide install
          is what it has always done — the server re-checks that the asker is an admin. */}
      <PluginInstallDialog
        target={pendingInstall}
        scope="system"
        onClose={() => setPendingInstall(null)}
        onInstalled={() => { if (selected) return loadCatalog(selected); }}
      />
    </div>
  );
}
