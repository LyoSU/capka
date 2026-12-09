import { eq, and, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { providerConfigs, users } from "@/lib/db/schema";
import { getMasterKey, sharedKeyEnabled, getModelMaxPrice, getBlockPrivateProviderUrls, getAuxModelRef } from "@/lib/settings";
import { decrypt } from "@/lib/crypto";
import { getModel, parseModelId, splitModelRef, providerLabel, isProviderName, type ApiStyle } from "@/lib/providers";
import { applySharedGovernance, assertSafeProviderConfig, getModelCompletionPriceUsdPerM, getModelInputModalities, listProviderModels, type ModelInfo } from "@/lib/providers/list-models";
import { encodeModelRef, type ProviderName } from "@/lib/providers/registry";
import { arrangeModels } from "@/lib/models/arrange";
import { ValidationError } from "@/lib/errors";
import { UnsafeUrlError } from "@/lib/net/ssrf";
import { log } from "@/lib/log";
import type { LanguageModel } from "ai";

type ProviderConfigRow = typeof providerConfigs.$inferSelect;

/**
 * Every provider config the user can draw on. The picker shows models from all of
 * them and the chat routes to whichever a model belongs to. The user's OWN configs
 * come first (so a new chat defaults to their own key, never silently to the
 * admin's), followed by the admin's SHARED configs when the instance permits a
 * shared key — so adding a personal key ADDS to, rather than replaces, the org's
 * shared connections. Never in own_only, and a config is only shared if an admin
 * explicitly marked it so.
 */
export async function resolveEnabledConfigs(
  userId: string,
): Promise<(ProviderConfigRow & { isShared: boolean })[]> {
  const own = await db
    .select()
    .from(providerConfigs)
    .where(and(eq(providerConfigs.userId, userId), eq(providerConfigs.isActive, true)))
    .orderBy(providerConfigs.sortOrder, providerConfigs.createdAt);
  const ownConfigs = own.map((c) => ({ ...c, isShared: false }));

  if (!(await sharedKeyEnabled())) return ownConfigs;

  const rows = await db
    .select({ config: providerConfigs })
    .from(providerConfigs)
    .innerJoin(users, eq(providerConfigs.userId, users.id))
    // Only admin keys explicitly marked shared enter the pool — a private admin
    // key (shared=false) is theirs alone. Exclude the caller's OWN rows: if the
    // caller IS an admin, their shared configs are already in `ownConfigs` above
    // (as own, not shared) — re-adding them here would duplicate the connection.
    .where(and(eq(users.role, "admin"), eq(providerConfigs.isActive, true), eq(providerConfigs.shared, true), ne(providerConfigs.userId, userId)))
    .orderBy(providerConfigs.sortOrder, providerConfigs.createdAt);
  return [...ownConfigs, ...rows.map((r) => ({ ...r.config, isShared: true }))];
}

/**
 * A human label per enabled config, for the picker's per-row source badge. A
 * provider with a single config just shows its label ("OpenRouter"); when two
 * configs share a provider (e.g. two LiteLLM proxies) they're disambiguated by
 * endpoint host, falling back to a stable ordinal so they're never identical.
 */
export function labelEnabledConfigs(
  configs: { id: string; provider: string; baseUrl: string | null; label?: string | null }[],
): Map<string, string> {
  const count = new Map<string, number>();
  for (const c of configs) count.set(c.provider, (count.get(c.provider) ?? 0) + 1);

  const ordinal = new Map<string, number>();
  const out = new Map<string, string>();
  for (const c of configs) {
    // A user-given name always wins — that's the whole point of letting them
    // name a connection.
    if (c.label?.trim()) {
      out.set(c.id, c.label.trim());
      continue;
    }
    const base = providerLabel(c.provider);
    if ((count.get(c.provider) ?? 0) <= 1) {
      out.set(c.id, base);
      continue;
    }
    let suffix = "";
    if (c.baseUrl) {
      try { suffix = new URL(c.baseUrl).host; } catch { /* not a URL — fall through */ }
    }
    if (!suffix) {
      const n = (ordinal.get(c.provider) ?? 0) + 1;
      ordinal.set(c.provider, n);
      suffix = `#${n}`;
    }
    out.set(c.id, `${base} · ${suffix}`);
  }
  return out;
}

/**
 * The default config when no specific model is requested (brand-new chat, or a
 * legacy bare-id value): the user's first enabled config, else an admin's.
 */
export async function resolveProviderConfig(userId: string) {
  const [first] = await resolveEnabledConfigs(userId);
  return first ?? null;
}

/**
 * Load a single config by id — own first, then (when sharing is on) an admin's,
 * so a shared-key user's ref that names the admin's config still resolves.
 * Returns null when the id names no reachable config — including one switched
 * off, so a pinned ref cannot keep spending on a connection an admin disabled.
 */
export async function resolveConfigById(userId: string, configId: string) {
  const [own] = await db
    .select()
    .from(providerConfigs)
    .where(and(eq(providerConfigs.id, configId), eq(providerConfigs.userId, userId), eq(providerConfigs.isActive, true)))
    .limit(1);
  if (own) return { ...own, isShared: false };

  if (!(await sharedKeyEnabled())) return null;

  const [shared] = await db
    .select({ config: providerConfigs })
    .from(providerConfigs)
    .innerJoin(users, eq(providerConfigs.userId, users.id))
    // A user can only resolve a model ref to an admin key that's actually shared.
    .where(and(eq(providerConfigs.id, configId), eq(users.role, "admin"), eq(providerConfigs.isActive, true), eq(providerConfigs.shared, true)))
    .limit(1);
  return shared ? { ...shared.config, isShared: true } : null;
}

/**
 * Where the background passes should run: the org's dedicated model if one is set
 * and still resolvable; with none set, a light model from the turn's own connection
 * (lightSibling); otherwise the turn's own — handed in by the caller, so this never
 * has to re-resolve what the run already holds.
 *
 * FALLS BACK SILENTLY, on purpose. A setting pointing at a disconnected provider or
 * a model that left the catalog must not cost anyone their chat title; the pass
 * simply runs where the conversation runs, which is exactly what it did before this
 * setting existed. The admin sees the stale value in the picker, which is where it
 * is fixable.
 */
export type AuxTarget = { model: LanguageModel; provider: string; modelId: string; configId: string; isShared: boolean };

/**
 * Whether a resolved background model may actually be used, given the turn's own.
 *
 * Split out from the I/O below so the RULE can be tested — the same seam
 * `compactConversation` and `generateChatTitle` use. It is the half worth a test:
 * the key-pool clause is a security property, not a convenience.
 *
 * A pass may not move spend between key POOLS. The budget gate reserves once, up
 * front, against the key the CONVERSATION resolved (chat/route.ts), and own-key
 * turns are never gated at all — so a background model on a shared connection would
 * let an own-key user spend the admin's key with no hold, past every cap, after the
 * reply has shipped and nothing is left to refuse. The reverse is wrong in the other
 * direction: billing someone's own key for the instance's housekeeping. Neither is
 * what an admin picking a cheaper model asked for, so a mismatch declines the
 * setting rather than honouring it.
 */
export function pickAuxTarget(turn: AuxTarget, resolved: AuxTarget | null): { target: AuxTarget; declined?: "unresolved" | "other_key_pool" } {
  if (!resolved) return { target: turn, declined: "unresolved" };
  if (resolved.isShared !== turn.isShared) return { target: turn, declined: "other_key_pool" };
  return { target: resolved };
}

/** The light end of a vendor's lineup, as a whole word of the id. */
const LIGHT_TIER = /(?:^|[-_/.:\s])(?:haiku|mini|nano|lite)(?:[-_.:\s]|$)/i;
/** Ids that share those words and are not chat models. */
const NOT_CHAT = /tts|transcribe|audio|realtime|embed|image|search|moderation|whisper|vision|instruct/i;

/**
 * The light model a background pass should run on when the admin set none: on the
 * turn's own connection (so the same key pool by construction), from the same vendor
 * (the part before "/" on a relay — a relay's cheapest model may be anyone's, and may
 * log prompts), with a light tier word in its id, cheaper than the turn's model where
 * both prices are known. Newest first (arrangeModels' order). Null when the turn's
 * model is light already or nothing qualifies — the pass then stays on the turn's model.
 */
export function lightSibling(turnModelId: string, models: ModelInfo[]): string | null {
  if (LIGHT_TIER.test(turnModelId)) return null;
  const vendor = turnModelId.includes("/") ? turnModelId.slice(0, turnModelId.indexOf("/") + 1) : "";
  const turnPrice = models.find((m) => m.id === turnModelId)?.pricing.prompt ?? 0;
  const candidates = models.filter((m) => m.id !== turnModelId && m.id.startsWith(vendor)
    && LIGHT_TIER.test(m.id) && !NOT_CHAT.test(m.id)
    && !(turnPrice > 0 && m.pricing.prompt > 0 && m.pricing.prompt >= turnPrice));
  // The closest generation first: the longest id prefix shared with the turn's model
  // ("gpt-5.6" → "gpt-5.6-mini" over "gpt-4o-mini"), where the picker's name parse
  // cannot tell versions in a bare id apart.
  const shared = (id: string) => { let i = 0; while (i < id.length && id[i] === turnModelId[i]) i++; return i; };
  const best = Math.max(0, ...candidates.map((m) => shared(m.id)));
  return arrangeModels(candidates.filter((m) => shared(m.id) === best))[0]?.model.id ?? null;
}

export async function resolveAuxTarget(userId: string, turn: AuxTarget): Promise<AuxTarget> {
  const ref = await getAuxModelRef().catch(() => null);
  if (!ref) {
    // Silent on failure, like the setting's own fallback: a listing that times out
    // must not cost a chat title. The list is cached per credential set (listProviderModels).
    const light = await (async () => {
      const config = await resolveConfigById(userId, turn.configId);
      if (!config) return null;
      const apiKey = config.apiKey ? decrypt(config.apiKey, await getMasterKey()) : undefined;
      const listed = await listProviderModels({ provider: config.provider as ProviderName, apiKey,
        baseUrl: config.baseUrl ?? undefined, workspaceId: config.workspaceId ?? undefined });
      const id = lightSibling(turn.modelId, config.isShared ? await applySharedGovernance(listed) : listed);
      return id ? resolveUserModelInfo(userId, encodeModelRef(config.id, id)) : null;
    })().catch(() => null);
    return light ?? turn;
  }
  const resolved = await resolveUserModelInfo(userId, ref).catch(() => null);
  const { target, declined } = pickAuxTarget(turn, resolved);
  if (declined) {
    log.warn(
      declined === "unresolved"
        ? "background-work model is set but did not resolve; using the conversation's model"
        : "background-work model sits on a different key pool than the turn; using the conversation's model",
      { ref, turnShared: turn.isShared, ...(resolved ? { auxShared: resolved.isShared } : {}) },
    );
  }
  return target;
}

/**
 * Resolve a user's model along with the provider/model identifiers, so callers
 * that need to record usage/cost (the worker) don't have to re-derive them.
 */
export async function resolveUserModelInfo(userId: string, requestModel?: string) {
  // Pick the config + bare model id this request targets:
  //   1. `${configId}:${modelId}` ref → the named config (the normal path now
  //      that the picker tags every model with its owning config);
  //   2. legacy `provider:modelId` / bare id, or no model at all → the default
  //      config, taking the model from the value (if any) or its own default.
  let config: Awaited<ReturnType<typeof resolveConfigById>> = null;
  let modelId: string | undefined;

  if (requestModel) {
    const { configId, modelId: rest } = splitModelRef(requestModel);
    if (configId) {
      const byId = await resolveConfigById(userId, configId);
      if (byId) {
        config = byId;
        modelId = rest;
      } else if (!isProviderName(configId)) {
        // The ref named a specific connection (a configId), but it no longer
        // exists — the provider was disconnected or removed. Refuse instead of
        // silently falling back to a different connection that can't serve this
        // model (the turn would just fail in the background). The client blocks
        // the composer for the same reason; this is the server-side backstop. A
        // legacy `provider:modelId` value (configId is a known provider name)
        // still falls through to the default-config path below.
        throw new ValidationError(
          "This chat's model is no longer available — its connection was removed or turned off. Please choose another model.",
        );
      }
    }
  }

  if (!config) {
    config = await resolveProviderConfig(userId);
    if (!config) throw new ValidationError("No LLM provider configured. Ask your admin to set one up.");
    // Legacy value: keep just the model id (provider can't switch the config by
    // name once several exist — best-effort onto the default config).
    modelId = requestModel ? parseModelId(requestModel, config.provider).modelId : (config.defaultModel ?? undefined);
  }

  if (!modelId) throw new ValidationError("No default model set. Configure one in Admin → Models and keys.");

  // Budget guard: when spending a SHARED (admin) key, the admin's max-price cap
  // is enforced here too — not just hidden in the picker — so a stale or
  // hand-set expensive model can't slip through. Unknown price (a generic
  // gateway) isn't comparable, so it passes. Own/owner keys are never capped.
  if (config.isShared) {
    const maxPrice = await getModelMaxPrice();
    if (maxPrice > 0) {
      const price = await getModelCompletionPriceUsdPerM(modelId);
      if (price > maxPrice) {
        throw new ValidationError(
          "This model costs more than your administrator allows on the shared key. Please choose a less expensive one.",
        );
      }
    }
  }

  let apiKey = config.apiKey;
  if (apiKey) {
    const mk = await getMasterKey();
    apiKey = decrypt(apiKey, mk);
  }

  // SSRF guard on the real inference path — same policy as listing/testing. Its
  // policy refusal (the strict private-URL policy turned on after this connection
  // was saved, or a URL it never accepts) is a plain Error; re-raised as a
  // ValidationError it takes the same "this model can't be used" path as the
  // refusals above instead of surfacing from /api/chat as a 500. A host that did not
  // resolve stays a plain error: a DNS blip is transient, and the ask/approval
  // continuations settle a turn for good on any ValidationError from here.
  await assertSafeProviderConfig(config.provider, config.baseUrl).catch((e: unknown) => {
    throw e instanceof UnsafeUrlError && e.reason !== "unresolved" ? new ValidationError(e.message) : e;
  });

  const model = getModel(config.provider, modelId, {
    apiKey: apiKey || undefined,
    baseUrl: config.baseUrl || undefined,
    apiStyle: (config.apiStyle as ApiStyle | null) ?? undefined,
    workspaceId: config.workspaceId || undefined,
    // Honor the admin's strict-SSRF policy on the redirect re-check too, matching
    // the assertSafeProviderConfig pre-flight above.
    blockPrivate: await getBlockPrivateProviderUrls(),
    // Keyed by connection, so an endpoint that refuses the stream-usage ask is
    // remembered without penalizing another connection on the same provider. The
    // runner marks it with this very id (it already has `configId`).
    connectionId: config.id,
  });
  // Per-model native input modalities from the synced catalog: OpenRouter's
  // `architecture.input_modalities` and LiteLLM's `supported_modalities` +
  // `supports_*_input` flags, both parsed into the same shape. Used for ANY
  // provider the catalog knows (direct OpenAI/Anthropic/Gemini are covered by the
  // LiteLLM price book, matched by id); unknown models fall back to the provider's
  // static caps. `acceptsNativeFile` still hard-gates by SDK transport reality
  // (video → Google only, etc.), and the runner soft-retries without the file if a
  // provider rejects a modality it claimed — so trusting the metadata never turns
  // into a hard failure for the user.
  const modelInput = await getModelInputModalities(modelId, config.provider);
  // The EFFECTIVE OpenAI wire transport, resolved exactly like getModel above
  // (openai auto ⇒ baseUrl?chat:responses; azure auto ⇒ responses — its baseUrl
  // is always set, but the SDK's default transport is the Responses API). Only
  // the tool-result-image gate reads it — the chat path can't carry an image
  // inside a tool result, the responses path can. Meaningless for other
  // providers, and ignored by them.
  const apiStyle: ApiStyle =
    config.apiStyle === "chat" || config.apiStyle === "responses"
      ? config.apiStyle
      : config.provider === "azure" || !config.baseUrl
        ? "responses"
        : "chat";
  // configId lets a later request (e.g. the (i) popover's GET /generation) re-resolve
  // the very same key this turn ran on, without re-deriving it from the chat model.
  return { model, provider: config.provider, modelId, modelInput, apiStyle, isShared: config.isShared, configId: config.id };
}
