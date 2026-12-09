"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import { SettingsError, SettingsSkeleton } from "@/components/settings/shell";
import { memoryApi } from "@/components/settings/memory/api";
import { MemoryArchive, MemoryConflicts, MemoryStale } from "@/components/settings/memory/review";
import { FactList, MemoryRules, MemoryTopicDetail, MemoryTopicList, TopicRows } from "@/components/settings/memory/topics";
import { useMemoryPage, useMemorySwitch } from "@/components/settings/memory/use-memory";
import type { ScopeView } from "@/lib/vault/memory-page";

/**
 * What the assistant remembers, as short topic files the person can open, read and
 * delete. Rules first (the only thing typed here), then what waits on the person (stale
 * facts, disagreements), then the files under their four headings, facts filed under
 * nothing, each project's memory, and last the two different acts the mockup keeps
 * apart: pausing (the switch at the top, reversible) and forgetting everything (at the
 * foot, not).
 *
 * Memory is not WRITTEN in words here: that already works in an ordinary chat, where the
 * person sees what the assistant did. Every fact is live from the moment it is written;
 * the trust line under it is what tells their own words from the assistant's guess.
 */
export default function MemorySection() {
  const t = useTranslations("settings.memory");
  const tc = useTranslations("common");
  const { data, failed, reload } = useMemoryPage();
  const memory = useMemorySwitch(() => toast.error(t("saveFailed")));
  // Which file is open, by id, so a re-read after a delete inside it keeps it open — and
  // a file deleted between two reads resolves to nothing, which closes it.
  const [openId, setOpenId] = useState<string | null>(null);

  const scopes = data?.scopes ?? [];
  const open = openId ? scopes.flatMap((s) => s.topics).find((x) => x.id === openId) : undefined;
  if (open) return <MemoryTopicDetail topic={open} onBack={() => setOpenId(null)} onChanged={reload} />;

  const own = scopes.find((s) => s.scope === "user");
  const projects = scopes.filter((s) => s.scope === "project");
  const stale = scopes.flatMap((s) => [...s.topics.flatMap((x) => x.facts), ...s.unfiled]).filter((f) => f.stale);
  const nothingYet = !!data && scopes.every((s) => !s.topics.length && !s.factsTotal && !s.archive.length && !s.conflicts.length);

  return (
    <>
      <Group className="shrink-0">
        <SettingRow
          id="memory-enabled"
          title={t("enabled")}
          hint={memory.lockedOff ? t("enabledLocked") : t("enabledHint")}
          disabled={memory.lockedOff}
          onLabelClick={() => memory.set(!memory.on)}
          control={<Switch checked={memory.on} disabled={memory.lockedOff || !memory.ready} onCheckedChange={memory.set} aria-label={t("enabled")} />}
        />
      </Group>

      {failed && !data ? (
        <SettingsError message={t("loadError")} action={<Button variant="fill" size="dense" onClick={reload}>{tc("retry")}</Button>} />
      ) : !data ? (
        <SettingsSkeleton header={false} rows={2} />
      ) : (
        <>
          <MemoryRules title={t("rulesTitle")} rules={own?.rules ?? []} onChanged={reload} />
          {nothingYet ? (
            <EmptyState card title={t("emptyTitle")} hint={t("empty")} />
          ) : (
            <>
              <MemoryStale facts={stale} onChanged={reload} />
              {own && <ScopeBody scope={own} expiresAt={data.archiveExpiresAt} onOpen={setOpenId} onChanged={reload} />}
              {projects.map((p) => (
                <Section key={p.projectId} title={t("projectMemory", { name: p.projectName ?? "" })}>
                  <div className="flex flex-col gap-4">
                    <MemoryRules title={t("projectRulesTitle")} rules={p.rules} projectId={p.projectId} onChanged={reload} />
                    <ScopeBody scope={p} expiresAt={data.archiveExpiresAt} onOpen={setOpenId} onChanged={reload} project />
                  </div>
                </Section>
              ))}
              <ForgetEverything
                rules={scopes.reduce((n, s) => n + s.rules.length, 0)}
                facts={scopes.reduce((n, s) => n + s.factsTotal, 0)}
                onChanged={reload}
              />
            </>
          )}
        </>
      )}
    </>
  );
}

/** One scope's disagreements, files, unfiled facts and archive. A project's files are
 *  one list; the person's own sit under the four headings. */
function ScopeBody({ scope, expiresAt, onOpen, onChanged, project }: {
  scope: ScopeView;
  expiresAt: string;
  onOpen: (id: string) => void;
  onChanged: () => void;
  project?: boolean;
}) {
  const t = useTranslations("settings.memory");
  return (
    <>
      <MemoryConflicts conflicts={scope.conflicts} onChanged={onChanged} />
      {project ? <TopicRows topics={scope.topics} onOpen={onOpen} /> : <MemoryTopicList topics={scope.topics} onOpen={onOpen} />}
      {!!scope.unfiled.length && (
        <Section title={t("unfiledTitle")} description={t("unfiledHint")}>
          <FactList facts={scope.unfiled} total={scope.unfiledTotal} onChanged={onChanged} />
        </Section>
      )}
      <MemoryArchive archive={scope.archive} expiresAt={expiresAt} onChanged={onChanged} />
    </>
  );
}

/** Forget everything: the one act here with no undo, so it is confirmed, and both the
 *  row and the dialog say how much goes and what stays. */
function ForgetEverything({ rules, facts, onChanged }: { rules: number; facts: number; onChanged: () => void }) {
  const t = useTranslations("settings.memory");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const forget = async () => {
    setBusy(true);
    const ok = await memoryApi.forgetAll();
    setBusy(false);
    if (!ok) return toast.error(t("resetFailed"));
    toast.success(t("resetDone"));
    onChanged();
  };
  return (
    <Group className="shrink-0">
      <SettingRow
        title={t("resetTitle")}
        hint={t("resetCount", { rules, facts })}
        control={<Button variant="fill" disabled={busy} onClick={() => setConfirming(true)}>{t("reset")}</Button>}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        onConfirm={forget}
        title={t("resetConfirm")}
        description={t("resetConfirmBody", { facts })}
        confirmLabel={t("reset")}
      />
    </Group>
  );
}
