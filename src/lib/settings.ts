import { eq } from "drizzle-orm";
import { db } from "./db";
import { settings } from "./db/schema";
import { encrypt, decrypt, generateSecret, isValidMasterKey } from "./crypto";
import { checkMasterKey, CANARY_PLAINTEXT } from "./master-key";
import { parseRegistrationMode, type RegistrationMode } from "./auth/telegram-oidc";
import { DEFAULT_MODEL_MIN_CONTEXT } from "./constants";
import { log } from "./log";
import { ASSISTANT_PROFILE, agentProfileSchema, parseAgentProfile, type AgentProfile } from "./agents/profile";

let masterKeyCache: string | null = null;

export async function getMasterKey(): Promise<string> {
  // Root of trust: prefer an explicit env/secret outside the DB. Encrypting
  // provider keys with a key stored in the same DB gives ~zero protection
  // against a DB leak, so production must set CAPKA_MASTER_KEY.
  const envKey = process.env.CAPKA_MASTER_KEY?.trim();
  if (envKey) {
    // Validated HERE, at the root of trust, rather than left to fail deep inside a cipher.
    // `encrypt`/`decrypt` need exactly 32 bytes, and `fingerprint` derives an HMAC key from
    // the same value — so a short or non-hex key produced either a confusing crypto error far
    // from its cause, or (for HMAC, which accepts any length) a silently weaker key that
    // nothing would ever report.
    if (!isValidMasterKey(envKey)) {
      throw new Error(
        "CAPKA_MASTER_KEY must be 32 bytes as 64 hex characters. Generate one with " +
        "`openssl rand -hex 32`.",
      );
    }
    masterKeyCache = envKey;
    return envKey;
  }

  // Fail-CLOSED in production: a DB-stored master key encrypts provider keys with a
  // value sitting in the same DB, so a dump leaks both — the exact thing
  // CAPKA_MASTER_KEY exists to prevent. Refuse to use or mint one unless the
  // operator explicitly opts into the insecure fallback.
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DB_MASTER_KEY !== "true") {
    throw new Error(
      "CAPKA_MASTER_KEY is not set. In production the master key must come from the " +
      "environment — a DB-stored key is insecure (a DB leak then exposes every provider " +
      "key). Generate one with `openssl rand -hex 32` and set CAPKA_MASTER_KEY, or set " +
      "ALLOW_DB_MASTER_KEY=true to knowingly accept the insecure DB fallback.",
    );
  }

  if (masterKeyCache) return masterKeyCache;

  const row = await db.select().from(settings).where(eq(settings.key, "auth_secret")).limit(1);

  if (row[0]) {
    // The same check for the DB fallback: a value that predates this validation, or one edited
    // by hand, must not silently become a weak HMAC key.
    if (!isValidMasterKey(row[0].value)) {
      throw new Error("The master key stored in the database is not 32 bytes of hex. Set CAPKA_MASTER_KEY instead.");
    }
    masterKeyCache = row[0].value;
    return masterKeyCache;
  }

  console.warn(
    "[security] CAPKA_MASTER_KEY is not set — generating a master key and storing it in the DB. " +
    "This is insecure (a DB leak exposes all provider keys). Set CAPKA_MASTER_KEY in production.",
  );
  const secret = generateSecret();
  await db.insert(settings).values({ key: "auth_secret", value: secret, isEncrypted: false });
  masterKeyCache = secret;
  return secret;
}

/**
 * Where the master key lives, for the admin security banner.
 * - "env":  CAPKA_MASTER_KEY is set (the secure root of trust, outside the DB).
 * - "db":   no env var; the key is stored PLAINTEXT in the DB — a DB leak exposes
 *           every provider key. `dbKey` is returned so an admin can copy the SAME
 *           value into the env (changing it would break decryption + all sessions).
 * - "none": no key persisted yet (pre-setup).
 *
 * `dbKeyPresent` flags a leftover DB copy even when env is set, so the banner can
 * offer to clean it up — otherwise a DB dump still leaks the key.
 */
export async function getMasterKeyStatus(): Promise<{
  source: "env" | "db" | "none";
  dbKeyPresent: boolean;
  dbKey: string | null;
}> {
  const envKey = process.env.CAPKA_MASTER_KEY?.trim();
  const row = await db.select().from(settings).where(eq(settings.key, "auth_secret")).limit(1);
  const dbKey = row[0]?.value ?? null;
  if (envKey) return { source: "env", dbKeyPresent: !!dbKey, dbKey: null };
  if (dbKey) return { source: "db", dbKeyPresent: true, dbKey };
  return { source: "none", dbKeyPresent: false, dbKey: null };
}

