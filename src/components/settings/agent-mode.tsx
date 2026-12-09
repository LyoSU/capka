"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { IconButton } from "@/components/ui/button";
import { Group, SettingRow } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import {
  ASSISTANT_PROFILE, RAW_PROFILE, CAPABILITY_GROUPS, BACKGROUND_PASSES, presetOf, type AgentProfile,
} from "@/lib/agents/profile";
import { cn } from "@/lib/utils";

/**
 * "Agent mode" — a capability allow-list plus prompt composition, for both levels it
 * exists at (a project's own profile, and the org-wide ceiling on Rules): same shape,
 * same semantics, one component.
 *
 * The PRESET is one plain-language choice anyone can make; the per-group switches are
 * admin-only and fold away behind "Advanced". The preset is DERIVED from the profile
 * (`presetOf`), never stored beside it. Anything the org `ceiling` forbids shows as a
 * locked switch, with a line saying who locked it.
 */
export function AgentModeSection({
  profile, onChange, isAdmin, hasInstructions, ceiling, scope = "project",
}: {
  profile: AgentProfile;
  onChange: (p: AgentProfile) => void;
  isAdmin?: boolean;
  /** Whether instructions exist at this level — drives the "no system prompt at all" warning. */
  hasInstructions: boolean;
  /** The org ceiling this level is clamped by. Omitted at org scope, which IS the ceiling. */
  ceiling?: AgentProfile;
  scope?: "project" | "org";
}) {
  const t = useTranslations("projects.form.agent");
  const [open, setOpen] = useState(false);
  const preset = presetOf(profile);
  const lockedGroup = (g: (typeof CAPABILITY_GROUPS)[number]) => (ceiling ? !ceiling.capabilities[g] : false);
  const lockedPass = (k: (typeof BACKGROUND_PASSES)[number]) => (ceiling ? !ceiling.background[k] : false);
  const personaLocked = ceiling?.persona === "replace";
  const sessionLocked = ceiling ? !ceiling.sessionContext : false;
  const anyLocked = CAPABILITY_GROUPS.some(lockedGroup) || BACKGROUND_PASSES.some(lockedPass) || personaLocked || sessionLocked;

  // `shown` is what the switch says, the ceiling already applied: a capability the
  // ceiling forbids reads off, a persona it forces reads on.
  const toggle = (title: string, shown: boolean, locked: boolean, set: (v: boolean) => void, hint?: string) => (
    <SettingRow
      key={title}
      title={title}
      hint={hint}
      disabled={locked}
      onLabelClick={() => set(!shown)}
      control={<Switch checked={shown} disabled={locked} onCheckedChange={set} />}
    />
  );

  return (
    <Group id="agent-mode" className="scroll-mt-24">
      <SettingRow
        title={t("label")}
        hint={t(scope === "org" ? "hintOrg" : `hint.${preset}`)}
        warning={
          profile.persona === "replace" && !hasInstructions
            ? t(scope === "org" ? "rawEmptyOrg" : "rawEmpty")
            : anyLocked
              ? t("cappedByAdmin")
              : undefined
        }
      >
        {/* Under the words, not beside them: two long labels at the row's end would
            squeeze the hint into a clipped column. */}
        <Segmented
          as="radiogroup"
          label={t("label")}
          size="dense"
          value={preset === "custom" ? null : preset}
          onChange={(key) => onChange(key === "assistant" ? ASSISTANT_PROFILE : RAW_PROFILE)}
          options={[
            { key: "assistant", label: t("preset.assistant") },
            { key: "raw", label: t("preset.raw") },
          ]}
          readout={preset === "custom" ? t("preset.custom") : undefined}
        />
      </SettingRow>
      {isAdmin && (
        <SettingRow
          title={t("advanced")}
          hint={t(scope === "org" ? "advancedNoteOrg" : "advancedNote")}
          onLabelClick={() => setOpen((v) => !v)}
          control={
            <IconButton label={t("advanced")} variant="fill" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
            </IconButton>
          }
        />
      )}
      {isAdmin && open && (
        <>
          {CAPABILITY_GROUPS.map((g) =>
            toggle(t(`cap.${g}`), profile.capabilities[g] && !lockedGroup(g), lockedGroup(g), (v) =>
              onChange({ ...profile, capabilities: { ...profile.capabilities, [g]: v } })
            )
          )}
          {BACKGROUND_PASSES.map((k) =>
            toggle(
              t(`background.${k}`),
              profile.background[k] && !lockedPass(k),
              lockedPass(k),
              (v) => onChange({ ...profile, background: { ...profile.background, [k]: v } }),
              t(`background.${k}Hint`)
            )
          )}
          {toggle(t("persona"), profile.persona === "replace" || personaLocked, personaLocked, (v) =>
            onChange({ ...profile, persona: v ? "replace" : "append" })
          )}
          {toggle(t("sessionContext"), profile.sessionContext && !sessionLocked, sessionLocked, (v) => onChange({ ...profile, sessionContext: v }))}
        </>
      )}
    </Group>
  );
}
