"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import type { ModelInfo } from "@/app/api/models/route";
import type { ProviderName } from "@/lib/providers/registry";
import { customModelOption } from "@/lib/providers/custom-model";
import { arrangeModels } from "@/lib/models/arrange";
import { isAuxiliaryModel } from "@/lib/models/normalize";
import { Input } from "@/components/ui/input";
import { Row, RowText } from "@/components/ui/row";
import { Skeleton } from "@/components/ui/skeleton";
import { ProviderGlyph } from "@/components/chat/provider-icons";
import { groupOf, refOf, stripGroup, type ModelsState } from "./models";
import { cn } from "@/lib/utils";

// Companies shown first; the rest follow alphabetically.
const GROUP_PRIORITY = ["Anthropic", "OpenAI", "Google", "Meta", "Mistral", "DeepSeek", "xAI", "Qwen"];
const rank = (g: string) => (GROUP_PRIORITY.indexOf(g) + 1 || 99);

type Section = { key: string; label: string | null; models: ModelInfo[] };

/**
 * The one model list: a search field over 44px rows, grouped by company, the
 * person's recent models first. Search spans every connection and also finds the
 * folded snapshots; a typed full id the catalog does not list is offered last.
 * Speech/embedding/image models stay folded behind one row until asked for.
 */
export function ModelList({
  state, currentRef, onSelect, missing, credentialsProvider, autoFocus, className,
}: {
  state: ModelsState;
  currentRef: string;
  onSelect: (m: ModelInfo) => void;
  /** The current selection is gone: say why nothing is ticked. */
  missing?: boolean;
  /** An unsaved-credentials source, so a typed id binds to it even over an empty listing. */
  credentialsProvider?: ProviderName;
  autoFocus?: boolean;
  className?: string;
}) {
  const t = useTranslations("chat.model");
  const id = useId();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [showAux, setShowAux] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const query = q.trim().toLowerCase();

  // Only models that can call tools work on this platform.
  const models = useMemo(() => state.models.filter((m) => m.capabilities?.tools), [state.models]);
  const manyConnections = useMemo(() => new Set(models.map((m) => m.configId).filter(Boolean)).size >= 2, [models]);
  const auxCount = useMemo(() => models.filter((m) => isAuxiliaryModel(m.id) && refOf(m) !== currentRef).length, [models, currentRef]);

  const sections = useMemo<Section[]>(() => {
    if (query) {
      const matched = models.filter((m) => [m.id, m.name, groupOf(m), m.configLabel ?? ""].some((s) => s.toLowerCase().includes(query)));
      if (models.some((m) => m.id.toLowerCase() === query)) return [{ key: "search", label: null, models: matched }];
      // Bind a typed id to the connection its prefix names ("openrouter/…"), else any;
      // an Azure resource with no deployments still needs a provider to bind to.
      const prefix = query.split("/")[0];
      const sample =
        models.find((m) => m.configProvider?.toLowerCase() === prefix) ??
        models[0] ??
        (credentialsProvider === "azure"
          ? ({ id: "", name: "", provider: "", context: 0, pricing: { prompt: 0, completion: 0 }, capabilities: { vision: false, tools: true, reasoning: false }, configProvider: "azure" } satisfies ModelInfo)
          : undefined);
      const custom = customModelOption(q, sample);
      return [{ key: "search", label: null, models: custom ? [...matched, custom] : matched }];
    }
    const byRef = new Map(models.map((m) => [refOf(m), m]));
    const recent = state.recent.map((r) => byRef.get(r)).filter((m): m is ModelInfo => !!m);
    // A recent model is listed once, under Recent, not again in its group.
    const recentRefs = new Set(recent.map(refOf));
    const groups = new Map<string, ModelInfo[]>();
    for (const m of models) {
      if (recentRefs.has(refOf(m))) continue;
      if (!showAux && isAuxiliaryModel(m.id) && refOf(m) !== currentRef) continue;
      groups.set(groupOf(m), [...(groups.get(groupOf(m)) ?? []), m]);
    }
    const out: Section[] = recent.length ? [{ key: "recent", label: t("recent"), models: recent }] : [];
    for (const [g, list] of [...groups].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))) {
      // Snapshots fold under their alias; the current one is never hidden from itself.
      const rows = arrangeModels(list).flatMap((r) => [r.model, ...r.variants.map((v) => v.model).filter((m) => refOf(m) === currentRef)]);
      if (rows.length) out.push({ key: g, label: g === "Other" ? t("other") : g, models: rows });
    }
    return out;
  }, [query, q, models, state.recent, showAux, currentRef, credentialsProvider, t]);

  const flat = useMemo(() => sections.flatMap((s) => s.models), [sections]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const empty = state.loading
    ? null
    : state.syncing ? t("syncing")
    : state.needsKey ? t("needKey")
    : state.error ? state.error
    : query ? `${t("noneFound")}. ${t("noneFoundHint")}`
    : t("noneAvailable");

  let index = -1;
  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      {missing && <p className="rounded-row bg-state-need-surface px-3 py-2 text-meta text-foreground">{t("currentUnavailable")}</p>}
      <Input
        size="dense"
        value={q}
        onChange={(e) => { setQ(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, flat.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
          else if (e.key === "Enter" && flat[active]) { e.preventDefault(); onSelect(flat[active]); }
        }}
        placeholder={t("search")}
        aria-label={t("search")}
        role="combobox"
        aria-expanded
        aria-controls={id}
        aria-activedescendant={flat.length ? `${id}-${active}` : undefined}
        autoFocus={autoFocus}
        className="shrink-0"
      />
      <div ref={listRef} id={id} role="listbox" aria-label={t("selectModel")} className="-mx-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5">
        {state.loading && !flat.length && [0, 1, 2, 3].map((i) => <Skeleton key={i} className="my-1 h-control" />)}
        {!flat.length && empty && <p className="px-3 py-6 text-center text-meta text-muted-foreground">{empty}</p>}
        {sections.map((s) => (
          <div key={s.key} role="group" aria-label={s.label ?? undefined}>
            {s.label && <div className="px-3 pt-3 pb-1 text-caption text-faint">{s.label}</div>}
            {s.models.map((m) => {
              const i = ++index;
              const ref = refOf(m);
              return (
                <Row
                  key={`${s.key}:${ref}`}
                  id={`${id}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={ref === currentRef}
                  size={manyConnections && m.configLabel ? "tall" : "default"}
                  onClick={() => onSelect(m)}
                  onMouseEnter={() => setActive(i)}
                  className={cn("font-normal [content-visibility:auto]", i === active && "bg-fill")}
                >
                  <ProviderGlyph slug={m.icon} size={20} className="text-muted-foreground" />
                  <RowText title={stripGroup(m.name, groupOf(m))} sub={manyConnections ? m.configLabel : undefined} />
                  {ref === currentRef && <Check className="size-4" aria-hidden />}
                </Row>
              );
            })}
          </div>
        ))}
        {!query && auxCount > 0 && (
          <Row size={showAux ? "default" : "tall"} onClick={() => { setShowAux((v) => !v); setActive(0); }} className="text-muted-foreground">
            <RowText title={showAux ? t("aux.hide") : t("aux.more", { count: auxCount })} sub={showAux ? undefined : t("aux.hint")} />
          </Row>
        )}
      </div>
    </div>
  );
}
