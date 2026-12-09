"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Plug, Plus, Trash2, CheckCircle2, AlertTriangle, XCircle, LogIn, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Hint } from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Segmented } from "@/components/ui/segmented";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { SettingsSkeleton } from "@/components/settings/shell";
import { EmptyState } from "@/components/ui/empty-state";
import { Group } from "@/components/ui/group";

interface Server { id: string; name: string; url: string | null; scope: "system" | "user" | "project"; enabled: boolean; authKind: "token" | "oauth"; transport: "http" | "sse" | "stdio"; orphaned?: boolean }
type ProbeStatus = "ok" | "unauthorized" | "unreachable" | "needs_login";
interface Health { status: ProbeStatus; toolCount?: number; detail?: string }

/** Mirror of the server-side slugify so the user sees the saved name live. */
function slugify(raw: string): string {
  return raw.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}
const looksLikeUrl = (s: string) => /^https?:\/\/.+/i.test(s.trim());

/** How a remote connector authenticates. `none` = open server, `token` = static
 *  bearer key, `oauth` = the sign-in flow. The form auto-detects this on URL entry;
 *  the user can override. `none`/`token` both persist as authKind "token" server-side
 *  (no secrets = open), so only `oauth` needs special save handling. */
type AuthMethod = "none" | "token" | "oauth";

/** Mirror of the server's nameFromHost so the name auto-fills the instant a valid URL
 *  is typed — before the network probe returns. `https://mcp.notion.com/sse` → "notion". */
function nameFromHost(raw: string): string {
  try {
    const host = new URL(raw.trim()).hostname.replace(/^(api|mcp|www)\./, "");
    return host.split(".")[0] ?? "";
  } catch {
    return "";
  }
}

const COMMAND_RUNNERS = new Set(["npx", "uvx", "bunx", "pnpm", "dlx", "node", "deno", "python", "python3", "-m", "run", "-y"]);

/** Guess a friendly name from a local connector's command so the user needn't type it.
 *  Picks the package token (past the runner/flags), drops a leading @scope when the
 *  rest is meaningful, and trims generic mcp/server affixes:
 *  `npx -y @playwright/mcp` → "playwright", `uvx mcp-server-git` → "git". */
function nameFromCommand(raw: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const pkg = parts.find((p) => !p.startsWith("-") && !COMMAND_RUNNERS.has(p)) ?? "";
  let s = pkg.replace(/^@/, "");
  if (s.includes("/")) {
    const [scope, nm] = s.split("/");
    s = /^(mcp|server|cli|core)$/i.test(nm) ? scope : nm;
  }
  s = s.replace(/[-_]?(mcp|server)[-_]?/gi, "").replace(/^[-_]+|[-_]+$/g, "");
  return s || pkg.replace(/^@/, "").split("/")[0] || "";
}

/** Connector glyph. Deliberately a local icon, not a remote favicon: the old
 *  google.com/s2/favicons lookup leaked every connector hostname to Google on
 *  render and broke in offline/air-gapped deployments — both wrong for a
 *  self-hosted, privacy-positioned product. `url` is kept for call-site stability. */
function ConnectorIcon() {
  return (
    <div className="flex size-11 shrink-0 items-center justify-center rounded-row bg-fill">
      <Plug className="size-5 text-muted-foreground" />
    </div>
  );
}

