"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Link2, Search, UserCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Row, RowText } from "@/components/ui/row";
import { Segmented } from "@/components/ui/segmented";
import { StatusPill } from "@/components/ui/status-pill";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { ShowMore, useShowMore } from "@/components/settings/show-more";
import { money, relTime } from "@/components/settings/people/format";
import { SignInSection } from "@/components/settings/people/signin";
import { useAuthConfig } from "@/components/settings/people/use-auth-config";
import { usePeople, type AdminUser } from "@/components/settings/people/use-people";
import { statusState, UserSheet } from "@/components/settings/people/user-sheet";
import { copyToClipboard } from "@/lib/clipboard";

type RoleFilter = "all" | "admin" | "user" | "viewer";

/**
 * People: who is waiting to get in, who is in (a row each, with what they spent this
 * month as a value), and how anyone gets in at all. A person opens as a sheet.
 * `?user=<id>` opens one straight away — how Spending hands a spender over.
 */
export default function PeopleSection() {
  const t = useTranslations("settings.usersPage");
  const tp = useTranslations("settings.people");
  const locale = useLocale();
  const people = usePeople();
  const auth = useAuthConfig();
  const [openId, setOpenId] = useState<string | null>(useSearchParams().get("user"));
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<RoleFilter>("all");
  const [rejecting, setRejecting] = useState<AdminUser | null>(null);

  const { users } = people;
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? users.filter((u) => `${u.name ?? ""} ${u.email ?? ""}`.toLowerCase().includes(q)) : users;
  }, [users, query]);
  const pending = matches.filter((u) => u.status === "pending");
  const members = matches.filter((u) => u.status !== "pending" && (role === "all" || u.role === role));
  const page = useShowMore(members, `${query}|${role}`);

  if (people.loading) return <SettingsSkeleton rows={4} header={false} />;

  const mode = auth.config?.registrationMode;
  const invite = async () => {
    if (await copyToClipboard(`${window.location.origin}/register`)) toast.success(tp("inviteCopied"));
  };
  const close = () => {
    setOpenId(null);
    // Tidy the address so a reload does not reopen a sheet already dismissed.
    const url = new URL(window.location.href);
    if (url.searchParams.has("user")) {
      url.searchParams.delete("user");
      window.history.replaceState(null, "", url);
    }
  };

  return (
    <>
      {people.error && <SettingsError message={people.error} />}

      {pending.length > 0 && (
        <Section title={t("pendingTitle")} description={tp("pendingDesc", { count: pending.length })}>
          <Group>
            {pending.map((u) => (
              <SettingRow
                key={u.id}
                title={u.name || u.email}
                hint={u.name ? u.email : undefined}
                leading={<span aria-hidden className="size-2.5 shrink-0 rounded-full bg-state-need" />}
                control={
                  <div className="flex gap-1">
                    <Button size="dense" onClick={() => people.mutate(u.id, { status: "active" }, { status: "active" }, t("approved"))}>
                      <UserCheck />
                      {t("approve")}
                    </Button>
                    <Button size="dense" variant="ghost" onClick={() => setRejecting(u)}>
                      {t("reject")}
                    </Button>
                  </div>
                }
              />
            ))}
          </Group>
        </Section>
      )}

      <Section
        title={tp("membersTitle")}
        description={tp("membersDesc", { count: users.filter((u) => u.status !== "pending").length })}
        action={
          mode && mode !== "closed" ? (
            <Button variant="fill" size="dense" onClick={invite}>
              <Link2 />
              {tp("invite")}
            </Button>
          ) : undefined
        }
      >
        {users.length > 5 && (
          <div className="flex flex-wrap items-center gap-3 pb-2.5">
            <div className="relative min-w-48 flex-1">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-4 size-4.5 -translate-y-1/2 text-faint" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} aria-label={t("searchPlaceholder")} className="pl-11" />
            </div>
            {users.length > 6 && (
              <Segmented
                value={role}
                onChange={setRole}
                as="radiogroup"
                label={t("colRole")}
                options={[
                  { key: "all", label: t("filterAll") },
                  { key: "admin", label: t("roles.admin") },
                  { key: "user", label: t("roles.user") },
                  { key: "viewer", label: t("roles.viewer") },
                ]}
              />
            )}
          </div>
        )}
        {members.length === 0 ? (
          query ? (
            <EmptyState card icon={Search} title={t("noMatches")} hint={t("noMatchesHint")} />
          ) : (
            <EmptyState card icon={Users} title={t("empty")} hint={t("emptyHint")} />
          )
        ) : (
          <Card className="flex flex-col p-1.5">
            {page.visible.map((u) => {
              const cap = people.monthCap(u);
              return (
                <Row key={u.id} size="tall" onClick={() => setOpenId(u.id)} aria-label={t("openDetails", { name: u.name || u.email })}>
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-fill text-meta font-semibold uppercase">
                    {(u.name || u.email).trim().charAt(0)}
                  </span>
                  <RowText
                    title={u.name || u.email}
                    sub={[t(`roles.${u.role}`), u.lastActivityAt ? t("activePrefix", { when: relTime(locale, u.lastActivityAt) }) : u.email]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                  {u.status !== "active" ? (
                    <StatusPill state={statusState(u.status)}>{t(`statuses.${u.status}`)}</StatusPill>
                  ) : (
                    (u.cost30d > 0 || cap != null) && (
                      <Value className="font-normal max-sm:hidden">
                        {money(locale, u.cost30d)}
                        {cap != null && ` / ${money(locale, cap)}`}
                      </Value>
                    )
                  )}
                </Row>
              );
            })}
            <p className="px-2.5 pt-1.5 pb-1 text-caption text-muted-foreground">{t("spendHint")}</p>
          </Card>
        )}
        <ShowMore shown={page.visible.length} total={page.total} onMore={page.more} />
      </Section>

      <SignInSection auth={auth} />

      <UserSheet user={users.find((u) => u.id === openId) ?? null} tiers={people.tiers} people={people} onClose={close} />
      <ConfirmDialog
        open={!!rejecting}
        onOpenChange={(o) => !o && setRejecting(null)}
        title={t("rejectTitle", { name: rejecting?.name || rejecting?.email || "" })}
        description={t("rejectWarn")}
        confirmLabel={t("reject")}
        destructive
        onConfirm={() => rejecting && people.remove(rejecting.id)}
      />
    </>
  );
}
