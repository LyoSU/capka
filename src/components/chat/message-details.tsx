import { ChevronDown, Info } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { useState, useRef } from "react";
import { useTranslations, useLocale } from "next-intl";
import { displayModelName } from "@/lib/providers/registry";
import { formatShortDuration } from "@/lib/chat/duration";
import type { AuxRecord } from "@/lib/chat/contracts";
import { ACTION_BTN } from "./action-button";

/** `t` narrowed to what the formatters below need; message.tsx's relative
 *  timestamp shares it. */
export type TimeTranslator = (key: string, values?: Record<string, string | number>) => string;

/** i18n key per background pass. A map rather than a switch so an added purpose is
 *  a type error here (Record over the union) instead of an unlabeled row. */
const PURPOSE_LABEL: Record<AuxRecord["purpose"], "purposeTitle" | "purposeMemory" | "purposeCompaction"> = {
  title: "purposeTitle",
  memory: "purposeMemory",
  compaction: "purposeCompaction",
};

/** Token/timing/cost numbers an assistant turn carries. All optional — the (i)
 *  affordance only appears when at least one of these is present (so messages
 *  predating this feature stay clean). */
type TurnDetails = {
  durationMs?: number;
  model?: string;
  usage?: { input: number; output: number; cached: number; cacheWrite?: number; reasoning?: number };
  /** The background calls this turn spawned AFTER its reply landed — the chat title,
   *  the memory sweep, the compaction summary. Each is its own request to the
   *  provider, which is what makes one typed message cost more than one call. */
  aux?: AuxRecord[];
  /** Requests the reply itself took (one per step of the SDK's tool loop, retried
   *  attempts included). NOT `steps` below, which counts tool-call parts: two tools
   *  in one step are two parts and one request. */
  llmCalls?: number;
  costUsd?: number;
  /** Whether costUsd is the provider's billed charge or our catalog estimate. */
  costSource?: "provider" | "catalog";
  /** The real upstream that served the turn (OpenRouter routes one id to many). */
  upstreamProvider?: string;
  /** This turn has an OpenRouter generation → latency + provider chain are lazily
   *  fetchable from /api/messages/[id]/generation. */
  hasGeneration?: boolean;
  messageId?: string;
};

/** OpenRouter per-generation stats, fetched lazily when the popover opens. */
type GenStats = {
  available: boolean;
  pending?: boolean;
  provider?: string;
  latencyMs?: number;
  generationMs?: number;
  cacheDiscount?: number;
  finishReason?: string;
  chain?: { provider?: string; latencyMs?: number; status?: number }[];
};

/** Render the AI work time as "12.3s" under a minute; beyond it, the same words
 *  as the "Worked for …" header above it ("1 min 05 s", "12 min", "1 h 5 min"),
 *  so the two never disagree about one turn. */
function formatDuration(ms: number, t: TimeTranslator, tDuration: TimeTranslator, locale: string): string {
  const sec = ms / 1000;
  // One decimal in the reader's own notation: a decimal comma in Ukrainian, a dot in English.
  if (sec < 60) return t("durationSec", { s: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(sec) });
  return formatShortDuration(ms, tDuration);
}

/** One label/value line in the details popover; value is tabular for alignment. */
function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6">
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="shrink-0 whitespace-nowrap tabular-nums font-medium">{value}</span>
    </div>
  );
}

/** The (i) affordance beside an assistant reply's timestamp. Click opens a small
 *  popover with model, tokens, work time and exact send time. Cost in $ is shown
 *  to admins only — the deployment runs on a shared admin key, so per-message
 *  spend is sensitive for ordinary staff. */
