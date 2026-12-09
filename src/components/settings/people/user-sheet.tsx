"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Trash2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { EffectBadge, StatusPill } from "@/components/ui/status-pill";
import { useIsMobile } from "@/hooks/use-mobile";
import { authClient } from "@/lib/auth-client";
import { explainPolicy } from "@/lib/governance/matcher";
import type { CapabilityType, PolicyInfo } from "@/lib/governance/types";
import { money, relTime, shortDate } from "./format";
import type { AdminUser, Tier, usePeople } from "./use-people";

type WindowKey = "h5" | "d7" | "m1";
type Detail = {
  windows: { window: WindowKey; used: number; limit: number | null; pct: number }[];
  completed: number;
  failed: number;
  topModels: { model: string; cost: number; calls: number }[];
  sessions: { id: string; createdAt: string | null; updatedAt: string | null; ipAddress: string | null; userAgent: string | null }[];
  workload: { chats: number; projects: number; lastChatAt: string | null };
};
type AuditEntry = { id: string; action: string; createdAt: string | null; actorName: string | null; detail: Record<string, unknown> };

const DEFAULT_TIER = "__default__";

/** One person's detail, policies and history, fetched when their sheet opens. */
function usePersonDetail(userId: string | null) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [policies, setPolicies] = useState<PolicyInfo[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const loadDetail = () =>
    fetch(`/api/admin/users?detail=${encodeURIComponent(userId!)}`).then((r) => (r.ok ? r.json() : null));
  useEffect(() => {
    if (!userId) return;
    setLoading(true);
    setDetail(null);
    Promise.all([
      fetch(`/api/admin/users?detail=${encodeURIComponent(userId)}`).then((r) => (r.ok ? r.json() : null)),
      fetch("/api/admin/policies").then((r) => (r.ok ? r.json() : { policies: [] })).catch(() => ({ policies: [] })),
      // This person's history, filtered in SQL.
      fetch(`/api/admin/audit?targetType=user&targetKey=${encodeURIComponent(userId)}&limit=50`)
        .then((r) => (r.ok ? r.json() : { entries: [] }))
        .catch(() => ({ entries: [] })),
    ])
      .then(([d, p, a]) => {
        setDetail(d);
        setPolicies(Array.isArray(p?.policies) ? p.policies : []);
        setAudit(a?.entries ?? []);
      })
      .finally(() => setLoading(false));
  }, [userId]);
  return { detail, policies, audit, loading, refresh: () => loadDetail().then((d) => d && setDetail(d)) };
}

/**
 * A person, as a sheet over the list: what they may do (role, spend tier, the
 * exceptions that apply to them), what they spent, and — folded, because it is for
 * incidents — their sessions and history. Suspending and removing sit at the foot.
 */
