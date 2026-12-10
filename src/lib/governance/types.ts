export type Effect = "allow" | "deny" | "ask";
/** `connector_tool` is one connector tool (`mcp__<server>__<tool>`), written only as a
 *  person's own "don't ask again" (see remember.ts) — the admin rules stay per connector. */
export type CapabilityType = "skill" | "connector" | "connector_tool";
export type PolicyScope = "system" | "user" | "project";

/** A policy row as served to the admin UI. Subject columns and their resolved
 *  display names are joined at read time so the UI never renders a raw id. */
export interface PolicyInfo {
  id: string;
  scope: PolicyScope;
  capabilityType: CapabilityType;
  capabilityKey: string;
  effect: Effect;
  userId: string | null;
  projectId: string | null;
  userName: string | null;
  userEmail: string | null;
  projectName: string | null;
}

/** Minimal shape the matcher needs (pure-testable). `id` is optional so pure
 *  callers can omit it; explainPolicy returns it as `policyId` when present. */
export interface PolicyRow {
  id?: string;
  scope: PolicyScope;
  capabilityType: CapabilityType;
  capabilityKey: string;
  effect: Effect;
}

/** Resolved policy lookup for one run. */
export interface PolicyMatcher {
  effect(type: CapabilityType, key: string): Effect;
  /** Whether this person said "don't ask again" for this exact connector tool. */
  remembered(toolName: string): boolean;
}

export type AuditAction =
  | "plugin.install" | "plugin.uninstall" | "plugin.update" | "plugin.enable" | "plugin.disable"
  // One event per apply OUTCOME, as separate actions rather than one action with a
  // status in `detail`: an outcome has to be visible and filterable from the activity
  // list itself, not only after expanding a row.
  | "plugin.apply_accepted" | "plugin.apply_succeeded" | "plugin.apply_stale"
  | "plugin.apply_blocked" | "plugin.apply_failed"
  | "connector.add" | "connector.remove" | "connector.enable" | "connector.disable"
  | "skill.add" | "skill.remove" | "skill.enable" | "skill.disable"
  | "automation.add" | "automation.remove" | "automation.enable" | "automation.disable"
  | "automation.update" | "automation.run"
  | "folder.add" | "folder.remove"
  | "policy.set" | "policy.clear"
  // Chat-driven configuration changes via the `manage` control plane.
  | "settings.update" | "settings.undo"
  // Sensitive admin/security actions — privilege, account lifecycle, auth config,
  // master-key exposure, and instance billing/policy all belong in the
  // tamper-evident trail for companies.
  | "user.role_change" | "user.status_change" | "user.remove"
  | "user.suspend" | "user.reactivate" | "user.sessions_revoke" | "user.tier_change"
  | "auth_config.update" | "master_key.view" | "master_key.remove"
  | "billing.update";

/** Every AuditAction value, at runtime — the guard test asserts the i18n
 *  action dictionary covers this exactly, so a new action can never ship
 *  rendering as a raw key. */
export const AUDIT_ACTIONS = [
  "plugin.install", "plugin.uninstall", "plugin.update", "plugin.enable", "plugin.disable",
  "plugin.apply_accepted", "plugin.apply_succeeded", "plugin.apply_stale",
  "plugin.apply_blocked", "plugin.apply_failed",
  "connector.add", "connector.remove", "connector.enable", "connector.disable",
  "skill.add", "skill.remove", "skill.enable", "skill.disable",
  "automation.add", "automation.remove", "automation.enable", "automation.disable",
  "automation.update", "automation.run",
  "folder.add", "folder.remove",
  "policy.set", "policy.clear",
  "settings.update", "settings.undo",
  "user.role_change", "user.status_change", "user.remove",
  "user.suspend", "user.reactivate", "user.sessions_revoke", "user.tier_change",
  "auth_config.update", "master_key.view", "master_key.remove",
  "billing.update",
] as const satisfies readonly AuditAction[];

// Compile-time completeness: if a new AuditAction is added to the union above
// but not to AUDIT_ACTIONS, this line fails typecheck naming the missing action.
type _MissingAuditAction = Exclude<AuditAction, (typeof AUDIT_ACTIONS)[number]>;
const _auditActionsExhaustive: [_MissingAuditAction] extends [never] ? true : _MissingAuditAction = true;
void _auditActionsExhaustive;

export interface AuditEntry {
  id: string;
  actorId: string | null;
  /** Resolved actor display name/email, joined at read time (null if the actor
   *  was a system action or the user has since been deleted). */
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetKey: string | null;
  detail: Record<string, unknown>;
  createdAt: Date | null;
}
