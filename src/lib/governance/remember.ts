import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { capabilityPolicies, chats, messages } from "@/lib/db/schema";
import type { MessageMeta, StoredPart } from "@/lib/chat/contracts";
import { listEnabledServerConfigs } from "@/lib/mcp/service";
import { getCachedTools } from "@/lib/mcp/tool-cache";
import { cacheKey } from "@/lib/mcp/load";
import { mcpToolName } from "@/lib/mcp/adapt";
import { resolvePolicies, setPolicy, clearPolicy } from "./policy";
import { audit } from "./audit";
import { describeCall, toolVerb } from "./describe";

/**
 * "Don't ask me again" on a governance-"ask" approval card. A person's standing yes
 * is a USER-scope `allow` row of type `connector_tool`, keyed by the exact tool name
 * the model calls (`mcp__<server>__<tool>`) — one tool, never the whole connector.
 * The admin keeps the last word: a `deny` on the connector removes it before any of
 * this is read (`isServerAllowed`), and the admin can drop the row from the person's sheet.
 *
 * Eligible only when ALL hold (each a refusal case in remember.integration.test.ts):
 *  - the call is a connector tool (not `manage`, not a skill, not `ask`);
 *  - the connector's effective policy for this person/chat is exactly "ask";
 *  - the connector itself declares the tool read-only (MCP `readOnlyHint: true`) — an
 *    unannotated tool is, per the MCP spec, assumed destructive, so it never qualifies —
 *    AND neither its name nor its arguments say it sends, writes or deletes
 *    (governance/describe.ts): an outgoing call is never remembered;
 *  - the turn has read nothing it did not author (`messages.untrusted_ingress` false),
 *    so a document cannot mint a standing permission by prompting the person once.
 * The key is derived HERE from the stored call, never taken from a client.
 */
export async function rememberTarget(userId: string, messageId: string, toolCallId: string): Promise<{ key: string; connector: string } | null> {
  const [msg] = await db
    .select({ ownerId: chats.userId, projectId: chats.projectId, metadata: messages.metadata, untrusted: messages.untrustedIngress })
    .from(messages)
    .innerJoin(chats, eq(messages.chatId, chats.id))
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!msg || msg.ownerId !== userId || msg.untrusted) return null;
  const call = ((msg.metadata as MessageMeta | null)?.parts ?? []).find(
    (p): p is Extract<StoredPart, { type: "tool-call" }> => p.type === "tool-call" && p.id === toolCallId,
  );
  if (!call?.approval || call.approval.approved === false || !call.name.startsWith("mcp__")) return null;
  const policy = await resolvePolicies(userId, msg.projectId);
  for (const c of await listEnabledServerConfigs(userId, msg.projectId)) {
    const tool = getCachedTools(cacheKey(c))?.find((t) => mcpToolName(c.name, t.name) === call.name);
    if (!tool) continue;
    // Belt and braces for a connector that marks a sending tool read-only: content
    // going out to someone else is put to the person every time.
    return tool.annotations?.readOnlyHint === true && policy.effect("connector", c.name) === "ask"
      && !describeCall(call.name, call.input).outgoing && toolVerb(call.name, tool.annotations) === "read"
      ? { key: call.name, connector: c.name }
      : null;
  }
  return null;
}

/** Write the standing yes for a target `rememberTarget` returned. Unique per
 *  (person, tool) via `setPolicy`'s upsert; audited with the approval it came from.
 *  The target is checked BEFORE the decision is recorded: once it is, the continuation
 *  runs the call and its result taints the row, which would refuse a valid request. */
export async function rememberApproval(userId: string, target: { key: string; connector: string }, from: { messageId: string; toolCallId: string }): Promise<void> {
  const { messageId, toolCallId } = from;
  const id = await setPolicy({ capabilityType: "connector_tool", capabilityKey: target.key, effect: "allow", scope: "user", userId, createdBy: userId });
  await audit({
    actorId: userId, action: "policy.set", targetType: "connector_tool", targetKey: target.key,
    detail: { effect: "allow", scope: "user", userId, projectId: null, via: "approval", connector: target.connector, messageId, toolCallId, policyId: id },
  });
}

/** The person's own standing yeses, newest first. */
export async function listRemembered(userId: string): Promise<{ id: string; key: string; createdAt: Date | null }[]> {
  return db
    .select({ id: capabilityPolicies.id, key: capabilityPolicies.capabilityKey, createdAt: capabilityPolicies.createdAt })
    .from(capabilityPolicies)
    .where(and(eq(capabilityPolicies.scope, "user"), eq(capabilityPolicies.userId, userId), eq(capabilityPolicies.capabilityType, "connector_tool")))
    .orderBy(desc(capabilityPolicies.createdAt));
}

/** Take one back. Only the person's own `connector_tool` row — anything else is "not found". */
export async function forgetRemembered(userId: string, id: string): Promise<boolean> {
  if (!(await listRemembered(userId)).some((r) => r.id === id)) return false;
  const removed = await clearPolicy(id);
  if (!removed) return false;
  await audit({
    actorId: userId, action: "policy.clear", targetType: "connector_tool", targetKey: removed.capabilityKey,
    detail: { scope: "user", effect: removed.effect, userId, projectId: null, via: "settings" },
  });
  return true;
}