export function MessageDetails({
  details, createdAt, isAdmin, steps,
}: {
  details: TurnDetails;
  createdAt: string;
  isAdmin?: boolean;
  /** Tool calls in this turn — a quick read of how much work the AI did. */
  steps?: number;
}) {
  const t = useTranslations("chat.details");
  const tDuration = useTranslations("chat.duration");
  const locale = useLocale();
  const { durationMs, model, usage, aux, llmCalls, costUsd, costSource, upstreamProvider, hasGeneration, messageId } = details;

  // Latency + provider chain ride a separate, on-demand fetch (see the route):
  // only kicked off the first time the popover actually opens.
  const [gen, setGen] = useState<GenStats | null>(null);
  const [loadingGen, setLoadingGen] = useState(false);
  // The "Details" disclosure under the plain facts (see the render).
  const [more, setMore] = useState(false);
  const fetchedRef = useRef(false);
  const loadGen = () => {
    // Latency + routing are admin-only plumbing (see the grouped block below), so
    // only an admin's open ever triggers the lookup.
    if (fetchedRef.current || !isAdmin || !hasGeneration || !messageId) return;
    fetchedRef.current = true;
    setLoadingGen(true);
    fetch(`/api/messages/${messageId}/generation`)
      .then((r) => (r.ok ? (r.json() as Promise<GenStats>) : null))
      .then((d) => {
        // Not propagated yet — let the next open retry instead of caching a miss.
        if (d?.pending) fetchedRef.current = false;
        setGen(d?.available ? d : null);
      })
      .catch(() => { fetchedRef.current = false; })
      .finally(() => setLoadingGen(false));
  };

  // Nothing meaningful to show (e.g. a failed/cancelled turn, or a message from
  // before this feature) — don't render the icon at all.
  if (durationMs == null && model == null && usage == null) return null;

  const nf = new Intl.NumberFormat(locale);
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  const exactTime = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "short",
  }).format(new Date(createdAt));
  // Every provider call this message caused, grouped by what it bought. `steps` is
  // the reply's own count — the AI SDK makes one request per step, so a turn that
  // called tools already cost more than one — and each background pass adds one.
  //
  // Null when there is nothing to explain: a turn with no background work and a
  // single step made exactly one request, and saying "requests: 1" under "steps: 1"
  // is noise. The breakdown earns its place only when the total differs from what
  // the rows above already imply.
  const auxCounts = (aux ?? []).reduce<Partial<Record<AuxRecord["purpose"], number>>>(
    (acc, a) => ({ ...acc, [a.purpose]: (acc[a.purpose] ?? 0) + 1 }), {},
  );
  // `llmCalls`, never `steps`: the latter counts tool-call PARTS, and two tools
  // called in one step are two parts and one request. A turn from before this field
  // existed has no count to show, so the breakdown stays hidden rather than
  // inventing one from the part count.
  const replyCalls = llmCalls ?? 0;
  const total = replyCalls + (aux?.length ?? 0);
  const requests = replyCalls > 0 && total > 1
    ? {
        total,
        rows: [
          { labelKey: "purposeTurn" as const, n: replyCalls },
          ...(Object.keys(PURPOSE_LABEL) as AuxRecord["purpose"][])
            .filter((k) => auxCounts[k])
            .map((k) => ({ labelKey: PURPOSE_LABEL[k], n: auxCounts[k] as number })),
        ],
      }
    : null;
  // Output throughput — derived, only meaningful with both numbers and a turn
  // long enough that the rate isn't noise.
  const tokensPerSec =
    usage && durationMs && durationMs >= 500 && usage.output > 0
      ? Math.round(usage.output / (durationMs / 1000))
      : null;
  const ms = (n: number) => (n < 1000 ? `${nf.format(n)} ms` : t("durationSec", { s: (n / 1000).toFixed(1) }));
  // A fallback happened if OpenRouter tried more than one upstream this turn.
  const chain = gen?.chain?.filter((c) => c.provider) ?? [];

  // The admin's routing/cost/cache internals. Behind the same disclosure as the
  // counts, so the surface stays two clear layers rather than one long dump.
  const adminBlock = !!isAdmin && !!(upstreamProvider || costUsd != null || aux?.length || (usage && (usage.reasoning || usage.cached || usage.cacheWrite)) || hasGeneration);
  const hasMore = !!(requests || usage || tokensPerSec != null || adminBlock);
  const toggleMore = () => {
    if (!more) loadGen();
    setMore((v) => !v);
  };

  return (
    // Reopening starts folded: the disclosure is a per-visit "show me the numbers",
    // not a setting.
    <Popover onOpenChange={(open) => !open && setMore(false)}>
      <Hint label={t("show")}>
        <PopoverTrigger className={`${ACTION_BTN} data-[popup-open]:bg-fill-strong data-[popup-open]:text-foreground`}>
          <Info className="size-4" />
        </PopoverTrigger>
      </Hint>
      {/* Wide enough that the longest admin row (a background pass with its
          tokens and cost) stays on one line; values never wrap. */}
      <PopoverContent className="w-80 text-caption" side="top" align="start">
        {/* Everyone's view, and all of it at a glance: which model answered, when,
            how long it worked, how many steps. Nothing here is a count of tokens or
            a price — an office user opening this is not asking for the machinery
            (PRODUCT.md), and the few who are get it one click below. */}
        {model && (
          <div className="truncate text-meta font-medium text-foreground" title={model}>
            {displayModelName(model)}
          </div>
        )}
        <div className="text-muted-foreground">{exactTime}</div>
        {(durationMs != null || (steps != null && steps > 0)) && (
          <div className="mt-2.5 space-y-1.5 border-t pt-2.5">
            {durationMs != null && <DetailRow label={t("duration")} value={formatDuration(durationMs, t, tDuration, locale)} />}
            {steps != null && steps > 0 && <DetailRow label={t("steps")} value={nf.format(steps)} />}
          </div>
        )}

        {hasMore && (
          <div className="mt-2.5 border-t pt-1.5">
            <button
              type="button"
              aria-expanded={more}
              onClick={toggleMore}
              className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center justify-between rounded-chip px-1.5 py-1 text-muted-foreground transition-micro hover:bg-fill hover:text-foreground pointer-coarse:min-h-11"
            >
              <span>{t("more")}</span>
              <ChevronDown
                className="size-3.5 transition-transform duration-200"
                style={{ transform: more ? "rotate(180deg)" : undefined }}
                aria-hidden="true"
              />
            </button>
            {/* Grows out of the row (0fr → 1fr), the app's one spoiler grammar; the
                closed half is `inert` so its text is neither read nor tabbed into. */}
            <div className="reveal" data-shut={more ? undefined : ""}>
              <div inert={!more}>
                <div className="space-y-1.5 pt-1.5">
                  {/* Why one typed message can cost several calls — the counts are the
                      answer; what each pass SPENT stays in the admin rows below. */}
                  {requests && (
                    <>
                      <DetailRow label={t("requests")} value={nf.format(requests.total)} />
                      <div className="text-muted-foreground">
                        {requests.rows.map((r) => (r.n > 1 ? t("purposeCount", { label: t(r.labelKey), n: r.n }) : t(r.labelKey))).join(" · ")}
                      </div>
                    </>
                  )}
                  {usage && <DetailRow label={t("inputTokens")} value={nf.format(usage.input)} />}
                  {usage && <DetailRow label={t("outputTokens")} value={nf.format(usage.output)} />}
                  {tokensPerSec != null && <DetailRow label={t("speed")} value={t("speedValue", { n: nf.format(tokensPerSec) })} />}

        {adminBlock && (
          <div className="mt-2 space-y-1.5 border-t pt-2">
            {upstreamProvider && <DetailRow label={t("provider")} value={upstreamProvider} />}
            {costUsd != null && (
              <DetailRow
                label={t("cost")}
                // A catalog estimate is marked "≈" so it's never mistaken for the
                // billed amount; a provider-reported figure shows bare.
                value={`${costSource === "catalog" ? "≈ " : ""}${new Intl.NumberFormat(locale, {
                  style: "currency", currency: "USD", maximumFractionDigits: 4,
                }).format(costUsd)}`}
              />
            )}
            {usage && usage.reasoning != null && usage.reasoning > 0 && <DetailRow label={t("reasoningTokens")} value={nf.format(usage.reasoning)} />}
            {usage && usage.cached > 0 && <DetailRow label={t("cache")} value={nf.format(usage.cached)} />}
            {usage && usage.cacheWrite != null && usage.cacheWrite > 0 && <DetailRow label={t("cacheWrite")} value={nf.format(usage.cacheWrite)} />}
            {/* What the background passes cost. They are billed as their own ledger
                rows and are deliberately absent from `usage` above, so without this
                an admin reading a turn's numbers reads only part of what the message
                spent. */}
            {aux?.length ? (
              <div className="space-y-1 pt-0.5">
                <span className="text-muted-foreground">{t("backgroundWork")}</span>
                {aux.map((a, i) => (
                  // The label keeps its full word; when the value does not fit
                  // beside it, the value drops to its own line, right-aligned,
                  // instead of the label being cut mid-word with an ellipsis.
                  <div key={`${a.purpose}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 pl-2">
                    <span className="shrink-0">{t(PURPOSE_LABEL[a.purpose])}</span>
                    <span className="ml-auto whitespace-nowrap tabular-nums text-muted-foreground">
                      {/* The model only when it ISN'T the turn's — that is the whole
                          reason the field is stored, and the row above already names
                          the turn's model. */}
                      {a.model ? `${a.model} \u00b7 ` : ""}
                      {t("auxTokens", { input: nf.format(a.input), output: nf.format(a.output) })}
                      {a.costUsd != null ? ` \u00b7 ${usd.format(a.costUsd)}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            {loadingGen && !gen && <div className="text-muted-foreground">{t("loadingRoute")}</div>}
            {gen?.latencyMs != null && <DetailRow label={t("latency")} value={ms(gen.latencyMs)} />}
            {gen?.generationMs != null && <DetailRow label={t("generationTime")} value={ms(gen.generationMs)} />}
            {chain.length > 1 && (
              <div className="space-y-1 pt-0.5">
                <span className="text-muted-foreground">{t("route")}</span>
                {chain.map((c, i) => (
                  <div key={i} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 pl-2">
                    <span className="shrink-0">{c.provider}</span>
                    <span className="ml-auto whitespace-nowrap tabular-nums text-muted-foreground">
                      {c.latencyMs != null ? ms(c.latencyMs) : ""}
                      {c.status != null && c.status !== 200 ? ` · ${c.status}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
                </div>
              </div>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
