"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Group, Section } from "@/components/ui/group";
import { StateGlyph } from "@/components/ui/status-pill";
import type { ArchivedView, ConflictSide, ConflictView, FactView } from "@/lib/vault/memory-page";
import { formatDay } from "./format";
import { memoryApi } from "./api";
import { Statement, TrustBadge, useReveal } from "./topics";

/**
 * What on the memory page waits on the person: a fact nobody has mentioned in a long
 * while, two facts that disagree, and the leftovers of the retired review queue. Each
 * is a decision about words, so each waits until those words are on screen — a hidden
 * statement is revealed first, then decided.
 */

/** "Is this still so?" — one card per stale fact. Keeping it arms it again; forgetting
 *  it deletes it (with the same undo as any delete). */
function StaleCard({ fact, onChanged }: { fact: FactView; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const reveal = useReveal(fact.statement);
  const [busy, setBusy] = useState(false);
  const run = async (keep: boolean) => {
    setBusy(true);
    const ok = keep ? await memoryApi.keepClaim(fact.id, fact.revision) : await memoryApi.deleteClaim(fact.id);
    setBusy(false);
    if (!ok) return toast.error(t(keep ? "keepFailed" : "deleteFailed"));
    if (!keep) toast.success(t("factDeleted"));
    onChanged();
  };
  return (
    <Card className="flex flex-col gap-2 p-3">
      <div className="flex items-start gap-2.5 px-1 pt-1">
        <StateGlyph state="need" className="mt-1 size-2.5 text-state-need" />
        <div className="min-w-0 flex-1 break-words">
          <Statement value={fact.statement} reveal={reveal} className="text-body font-semibold" />
          <p className="text-caption text-muted-foreground">{t("staleAsk")}</p>
        </div>
      </div>
      <Button disabled={busy || !reveal.shown} onClick={() => run(true)} className="w-full">{t("stillTrue")}</Button>
      <Button variant="fill" disabled={busy || !reveal.shown} onClick={() => run(false)} className="w-full">{t("forgetStale")}</Button>
    </Card>
  );
}

export function MemoryStale({ facts, onChanged }: { facts: FactView[]; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  if (!facts.length) return null;
  return (
    <Section title={t("staleTitle")} description={t("staleHint")}>
      <div className="grid gap-3 sm:grid-cols-2">
        {facts.map((f) => (
          <StaleCard key={f.id} fact={f} onChanged={onChanged} />
        ))}
      </div>
    </Section>
  );
}

function Side({ side, busy, onKeep }: { side: ConflictSide; busy: boolean; onKeep: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const reveal = useReveal(side.statement);
  return (
    <div className="flex flex-wrap items-start gap-2 py-3">
      <div className="min-w-0 flex-1 break-words max-sm:basis-full">
        <Statement value={side.statement} reveal={reveal} />
        <TrustBadge trust={side.trust} value={side.statement} extra={t("savedOn", { date: formatDay(side.at, locale) })} />
      </div>
      <Button variant="fill" size="dense" disabled={busy || !reveal.shown} title={reveal.shown ? undefined : t("revealFirst")} onClick={onKeep}>
        {t("conflictKeepOne")}
      </Button>
    </div>
  );
}

/** Two live facts that disagree: keep one (deleting the other) or both. */
function Conflict({ conflict, onChanged }: { conflict: ConflictView; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const [busy, setBusy] = useState(false);
  const resolve = async (keep: "both" | "this" | "other") => {
    setBusy(true);
    const r = await memoryApi.resolveConflict(conflict.claim.id, keep);
    setBusy(false);
    if (r !== "ok") toast.error(t("decideFailed"));
    if (r !== "failed") onChanged();
  };
  return (
    <Group>
      <Side side={conflict.claim} busy={busy} onKeep={() => resolve("this")} />
      <Side side={conflict.contested} busy={busy} onKeep={() => resolve("other")} />
      <div className="py-2">
        <Button variant="ghost" size="dense" disabled={busy} onClick={() => resolve("both")} className="-ml-4">
          {t("conflictKeepBoth")}
        </Button>
      </div>
    </Group>
  );
}

export function MemoryConflicts({ conflicts, onChanged }: { conflicts: ConflictView[]; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  if (!conflicts.length) return null;
  return (
    <Section title={t("conflictTitle")} description={t("conflictHint")}>
      <div className="flex flex-col gap-4">
        {conflicts.map((c) => (
          <Conflict key={c.claim.id} conflict={c} onChanged={onChanged} />
        ))}
      </div>
    </Section>
  );
}

/** A suggestion left from the retired review queue: keep it as a fact, or drop it. */
function Suggestion({ item, onChanged }: { item: ArchivedView; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  const reveal = useReveal(item.statement);
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "confirm" | "reject") => {
    setBusy(true);
    const r = await memoryApi.decideCandidate(item.id, decision);
    setBusy(false);
    if (r === "busy") return toast.error(t("tryAgain"));
    if (r !== "ok") toast.error(t("decideFailed"));
    if (r !== "failed") onChanged();
  };
  return (
    <div className="py-3">
      <Statement value={item.statement} reveal={reveal}>
        {item.state === "conflict" && (
          <div className="mt-1 rounded-inner bg-state-need-surface px-3 py-2 text-meta text-state-need">
            {item.conflictsWith ? (
              <>
                <p>{t("conflictReplacesOn", { date: formatDay(item.conflictsWith.at, locale) })}</p>
                <Statement value={item.conflictsWith.statement} className="text-meta" />
              </>
            ) : (
              <p>{t("reviewConflict")}</p>
            )}
          </div>
        )}
      </Statement>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="dense" disabled={busy || !reveal.shown} title={reveal.shown ? undefined : t("revealFirst")} onClick={() => decide("confirm")}>
          {t("confirm")}
        </Button>
        <Button variant="fill" size="dense" disabled={busy} onClick={() => decide("reject")}>
          {t("reject")}
        </Button>
      </div>
    </div>
  );
}

export function MemoryArchive({ archive, expiresAt, onChanged }: { archive: ArchivedView[]; expiresAt: string; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const locale = useLocale();
  if (!archive.length) return null;
  return (
    <Section title={t("archiveTitle")} description={t("archiveHint", { date: formatDay(expiresAt, locale) })}>
      <Group>
        {archive.map((item) => (
          <Suggestion key={item.id} item={item} onChanged={onChanged} />
        ))}
      </Group>
    </Section>
  );
}
