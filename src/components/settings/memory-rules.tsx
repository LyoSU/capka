"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import type { FactView } from "@/lib/vault/memory-page";
import { FactRow, reachesModel, RuleEditor, RuleRow } from "./memory-topics";
import { SettingsSection } from "./shell";

/** How many rules the manifest prints per space (`listManifestRules`, in the order shown here). */
const RULES_IN_PROMPT = 25;

/**
 * THE PERSON'S STANDING INSTRUCTIONS, first on the page: what the assistant follows every
 * turn, however long the conversation. Always rendered for the person's own memory, empty
 * or not, because this is the one place a rule can be typed rather than said in a chat.
 */
export function MemoryRules({ title, rules, projectId, onChanged }: {
  title: string;
  rules: FactView[];
  projectId?: string;
  onChanged: () => void;
}) {
  const t = useTranslations("settings.memory");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  let served = 0;

  const add = async (statement: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statement, projectId }),
      });
      if (!res.ok) throw new Error();
      setAdding(false);
      onChanged();
    } catch {
      toast.error(t("ruleSaveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title={title} description={t("rulesHint")}>
      <div className="overflow-hidden rounded-3xl bg-card shadow-hairline">
        {rules.map((rule) => {
          const first = reachesModel(rule) && ++served === RULES_IN_PROMPT + 1;
          return (
            <Fragment key={rule.id}>
              {first && (
                <FactRow>
                  <p className="text-xs leading-relaxed text-muted-foreground">{t("rulesCapped", { n: RULES_IN_PROMPT })}</p>
                </FactRow>
              )}
              <RuleRow rule={rule} onChanged={onChanged} />
            </Fragment>
          );
        })}
        <FactRow>
          {adding ? (
            <RuleEditor initial="" busy={busy} onSave={add} onCancel={() => setAdding(false)} />
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="-mx-2 flex min-h-9 w-[calc(100%+1rem)] items-center gap-2 rounded-[14px] px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11"
            >
              <Plus aria-hidden className="size-4" />
              {t("addRule")}
            </button>
          )}
        </FactRow>
      </div>
    </SettingsSection>
  );
}
