"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { CalendarClock, ExternalLink, MoreVertical, Pause, Pencil, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionMenu } from "@/components/ui/action-menu";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { StateGlyph } from "@/components/ui/status-pill";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { AutomationEditor } from "@/components/settings/automations/editor";
import { statusOf, useAutomations, type Automation } from "@/components/settings/automations/use-automations";
import { describeState, describeWhenLine } from "@/lib/automations/describe";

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
  // `?open=<id>` — the link a chat card or a run's header leads to: that automation, opened.
  // Read from the address once the list is in (not useSearchParams: that would make
  // the whole settings route wait on a Suspense boundary for one optional hint).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("open");
    const hit = id && list?.find((a) => a.id === id);
    if (hit) {
      setOpen(hit);
      router.replace("/settings/automations", { scroll: false });
    }
  }, [list, router]);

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

  // Three lines per automation, always: its name, when it runs in plain words, and
  // the one thing worth knowing now. A run condition rides on the "when" line and the
  // daily-limit tally on the state line; both wrap rather than clip.
  const now = new Date();
  const hint = (a: Automation) => {
    return (
      <>
        <span className="block break-words">{describeWhenLine(a, t, locale)}</span>
        <span className="block break-words">{describeState(a, now, t, locale)}</span>
      </>
    );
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
                      <ActionMenu
                        open={menuFor === a.id}
                        onOpenChange={(o) => setMenuFor(o ? a.id : null)}
                        title={a.title}
                        ariaLabel={t("menuAria", { name: a.title })}
                        contentProps={{ align: "end" }}
                        items={[
                          { key: "run", icon: <Play />, label: t("runNow"), onSelect: () => runNow(a), disabled: running === a.id },
                          a.enabled
                            ? { key: "pause", icon: <Pause />, label: t("pause"), onSelect: () => toggle(a, false) }
                            : { key: "resume", icon: <RotateCcw />, label: t("resume"), onSelect: () => toggle(a, true) },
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
