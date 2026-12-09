"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { field } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { displayModelName, type ProviderName } from "@/lib/providers/registry";
import type { ModelInfo } from "@/app/api/models/route";
import { ProviderGlyph } from "./provider-icons";
import { FloatingPanel } from "./composer/floating-panel";
import { ModelList } from "./composer/model-list";
import { groupOf, refOf, stripGroup, useModelCatalog, type ModelStatus, type Source } from "./composer/models";
import { cn } from "@/lib/utils";

export { clearClientModelsCache, fetchModelsShared, putClientModels, readClientModels } from "./composer/models";

interface ModelPickerProps {
  value: string;
  onChange: (modelId: string) => void;
  /** "field" — a 44px form field (settings, setup); "pill" — a dense fill pill. */
  variant?: "pill" | "field";
  className?: string;
  /** Pill only: the brand glyph without the name. */
  compact?: boolean;
  /** Rendered under the list, inside the same surface. */
  extra?: React.ReactNode;
  /** Kept for callers; the list no longer shows prices or other plumbing to anyone. */
  isAdmin?: boolean;
  /** Configure mode: list models for these unsaved credentials. */
  provider?: ProviderName;
  apiKey?: string;
  baseUrl?: string;
  workspaceId?: string;
  /** List models for one saved connection (editing its default). */
  configId?: string;
  placeholder?: string;
  disabled?: boolean;
  /** A reset to the empty value, where empty means "use the global default". */
  clearable?: boolean;
  /** Whether `value` resolves to a serveable model once the list settles, plus its
   *  provider, native inputs and reasoning knobs. See {@link ModelStatus}. */
  onResolved?: (status: ModelStatus) => void;
}

/**
 * A model as a form control: a field (or pill) that opens the one model list in a
 * popover under a mouse and a bottom sheet under a finger. Both portal out through
 * the primitives, so a settings group's `overflow-hidden` cannot clip the list and
 * it never runs off the viewport.
 */
export function ModelPicker({
  value, onChange, variant = "field", className, compact = false, extra,
  provider, apiKey, baseUrl, workspaceId, configId, placeholder, disabled, clearable, onResolved,
}: ModelPickerProps) {
  const t = useTranslations("chat.model");
  const [open, setOpen] = useState(false);
  // A typed, off-catalog pick routes and runs; remember it so it is not reported gone.
  const [picked, setPicked] = useState<ModelInfo | null>(null);
  const source: Source = provider
    ? { mode: "credentials", provider, apiKey, baseUrl, workspaceId }
    : configId ? { mode: "config", configId } : { mode: "active" };
  const { state, current, missing } = useModelCatalog(source, value, t("loadError"), onResolved, picked);

  const name = stripGroup(current?.name || (value ? displayModelName(value) : ""), current ? groupOf(current) : null);
  const label = name || placeholder || t("placeholder");
  const select = (m: ModelInfo) => {
    if (!state.models.some((x) => refOf(x) === refOf(m))) setPicked(m);
    onChange(refOf(m));
    setOpen(false);
  };
  const busy = state.loading && !current;
  const showClear = clearable && variant === "field" && !!value && !state.loading;

  const trigger =
    variant === "pill" ? (
      <Button variant="fill" size="dense" disabled={disabled} aria-label={`${t("selectModel")}: ${label}`} className={cn("max-w-full min-w-0", className)}>
        <ProviderGlyph slug={current?.icon} size={16} />
        {!compact && (busy ? <Skeleton className="h-4 w-24" /> : <span className="truncate">{label}</span>)}
        {missing && <span className="size-2 shrink-0 rounded-full bg-state-need" aria-label={t("unavailable")} />}
        <ChevronDown className="size-4 text-faint" />
      </Button>
    ) : (
      <Button
        variant="ghost"
        disabled={disabled}
        className={cn(field, "h-control w-full justify-start gap-3 pr-3 pl-4 font-normal hover:bg-card", showClear && "pr-14", className)}
      >
        <ProviderGlyph slug={current?.icon} size={18} className="text-muted-foreground" />
        {busy ? <Skeleton className="h-4 flex-1" /> : <span className={cn("min-w-0 flex-1 truncate text-left", !name && "text-faint")}>{label}</span>}
        {missing && <span className="size-2 shrink-0 rounded-full bg-state-need" aria-label={t("unavailable")} />}
        {state.loading || state.syncing ? <Loader2 className="size-4 animate-spin text-faint motion-reduce:animate-none" /> : <ChevronDown className="size-4 text-faint" />}
      </Button>
    );

  return (
    <div className="relative min-w-0">
      <FloatingPanel
        open={open}
        onOpenChange={setOpen}
        trigger={trigger}
        title={t("selectModel")}
        side="bottom"
        className="w-96 min-w-(--anchor-width)"
      >
        <ModelList
          state={state}
          currentRef={current ? refOf(current) : value}
          missing={missing}
          onSelect={select}
          credentialsProvider={source.mode === "credentials" ? source.provider : undefined}
          className="max-h-96 pointer-coarse:max-h-none"
        />
        {extra && <div className="pt-3">{extra}</div>}
      </FloatingPanel>
      {showClear && (
        <IconButton
          label={t("clearSelection")}
          size="icon-dense"
          onClick={() => onChange("")}
          className="absolute top-1/2 right-1.5 -translate-y-1/2"
        >
          <X />
        </IconButton>
      )}
    </div>
  );
}
