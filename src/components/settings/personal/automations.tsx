"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { CalendarClock, ExternalLink, MoreVertical, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ActionMenu } from "@/components/ui/action-menu";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { StateGlyph } from "@/components/ui/status-pill";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { relTime } from "@/components/settings/people/format";
import { AutomationEditor } from "@/components/settings/automations/editor";
import { statusOf, useAutomations, type Automation } from "@/components/settings/automations/use-automations";

/** Saved instructions the assistant runs by itself, on a schedule or a web address.
 *  The list, and an automation opened in place of it. */
export default function AutomationsSection() {
  const t = useTranslations("settings.automations");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const { list, failed, telegramLinked, running, load, toggle, runNow, remove } = useAutomations();
  const [open, setOpen] = useState<Automation | "new" | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Automation | null>(null);

  if (failed && !list) return <SettingsError message={t("loadError")} action={<Button variant="fill" size="dense" onClick={load}>{tc("retry")}</Button>} />;
  if (!list) return <SettingsSkeleton header={false} rows={2} />;

  // Asked from the row's menu or from inside the editor; deleting from the editor
  // also closes it.
  const confirmDelete = (
    <ConfirmDialog
      open={!!deleting}
      onOpenChange={(o) => !o && setDeleting(null)}
      title={t("deleteTitle", { name: deleting?.title ?? "" })}
      description={t("deleteWarn")}
      confirmLabel={t("delete")}
      destructive
      onConfirm={() => {
        if (deleting) remove(deleting);
        setDeleting(null);
        setOpen(null);
      }}
    />
  );

  if (open) {
    return (
      <>
        <AutomationEditor
          key={open === "new" ? "new" : open.id}
          automation={open === "new" ? null : open}
          telegramLinked={telegramLinked}
          onDelete={open === "new" ? undefined : () => setDeleting(open)}
          onDone={(saved) => {
            setOpen(null);
            if (saved) load();
          }}
        />
        {confirmDelete}
      </>
    );
  }

  // One calm line per automation: what is next (or why not), then whatever it
  // declined today. A quiet row has to say why, or it reads as a stopped worker.
  const hint = (a: Automation) => {
    const fmt = (iso: string) =>
      new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: a.trigger.timezone || undefined }).format(new Date(iso));
    const parts: string[] = [];
    if (a.enabled && a.trigger.kind === "webhook") parts.push(t("onWebhook"));
    else if (a.enabled && a.nextRunAt && statusOf(a) === "active") parts.push(t("nextRun", { when: fmt(a.nextRunAt) }));
    else if (!a.enabled) parts.push(a.lastRunAt ? `${t("status.paused")} · ${t("lastRun", { when: fmt(a.lastRunAt) })}` : t("status.paused"));
    if (a.runWhen) parts.push(t("runWhen.rowLabel", { condition: a.runWhen }));
    if (a.maxRunsPerDay !== null && a.skippedToday > 0) parts.push(t("dailyLimitSkipped", { skipped: a.skippedToday, max: a.maxRunsPerDay }));
    if (a.quietToday > 0) parts.push(t("quietToday", { n: a.quietToday }));
    if (a.lastSkip) parts.push(t("skipped", { when: relTime(locale, a.lastSkip.at), reason: t(`skipReason.${a.lastSkip.reason}`) }));
    return parts.join(" · ");
  };

  const create = (
    <Button variant="fill" size="dense" onClick={() => setOpen("new")}>
      <Plus />
      {t("create")}
    </Button>
  );

  return (
    <>
      {list.length === 0 ? (
        <EmptyState card icon={CalendarClock} title={t("emptyTitle")} hint={t("emptyHint")} action={create} />
      ) : (
        <Section description={t("subtitle")} action={create} footnote={t("chatHint")}>
          <Group>
            {list.map((a) => {
              const status = statusOf(a);
              return (
                <SettingRow
                  key={a.id}
                  title={a.title}
                  hint={hint(a)}
                  warning={status === "overdue" ? t("overdueHint") : status === "autoPaused" ? t("autoPausedHint") : undefined}
                  leading={status === "overdue" || status === "autoPaused" ? <StateGlyph state="need" className="size-2.5 text-state-need" /> : undefined}
                  onLabelClick={() => setOpen(a)}
                  control={
                    <div className="flex items-center gap-1">
                      <Switch checked={a.enabled} onCheckedChange={(v) => toggle(a, v)} aria-label={t("toggleAria", { name: a.title })} />
                      <ActionMenu
                        open={menuFor === a.id}
                        onOpenChange={(o) => setMenuFor(o ? a.id : null)}
                        title={a.title}
                        ariaLabel={t("menuAria", { name: a.title })}
                        contentProps={{ align: "end" }}
                        items={[
                          { key: "run", icon: <Play />, label: t("runNow"), onSelect: () => runNow(a), disabled: running === a.id },
                          { key: "edit", icon: <Pencil />, label: t("edit"), onSelect: () => setOpen(a) },
                          {
                            key: "open",
                            icon: <ExternalLink />,
                            label: a.threadMode === "single" ? t("openThread") : t("openLastRun"),
                            onSelect: () => router.push(`/chat/${a.lastChatId}`),
                            hidden: !a.lastChatId,
                          },
                          { key: "delete", icon: <Trash2 />, label: t("delete"), onSelect: () => setDeleting(a), variant: "destructive" },
                        ]}
                      >
                        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={t("menuAria", { name: a.title })} />}>
                          <MoreVertical />
                        </DropdownMenuTrigger>
                      </ActionMenu>
                    </div>
                  }
                />
              );
            })}
          </Group>
        </Section>
      )}
      {confirmDelete}
    </>
  );
}
