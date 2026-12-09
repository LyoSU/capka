"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, Search, ShieldCheck, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { EffectBadge } from "@/components/ui/status-pill";
import { SettingsNote, SettingsSkeleton } from "@/components/settings/shell";
import { ShowMore, useShowMore } from "@/components/settings/show-more";
import { explainPolicy } from "@/lib/governance/matcher";
import type { PolicyScope } from "@/lib/governance/types";
import { useCapabilityHistory, usePolicies, type Capability, type Effect, type Member, type Policy, type Project } from "./use-policies";

type T = ReturnType<typeof useTranslations>;
const key = (c: Capability) => `${c.capabilityType}:${c.capabilityKey}`;

/** Allow / Ask each time / Deny, the chosen one in its risk colour — the same colours the
 *  badge uses, so a rule reads the same set or seen. */
function EffectControl({ value, onChange, label, size }: { value: Effect; onChange: (e: Effect) => void; label: string; size?: "dense" }) {
  const t = useTranslations("settings.permissions");
  const tone: Record<Effect, string> = { allow: "text-state-done", ask: "text-state-need", deny: "text-state-err" };
  return (
    <Segmented
      as="radiogroup"
      label={label}
      size={size}
      value={value}
      onChange={onChange}
      options={(["allow", "ask", "deny"] as Effect[]).map((e) => ({ key: e, label: t(`effect.${e}`), tone: tone[e] }))}
    />
  );
}

/**
 * Who may use which skill or connector. The page is about the few that were ruled on; the
 * rest are allowed by default and stay folded away as reference, searchable.
 */
export function PermissionsSection() {
  const t = useTranslations("settings.permissions");
  const p = usePolicies();
  const [open, setOpen] = useState<Capability | null>(null);

  if (p.loading) return <SettingsSkeleton rows={3} header={false} />;
  if (p.inventory.length === 0) return <EmptyState card icon={ShieldCheck} title={t("empty")} hint={t("emptyHint")} />;

  const ruled = (c: Capability) => !!p.orgRule(c) || p.exceptions(c).length > 0;
  const configured = p.inventory.filter(ruled);
  const defaults = p.inventory.filter((c) => !ruled(c));

  return (
    <>
      <SettingsNote icon={ShieldCheck}>
        <p className="font-medium">{t("bannerTitle")}</p>
        <p className="text-muted-foreground">{t("bannerBody")}</p>
      </SettingsNote>
      <Section title={t("configuredTitle")}>
        {configured.length === 0 ? (
          <p className="px-4 text-meta text-muted-foreground">{t("configuredEmpty")}</p>
        ) : (
          <Group>
            {configured.map((c) => (
              <CapabilityRow key={key(c)} item={c} effect={p.orgRule(c)?.effect ?? "allow"} exceptions={p.exceptions(c).length} onOpen={() => setOpen(c)} />
            ))}
          </Group>
        )}
      </Section>
      <Defaults items={defaults} onOpen={setOpen} />
      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent side="right" showCloseButton className="pt-5">
          {open && <CapabilitySheet key={key(open)} item={open} policies={p} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** A capability on the default carries no badge: colour goes only where something was ruled. */
function CapabilityRow({ item, effect, exceptions, onOpen }: { item: Capability; effect: Effect; exceptions: number; onOpen: () => void }) {
  const t = useTranslations("settings.permissions");
  return (
    <SettingRow
      title={item.capabilityKey}
      onLabelClick={onOpen}
      hint={[t(item.capabilityType === "skill" ? "typeSkill" : "typeConnector"), exceptions > 0 && t("exceptions", { count: exceptions }), item.description]
        .filter(Boolean)
        .join(" · ")}
      control={
        <div className="flex items-center gap-1">
          {(effect !== "allow" || exceptions > 0) && <EffectBadge effect={effect} label={t(`effect.${effect}`)} />}
          <IconButton label={t("open", { name: item.capabilityKey })} onClick={onOpen}>
            <ChevronRight />
          </IconButton>
        </div>
      }
    />
  );
}

function Defaults({ items, onOpen }: { items: Capability[]; onOpen: (c: Capability) => void }) {
  const t = useTranslations("settings.permissions");
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  if (items.length === 0) return null;
  const q = query.trim().toLowerCase();
  const matches = items.filter((i) => !q || i.capabilityKey.toLowerCase().includes(q) || (i.description ?? "").toLowerCase().includes(q));
  return (
    <Section
      title={t("defaultsTitle", { count: items.length })}
      action={
        <Button variant="fill" size="dense" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? t("hideDefaults") : t("showDefaults")}
        </Button>
      }
    >
      {expanded && (
        <div className="flex flex-col gap-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchCapability")} aria-label={t("searchCapability")} className="pl-10" />
          </div>
          {matches.length === 0 && <p className="px-4 text-meta text-muted-foreground">{t("noMatches")}</p>}
          <DefaultsGroup title={t("skills")} items={matches.filter((i) => i.capabilityType === "skill")} query={q} onOpen={onOpen} />
          <DefaultsGroup title={t("connectors")} items={matches.filter((i) => i.capabilityType === "connector")} query={q} onOpen={onOpen} />
        </div>
      )}
    </Section>
  );
}

