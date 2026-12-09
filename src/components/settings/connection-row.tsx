"use client";

import type { HTMLAttributes } from "react";
import { useTranslations } from "next-intl";
import { GripVertical, Trash2, ChevronDown, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Hint } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { ModelPicker } from "@/components/chat/model-picker";
import { ProviderGlyph } from "@/components/chat/provider-icons";
import { IconPicker } from "@/components/settings/icon-picker";
import { PROVIDER_META, providerLabel, type ProviderName } from "@/lib/providers/registry";
import { prettyName } from "@/lib/models/normalize";

export interface ProviderConfig {
  id: string;
  provider: string;
  defaultModel: string | null;
  baseUrl: string | null;
  isActive: boolean | null;
  shared: boolean | null;
  label: string | null;
  iconSlug: string | null;
  apiStyle: string | null;
  workspaceId?: string | null;
  /** Whether a key is stored, and its last four characters — never the key. */
  hasKey?: boolean;
  keyHint?: string | null;
}

/** One connection as a compact, draggable row that expands to its full settings.
 *  All mutations are pre-bound to this config's id by the parent, so the row
 *  itself is a dumb renderer. */
export function ConnectionRow({
  config: c,
  isAdmin,
  isDefault,
  expanded,
  onExpandedChange,
  dragging,
  dragHandleProps,
  rowRef,
  onToggle,
  onDelete,
  onUpdateModel,
  onIconChange,
  onToggleShared,
  onUpdateApiStyle,
  onEdit,
}: {
  config: ProviderConfig;
  isAdmin: boolean;
  isDefault: boolean;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
  dragging: boolean;
  dragHandleProps: HTMLAttributes<HTMLButtonElement>;
  rowRef: (el: HTMLElement | null) => void;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
  onUpdateModel: (model: string) => void;
  onIconChange: (slug: string | null) => void;
  onToggleShared: (shared: boolean) => void;
  onUpdateApiStyle: (style: string | null) => void;
  onEdit: () => void;
}) {
  const t = useTranslations("settings.connections");
  const tc = useTranslations("common");
  const meta = PROVIDER_META[c.provider as ProviderName];
  const name = c.label?.trim() || providerLabel(c.provider);

  return (
    <div
      ref={rowRef}
      data-dragging={dragging}
      className="py-1.5 transition-shadow data-[dragging=true]:relative data-[dragging=true]:z-10 data-[dragging=true]:rounded-inner data-[dragging=true]:bg-card data-[dragging=true]:opacity-90 data-[dragging=true]:shadow-float"
    >
      <Collapsible open={expanded} onOpenChange={onExpandedChange}>
        <div className="flex items-center gap-1.5 px-2.5 py-2">
          <Hint label={t("reorder")}>
            <button
              type="button"
              {...dragHandleProps}
              className="flex h-9 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-chip text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing pointer-coarse:h-11"
            >
              <GripVertical className="size-4" />
            </button>
          </Hint>

          <CollapsibleTrigger className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-row text-left outline-none focus-visible:ring-2 focus-visible:ring-ring [&[data-panel-open]_.chevron]:rotate-180">
            <ProviderGlyph slug={c.iconSlug || meta?.iconSlug} size={16} className="shrink-0 text-muted-foreground" />
            {/* Name and badges wrap together: on a phone the badges drop below the
                name instead of squeezing it to a letter. */}
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-meta font-medium [overflow-wrap:anywhere]">{name}</span>
            {c.label?.trim() && (
              <span className="shrink-0 text-caption text-muted-foreground">{providerLabel(c.provider)}</span>
            )}
            {isDefault && (
              <Badge className="shrink-0 text-caption">{t("default")}</Badge>
            )}
            {isAdmin && c.shared && (
              <Badge variant="neutral" className="shrink-0 text-caption">{t("shared")}</Badge>
            )}
            {!c.isActive && (
              <Badge variant="neutral" className="shrink-0 text-caption text-muted-foreground">{t("disabled")}</Badge>
            )}
            </span>
            <span className="ml-auto hidden max-w-[45%] shrink-0 truncate text-caption text-muted-foreground sm:inline">
              {c.defaultModel ? prettyName(c.defaultModel) : t("noModel")}
            </span>
            <ChevronDown className="chevron size-4 shrink-0 text-muted-foreground transition-transform" />
          </CollapsibleTrigger>
        </div>

        <CollapsibleContent className="space-y-3 px-3 pb-3">
          <div className="space-y-1">
            <label className="text-caption text-muted-foreground">{t("defaultModel")}</label>
            <ModelPicker
              variant="field"
              isAdmin={isAdmin}
              configId={c.id}
              value={c.defaultModel || ""}
              onChange={onUpdateModel}
              placeholder={t("pickModel")}
            />
            {isDefault && <p className="text-caption text-muted-foreground">{t("defaultModelHint")}</p>}
          </div>

          {/* OpenAI transport — Responses API by default; flip to Chat
              Completions if a setup needs the classic endpoint. */}
          {c.provider === "openai" && (
            <div className="flex items-center justify-between gap-3 rounded-row bg-fill/40 px-3 py-2">
              <div className="min-w-0">
                <p className="text-meta font-medium">{t("chatCompletions")}</p>
                <p className="text-caption text-muted-foreground">{t("chatCompletionsHint")}</p>
              </div>
              <Switch
                checked={c.apiStyle === "chat"}
                onCheckedChange={(v) => onUpdateApiStyle(v ? "chat" : null)}
                aria-label={t("chatCompletions")}
              />
            </div>
          )}

          {/* Sharing is an admin-only property: whether this key backs other
              users on the shared pool, or stays private to the admin. */}
          {isAdmin && (
            <div className="flex items-center justify-between gap-3 rounded-row bg-fill/40 px-3 py-2">
              <div className="min-w-0">
                <p className="text-meta font-medium">{t("shareWithUsers")}</p>
                <p className="text-caption text-muted-foreground">{t("shareWithUsersHint")}</p>
              </div>
              <Switch
                checked={c.shared ?? true}
                onCheckedChange={onToggleShared}
                aria-label={t("shareWithUsers")}
              />
            </div>
          )}

          {/* The name is edited in the connection's dialog (onEdit), not here. */}
          {(isAdmin || meta?.requiresBaseUrl) && (
            <div className="flex">
              <IconPicker
                value={c.iconSlug ?? null}
                fallback={meta.iconSlug}
                onChange={onIconChange}
              />
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t pt-3">
            <label className="flex items-center gap-2 text-meta font-medium">
              <Switch
                checked={!!c.isActive}
                onCheckedChange={onToggle}
                aria-label={c.isActive ? t("disable") : t("enable")}
              />
              {t("enabled")}
            </label>
            <div className="flex items-center gap-1">
            <Button variant="ghost" size="dense" onClick={onEdit}>
              <Pencil />
              {t("editProvider")}
            </Button>
            <Button
              variant="ghost"
              size="dense"
              className="text-muted-foreground hover:text-state-err"
              onClick={onDelete}
            >
              <Trash2 />
              {tc("delete")}
            </Button>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
