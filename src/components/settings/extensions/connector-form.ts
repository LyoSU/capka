/** Pure helpers behind the "add a connector" form: the name it guesses, the body it posts. */

export type AuthMethod = "none" | "token" | "oauth";
export type ConnectorKind = "remote" | "local";

/** Mirror of the server-side slugify so the person sees the saved name live. */
export function slugify(raw: string): string {
  return raw.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

export const looksLikeUrl = (s: string) => /^https?:\/\/.+/i.test(s.trim());

/** Well-known remote connectors, offered before the raw address field: only servers
 *  that sign in with the person's own account, no admin-registered OAuth client.
 *  `key` names its one-line hint in i18n. */
export const KNOWN_CONNECTORS = [
  { key: "notion", name: "Notion", url: "https://mcp.notion.com/mcp" }, // developers.notion.com/docs/get-started-with-mcp
  { key: "atlassian", name: "Atlassian", url: "https://mcp.atlassian.com/v2/mcp" }, // support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/
  { key: "linear", name: "Linear", url: "https://mcp.linear.app/mcp" }, // linear.app/docs/mcp
] as const;

/** Mirror of the server's nameFromHost, so the name fills in before the probe returns:
 *  `https://mcp.notion.com/sse` → "notion". */
export function nameFromHost(raw: string): string {
  try {
    return new URL(raw.trim()).hostname.replace(/^(api|mcp|www)\./, "").split(".")[0] ?? "";
  } catch {
    return "";
  }
}

const RUNNERS = new Set(["npx", "uvx", "bunx", "pnpm", "dlx", "node", "deno", "python", "python3", "-m", "run", "-y"]);

/** A friendly name from a local connector's command: `npx -y @playwright/mcp` →
 *  "playwright", `uvx mcp-server-git` → "git". */
export function nameFromCommand(raw: string): string {
  const pkg = raw.trim().split(/\s+/).find((p) => p && !p.startsWith("-") && !RUNNERS.has(p)) ?? "";
  let s = pkg.replace(/^@/, "");
  if (s.includes("/")) {
    const [scope, nm] = s.split("/");
    s = /^(mcp|server|cli|core)$/i.test(nm) ? scope : nm;
  }
  s = s.replace(/[-_]?(mcp|server)[-_]?/gi, "").replace(/^[-_]+|[-_]+$/g, "");
  return s || pkg.replace(/^@/, "").split("/")[0] || "";
}

/** "KEY=value" per line → { KEY: "value" }. */
export function parseEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const i = line.indexOf("=");
    const k = i > 0 ? line.slice(0, i).trim() : "";
    if (k) out[k] = line.slice(i + 1).trim();
  }
  return out;
}

export interface ConnectorDraft {
  kind: ConnectorKind;
  name: string;
  url: string;
  method: AuthMethod;
  token: string;
  clientId: string;
  clientSecret: string;
  command: string;
  env: string;
}

/** The POST body. The explicit method is authoritative server-side: none/token →
 *  authKind "token" (no secrets = open), oauth → the sign-in flow. Only the fields of
 *  the chosen method go out, so a stale token or client cannot leak in. */
export function connectorBody(d: ConnectorDraft): Record<string, unknown> {
  const name = slugify(d.name);
  if (d.kind === "local") {
    const [command = "", ...args] = d.command.trim().split(/\s+/).filter(Boolean);
    const env = parseEnv(d.env);
    return { name, command, args, ...(Object.keys(env).length ? { env } : {}) };
  }
  const body: Record<string, unknown> = { name, url: d.url.trim(), authKind: d.method === "oauth" ? "oauth" : "token" };
  if (d.method === "token" && d.token.trim()) body.headers = { Authorization: `Bearer ${d.token.trim()}` };
  if (d.method === "oauth") {
    if (d.clientId.trim()) body.oauthClientId = d.clientId.trim();
    if (d.clientSecret.trim()) body.oauthClientSecret = d.clientSecret.trim();
  }
  return body;
}

/** A full document navigation, not router.push: the route redirects to the provider's own
 *  origin, which a client-side navigation cannot follow. */
export function startSignIn(serverId: string) {
  window.location.assign(new URL(`/api/mcp/oauth/start?serverId=${encodeURIComponent(serverId)}`, window.location.origin));
}
