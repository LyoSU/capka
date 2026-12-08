import { and, eq, gte, lt } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db";
import { mcpOauthClients, mcpOauthTokens, mcpOauthStates } from "@/lib/db/schema";
import { encrypt, decrypt } from "@/lib/crypto";
import { getMasterKey } from "@/lib/settings";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/** In-flight authorizations older than this are stale and rejected. */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

// ── DCR client (per server, shared) ──────────────────────────────────────────

export async function getClientInfo(serverId: string): Promise<OAuthClientInformationFull | undefined> {
  const row = await db.select().from(mcpOauthClients).where(eq(mcpOauthClients.serverId, serverId)).limit(1);
  if (!row[0]) return undefined;
  try { return JSON.parse(decrypt(row[0].clientInfo, await getMasterKey())) as OAuthClientInformationFull; }
  catch { return undefined; }
}

export async function saveClientInfo(serverId: string, info: OAuthClientInformationFull): Promise<void> {
  const clientInfo = encrypt(JSON.stringify(info), await getMasterKey());
  await db.insert(mcpOauthClients).values({ serverId, clientInfo })
    .onConflictDoUpdate({ target: mcpOauthClients.serverId, set: { clientInfo } });
}

// ── Per-user tokens ───────────────────────────────────────────────────────────

export async function getUserTokens(userId: string, serverId: string): Promise<OAuthTokens | undefined> {
  const row = await db.select().from(mcpOauthTokens)
    .where(and(eq(mcpOauthTokens.userId, userId), eq(mcpOauthTokens.serverId, serverId))).limit(1);
  if (!row[0]) return undefined;
  try { return JSON.parse(decrypt(row[0].tokens, await getMasterKey())) as OAuthTokens; }
  catch { return undefined; }
}

export async function hasUserTokens(userId: string, serverId: string): Promise<boolean> {
  const row = await db.select({ id: mcpOauthTokens.id }).from(mcpOauthTokens)
    .where(and(eq(mcpOauthTokens.userId, userId), eq(mcpOauthTokens.serverId, serverId))).limit(1);
  return !!row[0];
}

export async function saveUserTokens(userId: string, serverId: string, tokens: OAuthTokens, account?: string): Promise<void> {
  const enc = encrypt(JSON.stringify(tokens), await getMasterKey());
  const existing = await db.select({ id: mcpOauthTokens.id }).from(mcpOauthTokens)
    .where(and(eq(mcpOauthTokens.userId, userId), eq(mcpOauthTokens.serverId, serverId))).limit(1);
  if (existing[0]) {
    await db.update(mcpOauthTokens).set({ tokens: enc, ...(account ? { account } : {}), updatedAt: new Date() })
      .where(eq(mcpOauthTokens.id, existing[0].id));
  } else {
    await db.insert(mcpOauthTokens).values({ id: nanoid(), userId, serverId, tokens: enc, account: account ?? null });
  }
}

export async function deleteUserTokens(userId: string, serverId: string): Promise<void> {
  await db.delete(mcpOauthTokens)
    .where(and(eq(mcpOauthTokens.userId, userId), eq(mcpOauthTokens.serverId, serverId)));
}

/** Forget every OAuth artifact tied to a server: its DCR client, every user's tokens
 *  and in-flight sign-ins. For when its URL changes — the old host's client id and
 *  bearer tokens must never be sent to the new one. */
export async function deleteServerOAuth(serverId: string): Promise<void> {
  await db.delete(mcpOauthTokens).where(eq(mcpOauthTokens.serverId, serverId));
  await db.delete(mcpOauthStates).where(eq(mcpOauthStates.serverId, serverId));
  await db.delete(mcpOauthClients).where(eq(mcpOauthClients.serverId, serverId));
}

// ── In-flight state (PKCE verifier), single-use + TTL ────────────────────────

export async function insertState(state: string, userId: string, serverId: string, codeVerifier: string): Promise<void> {
  const enc = encrypt(codeVerifier, await getMasterKey());
  await db.insert(mcpOauthStates).values({ state, userId, serverId, codeVerifier: enc });
}

/** Consume a state: return its payload if valid + fresh, then delete it. Also
 *  sweeps expired rows. Returns null for unknown/expired/used states. */
export async function consumeState(state: string): Promise<{ userId: string; serverId: string; codeVerifier: string } | null> {
  const cutoff = new Date(Date.now() - OAUTH_STATE_TTL_MS);
  await db.delete(mcpOauthStates).where(lt(mcpOauthStates.createdAt, cutoff));
  // One statement claims the row, so two concurrent callbacks cannot both consume it.
  const [row] = await db.delete(mcpOauthStates)
    .where(and(eq(mcpOauthStates.state, state), gte(mcpOauthStates.createdAt, cutoff)))
    .returning();
  if (!row) return null;
  let codeVerifier: string;
  try { codeVerifier = decrypt(row.codeVerifier, await getMasterKey()); } catch { return null; }
  return { userId: row.userId, serverId: row.serverId, codeVerifier };
}
