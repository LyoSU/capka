"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2 } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { NumberField } from "@/components/ui/number-field";
import { ModelPicker, clearClientModelsCache } from "@/components/chat/model-picker";
import { ProviderList } from "@/components/settings/provider-list";
import { useSetting } from "@/hooks/use-setting";
import { DEFAULT_MODEL_MIN_CONTEXT } from "@/lib/constants";

/** One numeric limit: the number, what it means in words, and Save once it changed —
 *  typing "1" on the way to "100000" must not be saved. */
function LimitRow({
  id,
  setting,
  title,
  hint,
  words,
  step,
  failed,
}: {
  id: string;
  setting: ReturnType<typeof useSetting>;
  title: string;
  hint: string;
  words: (n: number) => string;
  step: number;
  failed: string;
}) {
  const tc = useTranslations("common");
  const n = Number(setting.value) || 0;
  const save = async () => {
    const ok = await setting.persist(setting.value);
    if (ok) {
      clearClientModelsCache();
      toast.success(tc("saved"));
    } else toast.error(failed);
  };
  return (
    <SettingRow id={id} title={title} hint={hint}>
      <div className="flex flex-wrap items-center gap-3">
        <NumberField aria-label={title} value={n} min={0} step={step} onValueChange={(v) => setting.update(String(v ?? 0))} className="w-44" />
        <span className="text-meta text-muted-foreground">{words(n)}</span>
        {setting.dirty && (
          <Button size="dense" onClick={save} className="ml-auto">
            {tc("save")}
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

/**
 * Models and keys: the organisation's connections, and what the shared key may be
 * spent on — which models people are offered, how much context a conversation may
 * fill, and which model does the housekeeping.
 */
export default function ModelsSection() {
  const t = useTranslations("settings.connections");
  const tc = useTranslations("common");
  const minCtx = useSetting("model_min_context", String(DEFAULT_MODEL_MIN_CONTEXT));
  const maxPrice = useSetting("model_max_price", "0");
  const maxCtx = useSetting("max_context_tokens", "0");
  const auxModel = useSetting("aux_model", "");
  const [resyncing, setResyncing] = useState(false);
  const [tuning, setTuning] = useState(false);
  const mobile = useIsMobile();

  const summary = [
    Number(minCtx.value) > 0 ? t("sumLongOnly") : t("sumAll"),
    Number(maxPrice.value) > 0 ? t("sumPriceCap") : t("sumNoPriceCap"),
    Number(maxCtx.value) > 0 && t("sumCompact"),
  ]
    .filter(Boolean)
    .join(", ");

  const tokens = (n: number) =>
    n >= 1_000_000 ? t("tokensM", { value: (n / 1_000_000).toFixed(1) }) : t("tokensK", { value: (n / 1_000).toFixed(0) });

  const resync = async () => {
    setResyncing(true);
    try {
      const res = await fetch("/api/admin/models/resync", { method: "POST" });
      if (!res.ok) throw new Error();
      clearClientModelsCache();
      const { openrouter } = await res.json();
      toast.success(t("resyncDone", { count: openrouter ?? 0 }));
    } catch {
      toast.error(t("resyncFailed"));
    } finally {
      setResyncing(false);
    }
  };

  const auxPicker = (
    <ModelPicker
      variant="field"
      className="w-72 max-md:w-full"
      value={auxModel.value}
      onChange={async (ref) => {
        auxModel.update(ref);
        if (await auxModel.persist(ref)) toast.success(tc("saved"));
        else toast.error(t("auxModelSaveFailed"));
      }}
      placeholder={t("auxModelSame")}
      clearable
    />
  );

  const tuneButton = (
    <Button variant="fill" size="dense" aria-expanded={tuning} aria-controls="model-limits" onClick={() => setTuning((v) => !v)}>
      {t("tune")}
      <ChevronDown className={cn("transition-transform", tuning && "rotate-180")} />
    </Button>
  );

  return (
    <>
      <ProviderList isAdmin title={t("providersTitle")} description={t("providersDesc")} />

      {!minCtx.loading && (
        <Section title={t("peopleSee")} description={t("peopleSeeDesc")}>
          <Group>
            {/* The summary's action opens the numbers behind it. */}
            <SettingRow title={t("sumModels")} hint={summary} control={mobile ? undefined : tuneButton}>
              {mobile && tuneButton}
            </SettingRow>
            {/* An empty value means "the conversation's own model", which `clearable` restores.
                At the row's end on a wide screen, under the words on a phone. */}
            <SettingRow id="aux-model" title={t("auxModel")} hint={t("auxModelHint")} control={mobile ? undefined : auxPicker}>
              {mobile && auxPicker}
            </SettingRow>
          </Group>
          <Collapsible open={tuning} onOpenChange={setTuning} className="pt-2.5">
            <CollapsibleContent id="model-limits">
              <Group>
                <LimitRow
                  id="min-context"
                  setting={minCtx}
                  title={t("minContext")}
                  hint={t("minContextHint")}
                  words={(n) => (n > 0 ? tokens(n) : t("noContextFloor"))}
                  step={1000}
                  failed={t("minContextSaveFailed")}
                />
                <LimitRow
                  id="max-price"
                  setting={maxPrice}
                  title={t("maxPrice")}
                  hint={t("maxPriceHint")}
                  words={(n) => (n > 0 ? t("perMillion", { value: n % 1 === 0 ? n.toFixed(0) : n.toFixed(2) }) : t("noPriceCap"))}
                  step={1}
                  failed={t("maxPriceSaveFailed")}
                />
                <LimitRow
                  id="max-context-tokens"
                  setting={maxCtx}
                  title={t("maxContextTokens")}
                  hint={t("maxContextTokensHint")}
                  words={(n) => (n > 0 ? tokens(n) : t("noContextCap"))}
                  step={1000}
                  failed={t("maxContextTokensSaveFailed")}
                />
                <SettingRow
                  title={t("resyncModels")}
                  hint={t("resyncModelsHint")}
                  control={
                    <Button size="dense" variant="fill" onClick={resync} disabled={resyncing}>
                      {resyncing && <Loader2 className="animate-spin" />}
                      {t("resyncModelsButton")}
                    </Button>
                  }
                />
              </Group>
            </CollapsibleContent>
          </Collapsible>
        </Section>
      )}
    </>
  );
}