/** Friendly, localized connection status under each connector. */
function HealthLine({ h, loading, t }: { h?: Health; loading: boolean; t: ReturnType<typeof useTranslations> }) {
  if (!h) {
    return loading ? (
      <span className="flex items-center gap-1 text-caption text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />{t("health.checking")}
      </span>
    ) : null;
  }
  if (h.status === "ok") {
    return (
      <span className="flex items-center gap-1 text-caption text-state-done">
        <CheckCircle2 className="size-3" />{t("health.ok", { count: h.toolCount ?? 0 })}
      </span>
    );
  }
  if (h.status === "needs_login") {
    return (
      <span className="flex items-center gap-1 text-caption text-state-need">
        <LogIn className="size-3" />{t("health.needsLogin")}
      </span>
    );
  }
  if (h.status === "unauthorized") {
    return (
      <span className="flex items-center gap-1 text-caption text-state-need">
        <AlertTriangle className="size-3" />{t("health.unauthorized")}
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-0.5 text-caption text-state-err">
      <span className="flex items-center gap-1"><XCircle className="size-3" />{t("health.unreachable")}</span>
      {h.detail && (
        <code className="block max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-chip bg-fill px-1.5 py-1 font-mono text-caption leading-snug text-state-err">
          {h.detail}
        </code>
      )}
    </span>
  );
}

export default function ConnectorList({ chrome = true }: { chrome?: boolean }) {
  const t = useTranslations("settings.connectors");
  const isAdmin = useIsAdmin();
  const [servers, setServers] = useState<Server[]>([]);
  const [health, setHealth] = useState<Record<string, Health>>({});
  const [loading, setLoading] = useState(true);
  const [healthLoading, setHealthLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [kind, setKind] = useState<"remote" | "local">("remote");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [command, setCommand] = useState("");
  const [envText, setEnvText] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [method, setMethod] = useState<AuthMethod>("none");
  const [inspecting, setInspecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<Health | null>(null);
  // Once the user edits these by hand, auto-detection stops overwriting them.
  const nameTouched = useRef(false);
  const methodTouched = useRef(false);
  // Admin only, remote connectors: shared (system scope) vs private (user scope).
  const [shared, setShared] = useState(true);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const res = await fetch("/api/mcp/health");
      if (res.ok) setHealth((await res.json()).health ?? {});
    } finally { setHealthLoading(false); }
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/mcp");
      if (res.ok) {
        const list: Server[] = (await res.json()).servers ?? [];
        setServers(list);
        if (list.some((s) => s.enabled)) loadHealth();
      }
    } finally { setLoading(false); }
  }, [loadHealth]);
  useEffect(() => { load(); }, [load]);

  // Surface the OAuth round-trip outcome (the callback redirects back here).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("connected")) { toast.success(t("signedIn", { name: p.get("connected") ?? "" })); }
    else if (p.get("error") === "oauth") { toast.error(t("signInFailed")); }
    if (p.get("connected") || p.get("error")) window.history.replaceState({}, "", "/settings/skills?tab=connectors");
  }, [t]);

  const slug = slugify(name);
  const isLocal = kind === "local";
  // Live as soon as the destination is valid — the name auto-fills, and if it's still
  // empty we validate on click rather than leaving a silently-dead button (see add()).
  const canSubmit = isLocal ? command.trim().length > 0 : looksLikeUrl(url);

  // Auto-inspect a remote URL once typing settles: probe the server to preselect the
  // auth method, auto-fill the name, and report reachability — so the user mostly just
  // pastes a URL and saves. The user's manual edits (nameTouched/methodTouched) win.
  useEffect(() => {
    if (isLocal || !looksLikeUrl(url)) { setInspecting(false); return; }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setInspecting(true);
      try {
        const res = await fetch("/api/mcp/test", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: url.trim() }), signal: ctrl.signal,
        });
        if (!res.ok) { setTestResult({ status: "unreachable" }); return; }
        const data: Health & { method?: AuthMethod; serverName?: string } = await res.json();
        setTestResult({ status: data.status, toolCount: data.toolCount, detail: data.detail });
        if (data.method && !methodTouched.current) setMethod(data.method);
        if (!nameTouched.current) {
          const suggested = data.serverName?.trim() || nameFromHost(url);
          if (suggested) { setName(suggested); setNameError(false); }
        }
      } catch { /* aborted or offline — leave the manual choice intact */ }
      finally { setInspecting(false); }
    }, 600);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [url, isLocal]);

  // Local connectors: derive the name straight from the command (no network), the same
  // "type less" idea as the remote probe. The user's manual edit still wins.
  useEffect(() => {
    if (!isLocal || nameTouched.current) return;
    const guess = nameFromCommand(command);
    if (guess) { setName(guess); setNameError(false); }
  }, [command, isLocal]);

  // "npx -y @playwright/mcp" → command "npx", args ["-y","@playwright/mcp"].
  const parseCommand = (raw: string) => {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    return { command: parts[0] ?? "", args: parts.slice(1) };
  };
  // "KEY=value" per line → { KEY: "value" }.
  const parseEnv = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      const i = line.indexOf("=");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim();
      if (k) out[k] = line.slice(i + 1).trim();
    }
    return out;
  };

  const buildBody = () => {
    if (isLocal) {
      const { command: cmd, args } = parseCommand(command);
      const env = parseEnv(envText);
      const body: Record<string, unknown> = { name: slug, command: cmd, args };
      if (Object.keys(env).length) body.env = env;
      return body;
    }
    // The explicit method is authoritative server-side: 'none'/'token' → authKind
    // "token" (no secrets = open); 'oauth' → the sign-in flow. Only send the fields
    // that belong to the chosen method so a stale token/client can't leak in.
    const body: Record<string, unknown> = { name: slug, url: url.trim(), authKind: method === "oauth" ? "oauth" : "token" };
    if (method === "token" && token.trim()) body.headers = { Authorization: `Bearer ${token.trim()}` };
    if (method === "oauth") {
      if (clientId.trim()) body.oauthClientId = clientId.trim();
      if (clientSecret.trim()) body.oauthClientSecret = clientSecret.trim();
    }
    return body;
  };

  const test = async () => {
    if (!looksLikeUrl(url)) return;
    setTesting(true);
    setTestResult(null);
    try {
      const body: Record<string, unknown> = { url: url.trim() };
      if (token.trim()) body.headers = { Authorization: `Bearer ${token.trim()}` };
      const res = await fetch("/api/mcp/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.ok) setTestResult(await res.json());
      else setTestResult({ status: "unreachable" });
    } catch { setTestResult({ status: "unreachable" }); }
    finally { setTesting(false); }
  };

  const resetForm = () => {
    setName(""); setNameError(false); setUrl(""); setToken(""); setClientId(""); setClientSecret(""); setCommand(""); setEnvText(""); setKind("remote");
    setMethod("none"); setTestResult(null); setShowAdvanced(false); setShowForm(false); setShared(true);
    nameTouched.current = false; methodTouched.current = false;
  };

  const add = async () => {
    if (!canSubmit) return;
    // Name is the one field auto-fill can miss; instead of a dead Save button, point
    // the user at it on click.
    if (!slug) { setNameError(true); document.getElementById("connector-name")?.focus(); return; }
    setSaving(true);
    try {
      // Local (stdio) connectors are always admin-managed (system scope). A
      // remote connector is shared (system) when an admin keeps the toggle on,
      // otherwise private to the adder (user scope).
      const endpoint = isLocal || (isAdmin && shared) ? "/api/admin/mcp" : "/api/mcp";
      const res = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildBody()) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(t("added"));
        resetForm();
        await load();
        // OAuth connector → walk the user straight into sign-in. A full document
        // navigation, not router.push: the route answers with a redirect to the
        // provider's own origin, which client-side navigation cannot follow.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        if (data.authKind === "oauth" && data.id) window.location.href = `/api/mcp/oauth/start?serverId=${encodeURIComponent(data.id)}`;
      } else toast.error(t("addFailed"));
    } finally { setSaving(false); }
  };

  // Own user-scope connectors go through /api/mcp; shared (system/project) ones
  // are admin-managed via /api/admin/mcp. Delete/edit follow ownership.
  const endpointFor = (srv: Server) => (srv.scope === "user" ? "/api/mcp" : "/api/admin/mcp");
  const canManage = (srv: Server) => srv.scope === "user" || isAdmin;

  // Toggling is for everyone: own → its global flag, a non-admin on a shared
  // connector → a personal mute (/api/mcp), an admin on a shared one → the
  // global flag (/api/admin/mcp).
  const toggle = async (srv: Server, enabled: boolean) => {
    setServers((s) => s.map((x) => x.id === srv.id ? { ...x, enabled } : x));
    const endpoint = srv.scope === "user" || !isAdmin ? "/api/mcp" : "/api/admin/mcp";
    const res = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: srv.id, enabled }) });
    // Roll back only this connector's flag on failure — a whole-state snapshot
    // would clobber any other toggle that resolved while this request was in
    // flight (rapid toggling of different connectors).
    if (!res.ok) { setServers((s) => s.map((x) => x.id === srv.id ? { ...x, enabled: !enabled } : x)); toast.error(t("toggleFailed")); }
    else if (enabled) loadHealth();
  };

  const remove = async (srv: Server) => {
    const res = await fetch(`${endpointFor(srv)}?id=${encodeURIComponent(srv.id)}`, { method: "DELETE" });
    if (res.ok) { setServers((s) => s.filter((x) => x.id !== srv.id)); toast.success(t("deleted")); }
    else toast.error(t("deleteFailed"));
  };

  // Full document navigation, not router.push — the route redirects to the
  // provider's origin, which a client-side navigation cannot follow.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  const signIn = (id: string) => { window.location.href = `/api/mcp/oauth/start?serverId=${encodeURIComponent(id)}`; };

  const signOut = async (id: string) => {
    const res = await fetch(`/api/mcp/oauth?serverId=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) { toast.success(t("signedOut")); loadHealth(); }
    else toast.error(t("signOutFailed"));
  };

  const scopeLabel: Record<Server["scope"], string> = { system: t("scope.system"), user: t("scope.user"), project: t("scope.project") };

  // The name field — shown upfront for local connectors, but for remote ones only
  // after a URL is entered (it auto-fills from the URL, so asking first is noise).
  const nameField = (
    <div className="space-y-1">
      <Input
        id="connector-name"
        placeholder={t("namePlaceholder")}
        value={name}
        onChange={(e) => { setName(e.target.value); nameTouched.current = true; if (e.target.value.trim()) setNameError(false); }}
        aria-invalid={nameError}
      />
      {nameError ? (
        <p className="text-caption text-state-err">{t("nameRequired")}</p>
      ) : name.trim() && slug && slug !== name.trim() ? (
        <p className="text-caption text-muted-foreground">{t("nameHint", { slug })}</p>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-5">
      {chrome && (
        <>
          <div>
            <h2 className="text-body font-medium">{t("title")}</h2>
            <p className="text-meta text-muted-foreground">{t("subtitle")}</p>
          </div>
          <Separator />
        </>
      )}

      {!showForm && (
        <div className="flex justify-end">
          <Button variant="fill" size="dense" onClick={() => setShowForm(true)}><Plus />{t("add")}</Button>
        </div>
      )}

      {showForm && (
        <div className="space-y-3 rounded-card bg-card p-4 shadow-paper">
          {/* Remote (URL) vs Local (sandbox command) — local is admin-only. */}
          {isAdmin && (
            <Segmented
              as="radiogroup"
              label={t("kind.label")}
              size="dense"
              value={kind}
              onChange={(k) => { setKind(k); setTestResult(null); }}
              options={[
                { key: "remote", label: t("kind.remote") },
                { key: "local", label: t("kind.local") },
              ]}
            />
          )}

          {isLocal ? (
            <>
              <div className="space-y-1">
                <Input placeholder={t("commandPlaceholder")} value={command} onChange={(e) => setCommand(e.target.value)} className="font-mono" />
                <p className="text-caption text-muted-foreground">{t("commandHint")}</p>
              </div>
              {/* Name + env appear once a command is in — the name auto-fills from it. */}
              {command.trim() && <>
                {nameField}
                <div className="space-y-1">
                  <Textarea placeholder={t("envPlaceholder")} value={envText} onChange={(e) => setEnvText(e.target.value)} className="font-mono text-body md:text-caption" rows={3} />
                  <p className="text-caption text-muted-foreground">{t("envHint")}</p>
                </div>
              </>}
            </>
          ) : (
            <>
              <div className="space-y-1">
                <Input placeholder="https://mcp.example.com/mcp" value={url} onChange={(e) => { setUrl(e.target.value); setTestResult(null); }} />
                {inspecting && (
                  <p className="flex items-center gap-1 text-caption text-muted-foreground"><Loader2 className="size-3 animate-spin" />{t("inspecting")}</p>
                )}
              </div>

              {/* Name + auth method appear once a URL is in — both derive from it. */}
              {looksLikeUrl(url) && <>
              {nameField}

              {/* Auth method — auto-detected from the URL, user can override. */}
              <div className="space-y-2 pt-1">
                <label className="block text-caption text-muted-foreground">{t("method.label")}</label>
                <Segmented
                  as="radiogroup"
                  label={t("method.label")}
                  size="dense"
                  value={method}
                  onChange={(m) => { setMethod(m); methodTouched.current = true; setTestResult(null); }}
                  options={[
                    { key: "none", label: t("method.none") },
                    { key: "token", label: t("method.token") },
                    { key: "oauth", label: t("method.oauth") },
                  ]}
                />
              </div>

              {method === "none" && (
                <p className="text-caption text-muted-foreground">{t("method.noneHint")}</p>
              )}

              {method === "token" && (
                <div className="space-y-1">
                  <Input placeholder={t("tokenPlaceholder")} value={token} onChange={(e) => { setToken(e.target.value); setTestResult(null); }} type="password" />
                  <p className="text-caption text-muted-foreground">{t("tokenHint")}</p>
                </div>
              )}

              {method === "oauth" && (
                <div className="space-y-2">
                  <p className="text-caption text-muted-foreground">{t("method.oauthHint")}</p>
                  <button type="button" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)} className="flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
                    {showAdvanced ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}{t("advanced")}
                  </button>
                  {showAdvanced && (
                    <div className="space-y-2 rounded-chip bg-fill/40 p-3">
                      <p className="text-caption text-muted-foreground">{t("advancedHint")}</p>
                      <Input placeholder={t("clientIdPlaceholder")} value={clientId} onChange={(e) => setClientId(e.target.value)} />
                      <Input placeholder={t("clientSecretPlaceholder")} value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} type="password" />
                    </div>
                  )}
                </div>
              )}
              </>}
            </>
          )}

          {testResult && (
            <div className="rounded-chip bg-fill/50 px-3 py-2">
              {testResult.status === "ok"
                ? <span className="flex items-center gap-1 text-caption text-state-done"><CheckCircle2 className="size-3" />{t("testOk", { count: testResult.toolCount ?? 0 })}</span>
                : testResult.status === "needs_login"
                  ? <span className="flex items-center gap-1 text-caption text-state-need"><LogIn className="size-3" />{t("testOauth")}</span>
                  : testResult.status === "unauthorized"
                    ? <span className="flex items-center gap-1 text-caption text-state-need"><AlertTriangle className="size-3" />{t("health.unauthorized")}</span>
                    : <span className="flex items-center gap-1 text-caption text-state-err"><XCircle className="size-3" />{t("health.unreachable")}</span>}
            </div>
          )}

          {isAdmin && !isLocal && (
            <div className="flex items-center justify-between gap-3 rounded-chip bg-fill/40 px-3 py-2">
              <div className="min-w-0">
                <p className="text-meta font-medium">{t("shareWithUsers")}</p>
                <p className="text-caption text-muted-foreground">{t("shareWithUsersHint")}</p>
              </div>
              <Switch checked={shared} onCheckedChange={setShared} aria-label={t("shareWithUsers")} />
            </div>
          )}

          <div className="flex gap-2">
            <Button size="dense" onClick={add} disabled={saving || !canSubmit}>{saving && <Loader2 className="animate-spin" />}{!isLocal && method === "oauth" ? t("saveAndSignIn") : t("save")}</Button>
            {!isLocal && method === "token" && (
              <Button variant="fill" size="dense" onClick={test} disabled={testing || !looksLikeUrl(url)}>{testing && <Loader2 className="animate-spin" />}{t("test")}</Button>
            )}
            <Button variant="ghost" size="dense" onClick={resetForm}>{t("cancel")}</Button>
          </div>
        </div>
      )}

      {loading && <SettingsSkeleton rows={3} header={false} />}
      {!loading && servers.length === 0 && (
        <EmptyState card icon={Plug} title={t("empty")} hint={t("emptyHint")} />
      )}
      {!loading && servers.length > 0 && <Group>{servers.map((s) => {
        const h = health[s.id];
        const isOauth = s.authKind === "oauth";
        return (
          // Wraps instead of squeezing: on a phone the actions drop under the name.
          <div key={s.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-4">
            <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
              <ConnectorIcon />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-words text-body font-medium">{s.name}</span>
                  <Badge variant="neutral">{scopeLabel[s.scope]}</Badge>
                  {s.transport === "stdio" && <Badge variant="neutral">{t("localBadge")}</Badge>}
                  {/* Its plugin is gone, so this row does nothing at all — it is listed only
                      to be deleted. Said before anything else about the connector, because
                      every other line below (its URL, its health) invites reading it as a
                      connector that merely needs fixing. */}
                  {s.orphaned && (
                    <Badge variant="neutral" className="gap-1 border-border text-state-need">
                      <AlertTriangle className="size-3" />{t("orphaned")}
                    </Badge>
                  )}
                  {/* At-a-glance "this connector is broken" flag — the detail still
                      streams in the HealthLine below. Only for genuine failures
                      (can't reach / token rejected); needs_login has its own Sign in. */}
                  {!s.orphaned && s.enabled && (h?.status === "unreachable" || h?.status === "unauthorized") && (
                    <Badge variant="err" className="gap-1">
                      <AlertTriangle className="size-3" />{t("health.problem")}
                    </Badge>
                  )}
                </div>
                {s.orphaned && <p className="text-caption text-state-need">{t("orphanedHint")}</p>}
                {s.url && <p className="truncate text-caption text-muted-foreground">{s.url}</p>}
                {s.transport === "stdio" && <p className="truncate text-caption text-muted-foreground">{t("localRuns")}</p>}
                {/* No probe for an orphan: a health line would report on a connector nothing
                    can use, and "reachable" is the one answer that would mislead outright. */}
                {!s.orphaned && s.enabled && <HealthLine h={h} loading={healthLoading} t={t} />}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!s.orphaned && isOauth && s.enabled && (h?.status === "needs_login" || h?.status === "unauthorized") && (
                <Button size="dense" onClick={() => signIn(s.id)}><LogIn />{t("signIn")}</Button>
              )}
              {!s.orphaned && isOauth && s.enabled && h?.status === "ok" && (
                <Button variant="ghost" size="dense" className="text-muted-foreground" onClick={() => signOut(s.id)}>{t("signOut")}</Button>
              )}
              {/* Left in place but inert: the flag it writes is real, and nothing reads it for a
                  row whose owner is gone. A switch that appears to work and changes nothing is
                  worse than one that plainly cannot. Delete is the only action that applies. */}
              <Switch
                checked={s.enabled && !s.orphaned}
                disabled={s.orphaned}
                onCheckedChange={(v) => toggle(s, v)}
                aria-label={t("toggleAria", { name: s.name })}
              />
              {canManage(s) && (
                <Hint label={t("delete")}>
                  <Button variant="ghost" size="icon-dense" className="text-muted-foreground hover:text-state-err" aria-label={t("delete")} onClick={() => remove(s)}>
                    <Trash2 />
                  </Button>
                </Hint>
              )}
            </div>
          </div>
        );
      })}</Group>}
    </div>
  );
}
