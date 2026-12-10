"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Group, Section, SettingRow } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AgentModeSection } from "@/components/settings/agent-mode";
import { SettingsSkeleton } from "@/components/settings/shell";
import { useJson } from "@/components/settings/admin/use-json";
import { useSetting } from "@/hooks/use-setting";
import { CAPABILITY_GROUPS, parseAgentProfile, type AgentProfile } from "@/lib/agents/profile";

/**
 * Rules: what the assistant IS, for everyone — the shared instructions, what it may
 * do, how its prompt is composed, and the Telegram bot people reach it through.
 * Switches save on flip (optimistic, rolled back on failure); turning a capability
 * OFF for everyone waits for a yes first.
 */
export default function Rules() {
  const t = useTranslations("settings.agent");
  const tc = useTranslations("common");
  const autonomy = useSetting("agent_autonomy", "supervised");
  const instructions = useSetting("agent_instructions", "");
  const reasoning = useSetting("reasoning_visible_default", "false");
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [pending, setPending] = useState<AgentProfile | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/settings/agent-profile", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setProfile(parseAgentProfile(d)))
      .catch(() => {});
    return () => ac.abort();
  }, []);

  // A half-written instruction is the one thing here a stray close can lose.
  useEffect(() => {
    if (!instructions.dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [instructions.dirty]);

  if (profile === null || autonomy.loading || instructions.loading || reasoning.loading) return <SettingsSkeleton header={false} rows={2} />;

  const saveProfile = (next: AgentProfile) => {
    const prev = profile;
    setProfile(next);
    const fail = () => {
      setProfile(prev);
      toast.error(t("saveFailed"));
    };
    fetch("/api/settings/agent-profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) })
      .then((r) => !r.ok && fail())
      .catch(fail);
  };
  const requestProfile = (next: AgentProfile) =>
    CAPABILITY_GROUPS.some((g) => profile.capabilities[g] && !next.capabilities[g]) ? setPending(next) : saveProfile(next);
  const setSandbox = (on: boolean) => requestProfile({ ...profile, capabilities: { ...profile.capabilities, sandbox: on } });

  const toggleAutonomy = (on: boolean) => {
    const prev = autonomy.value;
    const fail = () => {
      autonomy.setValue(prev);
      toast.error(t("saveFailed"));
    };
    autonomy.setValue(on ? "autonomous" : "supervised");
    autonomy.persist(on ? "autonomous" : "supervised").then((ok) => !ok && fail()).catch(fail);
  };

  const toggleReasoning = (on: boolean) => {
    const prev = reasoning.value;
    const fail = () => {
      reasoning.setValue(prev);
      toast.error(t("saveFailed"));
    };
    reasoning.setValue(on ? "true" : "false");
    reasoning.persist(on ? "true" : "false").then((ok) => !ok && fail()).catch(fail);
  };

  const saveInstructions = async () => {
    if (await instructions.persist(instructions.value)) toast.success(t("saved"));
    else toast.error(t("saveFailed"));
  };

  return (
    <>
      <Section
        title={t("instructions.title")}
        description={t("instructions.desc")}
        footnote={t("instructions.note")}
        action={instructions.dirty && <Button size="dense" onClick={saveInstructions}>{tc("save")}</Button>}
      >
        <Textarea
          id="agent-instructions"
          aria-label={t("instructions.title")}
          value={instructions.value}
          onChange={(e) => instructions.update(e.target.value)}
          placeholder={t("instructions.placeholder")}
          className="min-h-32 scroll-mt-24"
        />
      </Section>

      <Section title={t("abilities.title")} description={t("abilities.desc")}>
        <Group>
          <SettingRow
            id="sandbox-enabled"
            title={t("abilities.sandbox")}
            hint={t("abilities.sandboxHint")}
            onLabelClick={() => setSandbox(!profile.capabilities.sandbox)}
            control={<Switch checked={profile.capabilities.sandbox} onCheckedChange={setSandbox} />}
          />
          <SettingRow
            id="agent-autonomy"
            title={t("autonomy.title")}
            hint={t("autonomy.hint")}
            onLabelClick={() => toggleAutonomy(autonomy.value !== "autonomous")}
            control={<Switch checked={autonomy.value === "autonomous"} onCheckedChange={toggleAutonomy} />}
          />
        </Group>
      </Section>

      <Section title={t("reasoning.section")}>
        <Group>
          <SettingRow
            id="reasoning-default"
            title={t("reasoning.title")}
            hint={t("reasoning.hint")}
            onLabelClick={() => toggleReasoning(reasoning.value !== "true")}
            control={<Switch checked={reasoning.value === "true"} onCheckedChange={toggleReasoning} />}
          />
        </Group>
      </Section>

      <Section title={t("mode.title")} description={t("mode.desc")}>
        <AgentModeSection scope="org" profile={profile} onChange={requestProfile} isAdmin hasInstructions={!!instructions.value.trim()} />
      </Section>

      <TelegramBot />

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        onConfirm={() => pending && saveProfile(pending)}
        title={t("confirmOff.title")}
        description={t("confirmOff.body")}
        confirmLabel={t("confirmOff.confirm")}
      />
    </>
  );
}

/** The instance's Telegram bot token. Personal account linking lives in each
 *  person's own Connections. */
function TelegramBot() {
  const t = useTranslations("settings.integrations");
  const ta = useTranslations("settings.agent");
  const tc = useTranslations("common");
  const stored = useJson<{ value?: string | null }>("/api/settings?key=telegram_bot_token");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const hasToken = !!stored.data?.value;

  const save = async () => {
    if (!token.trim()) return toast.error(t("enterToken"));
    setSaving(true);
    try {
      const res = await fetch("/api/settings/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: token.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(t("saveTokenFailed"));
      toast.success(t("botConnected", { username: data.botUsername }));
      // The API's `warning` is operator English; only its presence is used.
      if (data.warning) toast.warning(t("botStartWarning"));
      setToken("");
      stored.reload();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title={t("telegram.title")} description={t("telegram.desc")} footnote={ta("telegramLinkHint")}>
      <Group id="telegram-bot" className="scroll-mt-24">
        <SettingRow
          title={ta("telegramToken")}
          control={
            stored.data === undefined ? (
              <StatusPill state="work">{t("checking")}</StatusPill>
            ) : (
              <StatusPill state={hasToken ? "done" : "neutral"}>{t(hasToken ? "tokenConfigured" : "notConfigured")}</StatusPill>
            )
          }
        >
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              aria-label={ta("telegramToken")}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={hasToken ? t("telegram.placeholderReplace") : "123456:ABC-DEF…"}
            />
            <Button type="submit" variant="fill" disabled={saving || !token.trim()}>
              {tc("save")}
            </Button>
          </form>
        </SettingRow>
      </Group>
    </Section>
  );
}
