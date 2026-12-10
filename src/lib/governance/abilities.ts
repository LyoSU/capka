import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { listEnabledServerConfigs } from "@/lib/mcp/service";
import { getCachedTools } from "@/lib/mcp/tool-cache";
import { cacheKey } from "@/lib/mcp/load";
import { mcpToolName } from "@/lib/mcp/adapt";
import { getOrgAgentProfile } from "@/lib/settings";
import { capProfile, parseAgentProfile } from "@/lib/agents/profile";
import { resolvePolicies } from "./policy";
import { listRemembered } from "./remember";
import { toolVerb, VERB_ORDER, type Abilities, type Verb } from "./describe";

/**
 * What the agent may do for this person in an ordinary chat, in plain verbs — read
 * off the SAME decision a run makes (run-context.ts → loadMcpTools): the connector's
 * effective policy, then, under "ask", the person's own remembered allows. Nothing
 * here is stored; it is a view of the governance rows, so it cannot drift from them.
 * Project exceptions are not shown: a project can only be told apart per project.
 */
export async function abilitiesFor(userId: string): Promise<Abilities> {
  const [policy, servers, remembered, [user], org] = await Promise.all([
    resolvePolicies(userId, null),
    listEnabledServerConfigs(userId, null),
    listRemembered(userId),
    db.select({ agentProfile: users.agentProfile }).from(users).where(eq(users.id, userId)).limit(1),
    getOrgAgentProfile(),
  ]);
  const caps = capProfile(parseAgentProfile(user?.agentProfile), org).capabilities;
  const mineByKey = new Map(remembered.map((r) => [r.key, r.id]));
  const seen = new Set<string>();

  const apps = caps.connectors ? servers.map((c) => {
    const effect = policy.effect("connector", c.name);
    const tools = getCachedTools(cacheKey(c));
    // Tools not known yet (a cold cache after a restart): one honest line for the
    // whole app, from the connector's own rule.
    if (!tools?.length) return { name: c.name, rows: [{ verb: "all" as const, state: effect, mine: 0, total: 0, ids: [] }] };
    const groups = new Map<Verb, { total: number; ids: string[] }>();
    for (const t of tools) {
      const key = mcpToolName(c.name, t.name);
      const g = groups.get(toolVerb(t.name, t.annotations)) ?? { total: 0, ids: [] };
      g.total++;
      const id = mineByKey.get(key);
      if (id) { g.ids.push(id); seen.add(key); }
      groups.set(toolVerb(t.name, t.annotations), g);
    }
    return {
      name: c.name,
      rows: VERB_ORDER.flatMap((verb) => {
        const g = groups.get(verb);
        if (!g) return [];
        // A remembered allow counts only under "ask" — a deny removes the connector
        // before it is read, and under "allow" nothing asks anyway.
        const mine = effect === "ask" ? g.ids.length : 0;
        const state = effect === "ask" && mine === g.total ? "allow" : effect;
        return [{ verb, state, mine, total: g.total, ids: g.ids }];
      }),
    };
  }) : [];

  return {
    apps,
    stray: remembered.filter((r) => !seen.has(r.key)).map((r) => r.id),
    builtins: { files: caps.sandbox, branches: caps.manage, memory: caps.memory },
  };
}
