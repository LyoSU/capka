"use client";

import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useId, createElement } from "react";
import { createPortal } from "react-dom";
import { useBackDismiss } from "@/hooks/use-back-dismiss";
import { useTranslations } from "next-intl";
import { Search, ChevronDown, X, Eye, Brain, Star, Loader2, KeyRound, AlertCircle, FileText, AudioLines, Video, SlidersHorizontal, Sparkles, Layers, History, BadgePlus } from "lucide-react";
import { iconForSlug } from "./provider-icons";
import { Hint } from "@/components/ui/tooltip";
import { parseModelId, splitModelRef, displayModelName, encodeModelRef, acceptsNativeFile, PROVIDER_META, type ProviderName, type Modality } from "@/lib/providers/registry";
import type { ModelInfo } from "@/app/api/models/route";
import { customModelOption } from "@/lib/providers/custom-model";
import { arrangeModels, type ModelRow } from "@/lib/models/arrange";
import { isAuxiliaryModel } from "@/lib/models/normalize";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Brand glyph — resolves a slug to a stable icon component (dynamic select). */
function BrandIcon({ slug, size, className }: { slug?: string | null; size?: number; className?: string }) {
  return createElement(iconForSlug(slug), { size, className });
}

// Companies shown first — the rest follow alphabetically. Keeps the common
// choices on top without hiding the long tail.
const GROUP_PRIORITY = ["Anthropic", "OpenAI", "Google", "Meta", "Mistral", "DeepSeek", "xAI", "Qwen"];

function formatContext(ctx: number): string {
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(0)}M`;
  if (ctx >= 1_000) return `${(ctx / 1_000).toFixed(0)}K`;
  return String(ctx);
}

function groupOf(m: ModelInfo): string {
  return m.group || (m.provider ? m.provider : "Other");
}

/** A model is usable on this agentic platform only if it can call tools. */
function hasTools(m: ModelInfo): boolean {
  return !!m.capabilities?.tools;
}

/** Stable, collision-proof identity for a row: the same model id can arrive
 *  from two enabled configs, so we key (and select) by the config-scoped ref.
 *  Untagged models (single-credential modes, legacy) fall back to the bare id. */
function refOf(m: ModelInfo): string {
  return m.configId ? encodeModelRef(m.configId, m.id) : m.id;
}

/** Drop the "Provider:" prefix the catalog bakes into display names — the brand
 *  icon and the group header already convey the provider, so "Google: Gemini …"
 *  next to a Google icon under a Google header reads as a stutter. */
function stripGroup(name: string, group?: string | null): string {
  if (group && name.toLowerCase().startsWith(`${group.toLowerCase()}:`)) {
    return name.slice(group.length + 1).trim();
  }
  return name;
}

const MODALITY_MIME: Record<Modality, string> = {
  image: "image/png", pdf: "application/pdf", audio: "audio/mpeg", video: "video/mp4",
};

/** Whether THIS model, on its OWNING CONNECTION, will actually take a file of the
 *  given modality as a native inline part — the single source of truth, shared
 *  with the runner via `acceptsNativeFile`. OpenRouter trusts the catalog's
 *  per-model `input_modalities`; every other connection falls back to its static
 *  caps (the API has no per-model standard). So a badge never promises a modality
 *  the connection won't deliver. */
function modelAcceptsModality(m: ModelInfo, mod: Modality): boolean {
  const provider = m.configProvider ?? "";
  // Trust the catalog's per-model modalities for ANY connection (OpenRouter's
  // input_modalities, LiteLLM's supported_modalities/flags, applied to direct
  // providers too). `acceptsNativeFile` still hard-gates by SDK transport reality
  // (video → Google only, PDF → always native on OpenRouter, etc.); falls back to
  // the provider's static caps when the catalog doesn't know the model.
  return acceptsNativeFile(MODALITY_MIME[mod], provider, m.capabilities?.input ?? null);
}

function Caps({ model }: { model: ModelInfo }) {
  const t = useTranslations("chat.model");
  const caps = model.capabilities;
  const hasPdf = modelAcceptsModality(model, "pdf");
  const hasAudio = modelAcceptsModality(model, "audio");
  const hasVideo = modelAcceptsModality(model, "video");
  if (!caps || (!caps.vision && !caps.reasoning && !hasPdf && !hasAudio && !hasVideo)) return null;
  // Tool-calling is now a hard filter (every listed model has it), so its icon
  // would just be noise. Only the capabilities that actually vary are shown,
  // with plain-language meaning on hover and for screen readers. Native input
  // modalities (PDF/audio/video) let the user see what they can attach; image
  // is already conveyed by the vision badge.
  const cap = (key: string, icon: React.ReactNode) => (
    <Hint label={t(`caps.${key}`)}>
      <span className="inline-flex">{icon}</span>
    </Hint>
  );
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-fill/60 px-1.5 py-0.5">
      {caps.vision && cap("vision", <Eye className="size-3.5" />)}
      {hasPdf && cap("pdf", <FileText className="size-3.5" />)}
      {hasAudio && cap("audio", <AudioLines className="size-3.5" />)}
      {hasVideo && cap("video", <Video className="size-3.5" />)}
      {caps.reasoning && cap("reasoning", <Brain className="size-3.5" />)}
    </span>
  );
}

// Map a model's USD price (per 1M completion tokens) to a 0–4 tier. These
// thresholds are the one genuinely tunable bit of product judgement here —
// adjust the boundaries to taste; everything downstream just reads `tier`.
function priceTier(pricing: ModelInfo["pricing"]): number {
  const p = pricing?.completion ?? 0;
  if (p <= 0) return 0; // free / unknown
  if (p < 2) return 1;
  if (p < 8) return 2;
  if (p < 30) return 3;
  return 4;
}

/** Render a USD-per-1M-tokens figure compactly (e.g. "$0.50", "$15"). */
function formatPrice(v: number): string {
  if (v <= 0) return "$0";
  if (v < 1) return `$${v.toFixed(2)}`;
  return `$${v % 1 === 0 ? v.toFixed(0) : v.toFixed(2)}`;
}

/** A compact "$ $ ·" cost meter — three slots, filled by tier, "+" for the top.
 *  The exact in/out prices live in the tooltip so the glance stays simple. */
/** An explicit free tier — the OpenRouter ":free" variant. A zero `priceTier`
 *  alone is ambiguous (it also means "price unknown"), so we badge "Free" only
 *  for this unmistakable signal and leave the neutral dots for the rest. */
function isFreeModel(m: ModelInfo): boolean {
  return /:free$/i.test(m.id);
}

function PriceMeter({ model, isAdmin }: { model: ModelInfo; isAdmin: boolean }) {
  const t = useTranslations("chat.model");
  const pricing = model.pricing;
  const tier = priceTier(pricing);
  const filled = Math.min(tier, 3);

  // A genuinely free model deserves a glanceable badge, not three muted dots
  // that read as "cheapest/unknown". Render the word, tinted like the meter.
  if (isFreeModel(model)) {
    return (
      <span className="shrink-0 text-caption font-medium text-state-done">
        {t("price.free")}
      </span>
    );
  }

  // No price at all: a bare dash, not three empty slots — a row-end "···" reads
  // as an overflow menu, and the meter's empties mean "cheaper", not "unknown".
  if (tier === 0) {
    return (
      <Hint label={t("price.unknown")}>
        <span className="inline-flex w-[3ch] shrink-0 justify-end text-muted-foreground" aria-label={t("price.unknown")}>—</span>
      </Hint>
    );
  }

  // The tooltip leads with the word — "Premium" means more to most people than
  // a per-million-tokens figure. Only an admin gets the figures after it: per-token
  // pricing is provider machinery (PRODUCT.md).
  const word = t(`price.tier.${(["budget", "moderate", "premium", "top"] as const)[tier - 1]}`);
  const title = isAdmin
    ? `${word} · ${t("price.io", {
        in: formatPrice(pricing?.prompt ?? 0),
        out: formatPrice(pricing?.completion ?? 0),
      })}`
    : word;
  return (
    <Hint label={title}>
      <span className="inline-flex shrink-0 items-center font-medium tabular-nums">
        {[0, 1, 2].map((i) =>
          i < filled ? (
            <span key={i} className="text-state-done">$</span>
          ) : (
            <span key={i} className="text-muted-foreground/40">·</span>
          ),
        )}
        {tier >= 4 && <span className="text-state-done">+</span>}
      </span>
    </Hint>
  );
}

// ── Filters ────────────────────────────────────────────────────────────────
//
// Plain-language capability filters — the answer to "which of these can actually
// hear a voice note / read a PDF". Phrased for non-technical staff (no "modality"
// jargon); AND semantics, so stacking two narrows to models that do both.

type FilterKey = "vision" | "pdf" | "audio" | "video" | "reasoning" | "free";
const FILTER_KEYS: FilterKey[] = ["vision", "pdf", "audio", "video", "reasoning", "free"];
const FILTER_ICON: Record<FilterKey, typeof Eye> = {
  vision: Eye, pdf: FileText, audio: AudioLines, video: Video, reasoning: Brain, free: Sparkles,
};

function modelMatchesFilter(m: ModelInfo, key: FilterKey): boolean {
  switch (key) {
    case "vision": return !!m.capabilities?.vision;
    // Attachment modalities are gated by the connection, not just the model —
    // filtering "Audio" must only surface models that will actually hear it here.
    case "pdf": return modelAcceptsModality(m, "pdf");
    case "audio": return modelAcceptsModality(m, "audio");
    case "video": return modelAcceptsModality(m, "video");
    case "reasoning": return !!m.capabilities?.reasoning;
    case "free": return isFreeModel(m);
  }
}

/** AND over the active filters — empty set matches everything. */
function matchesFilters(m: ModelInfo, active: Set<FilterKey>): boolean {
  for (const k of active) if (!modelMatchesFilter(m, k)) return false;
  return true;
}

/** The collapsible filter chip row. Hidden until the user opens it (a quiet
 *  funnel toggle in the search bar) so the default view stays calm. */
function FilterBar({
  active, onToggle, onClear,
}: {
  active: Set<FilterKey>;
  onToggle: (k: FilterKey) => void;
  onClear: () => void;
}) {
  const t = useTranslations("chat.model");
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
      {FILTER_KEYS.map((k) => {
        const on = active.has(k);
        const Icon = FILTER_ICON[k];
        return (
          <button
            key={k}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(k)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption transition-colors ${
              on
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:bg-fill hover:text-foreground"
            }`}
          >
            <Icon className="size-3.5" />
            {t(`filter.${k}`)}
          </button>
        );
      })}
      {active.size > 0 && (
        <button type="button" onClick={onClear} className="ml-auto text-caption text-muted-foreground hover:text-foreground">
          {t("filter.clear")}
        </button>
      )}
    </div>
  );
}

