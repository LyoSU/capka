/**
 * The two settings surfaces and where every old URL went.
 *
 * Personal settings are a sheet over the conversation, at `/settings/<section>`; the
 * administration is a window of its own, at `/admin/<section>`. The first section of
 * each is the bare path. Both route files are one catch-all each, so this file is
 * the whole map, and it is what the old `/settings/*` URLs are resolved against.
 */
export const PERSONAL = ["general", "notifications", "memory", "connectors", "automations"] as const;
export const ADMIN = ["overview", "models", "people", "rules", "connections", "spending", "activity", "security", "updates"] as const;

export type PersonalSection = (typeof PERSONAL)[number];
export type AdminSection = (typeof ADMIN)[number];

export const personalHref = (s: PersonalSection) => (s === "general" ? "/settings" : `/settings/${s}`);
export const adminHref = (s: AdminSection) => (s === "overview" ? "/admin" : `/admin/${s}`);

/** `[]` → first section; one known slug → it; anything else → null (a 404). The first
 *  section also answers to its own name: on a phone the bare path is the section
 *  list, so "General" needs an address of its own to drill into. */
export function resolveSection<S extends string>(all: readonly S[], slug: string[] | undefined): S | null {
  if (!slug?.length) return all[0];
  return slug.length === 1 && (all as readonly string[]).includes(slug[0]) ? (slug[0] as S) : null;
}

/** Old `/settings/<x>` pages: [admin's new home, a member's new home]. A member has no
 *  business on the admin pages, so theirs falls back to the nearest personal section. */
const LEGACY: Record<string, [string, string]> = {
  connections: ["/admin/models", "/settings/connectors"],
  agent: ["/admin/rules", "/settings"],
  integrations: ["/admin/rules#telegram-bot", "/settings"],
  users: ["/admin/people", "/settings"],
  authentication: ["/admin/people#signin", "/settings"],
  skills: ["/admin/connections", "/settings/connectors"],
  marketplace: ["/admin/connections?tab=plugins", "/settings/connectors"],
  permissions: ["/admin/connections?tab=permissions", "/settings"],
  billing: ["/admin/spending", "/settings"],
  usage: ["/admin/spending", "/settings"],
  activity: ["/admin/activity", "/settings"],
  security: ["/admin/security", "/settings"],
  updates: ["/admin/updates", "/settings"],
};

/**
 * Where an old settings URL lives now, or null when it is not an old one. The query
 * rides along (the MCP OAuth round-trip still lands on `/settings/skills?tab=…&mcp=…`),
 * except `tab`, which the old pages used for what are sections or tabs now.
 */
export function legacyTarget(slug: string, isAdmin: boolean, query: Record<string, string | string[] | undefined>): string | null {
  const home = LEGACY[slug];
  if (!home) return null;
  const tab = typeof query.tab === "string" ? query.tab : undefined;
  let target = home[isAdmin ? 0 : 1];
  // The connector sign-in round-trip is personal: it returns to the person's own list.
  if (slug === "skills" && tab === "connectors") target = "/settings/connectors";
  else if (isAdmin && slug === "skills" && tab) target = `/admin/connections?tab=${tab === "installed" || tab === "marketplace" ? "plugins" : encodeURIComponent(tab)}`;
  else if (isAdmin && slug === "users" && tab === "signin") target = "/admin/people#signin";
  const rest = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (k === "tab" || v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) rest.append(k, one);
  }
  const qs = rest.toString();
  if (!qs) return target;
  const [path, hash] = target.split("#");
  return `${path}${path.includes("?") ? "&" : "?"}${qs}${hash ? `#${hash}` : ""}`;
}
