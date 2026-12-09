"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronRight, LogIn, LogOut, Plug, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, phoneSheet } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Row, RowText } from "@/components/ui/row";
import { Segmented } from "@/components/ui/segmented";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { SettingsSkeleton } from "@/components/settings/shell";
import { KNOWN_CONNECTORS, looksLikeUrl } from "./connector-form";
import { RowMenu } from "./row-menu";
import { useConnectorForm, useConnectors, type Health, type Mode, type Server } from "./use-connectors";

type T = ReturnType<typeof useTranslations>;

/** One line about a connector's connection, in words. */
function healthText(h: Health | undefined, checking: boolean, t: T): string | null {
  if (!h) return checking ? t("health.checking") : null;
  if (h.status === "ok") return t("health.ok", { count: h.toolCount ?? 0 });
  if (h.status === "needs_login") return t("health.needsLogin");
  return h.status === "unauthorized" ? t("health.unauthorized") : t("health.unreachable");
}

/**
 * Connectors: other tools the assistant can use. In the admin window the shared ones are
 * the org's to switch and delete; in a person's own settings a shared one can only be muted
 * for themselves.
 */
export function ConnectorsSection({ mode, title, description }: { mode: Mode; title?: string; description?: string }) {
  const t = useTranslations("settings.connectors");
  const tRow = useTranslations("settings.skills");
  const c = useConnectors(mode);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Server | null>(null);

  const scope: Record<Server["scope"], string> = { system: t("scope.system"), user: t("scope.user"), project: t("scope.project") };

  return (
    <Section
      title={title}
      description={description}
      action={
        <Button variant="fill" size="dense" onClick={() => setAdding(true)}>
          <Plus />
          {t("add")}
        </Button>
      }
    >
      {c.loading ? (
        <SettingsSkeleton rows={2} header={false} />
      ) : c.servers.length === 0 ? (
        <EmptyState card icon={Plug} title={t("empty")} hint={t("emptyHint")} />
      ) : (
        <Group>
          {c.servers.map((s) => {
            const h = c.health[s.id];
            const live = s.enabled && !s.orphaned;
            const oauth = s.authKind === "oauth" && live;
            const needsLogin = oauth && (h?.status === "needs_login" || h?.status === "unauthorized");
            const broken = live && (h?.status === "unreachable" || h?.status === "unauthorized");
            return (
              <SettingRow
                key={s.id}
                title={s.name}
                hint={
                  <span title={h?.detail}>
                    {[scope[s.scope], s.transport === "stdio" && t("localRuns"), live && healthText(h, c.checking, t)].filter(Boolean).join(" · ")}
                  </span>
                }
                warning={s.orphaned ? t("orphanedHint") : broken && !needsLogin ? t("health.problem") : undefined}
                control={
                  <div className="flex items-center gap-1">
                    {needsLogin && (
                      <Button size="dense" onClick={() => c.signIn(s)} className="mr-2">
                        <LogIn />
                        {t("signIn")}
                      </Button>
                    )}
                    {/* Inert for an orphan: the flag is real and nothing reads it. */}
                    <Switch checked={live} disabled={s.orphaned} onCheckedChange={(v) => c.toggle(s, v)} aria-label={t("toggleAria", { name: s.name })} />
                    <RowMenu
                      label={tRow("rowMenu", { name: s.name })}
                      title={s.name}
                      items={[
                        { key: "out", icon: <LogOut />, label: t("signOut"), onSelect: () => c.signOut(s), hidden: !oauth || h?.status !== "ok" },
                        { key: "del", icon: <Trash2 />, label: t("delete"), variant: "destructive", onSelect: () => setRemoving(s), hidden: !c.canDelete(s) },
                      ]}
                    />
                  </div>
                }
              />
            );
          })}
        </Group>
      )}
      <AddConnectorDialog open={adding} onOpenChange={setAdding} canShare={mode === "admin"} onAdded={c.reload} />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => removing && c.remove(removing)}
        title={tRow("deleteTitle", { name: removing?.name ?? "" })}
        description={tRow("deleteWarn")}
        confirmLabel={t("delete")}
      />
    </Section>
  );
}

/** What the probe said about the address, as a state pill. */
function ProbeLine({ h, t }: { h: Health; t: T }) {
  if (h.status === "ok") return <StatusPill state="done">{t("testOk", { count: h.toolCount ?? 0 })}</StatusPill>;
  if (h.status === "needs_login") return <p className="text-meta text-muted-foreground">{t("testOauth")}</p>;
  return <StatusPill state={h.status === "unauthorized" ? "need" : "err"}>{t(h.status === "unauthorized" ? "health.unauthorized" : "health.unreachable")}</StatusPill>;
}

