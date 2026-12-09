"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { toast } from "sonner";
import { Shield, ShieldCheck, Eye, Users, Search, UserCheck, UserX, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { EmptyState } from "@/components/ui/empty-state";
import { ShowMore, useShowMore } from "@/components/settings/show-more";
import { UserDialog, type AdminUser, type Tier } from "./user-dialog";
import { money, relTime } from "./format";

const roleConfig = {
  admin: { icon: ShieldCheck, variant: "solid" as const },
  user: { icon: Shield, variant: "neutral" as const },
  viewer: { icon: Eye, variant: "neutral" as const },
};

export function PeopleTab({ initialUserId }: { initialUserId?: string | null }) {
  const t = useTranslations("settings.usersPage");
  const locale = useLocale();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "user" | "viewer">("all");
  const [openId, setOpenId] = useState<string | null>(initialUserId ?? null);

  const load = useCallback(() =>
    fetch("/api/admin/users")
      .then((r) => {
        if (r.status === 403) throw new Error("forbidden");
        if (!r.ok) throw new Error("load");
        return r.json();
      })
      .then((data) => { setUsers(data.users ?? []); setTiers(data.tiers ?? []); })
      // Inline only: a load failure has to keep saying so, and a toast that says
      // the same thing three seconds longer just reports one fault twice.
      .catch((e) => setError(e.message === "forbidden" ? t("adminRequired") : t("loadError")))
      .finally(() => setLoading(false)), [t]);

  useEffect(() => { load(); }, [load]);

  const patchUser = useCallback((id: string, patch: Partial<AdminUser>) =>
    setUsers((prev) => prev.map((u) => (u.id === id ? { ...u, ...patch } : u))), []);

  const approve = async (userId: string) => {
    setUpdating(userId);
    const res = await fetch("/api/admin/users", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, status: "active" }),
    });
    setUpdating(null);
    if (res.ok) { toast.success(t("approved")); patchUser(userId, { status: "active" }); }
    else toast.error(t("actionFailed"));
  };

  const reject = async (userId: string) => {
    setUpdating(userId);
    const res = await fetch(`/api/admin/users?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
    setUpdating(null);
    if (res.ok) { toast.success(t("removed")); setUsers((p) => p.filter((u) => u.id !== userId)); }
    else toast.error(t("actionFailed"));
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) => (u.name || "").toLowerCase().includes(q) || (u.email || "").toLowerCase().includes(q));
  }, [users, query]);

  const pending = filtered.filter((u) => u.status === "pending");
  const active = filtered
    .filter((u) => u.status !== "pending")
    .filter((u) => roleFilter === "all" || u.role === roleFilter);
  // A search field over a list you can take in at a glance is a control with
  // nothing to do, so both thresholds stay — but search now arrives before the
  // list outgrows a screen, rather than at the same moment the role filters do.
  const showSearch = users.length > 5;
  const showFilters = users.length > 6;
  // Long member lists render in pages; the count restarts whenever the search or
  // the role filter changes what "the list" even means.
  const activePage = useShowMore(active, `${query}|${roleFilter}`);

  // Effective month cap for the budget bar: the user's assigned tier, else the
  // instance default tier. null → no cap → plain spend, no bar.
  const monthCapFor = (u: AdminUser): number | null => {
    const tier = tiers.find((x) => x.id === u.tierId) ?? tiers.find((x) => x.isDefault);
    const raw = tier?.limitMonth;
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  if (loading) return <SettingsSkeleton rows={4} wide header={false} />;

  const openUser = users.find((u) => u.id === openId) ?? null;

  return (
    <div className="space-y-6">
      {/* The page title lives on the host page now (see users/page.tsx); this tab
          keeps only the search field that belongs beside the list. */}
      <div className="flex items-start justify-end gap-4">
        {showSearch && (
          <div className="relative w-48 shrink-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} className="pl-8" />
          </div>
        )}
      </div>

      {showFilters && (
        <Segmented
          value={roleFilter}
          onChange={setRoleFilter}
          size="dense"
          options={[
            { key: "all", label: t("filterAll") },
            { key: "admin", label: t("roles.admin") },
            { key: "user", label: t("roles.user") },
            { key: "viewer", label: t("roles.viewer") },
          ]}
        />
      )}

      {error && <SettingsError message={error} />}

      {/* Awaiting approval — the thing that needs an admin's action, up top. */}
      {pending.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-meta font-medium">
            <Clock className="size-4 text-state-need" />
            {t("pendingTitle")}
            <Badge variant="neutral" className="text-caption">{pending.length}</Badge>
          </div>
          <div className="overflow-hidden rounded-card bg-state-need-surface divide-y divide-state-need/15">
            {pending.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="break-words text-body font-medium">{u.name || u.email}</p>
                  <p className="break-all text-meta text-muted-foreground">{u.email}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button size="default" onClick={() => approve(u.id)} disabled={updating === u.id}>
                    <UserCheck />{t("approve")}
                  </Button>
                  {/* Reject deletes the account outright (same endpoint as Remove in
                      the drawer), so it asks first — a misplaced click here used to
                      be unrecoverable. */}
                  <AlertDialog>
                    <AlertDialogTrigger
                      render={
                        <Button variant="ghost" size="default" className="text-muted-foreground hover:text-state-err" disabled={updating === u.id}>
                          <UserX />{t("reject")}
                        </Button>
                      }
                    />
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t("rejectTitle", { name: u.name || u.email })}</AlertDialogTitle>
                        <AlertDialogDescription>{t("rejectWarn")}</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                        <AlertDialogAction variant="danger" onClick={() => reject(u.id)}>
                          {t("reject")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active members — five zones: person · access · usage · budget · status.
          An empty list replaces the table rather than sitting inside it: a header
          row over nothing reads as "the data failed to load". */}
      {active.length === 0 ? (
        query
          ? <EmptyState card icon={Search} title={t("noMatches")} hint={t("noMatchesHint")} />
          : <EmptyState card icon={Users} title={t("empty")} hint={t("emptyHint")} />
      ) : (
      <div className="rounded-card bg-card px-4 pb-2 shadow-paper">
        <div className="hidden grid-cols-[1fr_9rem_5rem_9rem_6rem] items-center gap-4 border-b py-2.5 text-meta text-muted-foreground sm:grid">
          <span>{t("colUser")}</span>
          <span>{t("colAccess")}</span>
          <span className="text-right whitespace-nowrap">{t("colUsage")}</span>
          <span>{t("colBudget")}</span>
          <span>{t("colStatus")}</span>
        </div>
        {activePage.visible.map((user) => {
          const cfg = roleConfig[user.role as keyof typeof roleConfig] || roleConfig.user;
          const Icon = cfg.icon;
          const cap = monthCapFor(user);
          const pct = cap && cap > 0 ? Math.min(999, Math.round((user.cost30d / cap) * 100)) : 0;
          return (
            <div
              key={user.id}
              role="button"
              tabIndex={0}
              onClick={() => setOpenId(user.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpenId(user.id); } }}
              aria-label={t("openDetails", { name: user.name || user.email })}
              className="-mx-2 grid cursor-pointer grid-cols-[1fr_auto] items-center gap-4 rounded-row px-2 py-3 text-left outline-none transition-micro hover:bg-fill focus-visible:bg-fill sm:grid-cols-[1fr_9rem_5rem_9rem_6rem] [&+&]:border-t"
            >
              {/* person */}
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="truncate text-body">{user.name || user.email}</p>
                  <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
                    {user.email}
                    {user.lastActivityAt ? ` · ${t("activePrefix", { when: relTime(locale, user.lastActivityAt) })}` : ""}
                  </p>
                </div>
              </div>
              {/* access */}
              <div className="hidden items-center gap-1.5 sm:flex">
                <Badge variant={cfg.variant} className="text-caption">{t(`roles.${user.role}`)}</Badge>
                {user.exceptionsCount > 0 && (
                  <span className="text-caption text-muted-foreground">{t("exceptionsChip", { count: user.exceptionsCount })}</span>
                )}
              </div>
              {/* usage */}
              <span className="hidden text-right text-meta tabular-nums sm:block">
                {user.turns30d > 0 ? user.turns30d : <span className="text-muted-foreground">—</span>}
              </span>
              {/* budget */}
              <div className="hidden min-w-0 sm:block">
                {cap != null ? (
                  <div className="space-y-1">
                    <div className="text-caption tabular-nums text-muted-foreground">{money(locale, user.cost30d)} / {money(locale, cap)}</div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-fill">
                      <div className={`h-full rounded-full ${pct >= 80 ? "bg-state-need" : "bg-primary/70"}`} style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                ) : (
                  <span className="text-meta tabular-nums">{user.cost30d > 0 ? money(locale, user.cost30d) : <span className="text-muted-foreground">—</span>}</span>
                )}
              </div>
              {/* status */}
              <div>
                <Badge
                  variant={user.status === "active" ? "neutral" : user.status === "suspended" ? "err" : "neutral"}
                  className="text-caption"
                >
                  {t(`statuses.${user.status}`)}
                </Badge>
              </div>
            </div>
          );
        })}
      </div>
      )}

      <ShowMore shown={activePage.visible.length} total={activePage.total} onMore={activePage.more} />

      <p className="text-meta leading-relaxed text-muted-foreground">{t("spendHint")}</p>

      <UserDialog
        user={openUser}
        tiers={tiers}
        onPatch={patchUser}
        onRemoved={(id) => setUsers((p) => p.filter((u) => u.id !== id))}
        onClose={() => {
          setOpenId(null);
          // Drop the deep-link param on close, or a reload reopens a panel the
          // admin has already dismissed. replaceState, not the router: this is
          // tidying the address, not a navigation worth a history entry.
          const url = new URL(window.location.href);
          if (url.searchParams.has("user")) {
            url.searchParams.delete("user");
            window.history.replaceState(null, "", url);
          }
        }}
      />
    </div>
  );
}