/** A small "which connection" tag shown on each search result when two or more
 *  connections are aggregated — so the same model served by two providers is
 *  never ambiguous (the brand glyph alone can't tell them apart). */
function ConnChip({ icon, label }: { icon?: string | null; label?: string | null }) {
  if (!label) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
      <BrandIcon slug={icon} size={11} />
      <span className="hidden max-w-24 truncate sm:inline">{label}</span>
    </span>
  );
}

// ── Data ─────────────────────────────────────────────────────────────────

type Source =
  | { mode: "active" }
  | { mode: "config"; configId: string }
  | { mode: "credentials"; provider: ProviderName; apiKey?: string; baseUrl?: string; workspaceId?: string };

interface ModelsState {
  models: ModelInfo[];
  // Config-scoped refs of the models this user last ran turns on, newest first.
  // Server-supplied and only in "active" mode — the settings dialogs list models
  // for one connection, where "what you last used across all of them" is noise.
  recent: string[];
  /** Connections whose catalog failed to load on this attempt. A model belonging
   *  to one of them is absent from `models` without having gone anywhere. */
  failedConfigs: string[];
  loading: boolean;
  error: string | null;
  isShared: boolean;
  needsKey: boolean;
  // The backend is still building the catalog (first-run OpenRouter sync). The
  // empty list is temporary, not a failure — surface it honestly so the user
  // waits instead of assuming their key is wrong.
  syncing: boolean;
}

// Last successful listing per source, kept for the page's lifetime so re-mounting
// the picker (every navigation between chats) renders instantly and — while the
// entry is fresh — costs no request at all (the list is ~160 KB and each load is a
// provider catalog read). Past the TTL the entry is still shown (stale-while-
// revalidate) and refreshed in the background; a window focus after the TTL does the
// same for a tab that sat open. 5 min: long enough that a session of chat hopping is
// one request, short enough that a catalog/recent-models change made elsewhere (another
// admin, the manage agent) shows up without a reload; edits made in this tab clear it
// outright (`clearClientModelsCache`).
// Bound: keys are "active" and one "cfg:<id>" per connection (credentials listings are
// never cached — their key would embed an API key), capped at CLIENT_MODELS_MAX with
// oldest-first eviction.
const CLIENT_MODELS_TTL_MS = 5 * 60_000;
const CLIENT_MODELS_MAX = 32;
type ClientModelsEntry = { at: number; models: ModelInfo[]; isShared: boolean; recent: string[] };
const clientModelsCache = new Map<string, ClientModelsEntry>();
let clientModelsEpoch = 0;
/** Drop every cached listing — after a connection or the model filters change,
 *  what the pickers cached is stale. Also bumps the epoch so a request already in
 *  flight cannot write its pre-change answer back, and stops later callers joining it. */
export function clearClientModelsCache() {
  clientModelsEpoch++;
  clientModelsCache.clear();
  inflightModels.clear();
}
export function putClientModels(key: string, entry: ClientModelsEntry) {
  clientModelsCache.delete(key);
  while (clientModelsCache.size >= CLIENT_MODELS_MAX) {
    const oldest = clientModelsCache.keys().next().value;
    if (oldest === undefined) break;
    clientModelsCache.delete(oldest);
  }
  clientModelsCache.set(key, entry);
}
/** What a mounted picker may render without asking the server, and whether it must
 *  still revalidate. Exported for tests. */
export function readClientModels(key: string, now = Date.now()) {
  const entry = clientModelsCache.get(key);
  return entry ? { entry, fresh: now - entry.at < CLIENT_MODELS_TTL_MS } : undefined;
}
/** One `/api/models` request per key at a time. Several pickers mount together
 *  (composer, settings, a dialog) and each used to fire its own request before any
 *  of them had filled the cache — eight GETs per page load, each a provider
 *  catalog load on the server. Bound: an entry lives only while its request is in
 *  flight and is removed when it settles. A forced refresh (`nonce`) starts its own
 *  request rather than joining an older one, and later callers join that. */
const inflightModels = new Map<string, Promise<{ ok: boolean; data: ModelsResponse }>>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ModelsResponse = any;

export function fetchModelsShared(key: string, source: Source, force = false): Promise<{ ok: boolean; data: ModelsResponse }> {
  const joined = force ? undefined : inflightModels.get(key);
  if (joined) return joined;
  const p = (async () => {
    const res =
      source.mode === "credentials"
        ? await fetch("/api/models", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ provider: source.provider, apiKey: source.apiKey, baseUrl: source.baseUrl, workspaceId: source.workspaceId }),
          })
        : source.mode === "config"
          ? await fetch(`/api/models?configId=${encodeURIComponent(source.configId)}`)
          : await fetch("/api/models");
    return { ok: res.ok, data: res.ok ? await res.json() : { models: [] } };
  })().finally(() => {
    if (inflightModels.get(key) === p) inflightModels.delete(key);
  });
  inflightModels.set(key, p);
  return p;
}