/** Delete the DB-stored master key. Caller MUST verify the env key is set first,
 *  or the next getMasterKey() would mint a new one and orphan all encrypted data. */
export async function removeStoredMasterKey(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, "auth_secret"));
}

export async function getSetting(key: string): Promise<string | null> {
  const row = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  if (!row[0]) return null;

  if (row[0].isEncrypted) {
    const masterKey = await getMasterKey();
    return decrypt(row[0].value, masterKey);
  }

  return row[0].value;
}

export async function setSetting(key: string, value: string, encrypted = false): Promise<void> {
  const storedValue = encrypted ? encrypt(value, await getMasterKey()) : value;

  await db.insert(settings)
    .values({ key, value: storedValue, isEncrypted: encrypted })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: storedValue, isEncrypted: encrypted, updatedAt: new Date() },
    });

  // Keep the setup latch below honest. It may outlive a read only because this
  // function is the one place the flag is written, so this is where it stays
  // true — not in a comment asserting the flag never goes back.
  if (key === "setup_complete") setupCompleted = value === "true";
}

/**
 * Boot-time guard: confirm the active master key still matches the data
 * encrypted at rest. On first run there's no canary yet, so we establish one
 * (Key Check Value). On a mismatch we throw with an actionable message — far
 * better than letting every provider-key decryption fail with a cryptic GCM
 * error later. The canary row is read raw (not via getSetting) so a wrong key
 * surfaces here as a controlled mismatch rather than a thrown decrypt.
 */
export async function assertMasterKeyConsistent(): Promise<void> {
  const key = await getMasterKey();
  const row = await db
    .select()
    .from(settings)
    .where(eq(settings.key, "master_key_check"))
    .limit(1);

  const result = checkMasterKey(row[0]?.value ?? null, key);
  if (result.status === "ok") return;
  if (result.status === "absent") {
    await setSetting("master_key_check", CANARY_PLAINTEXT, true);
    return;
  }

  throw new Error(
    "The master key in use does not match the key that encrypted the stored data, so saved " +
    "provider keys cannot be decrypted. Set CAPKA_MASTER_KEY to the original key — the value " +
    "in your .env backup or, if CAPKA_MASTER_KEY was set only after the install had been " +
    "running without it, the auth_secret value in the settings table — or clear the database " +
    "to start fresh.",
  );
}

// Latches once true and never re-reads; a false is still read every time, which is
// what keeps the setup wizard live. Worth latching because the dashboard layout
// calls this on every render, where it was a database round-trip per navigation.
//
// The first version justified the latch by asserting the flag is one-way — written
// once by /api/setup, and in BLOCKED_KEYS so the settings API cannot touch it. Both
// facts are true and neither makes a cached `true` safe, because `setSetting` can
// still write "false" and did: the Telegram provisioning suite flips it back to
// prove that an incomplete setup refuses a signup, and got a stale `true`. What
// actually makes the latch safe is that setSetting updates it, above.
let setupCompleted = false;

export async function isSetupComplete(): Promise<boolean> {
  if (setupCompleted) return true;
  setupCompleted = (await getSetting("setup_complete")) === "true";
  return setupCompleted;
}

/**
 * Org-wide model governance, enforced on every served model list (the picker,
 * per-config defaults, the add-provider preview). Hide models below a minimum
 * context window and above a maximum price — keeping non-technical users away
 * from tiny-context or budget-busting models. A model with unknown context or
 * price is always kept (we don't penalise missing metadata).
 */
