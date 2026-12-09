"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { SettingsSkeleton } from "@/components/settings/shell";
import { useJson } from "@/components/settings/admin/use-json";
import { useSetting } from "@/hooks/use-setting";
import { copyToClipboard } from "@/lib/clipboard";

type Setting = ReturnType<typeof useSetting>;

/**
 * Security: the perimeter only — the key that encrypts stored provider keys, what the
 * sandbox may reach on the network, and which real folders may be handed to it. The
 * sandbox-only rows are absent (not disabled) while the sandbox itself is off.
 */
export default function Security() {
  const t = useTranslations("settings.security");
  const sandboxNet = useSetting("sandbox_network", "none");
  const blockPrivate = useSetting("block_private_provider_urls", "false");
  const hostFolders = useSetting("host_folder_access", "false");
  const pcFolders = useSetting("pc_folder_access", "off");
  // null = controller unreachable: leave the switch interactive rather than lie.
  const caps = useJson<{ allowNetwork: boolean | null }>("/api/settings/sandbox-capabilities");
  const agent = useJson<{ capabilities?: { sandbox?: boolean } }>("/api/settings/agent-profile");

  if ([sandboxNet, blockPrivate, hostFolders, pcFolders].some((s) => s.loading) || agent.data === undefined) {
    return <SettingsSkeleton header={false} rows={3} />;
  }
  // Unknown (request failed) shows the rows: one extra row beats a blank page.
  const sandboxOn = agent.data?.capabilities?.sandbox ?? true;
  const netBlocked = caps.data?.allowNetwork === false;

  // Optimistic with rollback; success is silent, the control is the receipt.
  const save = (s: Setting, next: string) => {
    const prev = s.value;
    if (next === prev) return;
    const fail = () => {
      s.setValue(prev);
      toast.error(t("updateFailed"));
    };
    s.update(next);
    s.persist(next).then((ok) => !ok && fail()).catch(fail);
  };
  const flag = (s: Setting) => ({
    onLabelClick: () => save(s, String(s.value !== "true")),
    control: <Switch checked={s.value === "true"} onCheckedChange={(on) => save(s, String(on))} />,
  });

  return (
    <>
      <MasterKey />

      <Section title={t("network")} description={t("networkDesc")} footnote={t("networkNote")}>
        <Group>
          {sandboxOn && (
            <SettingRow
              id="sandbox-network"
              title={t("sandboxNet")}
              hint={t("sandboxNetHint")}
              warning={netBlocked ? t("sandboxNetBlocked") : undefined}
              disabled={netBlocked}
              onLabelClick={() => save(sandboxNet, sandboxNet.value === "bridge" ? "none" : "bridge")}
              control={
                <Switch
                  checked={sandboxNet.value === "bridge"}
                  disabled={netBlocked}
                  onCheckedChange={(on) => save(sandboxNet, on ? "bridge" : "none")}
                />
              }
            />
          )}
          <SettingRow id="block-private-urls" title={t("blockPrivate")} hint={t("blockPrivateHint")} {...flag(blockPrivate)} />
        </Group>
      </Section>

      {sandboxOn ? (
        <Section title={t("folders")} description={t("foldersDesc")}>
          <Group>
            <SettingRow id="host-folders" title={t("hostFolders")} hint={t("hostFoldersHint")} {...flag(hostFolders)} />
            <SettingRow id="pc-folders" title={t("pcFolders")} hint={t("pcFoldersHint")}>
              <Segmented
                as="radiogroup"
                label={t("pcFolders")}
                value={pcFolders.value as "off" | "admins" | "everyone"}
                onChange={(v) => save(pcFolders, v)}
                options={(["off", "admins", "everyone"] as const).map((v) => ({ key: v, label: t(`folder_${v}`) }))}
              />
            </SettingRow>
          </Group>
        </Section>
      ) : (
        <p className="px-4 text-meta text-muted-foreground">
          {t("sandboxOffNote")}{" "}
          <Link href="/admin/rules#sandbox-enabled" className="font-medium text-foreground underline underline-offset-4">
            {t("sandboxOffLinkRules")}
          </Link>
        </p>
      )}
    </>
  );
}

/**
 * The master key both encrypts provider keys and signs sessions, so the safe move is
 * the SAME value into the environment, never a new one. Three states: stored in the
 * database (copy the line to .env), safe with a stale database copy (remove it), safe.
 * No key at all has nothing to say and says nothing.
 */
function MasterKey() {
  const t = useTranslations("settings.security.masterKey");
  const ts = useTranslations("settings.security");
  const tc = useTranslations("common");
  const status = useJson<{ source: "env" | "db" | "none"; dbKeyPresent: boolean; key: string | null }>("/api/admin/security");
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState(false);
  const s = status.data;
  if (s === undefined || s === null || s.source === "none") return null;
  const envLine = `CAPKA_MASTER_KEY=${s.key ?? ""}`;

  const copy = async () => {
    if (!(await copyToClipboard(envLine))) return toast.error(tc("error"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const remove = async () => {
    setRemoving(true);
    const ok = await fetch("/api/admin/security", { method: "DELETE" }).then((r) => r.ok, () => false);
    setRemoving(false);
    if (!ok) return toast.error(t("removeFailed"));
    toast.success(t("removed"));
    status.set({ ...s, dbKeyPresent: false });
  };

  return (
    <Section title={ts("encryptionKey")} description={ts("encryptionKeyDesc")}>
      <Group>
        {s.source === "db" ? (
          <SettingRow
            title={t("insecureTitle")}
            hint={t("insecureBody")}
            leading={<span aria-hidden className="size-2.5 shrink-0 rounded-full bg-state-need" />}
          >
            <div className="flex items-center gap-2 rounded-row bg-fill p-1.5 pl-3.5">
              <code className="min-w-0 flex-1 font-mono text-meta break-all">{envLine}</code>
              <Button variant="ghost" size="dense" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? tc("copied") : tc("copy")}
              </Button>
            </div>
            <p className="pt-2 text-caption text-muted-foreground">{t("restartHint")}</p>
          </SettingRow>
        ) : s.dbKeyPresent ? (
          <SettingRow
            title={t("secureLeftover")}
            leading={<span aria-hidden className="size-2.5 shrink-0 rounded-full bg-state-need" />}
            control={
              <Button variant="fill" size="dense" onClick={remove} disabled={removing}>
                {t("removeDbCopy")}
              </Button>
            }
          />
        ) : (
          <SettingRow title={t("secureClean")} control={<StatusPill state="done">{t("protected")}</StatusPill>} />
        )}
      </Group>
    </Section>
  );
}