function useModels(source: Source, fallbackValue: string, loadErrorMsg: string, nonce = 0): ModelsState {
  const [state, setState] = useState<ModelsState>({
    models: [],
    recent: [],
    failedConfigs: [],
    loading: true,
    error: null,
    isShared: false,
    needsKey: false,
    syncing: false,
  });

  // Stable key so the effect only re-runs when the real inputs change.
  const key =
    source.mode === "credentials"
      ? `cred:${source.provider}:${source.apiKey ?? ""}:${source.baseUrl ?? ""}:${source.workspaceId ?? ""}`
      : source.mode === "config"
        ? `cfg:${source.configId}`
        : "active";

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    // Credentials mode for a key-requiring provider with no key yet: don't
    // call the API — just prompt for the key.
    if (source.mode === "credentials" && PROVIDER_META[source.provider]?.requiresKey && !source.apiKey) {
      setState({ models: [], recent: [], failedConfigs: [], loading: false, error: null, isShared: false, needsKey: true, syncing: false });
      return;
    }

    const cached = nonce > 0 ? undefined : readClientModels(key);
    if (cached) {
      // Serve from cache immediately; a stale entry revalidates in the background
      // (below) without flipping back to a loading state, a fresh one asks nothing.
      const { entry } = cached;
      setState({ models: entry.models, recent: entry.recent, failedConfigs: [], loading: false, error: null, isShared: entry.isShared, needsKey: false, syncing: false });
    } else {
      setState((s) => ({ ...s, loading: true, error: null, needsKey: false, syncing: false }));
    }

    // Only the first attempt of a forced refresh skips joining; its retries are
    // ordinary reloads and may share a request with any other picker's.
    let force = nonce > 0;
    const load = async () => {
      try {
        const epoch = clientModelsEpoch;
        const res = await fetchModelsShared(key, source, force);
        force = false;
        const data = res.data;
        const recent: string[] = Array.isArray(data.recent) ? data.recent : [];
        if (res.ok && source.mode !== "credentials" && epoch === clientModelsEpoch && Array.isArray(data.models) && data.models.length > 0) {
          putClientModels(key, { at: Date.now(), models: data.models, isShared: !!data.isShared, recent });
        }
        if (cancelled) return;
        setState({
          models: data.models ?? [],
          recent,
          failedConfigs: Array.isArray(data.failedConfigs) ? data.failedConfigs : [],
          loading: false,
          // The server's error is a locale-less constant — treat it as a flag
          // and render the localized message.
          error: data.error ? loadErrorMsg : null,
          isShared: !!data.isShared,
          needsKey: false,
          syncing: !!data.syncing,
        });
        // First-run: catalog still syncing — keep polling until it fills in.
        if (data.syncing) retry = setTimeout(load, 4000);
      } catch {
        if (!cancelled) {
          setState((s) => ({
            ...s,
            // Keep whatever already loaded; else, when there's a current selection
            // to preserve, synthesize a tool-capable stand-in (so the user keeps —
            // and can re-pick — it through a transient failure). With NO current
            // value (first-run setup / "add provider"), synthesizing a row would
            // render a bogus, selectable "select model" entry and HIDE the error —
            // so leave the list empty and let the error state surface honestly.
            models: s.models.length
              ? s.models
              : fallbackValue
                ? [{ id: fallbackValue, name: displayModelName(fallbackValue), provider: "", context: 0, pricing: { prompt: 0, completion: 0 }, capabilities: { vision: false, tools: true, reasoning: false } }]
                : [],
            loading: false,
            error: loadErrorMsg,
            syncing: false,
          }));
          // The effect only re-runs when the credentials change, so a network blip
          // would otherwise strand the picker on this error forever. The common
          // cause on first run is the origin being briefly unreachable — the page
          // rendered, but the API isn't answering yet during boot/redeploy (the
          // very gap the offline service worker exists for). Retry in the
          // background so the list fills in on its own once the server responds.
          retry = setTimeout(load, 4000);
        }
      }
    };
    if (!cached?.fresh) load();
    // A tab left open past the TTL refreshes when it is looked at again.
    const onFocus = () => {
      const c = readClientModels(key);
      if (source.mode !== "credentials" && !cancelled && (!c || !c.fresh)) load();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      window.removeEventListener("focus", onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures the inputs; fallbackValue is only a last-resort label
  }, [key, nonce]);

  return state;
}

// ── List ─────────────────────────────────────────────────────────────────

// The left rail's "Featured" tab — a synthetic group that gathers every
// starred model across providers, so the user's curated picks are one click
// away regardless of which company they came from.
const FEATURED_TAB = "__featured__";

// "All" — a synthetic tab on both rails: on the connection strip it lifts the
// per-connection scoping (every connection at once); on the brand rail it shows
// every brand grouped together. Lets the user browse the whole set without
// searching; rows then carry connection chips so nothing is ambiguous.
const ALL_TAB = "__all__";

// "Recent" — the models this user actually ran turns on, newest first, straight
// from the spend ledger. Deliberately NOT the pane the picker opens on: it is a
// shortcut for people who rotate between a few models, not a new front door, and
// the picker still opens on whatever is currently selected. Like "Featured", the
// tab does not exist at all when it would be empty, so a fresh instance never
// shows a dead entry.
const RECENT_TAB = "__recent__";

// "New" — models the catalog first saw inside the badge window. Like Recent it
// exists only while it has content, which for this one is the point: a permanent
// "New" tab standing empty for weeks is worse than no tab, and the flag it reads
// is knowable only for catalogued models, so an uncatalogued live row is left
// unlabelled rather than guessed at.
const NEW_TAB = "__new__";

interface GroupEntry {
  /** Stable identity used for the active-tab match. */
  key: string;
  /** Display label (header + rail). */
  group: string;
  icon?: string | null;
  /** Every model in the section, in row order (a head, then its variants). */
  models: ModelInfo[];
  /** The section as rows: one per title, snapshots folded under their alias. */
  rows: ModelRow<ModelInfo>[];
}

/** Arrange a section: order by family/version/tier and fold same-title
 *  snapshots (see `arrangeModels`). */
function entry(key: string, group: string, icon: string | null | undefined, models: ModelInfo[]): GroupEntry {
  const rows = arrangeModels(models);
  return { key, group, icon, rows, models: rows.flatMap((r) => [r.model, ...r.variants.map((v) => v.model)]) };
}

/** A section whose order is the information (recency) — rows stay as given. */
function flatEntry(key: string, models: ModelInfo[]): GroupEntry {
  return { key, group: "", icon: null, models, rows: models.map((model) => ({ model, variants: [] })) };
}

/** Group a flat model list by brand (company), ordered by GROUP_PRIORITY then
 *  alphabetically, each arranged featured-first, newest version first. Used for
 *  the single-connection rail and for the brand sub-headers inside a
 *  connection's pane. */
function buildGroups(list: ModelInfo[]): GroupEntry[] {
  const map = new Map<string, ModelInfo[]>();
  for (const m of list) {
    const g = groupOf(m);
    const arr = map.get(g) ?? [];
    arr.push(m);
    map.set(g, arr);
  }
  return [...map.entries()]
    .sort(([a], [b]) => {
      const ai = GROUP_PRIORITY.indexOf(a);
      const bi = GROUP_PRIORITY.indexOf(b);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.localeCompare(b);
    })
    .map(([group, models]) => entry(group, group, models[0]?.icon, models));
}

/** Group by owning connection (provider config), preserving the order configs
 *  first appear — the enabled order from the server. Each tab keeps the
 *  connection's label + provider glyph; this is the top level whenever two or
 *  more configs are aggregated, so identical models land under distinct tabs. */
function buildConnectionGroups(list: ModelInfo[]): GroupEntry[] {
  const order: string[] = [];
  const map = new Map<string, ModelInfo[]>();
  for (const m of list) {
    const key = m.configId ?? "";
    if (!map.has(key)) { map.set(key, []); order.push(key); }
    map.get(key)!.push(m);
  }
  return order.map((key) => {
    const models = map.get(key)!;
    return entry(key, models[0]?.configLabel ?? key, models[0]?.configIcon ?? null, models);
  });
}

/** The left (desktop) / top (mobile) tab strip that drives the right pane.
 *  Every tab carries its name: a glyph alone names Anthropic or OpenAI to an
 *  engineer and nobody else, and two connections of one provider share a glyph
 *  outright. */
function ProviderRail({
  groups,
  hasRecent,
  hasNew,
  hasFeatured,
  hasAll,
  active,
  onSelect,
  orientation,
}: {
  groups: GroupEntry[];
  hasRecent: boolean;
  hasNew: boolean;
  hasFeatured: boolean;
  hasAll?: boolean;
  active: string | null;
  onSelect: (tab: string) => void;
  orientation: "vertical" | "horizontal";
}) {
  const t = useTranslations("chat.model");
  const vertical = orientation === "vertical";

  // Each tab is a tooltip trigger — our own instant tooltip (the native `title`
  // takes ~700ms to appear) — as the fallback for a name the rail truncates.
  const item = (key: string, title: string, glyph: React.ReactNode) => {
    const isActive = active === key;
    const activeCls = isActive
      ? "bg-background text-foreground shadow-paper"
      : "text-muted-foreground hover:bg-fill hover:text-foreground";
    return (
      <Hint key={key} label={title} side={vertical ? "right" : "bottom"}>
        <button
          type="button"
          aria-pressed={isActive}
          onClick={() => onSelect(key)}
          className={`flex h-9 shrink-0 items-center gap-2 rounded-chip px-2.5 text-left text-caption font-medium transition-colors ${activeCls} ${
            vertical ? "w-full" : ""
          }`}
        >
          <span className="flex size-5 shrink-0 items-center justify-center">{glyph}</span>
          <span className="truncate">{title}</span>
        </button>
      </Hint>
    );
  };

  return (
    <div
      className={`flex shrink-0 gap-1 ${
        vertical
          ? "w-40 flex-col items-stretch overflow-y-auto overflow-x-hidden overscroll-contain border-r p-2"
          : "flex-row items-center overflow-x-auto border-b p-2"
      }`}
    >
      {hasRecent && item(RECENT_TAB, t("recent"), <History className="size-4" />)}
      {hasNew && item(NEW_TAB, t("newlyAdded"), <BadgePlus className="size-4" />)}
      {hasAll && item(ALL_TAB, t("all"), <Layers className="size-4" />)}
      {hasFeatured && item(FEATURED_TAB, t("featured"), <Star className="size-4" />)}
      {(hasRecent || hasNew || hasAll || hasFeatured) && (
        <span className={vertical ? "my-1 h-px w-full bg-border" : "mx-1 h-6 w-px bg-border"} />
      )}
      {groups.map((g) => item(g.key, g.group === "Other" ? t("other") : g.group, <BrandIcon slug={g.icon} size={18} />))}
    </div>
  );
}

