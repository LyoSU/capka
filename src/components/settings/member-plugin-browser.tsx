"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Download, Check, Search, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginInstallDialog } from "@/components/settings/plugin-install-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group } from "@/components/ui/group";

interface Marketplace { id: string; name: string; owner: string | null }
interface CatalogItem {
  name: string;
  description: string;
  author: string | null;
  homepage: string | null;
  installable: boolean;
  installed: boolean;
}

/** Read-only marketplace browse for members: pick a marketplace, install plugins
 *  for yourself. No marketplace management (that stays admin-only). */
export default function MemberPluginBrowser() {
  const t = useTranslations("settings.marketplace");
  const [markets, setMarkets] = useState<Marketplace[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    fetch("/api/extensions/browse")
      .then((r) => (r.ok ? r.json() : { marketplaces: [] }))
      .then((d) => {
        const list: Marketplace[] = d.marketplaces ?? [];
        setMarkets(list);
        setSelected((cur) => cur ?? list[0]?.id ?? null);
      })
      .finally(() => setLoading(false));
  }, []);

  // Only the latest request may write: clicking A then B must never show A's
  // plugins under B (Install would then post B's id with A's plugin name).
  const catalogReq = useRef<AbortController | null>(null);
  const loadCatalog = useCallback(async (id: string) => {
    catalogReq.current?.abort();
    const req = (catalogReq.current = new AbortController());
    setCatalogLoading(true);
    try {
      const r = await fetch(`/api/extensions/browse?marketplaceId=${encodeURIComponent(id)}`, { signal: req.signal });
      if (r.ok) {
        const items = (await r.json()).items ?? [];
        if (!req.signal.aborted) setItems(items);
      }
    } catch (err) {
      if (!req.signal.aborted) throw err;
    } finally {
      if (catalogReq.current === req) setCatalogLoading(false);
    }
  }, []);
  useEffect(() => { if (selected) loadCatalog(selected); }, [selected, loadCatalog]);

  // The same review dialog the admin catalog uses, asking for `user` scope — a member installs
  // for themselves. This used to POST `/api/extensions/install`, which now returns 410, so this
  // button was broken by the gate landing ahead of its callers.
  const [pendingInstall, setPendingInstall] = useState<{ marketplaceId: string; pluginName: string } | null>(null);

  if (loading) return <div className="flex justify-center py-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;
  if (!markets.length) {
    return <EmptyState card icon={Store} title={t("empty")} hint={t("emptyHint")} />;
  }

  const filtered = items.filter((c) => {
    const q = query.trim().toLowerCase();
    return !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      {markets.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {markets.map((m) => (
            <Button key={m.id} size="dense" variant={selected === m.id ? "solid" : "fill"} aria-pressed={selected === m.id} onClick={() => setSelected(m.id)}>
              {m.name}
            </Button>
          ))}
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} className="pl-8" />
      </div>

      {catalogLoading ? (
        <div className="flex justify-center py-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <Group>
          {filtered.map((c) => (
            <div key={c.name} className="flex flex-wrap items-center gap-3 py-3">
              <PluginIcon name={c.name} size={36} />
              <div className="min-w-0 flex-1 basis-48">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="break-words text-body font-medium">{c.name}</span>
                  {c.author && <span className="text-caption text-muted-foreground">{t("by", { author: c.author })}</span>}
                </div>
                {c.description && <p className="text-caption text-muted-foreground">{c.description}</p>}
              </div>
              {c.installed ? (
                <span className="flex shrink-0 items-center gap-1 text-caption text-state-done">
                  <Check className="size-3.5" />{t("installedLabel")}
                </span>
              ) : (
                <Button
                  size="default"
                  variant="fill"
                  disabled={!c.installable}
                  onClick={() => selected && setPendingInstall({ marketplaceId: selected, pluginName: c.name })}
                >
                  <Download />
                  {t("install")}
                </Button>
              )}
            </div>
          ))}
          {filtered.length === 0 && <p className="py-6 text-center text-meta text-muted-foreground">{t("noMatches", { query })}</p>}
        </Group>
      )}

      <PluginInstallDialog
        target={pendingInstall}
        scope="user"
        onClose={() => setPendingInstall(null)}
        onInstalled={() => { if (selected) return loadCatalog(selected); }}
      />
    </div>
  );
}