/** Skills and connectors page separately, so opening one does not push the other away. */
function DefaultsGroup({ title, items, query, onOpen }: { title: string; items: Capability[]; query: string; onOpen: (c: Capability) => void }) {
  const page = useShowMore(items, query);
  if (items.length === 0) return null;
  return (
    <Section title={`${title} · ${items.length}`} footnote={<ShowMore shown={page.visible.length} total={page.total} onMore={page.more} />}>
      <Group>
        {page.visible.map((c) => (
          <CapabilityRow key={key(c)} item={c} effect="allow" exceptions={0} onOpen={() => onOpen(c)} />
        ))}
      </Group>
    </Section>
  );
}

function CapabilitySheet({ item, policies: p }: { item: Capability; policies: ReturnType<typeof usePolicies> }) {
  const t = useTranslations("settings.permissions");
  const history = useCapabilityHistory(item);
  const exceptions = p.exceptions(item);
  const users = exceptions.filter((e) => e.scope === "user");
  const projects = exceptions.filter((e) => e.scope === "project");
  const memberLabel = (m: Member) => m.name || m.email || m.id;

  return (
    <>
      <SheetHeader className="pr-16">
        <SheetTitle className="truncate">{item.capabilityKey}</SheetTitle>
        <SheetDescription>{t(item.capabilityType === "skill" ? "typeSkill" : "typeConnector")}</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto overscroll-contain px-4 pt-4 pb-6">
        <Section title={t("globalRule")} description={t("globalRuleHint")}>
          <EffectControl value={p.orgRule(item)?.effect ?? "allow"} onChange={(e) => p.setOrgRule(item, e)} label={t("globalRule")} />
        </Section>
        <Exceptions
          title={t("userExceptions")}
          placeholder={t("pickMember")}
          rows={users.map((e) => ({ id: e.id, label: e.userName || e.userEmail || e.userId || "", effect: e.effect }))}
          choices={p.members.filter((m) => !users.some((e) => e.userId === m.id)).map((m) => ({ id: m.id, label: memberLabel(m) }))}
          onAdd={(id, e) => p.addException(item, "user", id, e)}
          onRemove={p.removeException}
        />
        <Exceptions
          title={t("projectExceptions")}
          placeholder={t("pickProject")}
          rows={projects.map((e) => ({ id: e.id, label: e.projectName || e.projectId || "", effect: e.effect }))}
          choices={p.projects.filter((pr) => !projects.some((e) => e.projectId === pr.id)).map((pr) => ({ id: pr.id, label: pr.label }))}
          onAdd={(id, e) => p.addException(item, "project", id, e)}
          onRemove={p.removeException}
        />
        <CheckAccess item={item} members={p.members} projects={p.projects} policies={p.forCapability(item)} memberLabel={memberLabel} t={t} />
        <Section title={t("history")}>
          {history.length === 0 ? (
            <p className="px-4 text-meta text-muted-foreground">{t("noHistory")}</p>
          ) : (
            <Group>
              {history.map((h) => (
                <SettingRow
                  key={h.id}
                  title={t(h.action === "policy.set" ? "histSet" : "histClear", {
                    effect: t(`effect.${(h.detail.effect as Effect) ?? "allow"}`),
                    scope: t(`scope.${(h.detail.scope as PolicyScope) ?? "system"}`),
                  })}
                  hint={[h.actorName || h.actorEmail, h.createdAt && new Date(h.createdAt).toLocaleDateString()].filter(Boolean).join(" · ")}
                />
              ))}
            </Group>
          )}
        </Section>
      </div>
    </>
  );
}

