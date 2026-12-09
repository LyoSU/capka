/**
 * A flat index of every setting, so "where do I change X" stops being a question
 * the user has to answer by opening pages one at a time.
 *
 * Entries are DECLARED here rather than scraped from the rendered pages: a page is
 * a client component whose text only exists once React has run it, and half the
 * pages are admin-only, so there is nothing to scrape from the sidebar's point of
 * view. The cost of declaring is that a new setting has to be added here too —
 * which is exactly what `__tests__/settings-directory.test.ts` checks, by requiring every
 * entry to name a page that exists and a translation key that resolves.
 *
 * `label`, `page` and `keywordsKey` are i18n key paths resolved by the caller
 * against the root catalog, so the search reads the SAME words as the page it
 * links to. The keyword lists carry what someone actually types when they don't
 * know our vocabulary ("gpt" for providers) — and each locale's list also carries
 * the English jargon, since a non-English speaker still types `prompt`.
 */
export interface SettingsEntry {
  /** Page path plus the row's anchor id, e.g. "/admin/rules#agent-instructions". */
  href: string;
  /** i18n key path for the row's own name. */
  label: string;
  /** i18n key path for the page this lives on — shown as the result's breadcrumb. */
  page: string;
  /** i18n key path for the row's extra search terms, space-separated. Never displayed. */
  keywordsKey?: string;
  adminOnly?: boolean;
  /** Visible to a non-admin only while the instance lets them bring their own key.
   *  Distinct from `adminOnly`, which hides a row from non-admins outright. */
  needsOwnKeys?: boolean;
}

/**
 * The entries a given viewer may see.
 *
 * Shared rather than re-derived per surface: the settings sidebar and the ⌘K
 * palette list the same directory, and when only one of them applied the own-keys
 * rule a member on a shared-key instance could reach the provider-key page through
 * the palette — the one thing this product keeps admin-only on purpose.
 */
export function visibleSettings(
  entries: SettingsEntry[],
  { isAdmin, ownKeysAllowed }: { isAdmin: boolean; ownKeysAllowed: boolean },
): SettingsEntry[] {
  return entries.filter(
    (e) => (!e.adminOnly || isAdmin) && (!e.needsOwnKeys || isAdmin || ownKeysAllowed),
  );
}

export const SETTINGS_DIRECTORY: SettingsEntry[] = [
  // ── Personal ──────────────────────────────────────────────────────────────
  { href: "/settings", label: "settings.general.name", page: "settings.shell.nav.general", keywordsKey: "settings.search.profile" },
  { href: "/settings", label: "settings.general.theme", page: "settings.shell.nav.general", keywordsKey: "settings.search.theme" },
  { href: "/settings", label: "language.label", page: "settings.shell.nav.general", keywordsKey: "settings.search.language" },
  { href: "/settings/connectors#telegram", label: "settings.integrations.link.title", page: "settings.shell.nav.connectors", keywordsKey: "settings.search.telegramAccount" },
  { href: "/settings/memory#memory-enabled", label: "settings.memory.enabled", page: "settings.shell.nav.memory", keywordsKey: "settings.search.memoryEnabled" },
  { href: "/settings/memory", label: "settings.memory.factsTitle", page: "settings.shell.nav.memory", keywordsKey: "settings.search.memoryFacts" },
  { href: "/settings/connectors", label: "settings.connections.own.title", page: "settings.shell.nav.connectors", keywordsKey: "settings.search.connections", needsOwnKeys: true },
  { href: "/settings/connectors", label: "settings.shell.nav.connectors", page: "settings.shell.nav.connectors", keywordsKey: "settings.search.skills" },
  { href: "/settings/automations", label: "settings.automations.title", page: "settings.shell.nav.automations", keywordsKey: "settings.search.automations" },

  // ── Organization ──────────────────────────────────────────────────────────
  { href: "/admin/models", label: "settings.connections.title", page: "settings.shell.admin.nav.models", keywordsKey: "settings.search.connections", adminOnly: true },
  { href: "/admin/connections", label: "settings.skills.title", page: "settings.shell.admin.nav.connections", keywordsKey: "settings.search.skills", adminOnly: true },
  { href: "/admin/rules#agent-instructions", label: "settings.agent.instructions.title", page: "settings.shell.admin.nav.rules", keywordsKey: "settings.search.agentInstructions", adminOnly: true },
  { href: "/admin/rules#sandbox-enabled", label: "settings.agent.abilities.sandbox", page: "settings.shell.admin.nav.rules", keywordsKey: "settings.search.sandbox", adminOnly: true },
  { href: "/admin/rules#agent-autonomy", label: "settings.agent.autonomy.title", page: "settings.shell.admin.nav.rules", keywordsKey: "settings.search.autonomy", adminOnly: true },
  { href: "/admin/rules#agent-mode", label: "settings.agent.mode.title", page: "settings.shell.admin.nav.rules", keywordsKey: "settings.search.agentMode", adminOnly: true },
  { href: "/admin/people", label: "settings.usersPage.title", page: "settings.shell.admin.nav.people", keywordsKey: "settings.search.users", adminOnly: true },
  { href: "/admin/people#signin", label: "settings.authentication.mode.title", page: "settings.shell.admin.nav.people", keywordsKey: "settings.search.signin", adminOnly: true },
  { href: "/admin/people#signin", label: "settings.authentication.telegram.title", page: "settings.shell.admin.nav.people", keywordsKey: "settings.search.telegramAuth", adminOnly: true },
  { href: "/admin/connections?tab=permissions", label: "settings.permissions.title", page: "settings.shell.admin.nav.connections", keywordsKey: "settings.search.permissions", adminOnly: true },
  { href: "/admin/spending", label: "settings.billing.mode.title", page: "settings.shell.admin.nav.spending", keywordsKey: "settings.search.billingMode", adminOnly: true },
  { href: "/admin/spending", label: "settings.billing.limits.title", page: "settings.shell.admin.nav.spending", keywordsKey: "settings.search.billingLimits", adminOnly: true },
  { href: "/admin/rules#telegram-bot", label: "settings.integrations.telegram.title", page: "settings.shell.admin.nav.rules", keywordsKey: "settings.search.telegramBot", adminOnly: true },
  { href: "/admin/security", label: "settings.security.encryptionKey", page: "settings.shell.admin.nav.security", keywordsKey: "settings.search.encryption", adminOnly: true },
  { href: "/admin/security#sandbox-network", label: "settings.security.sandboxNet", page: "settings.shell.admin.nav.security", keywordsKey: "settings.search.sandboxNetwork", adminOnly: true },
  { href: "/admin/security#block-private-urls", label: "settings.security.blockPrivate", page: "settings.shell.admin.nav.security", keywordsKey: "settings.search.blockPrivate", adminOnly: true },
  { href: "/admin/security#host-folders", label: "settings.security.hostFolders", page: "settings.shell.admin.nav.security", keywordsKey: "settings.search.hostFolders", adminOnly: true },
  { href: "/admin/security#pc-folders", label: "settings.security.pcFolders", page: "settings.shell.admin.nav.security", keywordsKey: "settings.search.pcFolders", adminOnly: true },
  { href: "/admin/spending", label: "settings.usage.title", page: "settings.shell.admin.nav.spending", keywordsKey: "settings.search.usage", adminOnly: true },
  { href: "/admin/activity", label: "settings.activity.title", page: "settings.shell.admin.nav.activity", keywordsKey: "settings.search.activity", adminOnly: true },
  { href: "/admin/updates", label: "settings.updates.title", page: "settings.shell.admin.nav.updates", keywordsKey: "settings.search.updates", adminOnly: true },
];