export async function getModelMinContext(): Promise<number> {
  const v = parseInt((await getSetting("model_min_context")) ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_MODEL_MIN_CONTEXT;
}

/** Max completion price in USD per 1M tokens; 0 (default) means no cap. */
export async function getModelMaxPrice(): Promise<number> {
  const v = parseFloat((await getSetting("model_max_price")) ?? "");
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Org-wide cap on how much of a model's context window a chat may fill before we
 * compact, in tokens; 0 (default) means "use the model's full window". Lets an
 * admin hold users to e.g. 200k even on a 1M-token model — bounding the per-turn
 * cost of the shared key. Only ever TIGHTENS the budget: a cap larger than the
 * model's real window is clamped down in contextBudget().
 */
export async function getMaxContextTokens(): Promise<number> {
  const v = parseInt((await getSetting("max_context_tokens")) ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Strict SSRF policy for admin-supplied provider URLs. Off by default so
 * self-hosted LiteLLM/Ollama on private/loopback addresses work out of the box;
 * when on, those ranges are blocked too (link-local/metadata is always blocked).
 */
/**
 * The model that BACKGROUND passes run on — chat titles and the per-turn memory
 * sweep — as a `${configId}:${modelId}` ref, or null for "automatic": a light model
 * from the conversation's own connection when it has one (lightSibling in
 * providers/resolve.ts), else whatever the conversation is using.
 *
 * Worth its own knob because those two passes are mechanical: naming a chat and
 * pulling facts out of a turn do not need the model someone chose for the actual
 * work, and on a shared key they are pure overhead priced at the frontier rate.
 *
 * Compaction deliberately does NOT read this. It is the one pass that sends the
 * whole conversation (buildCompactionMessages), so it is the input-heavy one; it
 * aims at the turn's own cached prefix where the provider can hit it (see
 * COMPACTION_INSTRUCTION for when it cannot), and sending that prefix to a different
 * model forfeits any hit and pays full price for every token of it, so a cheap model
 * can easily cost MORE than the expensive one did. The knob would look like a saving
 * and be a loss.
 */
export async function getAuxModelRef(): Promise<string | null> {
  const v = (await getSetting("aux_model"))?.trim();
  return v ? v : null;
}

export async function getBlockPrivateProviderUrls(): Promise<boolean> {
  return (await getSetting("block_private_provider_urls")) === "true";
}

/**
 * Org-wide default for sandbox egress. "bridge" lets sandboxed code (and stdio MCP
 * servers, which self-install via npx) reach the internet; "none" cuts it. A
 * project may upgrade to "bridge" on its own. The controller still gates bridge on
 * SANDBOX_ALLOW_NETWORK, so this can't open egress a deployment forbade.
 */
export async function getSandboxNetworkDefault(): Promise<"none" | "bridge"> {
  return (await getSetting("sandbox_network")) === "bridge" ? "bridge" : "none";
}

/**
 * The instance-wide CEILING on what any agent may do — same shape as a project's
 * profile, folded over it by `resolveAgentProfile`. Defaults to fully permissive,
 * so an untouched instance behaves exactly as before.
 *
 * ONE key is the source of truth. The two predecessors (`sandbox_enabled`,
 * `memory_enabled`) are read only to seed an instance that has never saved a
 * profile, so an admin's existing intent survives the upgrade without leaving two
 * places that can disagree about the same bit.
 */
export async function getOrgAgentProfile(): Promise<AgentProfile> {
  const raw = await getSetting("agent_profile");
  if (raw?.trim()) {
    try {
      return parseAgentProfile(JSON.parse(raw));
    } catch {
      // A hand-edited or truncated value must not silently clamp everyone's agent
      // to nothing — fall through to the permissive default and let the admin
      // re-save from the UI.
      log.error("agent_profile setting is not valid JSON; ignoring it");
    }
  }
  // Legacy seeding. `sandbox_enabled` shipped as a no-op switch (nothing read it),
  // so honoring it now can newly disable a sandbox an admin turned off years ago
  // expecting nothing to happen — called out as breaking in the changelog.
  const [legacySandbox, legacyMemory] = await Promise.all([
    getSetting("sandbox_enabled"),
    getSetting("memory_enabled"),
  ]);
  if (legacySandbox == null && legacyMemory == null) return ASSISTANT_PROFILE;
  return {
    ...ASSISTANT_PROFILE,
    capabilities: {
      ...ASSISTANT_PROFILE.capabilities,
      sandbox: legacySandbox !== "false",
      memory: legacyMemory !== "false",
    },
  };
}

/**
 * Instance-wide agent instructions — the admin's own system prompt, prepended to
 * every chat's stable prefix.
 *
 * Deliberately NOT part of `agent_profile`: that object is a ceiling, folded by
 * taking the minimum of each field, and text has no minimum. Keeping the two
 * apart is what stops "fold the ceiling" from having to special-case one field
 * that doesn't fold. Empty/whitespace reads as absent, so the prompt is byte-
 * identical to before the setting existed (see prompt.ts on why that matters
 * for Anthropic's cache breakpoint).
 */
export async function getOrgInstructions(): Promise<string | null> {
  return (await getSetting("agent_instructions"))?.trim() || null;
}

/** Persist the org ceiling. Validated through the schema first, so the stored
 *  JSON is always a shape `getOrgAgentProfile` can read back. */
export async function setOrgAgentProfile(profile: unknown): Promise<AgentProfile> {
  const parsed = agentProfileSchema.parse(profile);
  await setSetting("agent_profile", JSON.stringify(parsed));
  return parsed;
}

/**
 * How provider keys are sourced across the instance (admin-chosen):
 *  - shared_plus_own: admin's key is the shared default; users MAY add their own
 *  - shared_only:     everyone uses the admin's key; users cannot add their own
 *  - own_only:        no sharing; every user must bring their own key
 */
export type ProviderKeyMode = "shared_plus_own" | "shared_only" | "own_only";

/**
 * Resolve the active mode. Reads the new `provider_key_mode` setting and falls
 * back to the legacy `share_admin_providers` boolean for instances that predate
 * it (true → shared_plus_own, false → own_only). Default for a fresh instance is
 * shared_plus_own — the friendliest for non-technical teams on one admin key.
 */
export async function getProviderKeyMode(): Promise<ProviderKeyMode> {
  const mode = await getSetting("provider_key_mode");
  if (mode === "shared_plus_own" || mode === "shared_only" || mode === "own_only") return mode;
  // Legacy compatibility: derive from the old boolean if the new key is unset.
  const legacy = await getSetting("share_admin_providers");
  if (legacy === "false") return "own_only";
  return "shared_plus_own";
}

/** Whether the shared (admin) key may back users who have no key of their own. */
export async function sharedKeyEnabled(): Promise<boolean> {
  return (await getProviderKeyMode()) !== "own_only";
}

/** Whether users are allowed to add their own provider key. */
export async function ownKeysAllowed(): Promise<boolean> {
  return (await getProviderKeyMode()) !== "shared_only";
}

/** Whether non-admin members may install plugins (personally) from the
 *  admin-connected marketplaces. Off by default — installing is an admin act
 *  until the admin opts in. */
export async function membersCanInstallPlugins(): Promise<boolean> {
  return (await getSetting("members_can_install_plugins")) === "true";
}

/** The ONE source of truth for "may this caller install extensions (connectors,
 *  skills, plugins) at all". An admin always may; a regular member only when the
 *  admin opted in via `members_can_install_plugins`. Shared by the settings-page
 *  capability endpoint AND the conversational `manage` tool so the two can never
 *  diverge on who can install. */
export async function canInstallExtensions(isAdmin: boolean): Promise<boolean> {
  return isAdmin || (await membersCanInstallPlugins());
}

/** Throw the ONE canonical "self-service install disabled" message when the
 *  caller may not install `noun`s (connectors/skills). Both `manage` collections
 *  guard their add through here so the wording — the exact line a weak model once
 *  misread as "you have no permission" — lives in a single place. */
export async function assertCanInstall(isAdmin: boolean, noun: string): Promise<void> {
  if (!(await canInstallExtensions(isAdmin))) {
    throw new Error(`The administrator has disabled self-service ${noun} installation for members.`);
  }
}

/**
 * Telegram "Login with Telegram" (OIDC) configuration, sourced at runtime from
 * the DB so nothing is baked into the image. The secret is encrypted at rest
 * with the master key, exactly like provider keys. `enabled` requires BOTH the
 * admin toggle and a usable client id — a half-configured provider should never
 * surface a broken button on the login page.
 */
export interface TelegramOidcConfig {
  enabled: boolean;
  clientId: string | null;
  clientSecret: string | null;
}

export async function getTelegramOidcConfig(): Promise<TelegramOidcConfig> {
  const [clientId, clientSecret, toggle] = await Promise.all([
    getSetting("telegram_oidc_client_id"),
    getSetting("telegram_oidc_client_secret"),
    getSetting("telegram_login_enabled"),
  ]);
  return {
    enabled: toggle === "true" && !!clientId && !!clientSecret,
    clientId: clientId || null,
    clientSecret: clientSecret || null,
  };
}

/**
 * The single registration policy for the whole instance — governs BOTH email
 * and Telegram sign-ups (open / approval / closed). Reads the unified
 * `registration_mode` key; for instances that predate it, derives from the
 * legacy `registration_enabled` boolean (true → open, otherwise closed) so
 * upgrades keep their existing behavior. Default for a fresh instance is closed
 * (secure default — only existing accounts sign in until an admin opens it).
 */
export async function getRegistrationMode(): Promise<RegistrationMode> {
  const explicit = await getSetting("registration_mode");
  if (explicit) return parseRegistrationMode(explicit);
  return (await getSetting("registration_enabled")) === "true" ? "open" : "closed";
}

/**
 * Whether email/password sign-up is offered at all. A separate axis from the
 * registration mode: an admin can keep registration open for Telegram while
 * forbidding email account creation (Telegram-only onboarding). Defaults to true
 * so existing instances and fresh setups keep email sign-up working until an
 * admin opts out. Gates account *creation* only — existing email accounts still
 * sign in.
 */
export async function getEmailSignupEnabled(): Promise<boolean> {
  return (await getSetting("email_signup_enabled")) !== "false";
}