export function UserSheet({
  user,
  tiers,
  people,
  onClose,
}: {
  user: AdminUser | null;
  tiers: Tier[];
  people: ReturnType<typeof usePeople>;
  onClose: () => void;
}) {
  const t = useTranslations("settings.usersPage");
  const locale = useLocale();
  const mobile = useIsMobile();
  // Keep the last person while the sheet animates out.
  const [shown, setShown] = useState<AdminUser | null>(user);
  useEffect(() => {
    if (user) setShown(user);
  }, [user]);
  const { detail, policies, audit, loading, refresh } = usePersonDetail(user?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"suspend" | "remove" | null>(null);
  // Your own account cannot be suspended or removed from here (the server refuses
  // too): no foot actions at all, rather than buttons that only fail.
  const meId = authClient.useSession().data?.user?.id;
  if (!shown) return null;
  const self = shown.id === meId;

  const act = async (body: Record<string, unknown>, patch: Partial<AdminUser>, ok: string) => {
    setBusy(true);
    const done = await people.mutate(shown.id, body, patch, ok);
    setBusy(false);
    return done;
  };
  const exceptions = policies.filter((p) => p.scope === "user" && p.userId === shown.id);
  const visible = policies.filter((p) => p.scope === "system" || (p.scope === "user" && p.userId === shown.id));
  const tierValue = shown.tierId && tiers.some((x) => x.id === shown.tierId) ? shown.tierId : DEFAULT_TIER;
  // "Follow the default" and the tier that is the default by name are two different
  // choices: the first moves when the default changes. Naming which one it follows
  // now is what tells them apart.
  const defaultName = tiers.find((x) => x.isDefault)?.name;
  const defaultLabel = defaultName ? t("defaultTierNamed", { name: defaultName }) : t("defaultTier");
  const tierLabel = (x: Tier) => (x.isDefault ? t("tierIsDefault", { name: x.name }) : x.name);
  const windowLabel: Record<WindowKey, string> = { h5: t("window5h"), d7: t("window7d"), m1: t("windowMonth") };
  const meta = [
    shown.lastActivityAt ? t("activePrefix", { when: relTime(locale, shown.lastActivityAt) }) : t("never"),
    shown.createdAt ? `${t("joinedLabel")}: ${shortDate(locale, shown.createdAt)}` : null,
    shown.telegramConnected ? "Telegram" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Sheet open={!!user} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side={mobile ? "bottom" : "right"} showCloseButton className="bg-background md:w-[min(32rem,calc(100dvw-1rem))]">
        <SheetHeader className="pt-5 pr-16 md:px-5">
          <SheetTitle className="truncate">{shown.name || shown.email}</SheetTitle>
          <SheetDescription className="text-pretty break-words">{[shown.email, meta].join(" · ")}</SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-3 pt-2 pb-4 md:px-4">
          <Section title={t("accessTitle")}>
            <Group>
              <SettingRow title={t("drawerStatus")} control={<StatusPill state={statusState(shown.status)}>{t(`statuses.${shown.status}`)}</StatusPill>} />
              <SettingRow
                title={t("colRole")}
                control={
                  <Select
                    value={shown.role}
                    onValueChange={(v) => v && v !== shown.role && act({ role: v }, { role: v as string }, t("roleUpdated"))}
                    disabled={busy}
                    items={{ admin: t("roles.admin"), user: t("roles.user"), viewer: t("roles.viewer") }}
                  >
                    <SelectTrigger className="w-44" aria-label={t("changeRole")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["admin", "user", "viewer"] as const).map((r) => (
                        <SelectItem key={r} value={r}>
                          {t(`roles.${r}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                }
              />
              <SettingRow
                title={t("tierLabel")}
                // One tier: there is nothing to choose, so it says what applies.
                hint={tiers.length < 2 ? t("defaultTier") : undefined}
                control={
                  tiers.length >= 2 && (
                    <Select
                      value={tierValue}
                      onValueChange={(v) => {
                        if (!v || v === tierValue) return;
                        const tierId = v === DEFAULT_TIER ? null : (v as string);
                        act({ tierId }, { tierId }, t("tierUpdated"));
                      }}
                      disabled={busy}
                      items={Object.fromEntries([[DEFAULT_TIER, defaultLabel], ...tiers.map((x) => [x.id, tierLabel(x)])])}
                    >
                      <SelectTrigger className="w-52" aria-label={t("tierLabel")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_TIER}>{defaultLabel}</SelectItem>
                        {tiers.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {tierLabel(x)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )
                }
              />
              {/* Counted, never titled: an admin may not read someone else's conversations. */}
              {detail && detail.workload.chats > 0 && (
                <SettingRow title={t("workloadLabel")} control={<Value>{t("workloadValue", { chats: detail.workload.chats, projects: detail.workload.projects })}</Value>} />
              )}
              {exceptions.length === 0 ? (
                <SettingRow title={t("exceptionsTitle")} hint={t("noExceptions")} />
              ) : (
                exceptions.map((ex) => {
                  const win = explainPolicy(visible, ex.capabilityType as CapabilityType, ex.capabilityKey);
                  const effect = win?.effect ?? ex.effect;
                  return (
                    <SettingRow
                      key={ex.id}
                      title={ex.capabilityKey}
                      hint={`${t(`capType.${ex.capabilityType}`)} · ${t(`scopeWon.${win?.scope ?? "user"}`)}`}
                      control={<EffectBadge effect={effect} label={t(`effects.${effect}`)} />}
                    />
                  );
                })
              )}
            </Group>
          </Section>

          <Section title={t("usageTitle")} footnote={t("spendHint")}>
            {loading && !detail ? (
              <Skeleton className="h-40 rounded-card" />
            ) : detail ? (
              <Group>
                {detail.windows.map((w) => (
                  <SettingRow
                    key={w.window}
                    title={windowLabel[w.window]}
                    control={
                      <Value className={w.used === 0 ? "text-muted-foreground" : undefined}>
                        {money(locale, w.used)}
                        {w.limit != null && ` / ${money(locale, w.limit)}`}
                      </Value>
                    }
                  >
                    {w.limit != null && <Meter pct={w.pct} />}
                  </SettingRow>
                ))}
                <SettingRow title={t("turnsCompleted")} control={<Value>{detail.completed}</Value>} />
                <SettingRow
                  title={t("turnsFailed")}
                  control={detail.failed > 0 ? <StatusPill state="need">{detail.failed}</StatusPill> : <Value>0</Value>}
                />
                {detail.topModels.map((m) => (
                  <SettingRow key={m.model} title={m.model} control={<Value>{money(locale, m.cost)}</Value>} />
                ))}
              </Group>
            ) : (
              <p className="px-4 text-meta text-muted-foreground">{t("detailUnavailable")}</p>
            )}
            <Link href={`/admin/spending?userId=${encodeURIComponent(shown.id)}`} className={buttonVariants({ variant: "fill", size: "dense", className: "mt-2 self-start" })}>
              {t("openUsage")}
            </Link>
          </Section>

          <Collapsible>
            <CollapsibleTrigger className={buttonVariants({ variant: "ghost", size: "dense", className: "[&[data-panel-open]>svg]:rotate-90" })}>
              <ChevronRight className="transition-transform" />
              {t("securityTitle")}
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-4 pt-3">
              <Group>
                {detail?.sessions.length ? (
                  detail.sessions.map((s) => (
                    <SettingRow
                      key={s.id}
                      title={[s.ipAddress, uaSummary(s.userAgent)].filter(Boolean).join(" · ") || t("sessionUnknown")}
                      hint={`${t("sessionSeen", { when: relTime(locale, s.updatedAt) })} · ${shortDate(locale, s.createdAt)}`}
                    />
                  ))
                ) : (
                  <SettingRow title={t("noSessions")} />
                )}
                {!!detail?.sessions.length && (
                  <div className="py-3">
                    <Button
                      variant="fill"
                      size="dense"
                      disabled={busy}
                      onClick={async () => (await act({ revokeSessions: true }, {}, t("sessionsRevoked"))) && refresh()}
                    >
                      {t("revokeAll")}
                    </Button>
                  </div>
                )}
              </Group>
              {audit.length > 0 && (
                <Section title={t("historyTitle")}>
                  <Group>
                    {audit.slice(0, 8).map((e) => (
                      <SettingRow
                        key={e.id}
                        title={historyLabel(e.action, e.detail, t)}
                        hint={[e.actorName, shortDate(locale, e.createdAt)].filter(Boolean).join(" · ")}
                      />
                    ))}
                  </Group>
                </Section>
              )}
            </CollapsibleContent>
          </Collapsible>
        </div>

        {!self && (
          <div className="flex flex-wrap gap-2 px-4 pt-2 pb-2 md:pb-4">
            {shown.status === "suspended" ? (
              <Button variant="fill" disabled={busy} onClick={() => act({ status: "active" }, { status: "active" }, t("reactivated"))}>
                {t("reactivate")}
              </Button>
            ) : (
              <Button variant="fill" disabled={busy} onClick={() => setConfirm("suspend")}>
                {t("suspend")}
              </Button>
            )}
            <Button variant="ghost" className="ml-auto text-state-err" disabled={busy} onClick={() => setConfirm("remove")}>
              <Trash2 />
              {t("remove")}
            </Button>
          </div>
        )}

        <ConfirmDialog
          open={confirm === "suspend"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t("suspendTitle", { name: shown.name || shown.email })}
          description={t("suspendWarn")}
          confirmLabel={t("suspend")}
          onConfirm={() => act({ status: "suspended" }, { status: "suspended" }, t("suspended"))}
        />
        <ConfirmDialog
          open={confirm === "remove"}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t("removeTitle", { name: shown.name || shown.email })}
          description={t("removeWarn")}
          confirmLabel={t("remove")}
          destructive
          onConfirm={async () => (await people.remove(shown.id)) && onClose()}
        />
      </SheetContent>
    </Sheet>
  );
}

export function statusState(status: string) {
  return status === "active" ? "done" : status === "pending" ? "need" : status === "suspended" ? "err" : "neutral";
}

/** A thin share-of-limit bar under a spend row. */
function Meter({ pct }: { pct: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-fill" role="presentation">
      <div className={pct >= 80 ? "h-full rounded-full bg-state-need" : "h-full rounded-full bg-state-work"} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}

function historyLabel(action: string, detail: Record<string, unknown>, t: ReturnType<typeof useTranslations>): string {
  if (action === "user.suspend") return t("hSuspended");
  if (action === "user.reactivate") return t("hReactivated");
  if (action === "user.sessions_revoke") return t("hSessionsRevoked");
  if (action === "user.tier_change" || action === "billing.update") return t("hTierChanged");
  if (action === "user.role_change") return t("hRoleChanged");
  if (action === "user.remove") return t("hRemoved");
  if (action === "user.status_change") {
    // Older rows predate the dedicated suspend/reactivate actions.
    if (detail?.event === "sessions_revoked") return t("hSessionsRevoked");
    const s = detail?.status;
    return s === "suspended" ? t("hSuspended") : s === "active" ? t("hReactivated") : s === "pending" ? t("hSetPending") : t("hStatusChanged");
  }
  return action;
}

/** "Chrome · macOS" from a user agent — enough to recognise a device. */
function uaSummary(ua: string | null): string {
  if (!ua) return "";
  const browser = /Edg/.test(ua) ? "Edge" : /Chrome/.test(ua) ? "Chrome" : /Firefox/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /(iPhone|iPad)/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return [browser, os].filter(Boolean).join(" · ");
}
