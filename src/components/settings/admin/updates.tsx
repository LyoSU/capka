"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Copy, ExternalLink } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Markdown } from "@/components/chat/markdown";
import { SettingsSkeleton } from "@/components/settings/shell";
import { useJson } from "@/components/settings/admin/use-json";
import { useSetting } from "@/hooks/use-setting";
import { copyToClipboard } from "@/lib/clipboard";

interface UpdateStatus {
  enabled: boolean;
  current: string;
  sha: string | null;
  latest: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseName: string | null;
  notes: string | null;
  publishedAt: string | null;
  error: string | null;
}

// Capka has no host access from inside its container, so updating is a host action:
// the page shows the exact command rather than pretend to do it from the browser.
const UPDATE_CMD = "cd /opt/capka && sudo ./scripts/update.sh";

export default function Updates() {
  const t = useTranslations("settings.updates");
  const locale = useLocale();
  const check = useSetting("update_check_enabled", "true");
  const { data: status } = useJson<UpdateStatus>("/api/admin/updates");
  const [copied, setCopied] = useState(false);

  if (status === undefined || check.loading) return <SettingsSkeleton header={false} rows={2} />;

  const isDev = !status || !/^v?\d/.test(status.current);
  const copy = async () => {
    if (!(await copyToClipboard(UPDATE_CMD))) return toast.error(t("copyFailed"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const toggleCheck = (on: boolean) => {
    const prev = check.value;
    const fail = () => {
      check.setValue(prev);
      toast.error(t("updateFailed"));
    };
    check.update(on ? "true" : "false");
    check.persist(on ? "true" : "false").then((ok) => !ok && fail()).catch(fail);
  };

  const pill = status?.updateAvailable ? (
    <StatusPill state="need">{t("updateAvailable", { version: status.latest ?? "" })}</StatusPill>
  ) : status && !status.enabled ? (
    <StatusPill state="neutral">{t("checksOff")}</StatusPill>
  ) : status?.error ? (
    <StatusPill state="neutral">{t("checkFailed")}</StatusPill>
  ) : status?.latest ? (
    <StatusPill state="done">{t("upToDate")}</StatusPill>
  ) : null;

  return (
    <>
      <Group>
        <SettingRow
          title={t("running")}
          hint={
            !status || isDev ? t("devBuild") : (
              <span className="font-mono">
                {status.current}
                {status.sha && ` · ${status.sha.slice(0, 7)}`}
              </span>
            )
          }
          control={pill}
        />
        <SettingRow
          title={t("autoCheck")}
          hint={t("autoCheckHint")}
          onLabelClick={() => toggleCheck(check.value === "false")}
          control={<Switch checked={check.value !== "false"} onCheckedChange={toggleCheck} />}
        />
      </Group>

      {status?.updateAvailable && (
        <Section
          title={status.releaseName || status.latest || ""}
          description={status.publishedAt ? new Date(status.publishedAt).toLocaleDateString(locale, { dateStyle: "long" }) : undefined}
          action={
            status.releaseUrl && (
              <a href={status.releaseUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "fill", size: "dense" })}>
                {t("viewChangelog")}
                <ExternalLink />
              </a>
            )
          }
        >
          {status.notes && (
            <Card className="chat-prose max-h-80 overflow-y-auto px-5 py-4 text-ui">
              <Markdown>{status.notes}</Markdown>
            </Card>
          )}
        </Section>
      )}

      <Section title={t("howTo")} description={t("howToHint")}>
        <Group className="py-2">
          <div className="flex items-center gap-2 rounded-row bg-fill p-1.5 pl-3.5">
            <code className="min-w-0 flex-1 overflow-x-auto font-mono text-meta whitespace-nowrap">{UPDATE_CMD}</code>
            <Button variant="ghost" size="dense" onClick={copy}>
              {copied ? <Check /> : <Copy />}
              {copied ? t("copied") : t("copy")}
            </Button>
          </div>
        </Group>
      </Section>
    </>
  );
}
