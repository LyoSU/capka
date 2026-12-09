"use client";

import { Fragment, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, GripVertical, Pencil, Plus, Trash2, Unplug } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Row, RowText } from "@/components/ui/row";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ModelPicker } from "@/components/chat/model-picker";
import { ProviderGlyph } from "@/components/chat/provider-icons";
import { SettingsError } from "@/components/settings/shell";
import { IconPicker } from "@/components/settings/icon-picker";
import { ProviderDialog } from "@/components/settings/provider-dialog";
import { useProviders, type ProviderConfig } from "@/components/settings/use-providers";
import { PROVIDER_META, providerLabel, type ProviderName } from "@/lib/providers/registry";
import { prettyName } from "@/lib/models/normalize";
import { cn } from "@/lib/utils";

/**
 * The caller's connections as one paper list. A connection opens in place: its
 * settings become more rows of the same list, never a card inside it. The first
 * enabled connection is the default (a new chat's model comes from it), so order
 * matters — a connection is dragged by its handle, or moved with the arrow keys on it.
 *
 * Admins see sharing and the org-wide wording; a member bringing their own key sees
 * the same list without either.
 */
export function ProviderList({ isAdmin, title, description }: { isAdmin: boolean; title: string; description?: string }) {
  const t = useTranslations("settings.connections");
  const tc = useTranslations("common");
  const p = useProviders();
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ editing: ProviderConfig | null } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const heads = useRef(new Map<string, HTMLElement>());

  const defaultId = p.configs.find((c) => c.isActive)?.id ?? null;

  // Live swap: as the pointer crosses a neighbour's midpoint the dragged row takes its slot.
  const onDragMove = (e: ReactPointerEvent) => {
    if (!dragging) return;
    const list = p.ref.current;
    const from = list.findIndex((c) => c.id === dragging);
    let to = from;
    list.forEach((c, i) => {
      const r = heads.current.get(c.id)?.getBoundingClientRect();
      if (!r) return;
      const mid = r.top + r.height / 2;
      if (i < from && e.clientY < mid && to === from) to = i;
      if (i > from && e.clientY > mid) to = i;
    });
    if (to !== from) p.move(dragging, to);
  };

  return (
    <Section
      title={title}
      description={description}
      action={
        <Button variant="fill" size="dense" onClick={() => setDialog({ editing: null })}>
          <Plus />
          {t(isAdmin ? "addProvider" : "own.add")}
        </Button>
      }
    >
      {p.error && <SettingsError message={t("loadError")} />}
      {!p.loading && !p.error && p.configs.length === 0 ? (
        <EmptyState card icon={Unplug} title={t(isAdmin ? "empty" : "own.empty")} hint={t(isAdmin ? "emptyHint" : "own.emptyHint")} />
      ) : (
        <Group>
          {p.loading &&
            [0, 1].map((i) => (
              <div key={i} className="flex min-h-15 items-center gap-3">
                <Skeleton className="size-5 rounded-full" />
                <Skeleton className="h-4 w-40" />
              </div>
            ))}
          {p.configs.map((c, i) => {
            const meta = PROVIDER_META[c.provider as ProviderName];
            const name = c.label?.trim() || providerLabel(c.provider);
            const expanded = open === c.id;
            const sub = [
              c.defaultModel ? prettyName(c.defaultModel) : t("noModel"),
              c.label?.trim() ? providerLabel(c.provider) : null,
              isAdmin && c.shared ? t("shared") : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <Fragment key={c.id}>
                <div
                  ref={(el) => {
                    if (el) heads.current.set(c.id, el);
                    else heads.current.delete(c.id);
                  }}
                  className={cn("flex items-center gap-1 py-2", dragging === c.id && "opacity-60")}
                >
                  {p.configs.length > 1 && (
                    <IconButton
                      label={t("reorder")}
                      size="icon-dense"
                      className="-ml-2 cursor-grab touch-none text-faint active:cursor-grabbing"
                      onPointerDown={(e) => {
                        if (e.pointerType === "mouse" && e.button !== 0) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setDragging(c.id);
                      }}
                      onPointerMove={onDragMove}
                      onPointerUp={() => {
                        if (!dragging) return;
                        setDragging(null);
                        p.commitOrder();
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        p.move(c.id, i + (e.key === "ArrowUp" ? -1 : 1), true);
                      }}
                    >
                      <GripVertical />
                    </IconButton>
                  )}
                  <Row
                    size="tall"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : c.id)}
                    className="-mr-2 px-2"
                  >
                    <ProviderGlyph slug={c.iconSlug || meta?.iconSlug} size={20} className="shrink-0 text-muted-foreground" />
                    <RowText title={name} sub={sub} />
                    {c.id === defaultId && <Badge>{t("defaultBadge")}</Badge>}
                    {!c.isActive && <Badge>{t("disabledBadge")}</Badge>}
                    <ChevronDown className={cn("text-faint transition-transform", expanded && "rotate-180")} />
                  </Row>
                </div>
                {expanded && (
                  <>
                    <SettingRow title={t("defaultModel")} hint={c.id === defaultId ? t("defaultModelHint") : undefined}>
                      <ModelPicker
                        variant="field"
                        configId={c.id}
                        className="max-w-sm"
                        value={c.defaultModel || ""}
                        onChange={(model) => p.update(c.id, { defaultModel: model }, t("modelUpdated"))}
                        placeholder={t("pickModel")}
                      />
                    </SettingRow>
                    {c.provider === "openai" && (
                      <SettingRow
                        title={t("chatCompletions")}
                        hint={t("chatCompletionsHint")}
                        control={
                          <Switch
                            checked={c.apiStyle === "chat"}
                            onCheckedChange={(v) => p.update(c.id, { apiStyle: v ? "chat" : null }, tc("saved"))}
                            aria-label={t("chatCompletions")}
                          />
                        }
                      />
                    )}
                    {isAdmin && (
                      <SettingRow
                        title={t("shareWithUsers")}
                        hint={t("shareWithUsersHint")}
                        control={
                          <Switch checked={c.shared ?? true} onCheckedChange={(v) => p.update(c.id, { shared: v })} aria-label={t("shareWithUsers")} />
                        }
                      />
                    )}
                    <SettingRow
                      title={t("enabledRow")}
                      control={
                        <Switch
                          checked={!!c.isActive}
                          onCheckedChange={(v) => p.update(c.id, { isActive: v }, v ? t("enabledToast") : t("disabledToast"))}
                          aria-label={t("enabledRow")}
                        />
                      }
                    />
                    <div className="flex flex-wrap items-center gap-2 py-3">
                      {(isAdmin || meta?.requiresBaseUrl) && (
                        <IconPicker value={c.iconSlug ?? null} fallback={meta.iconSlug} onChange={(slug) => p.update(c.id, { iconSlug: slug })} />
                      )}
                      <Button variant="fill" size="dense" onClick={() => setDialog({ editing: c })}>
                        <Pencil />
                        {t("editProvider")}
                      </Button>
                      <Button variant="ghost" size="dense" className="ml-auto text-state-err" onClick={() => setDeleting(c.id)}>
                        <Trash2 />
                        {tc("delete")}
                      </Button>
                    </div>
                  </>
                )}
              </Fragment>
            );
          })}
        </Group>
      )}

      {dialog && (
        <ProviderDialog
          key={dialog.editing?.id ?? "new"}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          isAdmin={isAdmin}
          editing={dialog.editing}
          onSaved={p.reload}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        onConfirm={() => deleting && p.remove(deleting)}
        title={t("confirmRemoveTitle")}
        description={t("confirmRemoveDesc")}
        destructive
      />
    </Section>
  );
}
