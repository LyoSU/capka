"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { displayModelName, parseModelId } from "@/lib/providers/registry";
import { fetchModelsShared, refOf } from "./composer/models";
import { formatShortDuration } from "@/lib/chat/duration";
import type { AuxRecord } from "@/lib/chat/contracts";

/** i18n key per background pass — a Record, so an added purpose is a type error here. */
const PURPOSE_LABEL: Record<AuxRecord["purpose"], "purposeTitle" | "purposeMemory" | "purposeCompaction"> = {
  title: "purposeTitle",
  memory: "purposeMemory",
  compaction: "purposeCompaction",
};

/** What an assistant turn carries about itself. All optional: older turns have none. */
export type TurnDetails = {
  durationMs?: number;
  model?: string;
  usage?: { input: number; output: number; cached: number; cacheWrite?: number; reasoning?: number; estimated?: boolean };
  /** The background calls the turn spawned after its reply (title, memory, compaction). */
  aux?: AuxRecord[];
  llmCalls?: number;
  costUsd?: number;
  costSource?: "provider" | "catalog";
  upstreamProvider?: string;
  /** An OpenRouter generation exists → latency is fetchable on open. */
  hasGeneration?: boolean;
  messageId?: string;
};

/** Whether there is anything to show at all (a failed or old turn may carry nothing). */
export const hasDetails = (d: TurnDetails) => d.durationMs != null || d.model != null || d.usage != null;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-6 text-ui">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums text-foreground">{value}</span>
    </div>
  );
}

/**
 * "Подробиці" of a reply (Carry board): time, steps and the model for everyone; money,
 * tokens and routing below a line only an admin sees — the deployment runs on a shared
 * key, so per-message spend is not ordinary staff's business (PRODUCT.md). A side sheet
 * on a wide screen, a bottom sheet on a phone.
 */
export function MessageDetails({
  open, onOpenChange, details, createdAt, isAdmin, steps, viaTelegram,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: TurnDetails;
  createdAt: string;
  isAdmin?: boolean;
  steps?: number;
  viaTelegram?: boolean;
}) {
  const t = useTranslations("chat.details");
  const tMsg = useTranslations("chat.message");
  const tDuration = useTranslations("chat.duration");
  const locale = useLocale();
  const { durationMs, model, usage, aux, llmCalls, costUsd, costSource, upstreamProvider, hasGeneration, messageId } = details;
  const phone = useIsMobile();

  // Latency rides a separate, on-demand fetch, admins only, once per open sheet.
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const fetched = useRef(false);
  useEffect(() => {
    if (!open || fetched.current || !isAdmin || !hasGeneration || !messageId) return;
    fetched.current = true;
    fetch(`/api/messages/${messageId}/generation`)
      .then((r) => (r.ok ? (r.json() as Promise<{ available?: boolean; pending?: boolean; latencyMs?: number }>) : null))
      .then((d) => {
        if (d?.pending) fetched.current = false;
        if (d?.available && d.latencyMs != null) setLatencyMs(d.latencyMs);
      })
      .catch(() => { fetched.current = false; });
  }, [open, isAdmin, hasGeneration, messageId]);

  // The model as the admin named it in the catalog ("Claude Sonnet"), not its raw id;
  // the shared, cached listing the composer already reads. The id stays the fallback.
  const [modelName, setModelName] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !model || modelName) return;
    const bare = parseModelId(model).modelId;
    fetchModelsShared("active", { mode: "active" })
      .then(({ data }) => {
        const hit = (data?.models as { id: string; name: string; configId?: string }[] | undefined)?.find((m) => refOf(m as never) === model || m.id === model || m.id === bare);
        if (hit?.name) setModelName(hit.name);
      })
      .catch(() => {});
  }, [open, model, modelName]);

  const nf = new Intl.NumberFormat(locale);
  const usd = (n: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(n);
  const time = durationMs == null ? null
    : durationMs < 60_000 ? t("durationSec", { s: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(durationMs / 1000) })
    : formatShortDuration(durationMs, tDuration);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(createdAt));
  const requests = (llmCalls ?? 0) + (aux?.length ?? 0);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={phone ? "bottom" : "right"} showCloseButton className="px-5 pb-5 md:pt-5">
        <SheetTitle className="pr-12">{t("show")}</SheetTitle>
        <p className="mt-1 text-meta text-muted-foreground">
          {when}
          {viaTelegram ? ` · ${tMsg("viaTelegram")}` : ""}
        </p>
        <div className="mt-3 divide-y divide-border overflow-y-auto">
          {time && <Row label={t("duration")} value={time} />}
          {!!steps && <Row label={t("steps")} value={nf.format(steps)} />}
          {model && <Row label={t("model")} value={modelName ?? displayModelName(model)} />}
        </div>
        {isAdmin && (
          <div className="mt-4 border-t border-border pt-3">
            <p className="text-caption text-faint">{t("adminOnly")}</p>
            {usage?.estimated && <p className="mt-1 text-caption text-muted-foreground">{t("estimated")}</p>}
            <div className="divide-y divide-border">
              {costUsd != null && <Row label={t("cost")} value={`${costSource === "catalog" ? "≈ " : ""}${usd(costUsd)}`} />}
              {upstreamProvider && <Row label={t("provider")} value={upstreamProvider} />}
              {usage && <Row label={t("inputTokens")} value={nf.format(usage.input)} />}
              {usage && <Row label={t("outputTokens")} value={nf.format(usage.output)} />}
              {!!usage?.reasoning && <Row label={t("reasoningTokens")} value={nf.format(usage.reasoning)} />}
              {!!usage?.cached && <Row label={t("cache")} value={nf.format(usage.cached)} />}
              {!!usage?.cacheWrite && <Row label={t("cacheWrite")} value={nf.format(usage.cacheWrite)} />}
              {requests > 1 && <Row label={t("requests")} value={nf.format(requests)} />}
              {aux?.map((a, i) => (
                <Row
                  key={`${a.purpose}-${i}`}
                  label={t(PURPOSE_LABEL[a.purpose])}
                  value={`${t("auxTokens", { input: nf.format(a.input), output: nf.format(a.output) })}${a.costUsd != null ? ` · ${usd(a.costUsd)}` : ""}`}
                />
              ))}
              {latencyMs != null && <Row label={t("latency")} value={t("durationSec", { s: (latencyMs / 1000).toFixed(1) })} />}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