function Exceptions({
  title,
  placeholder,
  rows,
  choices,
  onAdd,
  onRemove,
}: {
  title: string;
  placeholder: string;
  rows: { id: string; label: string; effect: Effect }[];
  choices: { id: string; label: string }[];
  onAdd: (subjectId: string, effect: Effect) => void;
  onRemove: (id: string) => void;
}) {
  const t = useTranslations("settings.permissions");
  const [subject, setSubject] = useState<string | null>(null);
  const [effect, setEffect] = useState<Effect>("deny");
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null);
  const items = useMemo(() => Object.fromEntries(choices.map((c) => [c.id, c.label])), [choices]);

  return (
    <Section title={title}>
      <Group>
        {rows.length === 0 && <SettingRow title={t("noExceptions")} />}
        {rows.map((r) => (
          <SettingRow
            key={r.id}
            title={r.label}
            control={
              <div className="flex items-center gap-1">
                <EffectBadge effect={r.effect} label={t(`effect.${r.effect}`)} />
                {/* Dropping an exception widens or narrows access, so it asks first. */}
                <IconButton label={t("removeException")} onClick={() => setRemoving(r)}>
                  <X />
                </IconButton>
              </div>
            }
          />
        ))}
        {choices.length > 0 && (
          <SettingRow title={t("add")}>
            <div className="flex flex-col gap-2">
              <Select value={subject} onValueChange={(v) => setSubject(v as string)} items={items}>
                <SelectTrigger className="w-full" aria-label={placeholder}>
                  <SelectValue placeholder={placeholder} />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex flex-wrap items-center gap-2">
                <EffectControl value={effect} onChange={setEffect} label={title} size="dense" />
                <Button
                  variant="fill"
                  size="dense"
                  disabled={!subject}
                  onClick={() => {
                    if (!subject) return;
                    onAdd(subject, effect);
                    setSubject(null);
                    setEffect("deny");
                  }}
                >
                  {t("add")}
                </Button>
              </div>
            </div>
          </SettingRow>
        )}
      </Group>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => removing && onRemove(removing.id)}
        title={t("removeExceptionTitle", { name: removing?.label ?? "" })}
        description={t("removeExceptionWarn")}
        confirmLabel={t("removeException")}
      />
    </Section>
  );
}

function CheckAccess({ item, members, projects, policies, memberLabel, t }: { item: Capability; members: Member[]; projects: Project[]; policies: Policy[]; memberLabel: (m: Member) => string; t: T }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const memberItems = useMemo(() => Object.fromEntries(members.map((m) => [m.id, memberLabel(m)])), [members, memberLabel]);
  // Only the person's own projects: offering someone else's would explain an access state
  // that can never occur.
  const theirs = useMemo(() => projects.filter((p) => p.ownerId === userId), [projects, userId]);
  const projectItems = useMemo(() => Object.fromEntries(theirs.map((p) => [p.id, p.label])), [theirs]);

  const result = useMemo(() => {
    if (!userId) return undefined;
    const rows = policies
      .filter((p) => p.scope === "system" || (p.scope === "user" && p.userId === userId) || (p.scope === "project" && projectId && p.projectId === projectId))
      .map((p) => ({ id: p.id, scope: p.scope, capabilityType: p.capabilityType, capabilityKey: p.capabilityKey, effect: p.effect }));
    return explainPolicy(rows, item.capabilityType, item.capabilityKey);
  }, [userId, projectId, policies, item]);

  const explanation = () => {
    if (result === undefined) return null;
    if (result === null) return t("checkDefault");
    const verb = t(`verb.${result.effect}`);
    const won = policies.find((p) => p.id === result.policyId);
    if (result.scope === "system") return t("checkBySystem", { verb });
    if (result.scope === "user") return t("checkByUser", { verb, name: won?.userName || won?.userEmail || "" });
    return t("checkByProject", { verb, name: won?.projectName || "" });
  };

  return (
    <Section title={t("checkAccess")} description={t("checkAccessHint")}>
      <div className="flex flex-col gap-2">
        <Select
          value={userId}
          onValueChange={(v) => {
            setUserId(v as string);
            setProjectId(null);
          }}
          items={memberItems}
        >
          <SelectTrigger className="w-full" aria-label={t("pickMember")}>
            <SelectValue placeholder={t("pickMember")} />
          </SelectTrigger>
          <SelectContent>
            {members.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {memberLabel(m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {userId && theirs.length > 0 && (
          <Select value={projectId} onValueChange={(v) => setProjectId(v as string)} items={projectItems}>
            <SelectTrigger className="w-full" aria-label={t("pickProjectOptional")}>
              <SelectValue placeholder={t("pickProjectOptional")} />
            </SelectTrigger>
            <SelectContent>
              {theirs.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {userId && <SettingsNote>{explanation()}</SettingsNote>}
      </div>
    </Section>
  );
}