function AddConnectorDialog({ open, onOpenChange, canShare, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; canShare: boolean; onAdded: () => Promise<void> }) {
  const t = useTranslations("settings.connectors");
  const f = useConnectorForm({ canShare, onAdded });
  const { draft, set } = f;
  const local = draft.kind === "local";
  // The name, and for a remote one the sign-in method, follow from the address — so they
  // are asked for only once there is an address to follow from.
  const known = local ? !!draft.command.trim() : looksLikeUrl(draft.url);
  // Catalogue first: the raw address (and, for an admin, a local command) sits behind
  // "Another server", for whoever has one.
  const [other, setOther] = useState(false);
  const picking = !other && !draft.url;
  const close = () => {
    f.reset();
    setOther(false);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent className={phoneSheet}>
        <DialogHeader>
          <DialogTitle>{t("add")}</DialogTitle>
          <DialogDescription>{t("subtitle")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await f.submit()) onOpenChange(false);
          }}
        >
          {picking && (
            <div className="-mx-2 flex flex-col">
              {KNOWN_CONNECTORS.map((k) => (
                <Row key={k.key} type="button" size="tall" onClick={() => set({ url: k.url, name: k.name })}>
                  <RowText title={k.name} sub={t(`known.${k.key}`)} />
                  <ChevronRight className="text-faint" />
                </Row>
              ))}
              <Row type="button" size="tall" onClick={() => setOther(true)}>
                <RowText title={t("known.other")} sub={t("known.otherHint")} />
                <ChevronRight className="text-faint" />
              </Row>
            </div>
          )}
          {!picking && canShare && (
            <Segmented
              as="radiogroup"
              label={t("kind.label")}
              value={draft.kind}
              onChange={(kind) => set({ kind })}
              options={[
                { key: "remote", label: t("kind.remote") },
                { key: "local", label: t("kind.local") },
              ]}
            />
          )}
          {picking ? null : local ? (
            <Input autoFocus aria-label={t("kind.local")} placeholder={t("commandPlaceholder")} value={draft.command} onChange={(e) => set({ command: e.target.value })} className="font-mono" />
          ) : (
            <Input autoFocus type="url" aria-label={t("kind.remote")} placeholder="https://mcp.example.com/mcp" value={draft.url} onChange={(e) => set({ url: e.target.value })} />
          )}
          {(local || f.probing) && <p className="-mt-1 px-1 text-caption text-muted-foreground">{local ? t("commandHint") : t("inspecting")}</p>}
          {known && (
            <>
              <Input
                aria-label={t("namePlaceholder")}
                placeholder={t("namePlaceholder")}
                value={draft.name}
                aria-invalid={f.nameError}
                onChange={(e) => set({ name: e.target.value })}
              />
              {f.nameError ? (
                <p className="-mt-1 px-1 text-caption text-state-err">{t("nameRequired")}</p>
              ) : f.slug && f.slug !== draft.name.trim() ? (
                <p className="-mt-1 px-1 text-caption text-muted-foreground">{t("nameHint", { slug: f.slug })}</p>
              ) : null}
            </>
          )}
          {known && local && (
            <>
              <Textarea aria-label={t("envHint")} placeholder={t("envPlaceholder")} value={draft.env} onChange={(e) => set({ env: e.target.value })} className="font-mono" />
              <p className="-mt-1 px-1 text-caption text-muted-foreground">{t("envHint")}</p>
            </>
          )}
          {known && !local && (
            <>
              <Segmented
                as="radiogroup"
                label={t("method.label")}
                value={draft.method}
                onChange={(method) => set({ method })}
                options={[
                  { key: "none", label: t("method.none") },
                  { key: "token", label: t("method.token") },
                  { key: "oauth", label: t("method.oauth") },
                ]}
              />
              {draft.method === "none" && <p className="px-1 text-caption text-muted-foreground">{t("method.noneHint")}</p>}
              {draft.method === "token" && (
                <>
                  <Input type="password" autoComplete="off" aria-label={t("tokenPlaceholder")} placeholder={t("tokenPlaceholder")} value={draft.token} onChange={(e) => set({ token: e.target.value })} />
                  <p className="-mt-1 px-1 text-caption text-muted-foreground">{t("tokenHint")}</p>
                </>
              )}
              {draft.method === "oauth" && (
                <Collapsible className="flex flex-col gap-2">
                  <p className="px-1 text-caption text-muted-foreground">{t("method.oauthHint")}</p>
                  <CollapsibleTrigger render={<Button type="button" variant="ghost" size="dense" className="self-start [&[data-panel-open]>svg]:rotate-180" />}>
                    {t("advanced")}
                    <ChevronDown className="transition-transform" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="flex flex-col gap-2">
                    <p className="px-1 text-caption text-muted-foreground">{t("advancedHint")}</p>
                    <Input aria-label={t("clientIdPlaceholder")} placeholder={t("clientIdPlaceholder")} value={draft.clientId} onChange={(e) => set({ clientId: e.target.value })} />
                    <Input type="password" autoComplete="off" aria-label={t("clientSecretPlaceholder")} placeholder={t("clientSecretPlaceholder")} value={draft.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} />
                  </CollapsibleContent>
                </Collapsible>
              )}
            </>
          )}
          {f.probe && !local && <ProbeLine h={f.probe} t={t} />}
          {canShare && !local && (
            <Group>
              <SettingRow
                title={t("shareWithUsers")}
                hint={t("shareWithUsersHint")}
                onLabelClick={() => f.setShared(!f.shared)}
                control={<Switch checked={f.shared} onCheckedChange={f.setShared} aria-label={t("shareWithUsers")} />}
              />
            </Group>
          )}
          <DialogFooter>
            <Button type="button" variant="fill" onClick={close}>
              {t("cancel")}
            </Button>
            {!local && draft.method === "token" && (
              <Button type="button" variant="fill" onClick={f.test} disabled={f.probing || !looksLikeUrl(draft.url)}>
                {t("test")}
              </Button>
            )}
            {!picking && (
              <Button type="submit" disabled={f.saving || !f.ready}>
                {!local && draft.method === "oauth" ? t("saveAndSignIn") : t("save")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