function ModelList({
  state,
  search,
  onSearch,
  onSelect,
  currentRef,
  activeIndex,
  onActiveIndex,
  listRef,
  onClose,
  orientation = "vertical",
  currentMissing = false,
  credentialsProvider,
  isAdmin,
}: {
  state: ModelsState;
  search: string;
  onSearch: (s: string) => void;
  onSelect: (m: ModelInfo) => void;
  currentRef: string;
  activeIndex: number;
  onActiveIndex: (i: number) => void;
  listRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  orientation?: "vertical" | "horizontal";
  /** The current selection is gone (provider disconnected / model removed) —
   *  show a banner explaining why nothing is highlighted and to pick another. */
  currentMissing?: boolean;
  /** Provider of an unsaved-credentials source (the add-provider form), so a
   *  typed id can bind to it even when the listing came back empty. */
  credentialsProvider?: ProviderName;
  isAdmin: boolean;
}) {
  const t = useTranslations("chat.model");
  const listboxId = useId();
  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  const searching = search.trim().length > 0;

  // Capability filters (collapsed by default). Local to the open list — closing
  // and reopening the picker starts clean, matching the search box.
  const [filters, setFilters] = useState<Set<FilterKey>>(() => new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const toggleFilter = (k: FilterKey) => {
    setFilters((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k); else next.add(k);
      return next;
    });
    onActiveIndex(0);
  };
  const clearFilters = () => { setFilters(new Set()); onActiveIndex(0); };
  const passesFilter = useCallback((m: ModelInfo) => matchesFilters(m, filters), [filters]);

  // Only tool-capable models are usable here, so they're the only ones listed.
  const models = useMemo(() => state.models.filter(hasTools), [state.models]);

  // Two axes when more than one connection is enabled: a connection strip on
  // top, the classic brand rail on the left (scoped to the active connection).
  // One connection (or untagged models) → no top strip, just the brand rail —
  // identical to before. Decided from the data, no mode flag to keep in sync.
  const byConnection = useMemo(
    () => new Set(models.map((m) => m.configId).filter(Boolean)).size >= 2,
    [models],
  );

  // Top strip = connections; selecting one scopes the brand rail + pane below.
  const connTabs = useMemo(() => (byConnection ? buildConnectionGroups(models) : []), [models, byConnection]);
  const [connTab, setConnTab] = useState<string | null>(null);
  const defaultConn = useMemo(() => {
    if (!byConnection) return null;
    const cur = models.find((m) => refOf(m) === currentRef);
    return cur?.configId ?? connTabs[0]?.key ?? null;
  }, [byConnection, models, currentRef, connTabs]);
  const activeConn = connTab ?? defaultConn;

  // Models feeding the brand rail + pane: the active connection's, all of them
  // when "All connections" is picked (or a single/untagged setup makes the top
  // strip unnecessary).
  const scoped = useMemo(
    () =>
      byConnection && activeConn && activeConn !== ALL_TAB
        ? models.filter((m) => m.configId === activeConn)
        : models,
    [models, byConnection, activeConn],
  );

  // Show the per-row connection tag whenever the pane spans more than one
  // connection — global search or the "All connections" view.
  const showConnChip = byConnection && (searching || activeConn === ALL_TAB);

  // Left rail = brands of the scoped set. Built from the full scoped set so it
  // stays stable while searching/filtering.
  const brandGroups = useMemo(() => buildGroups(scoped), [scoped]);
  const hasFeatured = useMemo(() => scoped.some((m) => m.featured), [scoped]);

  // The ledger's refs resolved against what is actually listed right now, IN THE
  // LEDGER'S ORDER — recency is the whole content of this tab, so it is built by
  // walking the refs rather than by filtering the model list (which would hand
  // back catalog order and quietly turn "recent" into "some models"). A ref that
  // resolves to nothing — connection disconnected, model dropped from the
  // catalogue — is skipped, which is also what makes the tab self-hiding.
  const recentModels = useMemo(() => {
    if (!state.recent.length) return [];
    const byRef = new Map(scoped.map((m) => [refOf(m), m]));
    return state.recent.map((ref) => byRef.get(ref)).filter((m): m is ModelInfo => !!m);
  }, [state.recent, scoped]);
  const hasRecent = recentModels.length > 0;
  const hasNew = useMemo(() => scoped.some((m) => m.isNew), [scoped]);

  // Search is global — across every connection — so a model is findable no
  // matter which tab is open. Results are a single flat list (each row carries
  // its connection chip), arranged like a brand pane, and narrowed by any active
  // capability filters. A typed off-catalog id rides along separately so it
  // always closes the list instead of being sorted into it.
  const searchResults = useMemo<{ matched: ModelInfo[]; custom: ModelInfo | null }>(() => {
    if (!searching) return { matched: [], custom: null };
    const q = search.trim().toLowerCase();
    const matched = models
      .filter(
        (m) =>
          passesFilter(m) &&
          (m.id.toLowerCase().includes(q) ||
            m.name.toLowerCase().includes(q) ||
            groupOf(m).toLowerCase().includes(q) ||
            (m.configLabel ?? "").toLowerCase().includes(q)),
      );
    // A fully-qualified id the catalog doesn't list (stealth/alpha model, or one
    // newer than the last sync) is still runnable — the id passes straight through
    // to the provider. Offer it as a custom option bound to the active connection
    // when nothing matches it exactly, so it's reachable from the picker.
    if (!models.some((m) => m.id.toLowerCase() === q)) {
      // Bind a typed id to the connection whose provider matches its prefix
      // ("openrouter/…" → the OpenRouter connection), so it routes to a provider
      // that can actually serve it — not whatever tab happens to be active (which
      // produced "No available channel for openrouter/… under group <other>").
      // Fall back to the active connection, then any.
      const prefix = q.split("/")[0];
      const sample =
        models.find((m) => m.configProvider?.toLowerCase() === prefix) ??
        models.find((m) => m.configId === activeConn) ??
        models[0] ??
        // An Azure resource with zero deployments lists zero models, yet a
        // typed deployment name is the only runnable id — synthesize a
        // provider-only sample so manual entry isn't dead-ended.
        (credentialsProvider === "azure"
          ? ({
              id: "",
              name: "",
              provider: "",
              context: 0,
              pricing: { prompt: 0, completion: 0 },
              capabilities: { vision: false, tools: true, reasoning: false },
              configProvider: "azure",
            } satisfies ModelInfo)
          : undefined);
      return { matched, custom: customModelOption(search, sample) };
    }
    return { matched, custom: null };
  }, [models, search, searching, passesFilter, activeConn, credentialsProvider]);

  // Which brand fills the pane. Until the user clicks the rail it falls back to
  // the current model's brand (when it belongs to the active connection) — so
  // the pane opens on the selection without a state-syncing effect.
  const [brandTab, setBrandTab] = useState<string | null>(null);
  const defaultBrand = useMemo(() => {
    if (brandGroups.length === 0) return null;
    // "All connections" opens on "All brands" — the whole set at once.
    if (activeConn === ALL_TAB) return ALL_TAB;
    const cur = models.find((m) => refOf(m) === currentRef);
    if (cur && (!byConnection || cur.configId === activeConn)) return groupOf(cur);
    return brandGroups[0].key;
  }, [brandGroups, models, currentRef, byConnection, activeConn]);
  const activeBrand = brandTab ?? defaultBrand;

  // Pane: search is one flat list (per-row connection chips disambiguate); the
  // Featured tab and a picked brand scope to the active connection, both narrowed
  // by the active capability filters.
  // Speech, transcription, embedding and image models ride along in every
  // provider's list and are not chat models. Browsing a brand or "All" folds them
  // behind one row at the foot of the list; search and the curated tabs show
  // everything, and the model in use is never hidden from itself.
  const [showAux, setShowAux] = useState(false);
  const { sections, hiddenAux, auxTotal } = useMemo<{ sections: GroupEntry[]; hiddenAux: number; auxTotal: number }>(() => {
    const none = { hiddenAux: 0, auxTotal: 0 };
    if (searching) {
      const sec = entry("search", "", null, searchResults.matched);
      if (searchResults.custom) {
        sec.rows.push({ model: searchResults.custom, variants: [] });
        sec.models.push(searchResults.custom);
      }
      return { sections: [sec], ...none };
    }
    // One flat section: the order IS the information, so it must not be regrouped
    // by brand the way every other tab is.
    if (activeBrand === RECENT_TAB) return { sections: [flatEntry("recent", recentModels.filter(passesFilter))], ...none };
    // Grouped by brand like Featured: "what arrived lately" is browsed by company,
    // and the flag carries no date to sort by — only whether it is inside the window.
    if (activeBrand === NEW_TAB) return { sections: buildGroups(scoped.filter((m) => m.isNew && passesFilter(m))), ...none };
    if (activeBrand === FEATURED_TAB) return { sections: buildGroups(scoped.filter((m) => m.featured && passesFilter(m))), ...none };
    const browse = scoped.filter((m) => passesFilter(m) && (activeBrand === ALL_TAB || groupOf(m) === activeBrand));
    const aux = browse.filter((m) => isAuxiliaryModel(m.id) && refOf(m) !== currentRef);
    const shown = showAux || aux.length === 0 ? browse : browse.filter((m) => !aux.includes(m));
    return { sections: buildGroups(shown), hiddenAux: showAux ? 0 : aux.length, auxTotal: aux.length };
  }, [searching, searchResults, scoped, activeBrand, passesFilter, recentModels, showAux, currentRef]);

  // Which folded rows are open. Search shows every variant (a typed "0125" must
  // find its row), and the row holding the current model opens itself.
  const [openRows, setOpenRows] = useState<Set<string>>(() => new Set());
  const rowByRef = useMemo(() => new Map(sections.flatMap((s) => s.rows).map((r) => [refOf(r.model), r])), [sections]);
  const isOpen = useCallback(
    (row: ModelRow<ModelInfo>) =>
      row.variants.length > 0 &&
      (searching || openRows.has(refOf(row.model)) || row.variants.some((v) => refOf(v.model) === currentRef)),
    [searching, openRows, currentRef],
  );

  // Multi-brand panes (Featured, All) need sticky brand headers; search is a flat
  // list with per-row chips and a single brand's pane names itself.
  const showHeaders = !searching && (activeBrand === FEATURED_TAB || activeBrand === ALL_TAB || activeBrand === NEW_TAB);

  // Flatten the visible models for keyboard navigation + active-index math.
  const visible = useMemo(
    () => sections.flatMap((s) => s.rows.flatMap((r) => (isOpen(r) ? [r.model, ...r.variants.map((v) => v.model)] : [r.model]))),
    [sections, isOpen],
  );
  const indexMap = useMemo(() => new Map(visible.map((m, i) => [refOf(m), i])), [visible]);
  const toggleRow = (ref: string) => {
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref); else next.add(ref);
      return next;
    });
    // Land on the head either way — closing must not strand focus on a row
    // that just vanished.
    onActiveIndex(indexMap.get(ref) ?? 0);
  };

  // Switching connection resets the brand to that connection's default.
  const pickConn = (next: string) => { onSearch(""); onActiveIndex(0); setConnTab(next); setBrandTab(null); };
  const pickBrand = (next: string) => { onSearch(""); onActiveIndex(0); setBrandTab(next); };

  // When a single company fills the pane (no per-group sticky headers), name it
  // up top so the user always knows which provider they're looking at. Search is
  // a cross-provider flat list, so it gets no single heading (rows carry chips).
  const paneHeading = !showHeaders && !searching && activeBrand !== RECENT_TAB ? sections[0] : null;

  const right = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {currentMissing && (
        <div className="mx-2 mt-2 flex items-center gap-2 rounded-row bg-state-need-surface px-3 py-2 text-caption text-foreground">
          <AlertCircle className="size-3.5 shrink-0 text-state-need" />
          <span>{t("currentUnavailable")}</span>
        </div>
      )}
      {paneHeading && (
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <BrandIcon slug={paneHeading.icon} size={15} />
          <span className="text-meta font-medium">{paneHeading.group === "Other" ? t("other") : paneHeading.group}</span>
          <span className="text-caption text-muted-foreground tabular-nums">{paneHeading.models.length}</span>
        </div>
      )}
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => { onSearch(e.target.value); onActiveIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); onActiveIndex(Math.min(activeIndex + 1, visible.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); onActiveIndex(Math.max(activeIndex - 1, 0)); }
            else if (e.key === "Enter" && visible[activeIndex]) { e.preventDefault(); onSelect(visible[activeIndex]); }
            else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && visible[activeIndex]) {
              // Tree-view convention: right opens the row's snapshots, left closes them.
              const row = rowByRef.get(refOf(visible[activeIndex]));
              if (row && row.variants.length > 0 && !searching && (e.key === "ArrowRight") !== isOpen(row)) { e.preventDefault(); toggleRow(refOf(row.model)); }
            }
            else if (e.key === "Escape") { onClose(); }
          }}
          placeholder={t("search")}
          // Desktop only. On the phone overlay a focused field opens the keyboard
          // over half the screen before the person has decided to type, and the
          // thinking slider at the foot ends up wedged against it.
          autoFocus={orientation !== "horizontal"}
          role="combobox"
          aria-expanded
          aria-controls={listboxId}
          aria-activedescendant={visible.length ? optionId(activeIndex) : undefined}
          aria-label={t("search")}
          className="flex-1 bg-transparent text-meta outline-none placeholder:text-muted-foreground"
        />
        {searching && <span className="text-caption text-muted-foreground tabular-nums">{visible.length}</span>}
        <Hint label={t("filter.title")}>
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-pressed={filtersOpen}
            className={`relative flex size-6 shrink-0 items-center justify-center rounded-chip transition-colors ${
              filtersOpen || filters.size > 0 ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-fill hover:text-foreground"
            }`}
          >
            <SlidersHorizontal className="size-3.5" />
            {filters.size > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-caption font-medium leading-none text-primary-foreground tabular-nums">
                {filters.size}
              </span>
            )}
          </button>
        </Hint>
      </div>
      {filtersOpen && <FilterBar active={filters} onToggle={toggleFilter} onClear={clearFilters} />}

      <div ref={listRef} id={listboxId} role="listbox" aria-label={t("selectModel")} className="flex-1 overflow-y-auto overscroll-contain">
        {state.loading && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        )}

        {!state.loading && visible.length === 0 && (
          <div className="px-4 py-8 text-center text-caption text-muted-foreground">
            {state.syncing ? (
              <span className="flex flex-col items-center gap-1.5"><Loader2 className="size-4 animate-spin" />{t("syncing")}</span>
            ) : state.needsKey ? (
              <span className="flex flex-col items-center gap-1.5"><KeyRound className="size-4" />{t("needKey")}</span>
            ) : state.error ? (
              // The mark carries the colour; the sentence stays readable ink, like
              // every other failure notice in the chat.
              <span className="flex flex-col items-center gap-1.5 text-foreground"><AlertCircle className="size-4 text-state-err" aria-hidden="true" />{state.error}</span>
            ) : searching ? (
              <span className="flex flex-col items-center gap-1.5">
                {t("noneFound")}
                {/* A model not in the catalog (a stealth/preview id, or one newer
                    than the last sync) is still usable — typing its FULL id offers
                    it as a custom option. Nudge that, since a bare word can't be
                    resolved to one. */}
                <span className="text-muted-foreground">{t("noneFoundHint")}</span>
              </span>
            ) : (
              t("noneAvailable")
            )}
          </div>
        )}

        {sections.map(({ key, group, icon, rows: groupModels }) => (
          <div key={key}>
            {showHeaders && (
              <div className="sticky top-0 z-10 flex items-center gap-2 bg-popover px-3 pt-3 pb-1.5 text-meta font-medium text-muted-foreground">
                <BrandIcon slug={icon} size={12} />
                <span>{group === "Other" ? t("other") : group}</span>
                <span className="text-caption font-normal tabular-nums">{groupModels.length}</span>
              </div>
            )}

            {groupModels.map((row) => {
              const open = isOpen(row);
              // A head with folded snapshots and, when open, each snapshot under
              // it. One option element per model — the snapshot chip lives inside
              // the head's button and is told apart by the click target.
              const option = (model: ModelInfo, variant: string | null) => {
                const ref = refOf(model);
                const globalIdx = indexMap.get(ref) ?? -1;
                const isActive = globalIdx === activeIndex;
                const isCurrent = ref === currentRef;
                const folded = variant === null && row.variants.length > 0;
                return (
                  <button
                    key={ref}
                    id={optionId(globalIdx)}
                    role="option"
                    aria-selected={isActive}
                    data-open={folded ? open : undefined}
                    data-index={globalIdx}
                    onClick={(e) => {
                      if (folded && (e.target as HTMLElement).closest("[data-variants]")) { toggleRow(ref); return; }
                      onSelect(model);
                    }}
                    onMouseEnter={() => onActiveIndex(globalIdx)}
                    className={`group/row flex w-full items-center gap-2 py-2.5 pr-3 text-left transition-colors active:bg-fill [content-visibility:auto] [contain-intrinsic-size:auto_44px] ${
                      variant === null ? "pl-3" : "pl-8"
                    } ${isActive ? "bg-fill-strong" : ""} ${isCurrent ? "bg-fill" : ""}`}
                  >
                    {variant === null && (searching ? (
                      <BrandIcon slug={model.icon} size={14} className="shrink-0 text-muted-foreground" />
                    ) : (
                      model.featured && <Star className="size-3.5 shrink-0 fill-current text-state-need" />
                    ))}
                    {variant === null ? (
                      <span className="min-w-0 truncate text-meta">{stripGroup(model.name, group)}</span>
                    ) : (
                      // The snapshot's own bit is what tells it apart, so it carries
                      // the ink; the repeated title steps back.
                      <span className="min-w-0 truncate text-meta">
                        <span className="text-muted-foreground">{stripGroup(model.name, group)}</span>{" "}
                        <span className="tabular-nums">{variant}</span>
                      </span>
                    )}
                    {/* Passive discovery: the tab is a place to LOOK for new models,
                        this is how one is met without looking. Sits next to the name
                        rather than in the right-hand meta cluster, which reveals on
                        hover — a badge you have to hover to see announces nothing. */}
                    {model.isNew && (
                      <span className="shrink-0 rounded-full bg-state-work-surface px-1.5 text-caption font-medium text-foreground">
                        {t("newBadge")}
                      </span>
                    )}
                    {folded && (
                      <span
                        data-variants
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-border px-1.5 text-caption font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                      >
                        {t("variants", { count: row.variants.length })}
                        <ChevronDown className={`size-3 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
                      </span>
                    )}
                    {/* Right meta cluster, pinned to the row's right edge so the
                        connection tag and price line up in tidy columns regardless of
                        name length. Context + capabilities sit quietly until hover /
                        keyboard focus lifts them; the price sits last and stays put
                        whether or not caps show. */}
                    <span className="ml-auto flex shrink-0 items-center gap-3">
                      <span
                        className={`flex items-center gap-2 text-caption text-muted-foreground transition-opacity duration-150 group-hover/row:opacity-100 ${
                          isActive ? "opacity-100" : "opacity-60"
                        }`}
                      >
                        {model.context > 0 && (
                          <Hint label={t("context")}><span className="tabular-nums">{formatContext(model.context)}</span></Hint>
                        )}
                        <Caps model={model} />
                      </span>
                      {showConnChip && <ConnChip icon={model.configIcon} label={model.configLabel} />}
                      {isCurrent && (
                        <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">{t("active")}</span>
                      )}
                      <PriceMeter model={model} isAdmin={isAdmin} />
                    </span>
                  </button>
                );
              };
              return [option(row.model, null), ...(open ? row.variants.map((v) => option(v.model, v.label)) : [])];
            })}
          </div>
        ))}

        {/* The fold of auxiliary models — one calm row at the foot, never a
            surprise deletion: the count says how many, the hint says what kind. */}
        {!state.loading && !searching && auxTotal > 0 && (
          <button
            type="button"
            onClick={() => { setShowAux((v) => !v); onActiveIndex(0); }}
            className="flex w-full flex-wrap items-baseline gap-x-1.5 border-t border-border px-3 py-2.5 text-left text-caption text-muted-foreground transition-colors hover:bg-fill hover:text-foreground"
          >
            <span className="font-medium">{showAux ? t("aux.hide") : t("aux.more", { count: hiddenAux })}</span>
            {!showAux && <span className="text-muted-foreground">{t("aux.hint")}</span>}
          </button>
        )}
      </div>
    </div>
  );

  // No companies to choose between (loading, error, single provider) → skip the
  // rail entirely and let the list use the full width.
  const showConnStrip = byConnection && connTabs.length > 1;
  const showBrandRail = brandGroups.length > 1 || hasFeatured || hasRecent || hasNew;

  // Nothing to choose between (loading, error, a lone brand on a lone
  // connection) → just the list at full width.
  if (!showConnStrip && !showBrandRail) return right;

  const body = (
    <div className={`flex min-h-0 min-w-0 flex-1 ${orientation === "vertical" ? "flex-row" : "flex-col"}`}>
      {showBrandRail && (
        <ProviderRail
          groups={brandGroups}
          hasRecent={hasRecent}
          hasNew={hasNew}
          hasFeatured={hasFeatured}
          hasAll={brandGroups.length > 1}
          active={searching ? null : activeBrand}
          onSelect={pickBrand}
          orientation={orientation}
        />
      )}
      {right}
    </div>
  );

  if (!showConnStrip) return body;

  // Connection strip on top, brand rail + pane below.
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ProviderRail
        groups={connTabs}
        hasRecent={false}
        hasNew={false}
        hasFeatured={false}
        hasAll
        active={searching ? null : activeConn}
        onSelect={pickConn}
        orientation="horizontal"
      />
      {body}
    </div>
  );
}

// ── Picker ───────────────────────────────────────────────────────────────

interface ModelPickerProps {
  value: string;
  onChange: (modelId: string) => void;
  /** "pill" — the slim chat trigger; "field" — a form input. Default "field". */
  variant?: "pill" | "field";
  /** Field variant only: re-scale the trigger for a host that isn't on the app's
   *  standard control rung — the setup wizard runs a larger one (h-11/rounded-tile).
   *  Merged with `cn`, so an override actually replaces the default height or
   *  radius instead of both classes landing and CSS order deciding. */
  className?: string;
  /**
   * Pill variant, icon + chevron only — no model name.
   *
   * For the composer row on a phone, where the name simply cannot be afforded: a
   * 128px name plus the thinking control plus attach plus send does not fit ~336px,
   * so something has to give and a name that only truncates to "Gemini 3.1 Flash L…"
   * was informing nobody. The full list is one tap away in the mobile overlay this
   * trigger already opens, and per PRODUCT.md which model is running is an admin
   * concern rather than something a regular user tracks mid-conversation.
   */
  compact?: boolean;
  /**
   * Extra content for the foot of the MOBILE overlay (desktop ignores it).
   *
   * Exists so the phone can present model + thinking depth as one decision behind one
   * compact trigger. Deliberately not rendered on desktop, where both controls sit
   * side by side in the header and have room to.
   */
  extra?: React.ReactNode;
  /** The context-size and shared-key badges (pill variant) and the per-token
   *  prices in the list are provider plumbing, shown to an admin only (PRODUCT.md,
   *  "hide the machinery"). */
  isAdmin?: boolean;
  /** Configure mode: list models for these unsaved credentials. */
  provider?: ProviderName;
  apiKey?: string;
  baseUrl?: string;
  workspaceId?: string;
  /** List models for a specific saved provider config (editing its default). */
  configId?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Show a reset affordance (field variant) that clears the selection back to
   *  the empty value — used where an empty value is meaningful, e.g. a project's
   *  "use the global default model". */
  clearable?: boolean;
  /** Reports whether `value` resolves to a real, currently-serveable model once
   *  the list has settled. Lets the parent (the chat composer) block sending to
   *  a model whose provider was disconnected or whose entry was removed. While
   *  the list is still loading `settled` is false — callers must not block yet.
   *  Also carries the resolved model's provider and native input modalities, so
   *  the composer can warn when a staged attachment won't be read natively, plus
   *  what it knows about the model's reasoning — whether it thinks at all and, once
   *  learned, which effort levels it accepts — which is what the thinking control
   *  needs to offer exactly the real levels and nothing else. */
  onResolved?: (status: {
    settled: boolean;
    available: boolean;
    /** The model is fine; the connection serving it did not answer this time.
     *  A different sentence and a different remedy from `available: false`. */
    connectionDown?: boolean;
    /** Re-list, ignoring the client cache. Stable across renders. */
    retry?: () => void;
    provider?: string;
    inputModalities?: Modality[] | null;
    /** null = unknown (an off-catalog id whose caps are assumed, not known). */
    reasoning?: boolean | null;
    efforts?: string[] | null;
  }) => void;
}

export function ModelPicker({
  value,
  onChange,
  variant = "field",
  className,
  compact = false,
  extra,
  isAdmin = false,
  provider,
  apiKey,
  baseUrl,
  workspaceId,
  configId,
  placeholder,
  disabled,
  clearable,
  onResolved,
}: ModelPickerProps) {
  const t = useTranslations("chat.model");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  // The phone overlay's search field has the keyboard: while it is focused the
  // thinking slider at the foot has no room and is not the thing being done.
  const [typing, setTyping] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // BOTH desktop panels are portaled to <body> with position:fixed and measured
  // coords. Neither can be `absolute`: an absolutely-positioned panel is still
  // clipped by the nearest ancestor whose overflow isn't `visible`, and dragged
  // by any ancestor transform (only `fixed` — with a containing block outside
  // that subtree — escapes both). The pill hit the transform half: the greeting
  // wraps its trigger in `animate-blur-rise`. The field hit the overflow half:
  // it sits in a `SettingsGroup`, whose `overflow-hidden` chopped a 480px panel
  // down to whatever was left of a 66px card row, so the project's Settings tab
  // showed a sliver you couldn't pick a model from. Measuring ancestor clip
  // rects and shrinking the panel to fit (what this used to do) can narrow it
  // inside a scroller but is powerless against `overflow: hidden`.
  //
  // Portaling to <body> is also safe inside a base-ui Dialog: its outside-press
  // detection skips targets whose top-level ancestor holds no
  // `[data-base-ui-inert]` marker, i.e. anything mounted after the dialog —
  // clicking a model there picks it instead of dismissing the dialog.
  const [pos, setPos] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    // A field removed while focused never blurs, so the flag is reset here rather
    // than left to a blur event that will not come.
    setTyping(false);
    triggerRef.current?.focus();
  }, []);

  // The mobile picker is a full-screen overlay — Back should close it, not leave.
  useBackDismiss(open && isMobile, close);

  const source: Source = provider
    ? { mode: "credentials", provider, apiKey, baseUrl, workspaceId }
    : configId
      ? { mode: "config", configId }
      : { mode: "active" };

  // Bumped by `retry` below to force a refetch that ignores the client cache —
  // the only way back from a connection that was down a moment ago.
  const [reloadNonce, setReloadNonce] = useState(0);
  const retry = useCallback(() => setReloadNonce((n) => n + 1), []);
  const state = useModels(source, value, t("loadError"), reloadNonce);

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 640);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  useEffect(() => {
    if (!open || isMobile) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // The panel is portaled outside containerRef, so it must be excluded too —
      // otherwise clicking a model would register as an "outside" click and the
      // panel would close before the option's onClick fires.
      if (
        containerRef.current && !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, isMobile]);

  useEffect(() => {
    if (open && isMobile) {
      document.body.style.overflow = "hidden";
      return () => { document.body.style.overflow = ""; };
    }
  }, [open, isMobile]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  // Measure the trigger and place the fixed, viewport-clamped desktop panel
  // before paint. Recompute on resize/scroll so it tracks the trigger while open.
  // Measuring layout (getBoundingClientRect) then writing the result to state is
  // exactly what useLayoutEffect is for — the set-state-in-effect rule is a false
  // positive here (there's no external system to read this from during render).
  useLayoutEffect(() => {
    if (!open || isMobile) {
      // Clears measured position on close; measurement must live in useLayoutEffect.
      setPos(null);
      return;
    }
    const compute = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const margin = 8;
      const gap = 4; // matches the old mt-1/mb-1
      const panelH = 480; // the preferred h-[30rem]
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const r = trigger.getBoundingClientRect();
      // The pill is a ~200px control, so it names its own width; the field is a
      // full-width input the panel should never look narrower than.
      const width = Math.min(variant === "pill" ? 576 /* 36rem */ : Math.max(544 /* 34rem */, r.width), vw - margin * 2);
      const left = Math.max(margin, Math.min(r.left, vw - width - margin));
      // Open downward; flip above the trigger when the space below can't fit the
      // panel and above is roomier. Height follows the side actually chosen, so a
      // trigger near either edge gets a short panel instead of a clipped one.
      const below = vh - r.bottom - gap - margin;
      const above = r.top - gap - margin;
      const up = below < panelH && above > below;
      const height = Math.round(Math.min(panelH, Math.max(240, up ? above : below)));
      setPos({ top: up ? Math.max(margin, r.top - gap - height) : r.bottom + gap, left, width, height });
    };
    compute();
    window.addEventListener("resize", compute);
    window.addEventListener("scroll", compute, true);
    return () => {
      window.removeEventListener("resize", compute);
      window.removeEventListener("scroll", compute, true);
    };
  }, [open, isMobile, variant]);

  const toggleOpen = useCallback(() => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) { setSearch(""); setActiveIndex(0); }
      return !prev;
    });
  }, [disabled]);

  // A typed, off-catalog model (a stealth/preview id) isn't in state.models, so
  // remember the one just selected — otherwise the pill flags the chat
  // "unavailable" the moment it's picked, even though it routes and runs fine.
  const [customModel, setCustomModel] = useState<ModelInfo | null>(null);

  const select = useCallback(
    (model: ModelInfo) => {
      // Emit the config-scoped ref so the chat routes to the exact config; an
      // untagged model (field/credentials modes, legacy) yields its bare id.
      if (!state.models.some((m) => refOf(m) === refOf(model))) setCustomModel(model);
      onChange(refOf(model));
      setOpen(false);
    },
    [onChange, state.models],
  );

  // A persisted selection can be an off-catalog id — a stealth/preview model the
  // admin typed as the connection default, which routes and runs fine but is
  // absent from the provider's catalog. It never passed through `select` this
  // session, so `customModel` doesn't cover it; without recovery a brand-new chat
  // opening on such a default false-flags the model as gone and blocks the
  // composer. As long as its connection is still live (some loaded model shares
  // its configId), trust it and synthesize a stand-in bound to that connection.
  // Only when NO loaded model shares its config is it genuinely gone (the
  // connection was removed) — the case the missing flag is meant to catch.
  const recoveredModel = useMemo(() => {
    if (!value || state.models.length === 0) return undefined;
    if (state.models.some((m) => refOf(m) === value || m.id === parseModelId(value).modelId)) return undefined;
    const { configId, modelId } = splitModelRef(value);
    const sample = configId ? state.models.find((m) => m.configId === configId) : undefined;
    if (!sample) return undefined;
    const recovered: ModelInfo = {
      id: modelId,
      name: modelId,
      provider: sample.provider ?? "Custom",
      context: 0,
      pricing: { prompt: 0, completion: 0 },
      group: sample.group ?? sample.provider ?? null,
      icon: sample.configIcon ?? sample.icon ?? null,
      capabilities: { vision: false, tools: true, reasoning: false },
      featured: false,
      configId: sample.configId,
      configLabel: sample.configLabel,
      configIcon: sample.configIcon,
      configProvider: sample.configProvider,
    };
    return recovered;
  }, [value, state.models]);

  // Resolve the current selection: match the full ref first (the new tagged
  // form), then fall back to a bare/legacy id so old chats still light up, then
  // the just-typed custom model so an off-catalog pick isn't shown as missing,
  // then a persisted off-catalog default whose connection is still live.
  const currentModel =
    state.models.find((m) => refOf(m) === value) ??
    state.models.find((m) => m.id === parseModelId(value).modelId) ??
    (customModel && refOf(customModel) === value ? customModel : undefined) ??
    recoveredModel;
  const currentRef = currentModel ? refOf(currentModel) : value;
  const groupLabel = currentModel ? groupOf(currentModel) : null;
  const displayName = stripGroup(currentModel?.name || (value ? displayModelName(value) : ""), groupLabel);
  const placeholderText = placeholder ?? t("placeholder");

  // The list loaded fine and has models, but ours isn't among them → the model's
  // provider was disconnected or its catalog entry was removed. We only claim
  // this once the list has genuinely settled (not loading/syncing/awaiting a
  // key) and came back non-empty, so a transient empty/error state never
  // false-flags a model as gone. On a fetch error useModels injects a fallback
  // entry for `value`, so currentModel still resolves and this stays false.
  const settled = !state.loading && !state.syncing && !state.needsKey;

  // Our model's OWN connection is one of the ones that failed to answer. It has
  // not gone anywhere; it is behind an endpoint that is down right now. This case
  // used to fall between two rules and be reported as the other one: "nothing
  // loaded" was guarded (state.error), "the model is absent" was claimed, and
  // "two of three connections answered and the third holds your model" matched
  // neither guard — so a dead tunnel read as a retired model, permanently, with
  // no retry offered.
  const currentConfigId = value ? splitModelRef(value).configId : null;
  const connectionDown = settled && !currentModel && !!currentConfigId && state.failedConfigs.includes(currentConfigId);

  const modelMissing = settled && !state.error && state.models.length > 0 && !!value && !currentModel && !connectionDown;

  const resolvedProvider = currentModel?.configProvider;
  const resolvedInput = currentModel?.capabilities?.input ?? null;
  // `assumed` caps are a placeholder for a model we have no metadata for, so
  // report reasoning as UNKNOWN (null) rather than false — the difference decides
  // whether the thinking control hides itself or offers its safe defaults.
  const caps = currentModel?.capabilities;
  const resolvedReasoning = !caps || caps.assumed ? null : caps.reasoning;
  // Referentially stable across renders so the effect below doesn't re-fire on
  // every parent render (the array identity would otherwise change each time).
  const resolvedEfforts = useMemo(() => caps?.efforts ?? null, [caps?.efforts]);
  useEffect(() => {
    onResolved?.({
      settled,
      available: !modelMissing && !connectionDown,
      connectionDown,
      retry,
      provider: resolvedProvider,
      inputModalities: resolvedInput,
      reasoning: resolvedReasoning,
      efforts: resolvedEfforts,
    });
  }, [settled, modelMissing, connectionDown, retry, resolvedProvider, resolvedInput, resolvedReasoning, resolvedEfforts, onResolved]);

  const renderList = (orientation: "vertical" | "horizontal") => (
    <ModelList
      state={state}
      search={search}
      onSearch={setSearch}
      onSelect={select}
      currentRef={currentRef}
      activeIndex={activeIndex}
      onActiveIndex={setActiveIndex}
      listRef={listRef}
      onClose={close}
      orientation={orientation}
      currentMissing={modelMissing}
      credentialsProvider={source.mode === "credentials" ? source.provider : undefined}
      isAdmin={isAdmin}
    />
  );

  return (
    <div ref={containerRef} className="relative">
      {variant === "pill" ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={toggleOpen}
          aria-haspopup="listbox"
          aria-expanded={open}
          // Compact drops the name entirely and tightens the padding, so the trigger
          // is ~52px and can never contend for the row. `min-w-0` still matters in
          // the full form: flex lets a child shrink only when EVERY ancestor permits
          // it, and without it this button held its content width, `truncate` had
          // nothing to truncate, and the row grew past the viewport.
          title={modelMissing ? t("unavailable") : displayName || undefined}
          // Compact hides the name visually, so the button must still SAY it — this
          // is the only place a screen reader (or a long-press tooltip) can learn
          // which model is active.
          aria-label={compact ? `${t("selectModel")}: ${displayName || placeholderText}` : undefined}
          // 13px, not 14: this pill and the thinking pill beside it are composer
          // CHROME sitting under a 15px text field, and at the field's own size
          // they competed with the words being typed. The name keeps `font-medium`
          // (below) so the step down in size is not also a step down in weight.
          className={`group/pill flex h-9 pointer-coarse:h-11 min-w-0 items-center text-meta transition-micro ${
            compact ? "gap-1 px-1.5" : "gap-1.5 pl-2 pr-1"
          }`}
        >
          {/* The full pill is plain text ("Gemini 3.5 Flash · Balanced"); only the
              compact one, which has no name to show, keeps the brand mark. */}
          {compact && <span className={`relative flex size-6 items-center justify-center rounded-chip bg-fill shrink-0 ${modelMissing ? "opacity-50" : ""}`}>
            <BrandIcon slug={currentModel?.icon} size={14} />
            {/* Compact has no name for the warning dot to sit beside, but "this
                model is gone" is exactly the thing that must not be dropped for want
                of room — so it rides the icon instead. */}
            {compact && modelMissing && (
              <span
                className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-state-need ring-2 ring-card"
                aria-label={t("unavailable")}
              />
            )}
          </span>}
          {/* Until the catalog resolves the friendly name, show a skeleton rather
              than the raw model id — it would otherwise flash "glm-5.2" before
              snapping to "GLM 5.2". */}
          {compact ? null : state.loading && !currentModel ? (
            <Skeleton className="h-4 w-28" />
          ) : (
            <span className="flex items-baseline gap-1.5 min-w-0">
              {/* The cap is responsive: 208px of model name ("Gemini 3.1 Flash Lite")
                  leaves no room beside it on a 360px screen. Narrow phones get a
                  short name and the full one in the panel a tap away. */}
              <span className="truncate max-w-32 sm:max-w-52 text-muted-foreground transition-colors group-hover/pill:text-foreground">{displayName || placeholderText}</span>
              {/* The model's provider is gone — a warning dot flags it without
                  hiding which model this used to be (the name stays). Uses the
                  semantic warning token so it matches the unavailable banner. */}
              {modelMissing && (
                <span className="size-1.5 shrink-0 self-center rounded-full bg-state-need" aria-label={t("unavailable")} />
              )}
              {isAdmin && currentModel && currentModel.context > 0 && (
                <Hint label={t("context")}><span className="rounded-chip bg-fill px-1 py-px text-caption leading-4 text-muted-foreground tabular-nums hidden md:inline">{formatContext(currentModel.context)}</span></Hint>
              )}
              {/* Shared-key chip: shown when the whole offering is the shared key,
                  or (in a mixed own+shared picker) when the SELECTED model runs on
                  a shared connection. */}
              {isAdmin && (state.isShared || currentModel?.configShared) && (
                <Hint label={t("sharedTooltip")}><span className="rounded-full bg-fill px-1.5 text-caption text-muted-foreground hidden sm:inline">{t("shared")}</span></Hint>
              )}
            </span>
          )}
          <ChevronDown className={`size-3.5 shrink-0 opacity-40 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={toggleOpen}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            // The app's control rung, same as Input and SelectTrigger — h-9,
            // px-3, rounded-inner. Whatever those two are, this is: a form holding
            // a model picker must not sit a step out of line with its own
            // inputs. The rungs live in globals.css.
            "flex h-9 pointer-coarse:h-11 w-full items-center gap-2 rounded-inner border border-border bg-card px-3 text-meta transition-colors hover:bg-fill disabled:cursor-not-allowed disabled:opacity-50",
            clearable && value && !state.loading && "pr-9",
            className,
          )}
        >
          <BrandIcon slug={currentModel?.icon} size={15} className="shrink-0 text-muted-foreground" />
          {state.loading && !currentModel ? (
            <Skeleton className="h-4 flex-1" />
          ) : (
            <span className={`flex-1 truncate text-left ${displayName ? "" : "text-muted-foreground"}`}>
              {displayName || placeholderText}
            </span>
          )}
          {state.loading || state.syncing ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground/50" />
          ) : (
            <ChevronDown className={`size-3.5 shrink-0 opacity-40 transition-transform ${open ? "rotate-180" : ""}`} />
          )}
        </button>
      )}

      {/* Reset-to-empty affordance (field variant). An empty value is meaningful
          here — it falls back to the global default — so let the user undo a pick
          without hunting for it in the list. Sits right of the chevron (the
          trigger reserves pr-9 for it). */}
      {clearable && variant === "field" && value && !state.loading && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onChange(""); }}
          aria-label={t("clearSelection")}
          className="absolute right-2.5 top-1/2 z-10 -translate-y-1/2 rounded-chip p-1 text-muted-foreground transition-colors hover:bg-fill hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      )}

      {/* Desktop panel — portaled to <body> with fixed, viewport-clamped coords so
          no ancestor's overflow or transform can clip it (see the `pos` comment).
          popoverRef is load-bearing: the panel is no longer a DOM descendant of
          containerRef, so without it the outside-click handler would count a click
          on a model row as "outside" and close the panel before onClick fires. */}
      {open && !isMobile && pos && typeof document !== "undefined" && createPortal(
        <div
          ref={popoverRef}
          onKeyDown={(e) => { if (e.key === "Escape") close(); }}
          style={{ position: "fixed", top: pos.top, left: pos.left, width: pos.width, height: pos.height }}
          className="z-50 flex overflow-hidden rounded-tile bg-popover shadow-float animate-in fade-in-0 zoom-in-95 duration-150"
        >
          {renderList("vertical")}
        </div>,
        document.body,
      )}

      {open && isMobile && typeof document !== "undefined" && createPortal(
        // Portaled to <body>: rendered inline, an animated/transformed ancestor
        // (the greeting's blur-rise) becomes the containing block for this
        // `fixed` overlay, so `inset-0` no longer means the viewport and the
        // background fails to cover the page. As a direct body child it spans
        // the full screen again.
        <div
          onKeyDown={(e) => { if (e.key === "Escape") close(); }}
          className="fixed inset-0 z-50 flex flex-col bg-background"
        >
          <div className="flex items-center justify-between border-b px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <span className="text-meta font-medium">{t("selectModel")}</span>
            <button onClick={close} aria-label={t("close")} className="rounded-chip p-1 hover:bg-fill">
              <X className="size-4" />
            </button>
          </div>
          <div
            className="flex flex-1 flex-col min-h-0"
            onFocusCapture={(e) => { if (e.target instanceof HTMLInputElement) setTyping(true); }}
            onBlurCapture={(e) => { if (e.target instanceof HTMLInputElement) setTyping(false); }}
          >
            {renderList("horizontal")}
          </div>
          {/* `extra` — the thinking control, on phones only.
              Model and thinking depth are one decision ("how the assistant answers"),
              and on a narrow screen they cannot both sit in the composer row. Putting
              the depth slider at the foot of this overlay makes the compact trigger
              open ONE place that holds both, instead of two adjacent 40px targets
              competing with attach and send. Below the list, not above it: choosing a
              model is the primary act here and must stay at the top. */}
          {extra && !typing && (
            <div className="border-t px-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] pt-3.5">{extra}</div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
