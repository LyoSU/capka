"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { parseModelId, splitModelRef, displayModelName, encodeModelRef, PROVIDER_META, type ProviderName, type Modality } from "@/lib/providers/registry";
import type { ModelInfo } from "@/app/api/models/route";

/**
 * The model catalog as the client sees it: one shared, bounded cache of
 * `/api/models` listings, the hook that reads it, and the resolution of a stored
 * model ref against it. No JSX — the picker and the composer both build on this.
 */

export type Source =
  | { mode: "active" }
  | { mode: "config"; configId: string }
  | { mode: "credentials"; provider: ProviderName; apiKey?: string; baseUrl?: string; workspaceId?: string };

export interface ModelsState {
  models: ModelInfo[];
  /** Config-scoped refs this user last ran turns on, newest first ("active" mode only). */
  recent: string[];
  /** Connections whose catalog failed to load this time; their models are absent without having gone anywhere. */
  failedConfigs: string[];
  loading: boolean;
  error: string | null;
  isShared: boolean;
  needsKey: boolean;
  /** The backend is still building the catalog (first-run sync): the empty list is temporary. */
  syncing: boolean;
}

/** What a model resolves to, reported to the chat so it can block a send to a gone model,
 *  warn about attachments the model cannot read, and offer only the real thinking levels. */
export type ModelStatus = {
  settled: boolean;
  available: boolean;
  /** The model is fine; its connection did not answer this time. */
  connectionDown?: boolean;
  /** Re-list, ignoring the client cache. Stable across renders. */
  retry?: () => void;
  provider?: string;
  inputModalities?: Modality[] | null;
  /** null = unknown (an off-catalog id whose caps are assumed, not known). */
  reasoning?: boolean | null;
  efforts?: string[] | null;
};

/** Stable identity for a row: the same model id can come from two connections, so
 *  rows key (and select) by the config-scoped ref; untagged models by the bare id. */
export function refOf(m: ModelInfo): string {
  return m.configId ? encodeModelRef(m.configId, m.id) : m.id;
}

export function groupOf(m: ModelInfo): string {
  return m.group || m.provider || "Other";
}

/** "Google: Gemini …" under a Google heading reads as a stutter; drop the prefix. */
export function stripGroup(name: string, group?: string | null): string {
  return group && name.toLowerCase().startsWith(`${group.toLowerCase()}:`) ? name.slice(group.length + 1).trim() : name;
}

// Last successful listing per source, for the page's lifetime: re-mounting a picker
// renders instantly and, inside the TTL, asks nothing. Past it the entry is still
// shown and refreshed in the background (also on window focus). Edits made in this
// tab clear it outright (`clearClientModelsCache`).
// Bound: "active" plus one "cfg:<id>" per connection (credential listings are never
// cached — the key would embed an API key), capped at CLIENT_MODELS_MAX, oldest out.
const CLIENT_MODELS_TTL_MS = 5 * 60_000;
const CLIENT_MODELS_MAX = 32;
type ClientModelsEntry = { at: number; models: ModelInfo[]; isShared: boolean; recent: string[] };
const clientModelsCache = new Map<string, ClientModelsEntry>();
let clientModelsEpoch = 0;

/** Drop every cached listing after a connection or the model filters change. Bumps the
 *  epoch so a request already in flight cannot write its stale answer back. */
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
export function readClientModels(key: string, now = Date.now()) {
  const entry = clientModelsCache.get(key);
  return entry ? { entry, fresh: now - entry.at < CLIENT_MODELS_TTL_MS } : undefined;
}

// One `/api/models` request per key at a time: several pickers mount together and
// each used to fire its own. Bound: an entry lives only while its request is in
// flight. A forced refresh starts its own request; later callers join that one.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ModelsResponse = any;
const inflightModels = new Map<string, Promise<{ ok: boolean; data: ModelsResponse }>>();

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

const EMPTY: ModelsState = { models: [], recent: [], failedConfigs: [], loading: true, error: null, isShared: false, needsKey: false, syncing: false };

export function useModels(source: Source, fallbackValue: string, loadErrorMsg: string, nonce = 0): ModelsState {
  const [state, setState] = useState<ModelsState>(EMPTY);
  const key =
    source.mode === "credentials"
      ? `cred:${source.provider}:${source.apiKey ?? ""}:${source.baseUrl ?? ""}:${source.workspaceId ?? ""}`
      : source.mode === "config"
        ? `cfg:${source.configId}`
        : "active";

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    // A key-requiring provider with no key yet: ask for the key, not the API.
    if (source.mode === "credentials" && PROVIDER_META[source.provider]?.requiresKey && !source.apiKey) {
      setState({ ...EMPTY, loading: false, needsKey: true });
      return;
    }

    const cached = nonce > 0 ? undefined : readClientModels(key);
    if (cached) {
      const { entry } = cached;
      setState({ ...EMPTY, models: entry.models, recent: entry.recent, loading: false, isShared: entry.isShared });
    } else {
      setState((s) => ({ ...s, loading: true, error: null, needsKey: false, syncing: false }));
    }

    // Only the first attempt of a forced refresh skips joining.
    let force = nonce > 0;
    const load = async () => {
      try {
        const epoch = clientModelsEpoch;
        const { ok, data } = await fetchModelsShared(key, source, force);
        force = false;
        const recent: string[] = Array.isArray(data.recent) ? data.recent : [];
        if (ok && source.mode !== "credentials" && epoch === clientModelsEpoch && Array.isArray(data.models) && data.models.length > 0) {
          putClientModels(key, { at: Date.now(), models: data.models, isShared: !!data.isShared, recent });
        }
        if (cancelled) return;
        setState({
          models: data.models ?? [],
          recent,
          failedConfigs: Array.isArray(data.failedConfigs) ? data.failedConfigs : [],
          loading: false,
          // The server's error is a locale-less flag; the message is ours.
          error: data.error ? loadErrorMsg : null,
          isShared: !!data.isShared,
          needsKey: false,
          syncing: !!data.syncing,
        });
        if (data.syncing) retry = setTimeout(load, 4000);
      } catch {
        if (cancelled) return;
        setState((s) => ({
          ...s,
          // Keep what loaded; else keep the current selection pickable through a blip
          // with a tool-capable stand-in. With no current value (setup, add provider)
          // a stand-in would hide the error, so the list stays empty.
          models: s.models.length
            ? s.models
            : fallbackValue
              ? [{ id: fallbackValue, name: displayModelName(fallbackValue), provider: "", context: 0, pricing: { prompt: 0, completion: 0 }, capabilities: { vision: false, tools: true, reasoning: false } }]
              : [],
          loading: false,
          error: loadErrorMsg,
          syncing: false,
        }));
        // The usual cause is the API not answering yet during boot/redeploy; keep
        // trying so the list fills in on its own.
        retry = setTimeout(load, 4000);
      }
    };
    if (!cached?.fresh) load();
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

/**
 * A stored model ref resolved against a listing, and the status reported upward.
 *
 * `extra` is a model the picker just selected that the catalog does not list (a
 * typed stealth/preview id): it routes and runs, so it must not read as gone.
 */
export function useResolvedModel(
  value: string,
  state: ModelsState,
  retry: () => void,
  onResolved?: (status: ModelStatus) => void,
  extra?: ModelInfo | null,
) {
  // A persisted off-catalog id (an admin-typed default) never passed through a
  // select this session. While its connection still lists other models, trust it
  // and stand in a row bound to that connection; only when no loaded model shares
  // its config is it genuinely gone.
  const recovered = useMemo<ModelInfo | undefined>(() => {
    if (!value || state.models.length === 0) return undefined;
    if (state.models.some((m) => refOf(m) === value || m.id === parseModelId(value).modelId)) return undefined;
    const { configId, modelId } = splitModelRef(value);
    const sample = configId ? state.models.find((m) => m.configId === configId) : undefined;
    if (!sample) return undefined;
    return {
      id: modelId, name: modelId, provider: sample.provider ?? "Custom", context: 0, pricing: { prompt: 0, completion: 0 },
      group: sample.group ?? sample.provider ?? null, icon: sample.configIcon ?? sample.icon ?? null,
      capabilities: { vision: false, tools: true, reasoning: false }, featured: false,
      configId: sample.configId, configLabel: sample.configLabel, configIcon: sample.configIcon, configProvider: sample.configProvider,
    };
  }, [value, state.models]);

  // Full ref first, then a bare/legacy id, then the just-typed custom model, then
  // a persisted off-catalog default whose connection is still live.
  const current =
    state.models.find((m) => refOf(m) === value) ??
    state.models.find((m) => m.id === parseModelId(value).modelId) ??
    (extra && refOf(extra) === value ? extra : undefined) ??
    recovered;

  // Claimed only once the list has settled and came back non-empty, so a transient
  // empty or failed load never flags a model as gone.
  const settled = !state.loading && !state.syncing && !state.needsKey;
  const configId = value ? splitModelRef(value).configId : null;
  // The model's own connection failed to answer: down, not gone — a different remedy.
  const connectionDown = settled && !current && !!configId && state.failedConfigs.includes(configId);
  const missing = settled && !state.error && state.models.length > 0 && !!value && !current && !connectionDown;

  const caps = current?.capabilities;
  const provider = current?.configProvider;
  const input = caps?.input ?? null;
  // Assumed caps stand in for a model we know nothing about: reasoning is UNKNOWN.
  const reasoning = !caps || caps.assumed ? null : caps.reasoning;
  const efforts = useMemo(() => caps?.efforts ?? null, [caps?.efforts]);
  useEffect(() => {
    onResolved?.({ settled, available: !missing && !connectionDown, connectionDown, retry, provider, inputModalities: input, reasoning, efforts });
  }, [settled, missing, connectionDown, retry, provider, input, reasoning, efforts, onResolved]);

  return { current, missing, provider, reasoning, efforts };
}

/** The listing + resolution for one picker or composer, with its own retry. */
export function useModelCatalog(source: Source, value: string, loadError: string, onResolved?: (s: ModelStatus) => void, extra?: ModelInfo | null) {
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const state = useModels(source, value, loadError, nonce);
  return { state, ...useResolvedModel(value, state, retry, onResolved, extra) };
}
