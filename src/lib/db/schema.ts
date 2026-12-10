import {
  pgTable, text, boolean, timestamp, date, integer, jsonb, index, uniqueIndex, bigint, numeric,
  primaryKey, check, foreignKey, customType, type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** Postgres `tsvector`. Drizzle has no built-in for it, and every column of this type here
 *  is generated, so nothing in TypeScript ever constructs a value of it — it exists so the
 *  index declarations can name the column. */
const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => "tsvector" });

/**
 * The whitespace class `vault_search_documents`' `norm_*` columns collapse, written out
 * codepoint by codepoint because the obvious `\s` does NOT mean the same thing on the two
 * sides of this feature. `text.ts::norm` runs JS `\s` on the QUERY side; Postgres's ARE
 * `\s` is `[[:space:]]`, and this database was measured: it collapses TAB and U+2003 but
 * leaves U+00A0 and U+FEFF alone. One pasted non-breaking space would then normalize one
 * way in the stored column and the other way in the query, and the trigram lane would
 * silently stop matching. This set is exactly what JS `\s` matches and `[[:space:]]` may
 * not — U+200B is absent because JS does not match it either.
 *
 * The fix belongs HERE and never in `norm`: see that function's docstring.
 */
const NORM_WHITESPACE = "[[:space:]\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+";

/** `lower(trim(collapse(expr)))` — one copy, three generated columns. */
const normalized = (expr: string) =>
  sql.raw(`lower(btrim(regexp_replace(${expr}, '${NORM_WHITESPACE}', ' ', 'g')))`);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  isEncrypted: boolean("is_encrypted").default(false),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const users = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false),
  image: text("image"),
  role: text("role").notNull().default("user"), // "admin" | "user" | "viewer"
  // Account lifecycle. "active" can use the app; "pending" signed in but awaiting
  // admin approval (registration_mode = "approval") — gated out of chat/key use;
  // "suspended" was approved then had access revoked by an admin (sessions killed);
  // "rejected" was denied. Non-active statuses are all fail-closed server-side.
  status: text("status").notNull().default("active"), // "active" | "pending" | "suspended" | "rejected"
  locale: text("locale"), // "en" | "uk" | null (null = follow browser/default)
  // The user's own agent profile, folded over the org ceiling the same way a
  // project's is (capProfile is a commutative minimum, so the order of the three
  // layers doesn't matter — see agents/profile.ts). Because the fold only ever
  // RESTRICTS, this can express "I don't want memory" but never "give me back what
  // the admin turned off". Only the `memory` bit is exposed in the UI today; the
  // rest of the shape is stored so a later per-user switch needs no migration.
  agentProfile: jsonb("agent_profile"),
  // IANA tz (e.g. "Europe/Kyiv"), auto-detected from the browser. null → UTC.
  // Fed into the agent's volatile prompt so it knows the user's local date/time.
  timezone: text("timezone"),
  // Accent preset id (lib/accent.ts ACCENTS), validated on write. null → graphite.
  accent: text("accent"),
  // Whether chat shows the model's thinking. null → the admin default
  // (`reasoning_visible_default`, off when unset); see chat/reasoning-visibility.ts.
  showReasoning: boolean("show_reasoning"),
  // Spend tier governing this user's budget on the SHARED key. null → the
  // instance default tier (see tiers.isDefault). tierSource is a forward-looking
  // hook: today only "manual" (admin-assigned), later "auto" / "api".
  tierId: text("tier_id"),
  tierSource: text("tier_source").notNull().default("manual"), // "manual" | "auto" | "api"
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const sessions = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
});

export const accounts = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const verifications = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const providerConfigs = pgTable("provider_configs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  apiKey: text("api_key"),
  baseUrl: text("base_url"),
  defaultModel: text("default_model"),
  isActive: boolean("is_active").default(true),
  // Whether an ADMIN's connection is offered to other users on the shared key.
  // Ignored for non-admin configs (only admin keys are ever shared). Default
  // true so existing admin keys keep working as the shared pool; an admin can
  // turn it off to keep a key private to themselves.
  shared: boolean("shared").default(true),
  // Optional user-given identity for the connection — lets two configs of the
  // same provider (e.g. two LiteLLM proxies) be told apart in the picker by a
  // friendly name + brand glyph instead of an opaque host.
  label: text("label"),
  iconSlug: text("icon_slug"),
  // OpenAI transport: which wire API to drive the model over. null = "auto"
  // (real OpenAI → Responses API; a custom baseUrl → Chat Completions, since
  // OpenAI-compatible gateways implement /chat/completions only). "chat" forces
  // Chat Completions, "responses" forces the Responses API. Only the `openai`
  // provider reads this; every other provider has a single correct transport.
  apiStyle: text("api_style"),
  // Anthropic only: the workspace a user-scoped key (sk-ant-usr-…) must name in the
  // `anthropic-workspace-id` header, or Anthropic answers 400. null = not needed.
  workspaceId: text("workspace_id"),
  // User-chosen ordering of their own connections. Drives the settings list and,
  // through resolveEnabledConfigs, the order connections appear in the chat model
  // picker. Lower comes first; ties fall back to createdAt.
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [index("idx_provider_configs_user_id").on(table.userId)]);

export const chats = pgTable("chats", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // FK so a chat can't reference a non-existent (or someone else's deleted)
  // project. set null (not cascade): deleting a project should orphan its chats
  // back to project-less, not delete the conversations.
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title"),
  model: text("model"),
  // How hard the model should think in this chat: "off" | "brief" | "balanced" |
  // "deep" (see models/thinking.ts). Canonical intent, NOT a provider value —
  // each provider's legal wire value is derived per model at run time. Null =
  // never set, which reads as "balanced" (the historical hardcoded behaviour).
  thinkAmount: text("think_amount"),
  // Where the conversation originated ("web" or "telegram"). Informational: every
  // chat can be answered from the web.
  source: text("source").default("web"),
  pinned: boolean("pinned").default(false),
  archived: boolean("archived").default(false),
  // Sharing. "private" (default) = owner-only, the historical behaviour. "link"
  // = anyone holding the shareToken URL, including anonymous visitors. "users" =
  // only signed-in accounts of this instance. Enforced server-side on the public
  // route — never trust the client. Unpublishing flips this back to "private";
  // the token is kept so re-sharing reactivates the same URL.
  visibility: text("visibility").notNull().default("private"), // "private" | "link" | "users"
  // Unguessable public handle, minted on first publish and then stable. Null
  // until the chat has ever been shared. Unique so the public route can look a
  // chat up by token alone without exposing the owner's chat id.
  shareToken: text("share_token").unique(),
  // The leaf of the message tree currently shown. The visible conversation is
  // the chain from this leaf up to the root — switching branches is just moving
  // this pointer. Null = empty chat. FK is set-null so deleting a message never
  // orphans the chat (the read path re-derives a leaf when this is stale).
  activeLeafId: text("active_leaf_id").references((): AnyPgColumn => messages.id, { onDelete: "set null" }),
  // When the owner last opened this chat. Drives the sidebar's "unread reply"
  // dot: a chat is unread when it holds an assistant message newer than this.
  // Null = never opened, so any assistant reply counts as unread. Set by
  // POST /api/chats/[id]/read on open and when a watched reply finishes.
  lastReadAt: timestamp("last_read_at"),
  // "main" = the one standing conversation of a person (project_id null) or of a
  // project; "branch" = every other chat (a separate piece of work with its own
  // transcript). At most one main per scope — the two partial unique indexes below.
  // A main is never archived, shared, deleted, renamed or moved: ck_chats_main_shape
  // holds what a row can express, src/lib/conversations/main.ts the rest.
  kind: text("kind").notNull().default("branch"), // "main" | "branch"
  // The main conversation whose agent started this branch (`start_branch`, see
  // src/lib/branches/tool.ts). Null for a branch the person opened. set null: deleting
  // the main leaves the branch standing, and its report then finds no one to tell.
  parentChatId: text("parent_chat_id").references((): AnyPgColumn => chats.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_chats_user_id").on(table.userId),
  index("idx_chats_project_id").on(table.projectId),
  // Default sidebar query: owner + archive bucket, ordered by pinned/activity/id.
  // The id tail also supports deterministic keyset pagination without a sort.
  index("idx_chats_sidebar").on(table.userId, table.archived, table.pinned, table.updatedAt, table.id),
  check("ck_chats_kind", sql`${table.kind} in ('main','branch')`),
  check("ck_chats_main_shape", sql`${table.kind} <> 'main' OR (coalesce(${table.archived}, false) = false AND ${table.visibility} = 'private')`),
  // Two partial indexes rather than one NULLS NOT DISTINCT: external Postgres < 15 exists.
  uniqueIndex("uq_chats_main_personal").on(table.userId).where(sql`kind = 'main' AND project_id IS NULL`),
  uniqueIndex("uq_chats_main_project").on(table.projectId).where(sql`kind = 'main' AND project_id IS NOT NULL`),
  check("ck_chats_parent", sql`${table.parentChatId} IS NULL OR (${table.kind} = 'branch' AND ${table.parentChatId} <> ${table.id})`),
  index("idx_chats_parent").on(table.parentChatId).where(sql`parent_chat_id IS NOT NULL`),
]);

/**
 * A credential the user handed the agent FOR ONE CHAT, whose value the model never sees.
 *
 * Write-only by construction: the value is stored encrypted under the master key, injected
 * into the sandbox as an environment variable on every command of this chat, and redacted
 * out of command output before that output reaches the transcript. Only the NAME is ever
 * read back — by the list endpoint and by the system prompt — which is why there is no
 * "reveal" path anywhere in this codebase.
 *
 * Cascade on the chat IS the inverse: a secret cannot outlive the conversation it was
 * scoped to, so deleting a chat takes its credentials with it and no retention pass is
 * needed. `user_id` is the owner at the time of writing (for the audit trail); the
 * ownership check on every route goes through the CHAT, not through this column.
 */
export const chatSecrets = pgTable("chat_secrets", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Env-var shaped, normalised before it ever gets here (see chat/secrets.ts). */
  name: text("name").notNull(),
  /** Ciphertext (`iv:tag:data`), never a plaintext value. */
  valueEnc: text("value_enc").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  // One value per name per chat — the upsert target, so re-saving a name replaces
  // the credential instead of stacking a second one the injection would pick from.
  uniqueIndex("idx_chat_secrets_chat_name").on(table.chatId, table.name),
]);

export const messages = pgTable("messages", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  // Parent in the conversation tree. Null = root of the chat. Editing a message
  // or regenerating a reply inserts a *sibling* (same parent) instead of
  // deleting, so every version is preserved and reachable. Cascade so deleting a
  // node prunes its whole subtree. The tree — not created_at — defines order;
  // created_at only ranks siblings for the "‹ i/N ›" version switcher.
  parentId: text("parent_id").references((): AnyPgColumn => messages.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  content: text("content").notNull(),
  platform: text("platform").default("web"),
  telegramMessageId: integer("telegram_message_id"),
  metadata: jsonb("metadata"),
  /**
   * "UNTRUSTED CONTENT SITS BEHIND THIS ROW." Written by three producers and read by one
   * fold, and it is a COLUMN rather than a `metadata` key for a reason this file already
   * records one table down: `metadata` is replaced wholesale by every snapshot and by
   * finalization (see `message_effects`), and the one path that must never miss this write
   * is the suspend for `ask` — precisely the path a throttled, wholesale-replaced blob
   * would drop.
   *
   * ONE column serves all three marks because a compaction checkpoint IS a message row and
   * all three mean the same sentence:
   *   - an assistant row: this turn's prompt contained untrusted content (a tool result, a
   *     provider-executed search, a replayed row that already carried the mark);
   *   - a user row: this message injected native attachments;
   *   - a checkpoint row: the OR of the marks of everything its summary replaced.
   * A compacted prompt is therefore never CLEANER than the prompt it replaced.
   *
   * MONOTONIC: it only ever goes false -> true, so a concurrent or re-driven write can
   * only set what is already set. No lock, no CAS, no sequencing against the snapshot.
   */
  untrustedIngress: boolean("untrusted_ingress").notNull().default(false),
  // Pinned by the chat's owner to the bar under the header (lib/chat/pins.ts). A column,
  // not a `metadata` key, for the reason above: snapshots replace `metadata` wholesale.
  // Navigation only: never read into a prompt.
  pinnedAt: timestamp("pinned_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_messages_pinned").on(table.chatId).where(sql`pinned_at IS NOT NULL`),
  // No bare (chat_id) index: idx_messages_chat_role_created leads with chat_id and
  // serves every chat-scoped lookup, so a second one only cost each insert a write.
  index("idx_messages_created_at").on(table.createdAt),
  index("idx_messages_parent_id").on(table.parentId),
  // Sidebar unread probe: assistant messages newer than last_read_at per chat.
  index("idx_messages_chat_role_created").on(table.chatId, table.role, table.createdAt),
  // The lexical lane of message search. The expression is written out here EXACTLY
  // as `api/search/route.ts` writes it — `to_tsvector('simple', content)` — because
  // an expression index only serves a predicate that matches it character for
  // character: a different config name, or a cast, and the planner falls back to a
  // sequential scan over every message in the instance while the index sits unused.
  index("idx_messages_content_fts").using("gin", sql`to_tsvector('simple', ${table.content})`),
]);

/**
 * What a reply has ALREADY DONE — one row per tool call that actually ran.
 *
 * Deliberately NOT in `messages.metadata`: that blob is replaced wholesale by
 * every snapshot and by finalization, so an emergency trim which clears `parts`
 * erases the only evidence a call ran, and the task that continues the reply then
 * repeats a write that is not idempotent.
 *
 * Keyed by MESSAGE, not by task, because the message is the ledger's real
 * lifetime: an approval or `ask` continuation is a second task writing this same
 * row, so keying by task would split one turn's ledger in half. `producer_task_id`
 * keeps that provenance without claiming ownership.
 *
 * Bound: the cascade IS the inverse. An entry cannot outlive the reply it
 * describes, so pruning a message — or its chat — prunes its effects with it, and
 * the table needs no retention pass of its own.
 */
export const messageEffects = pgTable("message_effects", {
  messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  /** The SDK's tool-call id. What makes re-running one approved call idempotent
   *  here: the second outcome replaces the first instead of adding an entry. */
  toolCallId: text("tool_call_id").notNull(),
  producerTaskId: text("producer_task_id"),
  toolName: text("tool_name").notNull(),
  input: jsonb("input"),
  /** The call threw. It still RAN — a tool that writes before it fails has already
   *  written — which makes this the entry a restarted turn most needs to verify. */
  failed: boolean("failed").notNull().default(false),
  /**
   * False between dispatch and outcome: the row was written just before the tool was
   * entered, so it means "this may have run" rather than "this ran".
   *
   * The window it exists to describe is the one a result-time-only ledger cannot: the
   * tool starts, the worker dies, and nothing anywhere records that the workspace may
   * already have been touched. Defaults to true so every row written before this
   * column existed keeps its original meaning — those were all recorded on a result
   * or an error, which is exactly what settled means.
   */
  settled: boolean("settled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.messageId, table.toolCallId] }),
]);

export const telegramLinks = pgTable("telegram_links", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  telegramUserId: bigint("telegram_user_id", { mode: "number" }).notNull().unique(),
  telegramUsername: text("telegram_username"),
  // The chat Telegram messages flow into. Pinning it (instead of "last updated
  // chat") stops Telegram replies from leaking into web/project chats and keeps
  // project context (files + memory) consistent across both channels.
  activeChatId: text("active_chat_id").references(() => chats.id, { onDelete: "set null" }),
  linkedAt: timestamp("linked_at").defaultNow(),
}, (table) => [index("idx_telegram_links_tg_user_id").on(table.telegramUserId)]);

export const linkCodes = pgTable("link_codes", {
  code: text("code").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
});

// ── Background Tasks ─────────────────────────────────────────

export const tasks = pgTable("tasks", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  // FK so a deleted user's tasks don't orphan (and their pending holds can't
  // linger unreleasable). Cascade matches chats/messages.
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("queued"), // queued, running, completed, failed, cancelled
  error: text("error"),
  // Self-contained run payload so any worker can execute the task without the
  // originating request's in-memory state (chatId, model id, system prompt, etc.).
  payload: jsonb("payload"),
  // Durable-queue bookkeeping (FOR UPDATE SKIP LOCKED + lease/heartbeat).
  leaseExpiresAt: timestamp("lease_expires_at"),
  heartbeatAt: timestamp("heartbeat_at"),
  workerId: text("worker_id"),
  cancelRequested: boolean("cancel_requested").default(false),
  // Mid-turn instructions the user added while this turn was already running (see
  // `Steer`). Append-only from the endpoint, read per step by the runner — a
  // column on the TASK rather than a message row because a steer belongs to the
  // reply being written, and the running worker is the only thing that can place
  // it in the prompt. The runner's own read cursor is in memory, so nothing
  // rewrites this array and two workers can never fight over it.
  steers: jsonb("steers").notNull().default([]),
  attempts: integer("attempts").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_tasks_chat_id").on(table.chatId),
  index("idx_tasks_chat_status").on(table.chatId, table.status),
  index("idx_tasks_user_id_status").on(table.userId, table.status),
  index("idx_tasks_status_lease").on(table.status, table.leaseExpiresAt),
  index("idx_tasks_status_created").on(table.status, table.createdAt),
  // One pending turn per chat, enforced by the DB itself — the invariant the
  // whole queue rests on. A chat's turns are serialized (claimNextTask won't
  // start one while another is live), so a follow-up sent while the chat is
  // busy must FOLD into the single pending continuation, never spawn a second
  // independent turn. Without a hard constraint that "fold" lived only in client
  // logic, so any state the client couldn't see — another tab, a phone, a
  // Telegram message, a stale-after-failure UI — slipped a parallel turn past it
  // (the chat that "duplicated itself and ran different tasks"). This partial
  // unique index makes the duplicate physically impossible no matter how many
  // tabs/devices/workers race; enqueueTask leans on it via ON CONFLICT to
  // coalesce instead of insert. Partial (status='queued') so it constrains only
  // pending rows — running/finished tasks accumulate freely as history.
  uniqueIndex("uq_tasks_one_queued_per_chat").on(table.chatId).where(sql`status = 'queued'`),
]);

// A detached `execute_bash(background:true)` job the platform watches so the agent
// is told when it ends instead of polling `check_job` (see src/lib/tasks/background-jobs.ts).
// status: running → finished (the watcher saw it end, `result` set) → delivered (a
// running turn folded it in, or a follow-up turn was queued for it). Each arrow is a
// conditional UPDATE on the previous status, which is what makes delivery exactly-once.
export const backgroundJobs = pgTable("background_jobs", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionKey: text("session_key").notNull(),
  /** The sandbox-side id: the job's files live under /workspace/.capka/jobs/<jobId>. */
  jobId: text("job_id").notNull(),
  command: text("command").notNull(),
  /** How many automatic follow-up turns led to the turn that started this job. */
  chain: integer("chain").notNull().default(0),
  /** What a follow-up turn needs from the starting turn's payload: model, project, origin. */
  turn: jsonb("turn").notNull().default({}),
  status: text("status").notNull().default("running"),
  result: jsonb("result"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  checkedAt: timestamp("checked_at"),
  finishedAt: timestamp("finished_at"),
}, (t) => [index("idx_background_jobs_status_chat").on(t.status, t.chatId)]);

// Per-task / per-message token usage and cost, captured at finalize time.
export const usage = pgTable("usage", {
  id: text("id").primaryKey(),
  taskId: text("task_id"),
  messageId: text("message_id"),
  // FK so a deleted user's spend rows don't linger as orphans that still sum into
  // org totals (admin/usage LEFT JOINs user). Cascade matches every other
  // user-owned table; the row is history that dies with the user.
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  // WHICH connection spent it. `provider` is only the kind (litellm / azure / …),
  // so two configs of the same kind — two proxies, two departments' keys — are
  // indistinguishable without this. set null (not cascade): the spend is history
  // and must outlive the connection being disconnected; the breakdown just shows
  // it as unattributed. Null is also every row written before this column existed.
  configId: text("config_id").references(() => providerConfigs.id, { onDelete: "set null" }),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").default(0),
  outputTokens: integer("output_tokens").default(0),
  cachedInputTokens: integer("cached_input_tokens").default(0),
  // Fixed precision/scale: this is the money ledger. An unconstrained numeric let
  // JS-float round-trips store absurd-precision strings; pin it to 8 decimals.
  costUsd: numeric("cost_usd", { precision: 18, scale: 8 }),
  // Whether this spend hit the shared (admin) key vs the user's own key. Only
  // shared-key spend counts against a user's budget — own-key users pay their
  // own provider directly, so they're never throttled.
  onSharedKey: boolean("on_shared_key").default(false),
  // WHAT this spend bought: "turn" is the reply the user asked for, the rest are the
  // background calls a finished turn spawns (chat title, memory extraction, context
  // compaction). Nullable on purpose — rows written before this column existed came
  // from both kinds and nothing can tell them apart now, so they stay honestly
  // unattributed rather than being back-filled as turns they may not have been.
  purpose: text("purpose"),
  // A "hold": an estimated reservation written at the budget gate BEFORE a turn
  // runs, then reconciled to the real cost (pending=false) at finalize, or
  // released if the turn never runs. Pending rows count toward the budget so
  // concurrent turns reserve against each other (no check-then-spend race).
  pending: boolean("pending").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("idx_usage_user_created").on(t.userId, t.createdAt),
  index("idx_usage_model").on(t.model),
  // The admin "spend by connection" breakdown: group by config within a period.
  index("idx_usage_config_created").on(t.configId, t.createdAt),
  // Reconcile/release look a hold up by task id; keep that lookup cheap.
  index("idx_usage_task_pending").on(t.taskId, t.pending),
  // At most ONE outstanding hold per task. reconcileUsage settles holds by task id,
  // so a duplicate pending row would record the real cost N times (the billing leak
  // the chat-route try/finally guards against — this makes it structurally
  // impossible). reserveBudget inserts ON CONFLICT DO NOTHING against this index.
  uniqueIndex("uq_usage_one_pending_per_task").on(t.taskId).where(sql`pending`),
]);

// ── Spend tiers ──────────────────────────────────────────────
// A named set of budget caps applied per-user to SHARED-key spend, evaluated
// over three rolling windows (5h / 7d / 30d). A null cap means "unlimited" for
// that window. Exactly one row is the instance default (isDefault), used for any
// user without an explicit tierId. Today the admin edits the default tier and
// may hand-assign others; multi-tier management is a later iteration.
export const tiers = pgTable("tiers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  limit5h: numeric("limit_5h", { precision: 18, scale: 8 }), // USD cap over the last 5 hours (null = unlimited)
  limitWeek: numeric("limit_week", { precision: 18, scale: 8 }), // USD cap over the last 7 days
  limitMonth: numeric("limit_month", { precision: 18, scale: 8 }), // USD cap over the last 30 days
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [index("idx_tiers_is_default").on(t.isDefault)]);

// ── Model catalog ────────────────────────────────────────────
// Synced from OpenRouter (primary) + LiteLLM (fallback) so models, names,
// grouping and prices are never hardcoded. Drives both the model picker and
// usage cost. Admin curation (enabled/featured) survives re-syncs.
export const models = pgTable("models", {
  id: text("id").primaryKey(), // canonical id, e.g. "anthropic/claude-opus-4.1"
  source: text("source").notNull(), // "openrouter" | "litellm"
  displayName: text("display_name").notNull(), // "Anthropic: Claude Opus 4.1"
  group: text("group"), // company, e.g. "Anthropic"
  icon: text("icon"), // brand slug for the UI, e.g. "anthropic"
  contextLength: integer("context_length"),
  inputPrice: numeric("input_price", { precision: 20, scale: 12 }), // USD per token (tiny — needs deep scale)
  outputPrice: numeric("output_price", { precision: 20, scale: 12 }),
  cacheReadPrice: numeric("cache_read_price", { precision: 20, scale: 12 }),
  // Writing a prompt-cache entry is billed ABOVE base input (Anthropic: 1.25x at
  // the 5-minute TTL, 2x at one hour). Both price books report the real figure, so
  // it is synced like any other price rather than derived from a multiplier here.
  cacheWritePrice: numeric("cache_write_price", { precision: 20, scale: 12 }),
  capabilities: jsonb("capabilities"), // { vision, tools, reasoning }
  cutoff: text("cutoff"), // knowledge cutoff, e.g. "2025-03" (from Models.dev)
  openWeights: boolean("open_weights"), // open-weights model? (from Models.dev)
  enabled: boolean("enabled").default(false), // visible in picker (curated)
  featured: boolean("featured").default(false), // pinned to the top
  // When this model FIRST entered the catalog — the only column that can answer
  // "what is new here". `updatedAt` cannot: the sync rewrites it on every pass,
  // so it dates the sync, not the model. Written by the column default on insert
  // and never listed in the sync's `set`, so a resync leaves it alone (the same
  // enumerate-by-name upsert that preserves admin curation). Nullable because
  // rows that predate the column are honestly unknown rather than back-dated to
  // a day they were not seen — the picker treats unknown as "not new".
  firstSeenAt: timestamp("first_seen_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => [
  index("idx_models_group").on(t.group),
  index("idx_models_enabled").on(t.enabled),
]);

// ── Phase 1: Professional Workspace ──────────────────────────

export const projects = pgTable("projects", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  systemPrompt: text("system_prompt"),
  defaultModel: text("default_model"),
  sandboxNetwork: text("sandbox_network").default("none"), // "none" | "bridge"
  // The project's agent profile: which capability groups its agent may use, and
  // how the system prompt is composed around `systemPrompt` above. null = Capka's
  // normal assistant behaviour. One jsonb column rather than a boolean per knob
  // deliberately — see src/lib/agents/profile.ts: every field is defaulted, so a
  // new capability group parses forward on old rows and ships without a migration.
  agentProfile: jsonb("agent_profile"),
  // Tombstone for durable deletion. A non-null value hides the project from every
  // query (all reads filter `deleted_at is null`) the instant the delete transaction
  // commits, while the physical row + its cascades survive until post-commit teardown
  // (kill sandbox, wipe workspace, detach folders) succeeds. A worker tick retries
  // teardown for any row left tombstoned by a failed attempt, so there is never a
  // state where the project is visible without its files or its files outlive the row.
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_projects_user_id").on(table.userId),
  // Partial index over just the tombstoned rows — the worker's teardown-retry scan
  // (deleted_at is not null) stays cheap without indexing the all-null common case.
  index("idx_projects_deleted_at").on(table.deletedAt).where(sql`deleted_at is not null`),
]);

// ── Automations (scheduled agent runs) ───────────────────────

/** A recurring (or one-off) agent run the platform fires without an open tab.
 *  Each firing materializes a NEW ordinary chat with one user message (the
 *  prompt) and enqueues a normal task — see src/lib/automations/runs.ts. The
 *  scheduler is a tick in the in-process worker; rows are claimed with
 *  FOR UPDATE SKIP LOCKED so multiple platform replicas can't double-fire. */
export const automations = pgTable("automations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Inherited from the chat where the automation was created: run chats get the
  // same projectId, so they share the project's sandbox (workspace continuity).
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  // The user message each run starts with — the whole instruction.
  prompt: text("prompt").notNull(),
  // Optional condition sentence ("only when the event is a failed payment over
  // 100 EUR"). Checked by ONE small LLM call right before a firing is
  // materialized — see src/lib/automations/run-when.ts. A condition that is not
  // met SKIPS the firing exactly the way the daily cap does (counted, visible,
  // never a failure); a gate that cannot answer runs the automation anyway, so a
  // broken condition can never silently kill a schedule. Null = every firing runs.
  runWhen: text("run_when"),
  // Model of the creating chat; null → default resolution in the runner.
  model: text("model"),
  // {kind:"schedule", cron, timezone} | {kind:"once", at} | {kind:"webhook", timezone}
  // — see AutomationTrigger.
  trigger: jsonb("trigger").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  // The credential for a webhook trigger: the URL IS the secret (no signature, no
  // Authorization header), so it is unguessable (24 random bytes) and unique, and
  // the hook route's every refusal is the same 404 — a distinguishable answer would
  // turn this column into an oracle. Null for schedule/once rows.
  webhookToken: text("webhook_token").unique(),
  // Ceiling on firings per local day, null = no ceiling. Enforced in
  // fireAutomation for the scheduler and the webhook; a human pressing "Run now"
  // bypasses it deliberately (see runs.ts).
  maxRunsPerDay: integer("max_runs_per_day"),
  // The cap's counters, kept as a stamped day + two tallies rather than counted
  // from tasks on every firing. The day is the OWNER's local date (the trigger
  // carries the timezone — including the webhook kind, precisely so this boundary
  // is defined), and a firing whose stamped day differs resets both tallies in the
  // same statement that stamps last_task_id. `skipped_today` exists because a cap
  // hit must never be silent: it is what the settings list, the manage collection
  // and the webhook's 202 report.
  runsDay: date("runs_day"),
  runsToday: integer("runs_today").notNull().default(0),
  skippedToday: integer("skipped_today").notNull().default(0),
  // Runs that DID happen and deliberately said nothing (notify_mode
  // "when_needed" — the agent called `nothing_to_report`). Scoped to the same
  // stamped `runs_day` as the two tallies above, for the same reason: a monitor
  // that has been quiet all day must be able to say "I ran eleven times and none
  // of them was worth telling you about" — otherwise a working monitor and a dead
  // scheduler look identical from the settings list.
  quietToday: integer("quiet_today").notNull().default(0),
  // The LAST skip, with its reason: {reason:"daily_limit"|"busy"|"condition",
  // at:ISO, note?}. `skipped_today` counts, this one EXPLAINS — a tally of three
  // says nothing about whether the day's ceiling, an overlapping run or an unmet
  // condition refused them, and those three ask completely different things of
  // the person reading the list. Stamped on every skip path in fireAutomation;
  // see AutomationSkip in src/lib/automations/runs.ts for the shape.
  lastSkip: jsonb("last_skip"),
  // Where a firing's messages land. "fresh" = a NEW chat per run (the original
  // behaviour). "single" = one persistent chat, appended to like a Telegram
  // conversation, so the agent keeps the thread's history across runs.
  threadMode: text("thread_mode").notNull().default("fresh"), // "fresh" | "single"
  // Whether every run reports, or only the ones with something to say.
  // "always" (default) = today's behaviour: each run's reply is delivered and
  // marks the chat unread. "when_needed" = a MONITOR: the run gets a
  // `nothing_to_report` tool, and calling it ends the turn without a Telegram
  // message, without a notification and without an unread badge. The reply row
  // is still written — a quiet run is a run that happened, and the transcript is
  // where someone checks that the monitor is alive.
  notifyMode: text("notify_mode").notNull().default("always"), // "always" | "when_needed"
  // Whether a run's result is pushed to the owner's Telegram at all. Orthogonal
  // to `notify_mode`, which decides WHEN a run has something to say: this decides
  // WHERE that lands. False makes an automation web-only — the reply is written
  // to its chat and nothing leaves the browser — which is what someone wants for
  // a noisy digest they read on their own schedule. Default true: every row that
  // existed before this column keeps delivering exactly as it did.
  deliverTelegram: boolean("deliver_telegram").notNull().default(true),
  // The persistent chat of a "single" automation, created lazily on the first
  // firing. Deliberately NOT a FK: a deleted chat must leave the automation
  // working (the next firing simply opens a new thread), not cascade it away or
  // wedge on a dangling reference.
  threadChatId: text("thread_chat_id"),
  nextRunAt: timestamp("next_run_at"),
  lastRunAt: timestamp("last_run_at"),
  // The task the last firing enqueued: overlap guard (skip firing while it's
  // still queued/running) + "open last run" links in settings/debug.
  lastTaskId: text("last_task_id"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  // Why the platform switched this off when the user didn't: "owner_suspended"
  // (the account is no longer active), "project_deleted" (its project is being
  // torn down), "budget_exhausted" (the spend gate refused it MAX_CONSECUTIVE_
  // FAILURES times). Null for a manual pause or a plain repeated-failure
  // auto-disable. Persisted rather than inferred because the condition that
  // caused it can be gone by the time anyone looks — a reactivated account must
  // still be told WHY its automation is off, and re-enable it deliberately (the
  // scheduler never turns one back on by itself).
  disabledReason: text("disabled_reason"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_automations_user_id").on(table.userId),
  // The scheduler's whole query: due, enabled rows. Webhook rows carry
  // next_run_at = NULL and are therefore never claimed by it.
  index("idx_automations_due").on(table.nextRunAt).where(sql`enabled = true`),
]);

/**
 * Idempotency keys seen on an automation's webhook, so a sender that retries
 * (every real webhook producer does) fires the automation once.
 *
 * Insert-first: the hook route inserts ON CONFLICT DO NOTHING and reads "no row
 * returned" as "duplicate" — a read-then-write would race two concurrent
 * retries past each other. The composite primary key IS that uniqueness.
 *
 * The module that populates this table owns its bound: the hook route prunes
 * rows older than 24h in the same request, which is also what makes the 24h
 * window in the spec true rather than aspirational.
 */
export const automationWebhookDeliveries = pgTable("automation_webhook_deliveries", {
  automationId: text("automation_id").notNull().references(() => automations.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.automationId, table.idempotencyKey] }),
  // The prune's whole query.
  index("idx_automation_webhook_deliveries_created_at").on(table.createdAt),
]);

/** A folder attached to a sandbox session (key = projectId ?? chatId — chats in a
 *  project share it). kind "host" = a server directory bind-mounted at /folders/
 *  <name> (admin-only, validated by the controller's mount-safety); kind "pc" = a
 *  folder on the user's own computer synced by the browser bridge into
 *  /workspace/<name>. `state` holds the pc-sync base manifest (3-way merge). */
export const attachedFolders = pgTable("attached_folders", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionKey: text("session_key").notNull(),
  kind: text("kind").notNull(), // "host" | "pc"
  name: text("name").notNull(),
  hostPath: text("host_path"),
  readOnly: boolean("read_only").notNull().default(true),
  state: jsonb("state"),
  // Server-side sync lease so two tabs / project members can't run destructive
  // file operations against the same folder at once (the state CAS only protects
  // the merge-ancestor row, not the files already touched). `{ token, expiresAt }`;
  // NULL or expired = free. Held for one sync, cleared on completion, and
  // self-expiring so a crashed client never locks the folder permanently.
  syncLease: jsonb("sync_lease").$type<{ token: string; expiresAt: string } | null>(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  uniqueIndex("uq_attached_folders_session_name").on(table.sessionKey, table.name),
  index("idx_attached_folders_session").on(table.sessionKey),
]);

// Agent memory as ONE self-maintaining markdown document per scope — "CLAUDE.md
// in Postgres". `projectId IS NULL` is the user-global doc (≈ ~/CLAUDE.md); a row
// with a projectId is that project's doc (≈ project/CLAUDE.md). The doc is edited
// by line-level reconcile ops after each turn, periodically consolidated, and is
// hand-editable in settings. `version` drives optimistic concurrency (two chats
// in one project can race the same doc); `prevContent` is one step of undo so a
// bad consolidation rewrite is recoverable.
export const memoryDocs = pgTable("memory_docs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  content: text("content").notNull().default(""),
  prevContent: text("prev_content"),
  version: integer("version").notNull().default(0),
  turnsSinceConsolidation: integer("turns_since_consolidation").notNull().default(0),
  // Stamped once this doc's content has been carried into the vault's claims.
  // Null = the doc is still the only home of that memory.
  migratedAt: timestamp("migrated_at"),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  // One doc per scope. NULL projectId is "distinct" under a plain UNIQUE, so the
  // user-global row needs its own partial unique index (enforced in the migration).
  uniqueIndex("uniq_memory_docs_user_project").on(table.userId, table.projectId),
  index("idx_memory_docs_user_id").on(table.userId),
]);


// Anthropic-compatible Agent Skills. Scope tiers: 'system' (whole deployment),
// 'user' (one user, all projects), 'project' (one project). Precedence on name
// collision is resolved in the service layer (project > user > system).
export const skills = pgTable("skills", {
  id: text("id").primaryKey(),
  scope: text("scope").notNull(), // 'system' | 'user' | 'project'
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  body: text("body").notNull(),
  frontmatter: jsonb("frontmatter").$type<Record<string, unknown>>().default({}),
  source: text("source").notNull().default("manual"), // 'manual' | later 'catalog:<id>'
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_skills_user_id").on(table.userId),
  index("idx_skills_project_id").on(table.projectId),
  index("idx_skills_scope").on(table.scope),
]);

// Per-user opt-out of a SHARED resource (a system/project skill or connector).
// A row means "this user turned this shared item off for themselves" — the
// admin's global enable stays on for everyone else. Absence = on. Users can't
// force-enable something the admin disabled globally; this only mutes.
export const userMutedResources = pgTable("user_muted_resources", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // 'skill' | 'mcp'
  resourceId: text("resource_id").notNull(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.kind, table.resourceId] }),
  index("idx_user_muted_user").on(table.userId),
]);

// Bundled files (scripts/, references) — base64 content. SKILL.md body lives in
// skills.body; this table holds everything else, materialized into the sandbox
// on demand. Postgres is the source of truth (no separate file store).
export const skillFiles = pgTable("skill_files", {
  id: text("id").primaryKey(),
  skillId: text("skill_id").notNull().references(() => skills.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  content: text("content").notNull(), // base64
}, (table) => [index("idx_skill_files_skill_id").on(table.skillId)]);

// Remote MCP connectors (sub-project B). Scope mirrors skills: system=org-shared
// credential, user=personal, project=project-scoped. The credential lives on the
// row, so its reach equals the row's scope. `secrets` is AES-GCM ciphertext of
// { headers?, env? } (env reserved for stdio/B2). `transport` stores http|sse|stdio
// but the service serves only 'http' in B1.
export const mcpServers = pgTable("mcp_servers", {
  id: text("id").primaryKey(),
  scope: text("scope").notNull(), // 'system' | 'user' | 'project'
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(), // namespace ^[a-z0-9]+(-[a-z0-9]+)*$
  transport: text("transport").notNull().default("http"), // 'http' | 'sse' | 'stdio'
  url: text("url"),
  command: text("command"), // stdio (B2)
  args: jsonb("args").$type<string[]>().default([]),
  secrets: text("secrets"), // AES-GCM ciphertext of { headers?, env? }
  authKind: text("auth_kind").notNull().default("token"), // 'token' | 'oauth'
  enabled: boolean("enabled").notNull().default(true),
  source: text("source").notNull().default("manual"), // 'manual' | 'catalog:<id>'
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_mcp_servers_user_id").on(table.userId),
  index("idx_mcp_servers_project_id").on(table.projectId),
  index("idx_mcp_servers_scope").on(table.scope),
]);

// OAuth DCR / pre-registered client, per SERVER (shared by all users — the client
// is registered with that server's authorization server, not per person).
export const mcpOauthClients = pgTable("mcp_oauth_clients", {
  serverId: text("server_id").primaryKey().references(() => mcpServers.id, { onDelete: "cascade" }),
  clientInfo: text("client_info").notNull(), // AES-GCM JSON: OAuthClientInformationFull
  createdAt: timestamp("created_at").defaultNow(),
});

// The per-USER OAuth credential for a server (each employee signs in with their
// own account, even on a shared `system` connector).
export const mcpOauthTokens = pgTable("mcp_oauth_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  serverId: text("server_id").notNull().references(() => mcpServers.id, { onDelete: "cascade" }),
  tokens: text("tokens").notNull(), // AES-GCM JSON: OAuthTokens
  account: text("account"), // optional display label
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  index("idx_mcp_oauth_tokens_user").on(table.userId),
  index("idx_mcp_oauth_tokens_server").on(table.serverId),
]);

// Short-lived in-flight authorization (one redirect round-trip). Single-use + TTL.
export const mcpOauthStates = pgTable("mcp_oauth_states", {
  state: text("state").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  serverId: text("server_id").notNull().references(() => mcpServers.id, { onDelete: "cascade" }),
  codeVerifier: text("code_verifier").notNull(), // AES-GCM PKCE verifier
  createdAt: timestamp("created_at").defaultNow(),
});

// A Claude plugin marketplace the admin trusts (a GitHub repo with
// .claude-plugin/marketplace.json). `catalog` caches its normalized plugin list.
export const pluginMarketplaces = pgTable("plugin_marketplaces", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  name: text("name").notNull(),
  owner: text("owner"),
  catalog: jsonb("catalog").$type<unknown[]>().default([]),
  // Created by an install rather than added by an admin: `manage skill add {repo}` models a
  // bare skills repo as a one-plugin marketplace because `plugin_installs` needs a parent
  // row. That row is plumbing, not a catalog anyone chose to offer, so it stays out of the
  // Browse list — otherwise any member's personal install silently edits what the whole
  // organization sees. An admin adding the same URL adopts the row and clears the flag.
  synthetic: boolean("synthetic").notNull().default(false),
  refreshedAt: timestamp("refreshed_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

// A record of an installed plugin, for uninstall + status. Routed skills/connectors
// carry `source = 'catalog:<this id>'` so uninstall deletes exactly what we added.
export const pluginInstalls = pgTable("plugin_installs", {
  id: text("id").primaryKey(),
  marketplaceId: text("marketplace_id").notNull().references(() => pluginMarketplaces.id, { onDelete: "cascade" }),
  pluginName: text("plugin_name").notNull(),
  version: text("version"), // human-facing version from plugin.json (or the ref), display only
  commitSha: text("commit_sha"), // the git commit the install is PINNED to (provenance + supply-chain pin)
  scope: text("scope").notNull().default("system"), // 'system' (org-wide) | 'user' (personal)
  // Owner for a personal (scope=user) install — cascades so a member's installs go
  // with them. Null for system installs. `installedBy` stays the audit actor.
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  manifest: jsonb("manifest").$type<Record<string, unknown>>().default({}),
  installedBy: text("installed_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_plugin_installs_marketplace").on(table.marketplaceId),
  index("idx_plugin_installs_user").on(table.userId),
  // The staging insert IS the first-install claim. Without these, two parallel first
  // installs both pass the existence check and both insert with different ids — the
  // "idempotent per (marketplace, plugin, owner)" property held only in the absence of
  // concurrency. Partial because `user_id IS NULL` for a system install and
  // `NULL != NULL` in a plain unique index, so one index cannot cover both scopes.
  uniqueIndex("uq_plugin_installs_system").on(table.marketplaceId, table.pluginName, table.scope).where(sql`user_id is null`),
  uniqueIndex("uq_plugin_installs_user").on(table.marketplaceId, table.pluginName, table.scope, table.userId).where(sql`user_id is not null`),
]);

// Bundled plugin files (servers/, scripts/, config) — base64 content, materialized
// into the sandbox at /plugins/<installId> on demand so a plugin's local MCP server
// referencing ${CLAUDE_PLUGIN_ROOT} can run. Mirrors skillFiles; Postgres is the
// source of truth. Cascade-dropped with the install (which is the uninstall path).
export const pluginFiles = pgTable("plugin_files", {
  id: text("id").primaryKey(),
  installId: text("install_id").notNull().references(() => pluginInstalls.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  content: text("content").notNull(), // base64
}, (table) => [index("idx_plugin_files_install_id").on(table.installId)]);

// Unified permission policy over skills + connectors. Default (no row) = allow.
// G1 enforces allow/deny at tool-assembly; 'ask' is stored for the future gate.
export const capabilityPolicies = pgTable("capability_policies", {
  id: text("id").primaryKey(),
  scope: text("scope").notNull().default("system"), // 'system' | 'user' | 'project'
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  capabilityType: text("capability_type").notNull(), // 'skill' | 'connector'
  capabilityKey: text("capability_key").notNull(), // skill name / connector name
  effect: text("effect").notNull(), // 'allow' | 'deny' | 'ask'
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  /**
   * Compare-and-set token for a plugin apply that also moves a policy: one value covers
   * every column at once, so the CAS cannot be under-specified the way a field list can
   * (the policy's identity spans five columns plus `effect`, two of them nullable).
   *
   * Not `updated_at`, even though it already exists: `setPolicy` writes it as
   * `new Date()` — millisecond precision, no monotonicity — so two updates inside one
   * millisecond produce an identical value and the CAS sees no change. A database
   * default would be WORSE, because `now()` is transaction-start time and two updates in
   * one transaction would then be identical by construction. Bumped only in `setPolicy`;
   * `clearPolicy` needs no bump because the row goes.
   */
  revision: bigint("revision", { mode: "number" }).notNull().default(0),
}, (table) => [
  index("idx_capability_policies_type").on(table.capabilityType),
  index("idx_capability_policies_scope").on(table.scope),
  // One rule per capability per subject, per scope — otherwise concurrent upserts
  // duplicate rows and the matcher becomes nondeterministic. Partial so each scope
  // keys off only its own subject column.
  uniqueIndex("uq_capability_policies_system").on(table.capabilityType, table.capabilityKey).where(sql`scope = 'system'`),
  uniqueIndex("uq_capability_policies_user").on(table.userId, table.capabilityType, table.capabilityKey).where(sql`scope = 'user'`),
  uniqueIndex("uq_capability_policies_project").on(table.projectId, table.capabilityType, table.capabilityKey).where(sql`scope = 'project'`),
  // The subject columns must match the scope: system has neither, user has only a
  // user, project has only a project. Keeps the three scopes from blurring.
  check("ck_capability_policies_subject", sql`
    (scope = 'system' and user_id is null and project_id is null) or
    (scope = 'user' and user_id is not null and project_id is null) or
    (scope = 'project' and project_id is not null and user_id is null)
  `),
]);

// Append-only audit trail of governance-relevant actions.
export const auditLog = pgTable("audit_log", {
  id: text("id").primaryKey(),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetKey: text("target_key"),
  detail: jsonb("detail").$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_audit_log_created").on(table.createdAt),
  index("idx_audit_log_action").on(table.action),
]);

// Server-staged, single-use, short-TTL confirmations for the chat-driven `manage`
// control plane. A risky change (org setting, connector/skill add/remove) is
// STAGED here and applied only by a human-controlled path — the web Confirm
// button (session cookie) or a Telegram callback — so the model, which never
// sees this row's id in a replayable form, cannot apply a change on its own
// (defeating prompt-injection self-confirm). `payload` holds the exact mutation
// to run, so the applied change can't be swapped for a different one.
export const managePending = pgTable("manage_pending", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  projectId: text("project_id"), // captured at stage time; apply runs in the same scope
  kind: text("kind").notNull(), // "apply" | "undo"
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"), // single-use latch
}, (table) => [
  index("idx_manage_pending_expires").on(table.expiresAt),
]);

// A pending MCP elicitation. Elicitation arrives mid-`callTool` over a live MCP
// connection, so — unlike the durable `ask` suspend — it can't snapshot/resume:
// the handler BLOCKS and polls this row until the user answers (`answer` set) or
// it times out (row deleted). `form` is the AskForm the card renders; `answer` is
// the AskAnswer the user submits. Matched by `messageId` (the assistant turn the
// blocked tool belongs to) + `userId` (only the owner may answer). Short-lived.
export const pendingElicitations = pgTable("pending_elicitation", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull(),
  messageId: text("message_id").notNull(),
  userId: text("user_id").notNull(),
  form: jsonb("form").$type<Record<string, unknown>>().notNull(),
  answer: jsonb("answer").$type<Record<string, unknown>>(), // AskAnswer once answered; null while pending
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_pending_elicitation_message").on(table.messageId),
]);

// ── Vault: the canonical store for knowledge and memory (spec 2026-08-29) ──────
//
// One cascade chain, one stopper: spaces → knowledge_sources → versions →
// fragments all CASCADE, and the ONLY thing that can hold any of it back is a
// `message_citations` row (RESTRICT on both the version and the fragment). So a
// space DELETE either goes all the way through or aborts whole — a citation is
// the single pin. `claim_evidence.fragment_id` is deliberately SET NULL: an
// evidence row keeps its own quote snapshot, so it is a record, not a pin.

export const spaces = pgTable("spaces", {
  id: text("id").primaryKey(),
  type: text("type", { enum: ["user", "project"] }).notNull(),
  refId: text("ref_id").notNull(), // users.id | projects.id — polymorphic, no FK
  // Denormalized owner: on user deletion, purge also finds the spaces of LONG-deleted
  // projects, whose projects row no longer exists by then.
  ownerUserId: text("owner_user_id").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  // The space's TERMINAL state. A project's space row outlives the project (ref_id is
  // polymorphic, so no cascade reaches it, and a cited source version must survive),
  // which means "this project is gone" cannot be read off the projects table — and a
  // post-turn extraction that returns after the delete would otherwise write a fact
  // into memory the user believes they destroyed. Set by `retireProjectSpace`, read
  // under a row lock by every write into the space (`spaceAcceptsWrites`).
  retiredAt: timestamp("retired_at"),
}, (t) => [
  uniqueIndex("uniq_spaces_type_ref").on(t.type, t.refId),
  index("idx_spaces_owner").on(t.ownerUserId),
]);

/**
 * THE node registry. `id` IS the subtype row's id — no second id space, no translation
 * layer, so a handle, an edge and a claim all name the same string.
 *
 * `unique (space_id, id)` looks redundant beside the primary key and is not: it is the
 * composite target every edge FK points at, and it is what makes a cross-space edge
 * UNREPRESENTABLE rather than merely forbidden — including from raw SQL and from a future
 * importer that never reads this file. Postgres accepts a unique INDEX as an FK target;
 * a partial one it would not, which is why this one carries no `where`.
 *
 * `deleted_at` is THE soft-delete flag for every node kind. Nothing writes it except the
 * node-owning services (`nodes.ts`'s `deleteNode`, reached from `claims.ts` and
 * `spaces.ts`) — a bare `db.update` from a caller would skip the edge cascade that lives
 * beside it.
 */
export const vaultNodes = pgTable("vault_nodes", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["note", "claim", "source"] }).notNull(),
  pinned: boolean("pinned").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  deletedAt: timestamp("deleted_at"),
}, (t) => [
  check("ck_vault_nodes_kind", sql`${t.kind} in ('note','claim','source')`),
  uniqueIndex("uniq_vault_nodes_space_id").on(t.spaceId, t.id),
  index("idx_vault_nodes_space_kind").on(t.spaceId, t.kind).where(sql`${t.deletedAt} IS NULL`),
]);

/**
 * The three relations are operational primitives, not an ontology. Model-invented
 * predicates are refused at the schema: they fragment across languages on first contact
 * with a bilingual user, and there is no repair that scales.
 *
 * Both direction indexes exist because the neighborhood walk is undirected.
 *
 * THE INVERSE: an edge is soft-deleted, never hard-deleted, so the graph can still explain
 * a tombstone. The `on delete cascade` above it fires only when a NODE row is hard-deleted,
 * and exactly ONE site in the whole system does that: the `spaces` cascade fired by
 * `purgeUserSpaces`, hard because the space itself is going.
 *
 * It was two until the topic resolver's race-loser rollback stopped being a DELETE. That
 * site hard-deleted a node whose note had just lost a unique-index race; it now inserts the
 * node and the note under one SAVEPOINT, so losing the race rolls the node back rather than
 * removing it, and no statement anywhere hard-deletes a node row on purpose. Read the one
 * as the closed enumeration — `nodes.ts`'s `deleteNode` docstring carries the reasoning; a
 * second would be a defect.
 */
export const vaultEdges = pgTable("vault_edges", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull(),
  fromNodeId: text("from_node_id").notNull(),
  toNodeId: text("to_node_id").notNull(),
  relation: text("relation", { enum: ["contains", "references", "derived_from"] }).notNull(),
  position: integer("position").notNull().default(0),
  createdBy: jsonb("created_by").notNull(),          // Actor: {kind:"user"|"agent"|"system", id?}
  originMessageId: text("origin_message_id"),
  originFragmentId: text("origin_fragment_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  deletedAt: timestamp("deleted_at"),
}, (t) => [
  check("ck_vault_edges_not_self", sql`${t.fromNodeId} <> ${t.toNodeId}`),
  check("ck_vault_edges_relation", sql`${t.relation} in ('contains','references','derived_from')`),
  foreignKey({
    name: "vault_edges_from_node_fk",
    columns: [t.spaceId, t.fromNodeId],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }).onDelete("cascade"),
  foreignKey({
    name: "vault_edges_to_node_fk",
    columns: [t.spaceId, t.toNodeId],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }).onDelete("cascade"),
  uniqueIndex("uniq_live_vault_edge")
    .on(t.spaceId, t.fromNodeId, t.toNodeId, t.relation)
    .where(sql`${t.deletedAt} IS NULL`),
  index("idx_vault_edges_from").on(t.spaceId, t.fromNodeId).where(sql`${t.deletedAt} IS NULL`),
  index("idx_vault_edges_to").on(t.spaceId, t.toNodeId).where(sql`${t.deletedAt} IS NULL`),
]);

/**
 * ONE ROW PER SEARCHABLE UNIT: a claim head, a note's current version, a source, a
 * fragment.
 *
 * TEXT AND IDS ONLY, and the absence of everything else is the design (H7). The round-0
 * draft denormalized `prompt_access` here and said "the channel filter runs here", which
 * made this table a second entrance carrying none of the lifecycle state the first one
 * filters on — no `superseded_at`, no `retired_at`, no `expires_at`, no `deleted_at`. The
 * mints in `model-view.ts` select candidate ids here by relevance and then JOIN the
 * authoritative subtype row, applying the full liveness predicate there: the authoritative
 * row is where every lifecycle write already lands, so no re-projection path can be
 * forgotten, and the projection stays rebuildable from the subtype tables — which is what
 * makes `rebuildSearchDocuments` honest.
 *
 * `owner_text` is the full text and never leaves an owner surface. `model_text` is the
 * redacted projection; NULL means this unit contributes no BODY text to the model lane.
 *
 * It does NOT mean the row is invisible to the model lane, and the earlier wording here
 * ("no model-facing text at all") overclaimed: `model_tsv` is
 * `to_tsvector('simple', title || ' ' || coalesce(model_text,''))`, so a withheld row's
 * TITLE stays matchable in the model FTS lane — while `norm_model_text` (the trigram lane)
 * drops the title entirely, so the two model-lane columns disagree about whether a title is
 * model-facing. What keeps that from being a candidate-set leak is not this column: it is
 * (a) `search-documents.ts` projecting every claim — the only kind that can be withheld —
 * with an empty title, so no writer can produce the disagreeing shape, and (b) the mints'
 * join to the authoritative row, where `prompt_access` and the liveness predicate actually
 * gate what is returned. The gate is the join, not the column.
 *
 * The `norm_*` columns are GENERATED rather than written by `search-documents.ts`: the JS
 * normalizer runs on the query side and this expression on the stored side, and making the
 * projection writer responsible for a third copy would be one more place for them to
 * diverge. `search-documents.integration.test.ts` pins the two that remain to the same
 * answers, including on non-breaking space, where they actually differ.
 *
 * `fragment_id` and the `'source'` / `'fragment'` kinds have no slice-1 writer, and that is
 * a deliberate exception to the "no dead schema" rule this slice applies elsewhere: the
 * unit key is `(space_id, node_id, fragment_id)` and a nullable fourth column added later
 * would mean rebuilding a unique index over a populated table. One column with a `''`
 * default and two enum members is the whole cost; a table with no reader at all is not the
 * same trade, which is why `vault_note_versions` still waits for slice 2.
 */
export const vaultSearchDocuments = pgTable("vault_search_documents", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  /** `''`, never NULL, and never nullable. The unit key includes it, and a NULL in a
   *  unique index means "distinct from every other NULL" — two claim rows for one node
   *  would both be legal. It is also what lets `onConflictDoUpdate` name a plain column
   *  list: drizzle-orm 0.45.2 types the conflict target as `IndexColumn = PgColumn`
   *  (`pg-core/indexes.d.ts:34`), so an `SQL` chunk like `coalesce(fragment_id,'')` is not
   *  assignable AND would render as the wrong ON CONFLICT list even if it were cast. */
  fragmentId: text("fragment_id").notNull().default(""),   // non-empty only for kind='fragment' (slice 3)
  kind: text("kind", { enum: ["claim", "note", "source", "fragment"] }).notNull(),
  title: text("title").notNull().default(""),
  ownerText: text("owner_text").notNull(),
  modelText: text("model_text"),
  normTitle: text("norm_title").notNull().generatedAlwaysAs(normalized("coalesce(title, '')")),
  normOwnerText: text("norm_owner_text").notNull().generatedAlwaysAs(normalized("coalesce(owner_text, '')")),
  normModelText: text("norm_model_text").generatedAlwaysAs(normalized("model_text")),
  // `'simple'` is deliberate: Postgres ships no Ukrainian FTS configuration, and `'english'`
  // would stem the Latin half of a bilingual corpus while leaving the Cyrillic half alone —
  // an asymmetry worse than treating both halves as raw tokens.
  ownerTsv: tsvector("owner_tsv")
    .generatedAlwaysAs(sql`to_tsvector('simple', title || ' ' || owner_text)`),
  modelTsv: tsvector("model_tsv")
    .generatedAlwaysAs(sql`to_tsvector('simple', title || ' ' || coalesce(model_text, ''))`),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  check("ck_vsearch_kind", sql`${t.kind} in ('claim','note','source','fragment')`),
  // A plain three-column unique index, not an expression one: `fragment_id` is NOT NULL
  // with a `''` default, so `coalesce` has nothing to do and the conflict target below is
  // a column list drizzle can actually type.
  uniqueIndex("uniq_vsearch_unit").on(t.spaceId, t.nodeId, t.fragmentId),
  // The same composite FK the edges and the subtypes use, so a projection row naming
  // another space's node is unrepresentable. `onDelete: "cascade"` covers the one hard
  // node delete in the system (the `spaces` cascade from `purgeUserSpaces`); it is NOT the
  // inverse for a SOFT delete, which fires nothing here — `deleteNode` and
  // `deleteSpaceNodes` call the projection's own inverse for that (Task 9).
  foreignKey({
    name: "vault_search_doc_node_fk",
    columns: [t.spaceId, t.nodeId],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }).onDelete("cascade"),
  index("vault_search_owner_fts").using("gin", t.ownerTsv),
  index("vault_search_model_fts").using("gin", t.modelTsv),
  index("vault_search_owner_trgm").using("gin", t.normOwnerText.op("gin_trgm_ops")),
  index("vault_search_model_trgm").using("gin", t.normModelText.op("gin_trgm_ops")),
  index("vault_search_scope").on(t.spaceId, t.kind),
]);

export const knowledgeSources = pgTable("knowledge_sources", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  origin: jsonb("origin").notNull(),          // the recipe: {type:"upload"|"url"|"mcp"|"chat", ...}
  labels: jsonb("labels").notNull().default([]), // string[]
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  deletedAt: timestamp("deleted_at"),         // SOFT delete: cited versions have to survive
}, (t) => [
  index("idx_ksources_space").on(t.spaceId),
  // Child -> parent, so NO `onDelete`: removing a document must remove nothing from
  // `vault_nodes` — the cascade that does exist runs the other way, from a space.
  foreignKey({
    name: "knowledge_source_node_fk",
    columns: [t.spaceId, t.id],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }),
]);

export const knowledgeSourceVersions = pgTable("knowledge_source_versions", {
  id: text("id").primaryKey(),
  sourceId: text("source_id").notNull().references(() => knowledgeSources.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(),           // the original's CAS key
  observedAt: timestamp("observed_at").notNull().defaultNow(),
  parser: jsonb("parser").notNull().default({}), // {name, version, profile}
  // Contract: { [kind: string]: { sha256: string, bytes: number, producedAt: string } }
  representations: jsonb("representations").notNull().default({}),
  status: text("status", { enum: ["ingesting", "ready", "error"] }).notNull().default("ingesting"),
  error: text("error"),
  supersededAt: timestamp("superseded_at"),   // a new version sets this on the old one; rows are immutable
}, (t) => [
  index("idx_ksv_source").on(t.sourceId),
  // NOT unique: the spec allows a fresh parse of the SAME bytes (a fast→deep upgrade,
  // a new parser) to be a NEW version with new fragments — immutability and citation
  // pinning rest on exactly that. Re-fetch idempotency is the ingest logic's problem
  // (plan B).
  index("idx_ksv_source_sha").on(t.sourceId, t.sha256),
]);

export const knowledgeFragments = pgTable("knowledge_fragments", {
  id: text("id").primaryKey(),                // a stable UUID — citations point at it
  versionId: text("version_id").notNull().references(() => knowledgeSourceVersions.id, { onDelete: "cascade" }),
  ordinal: integer("ordinal").notNull(),
  text: text("text").notNull(),
  language: text("language"),                 // CONTRACT: lowercase ISO 639-1/2 ("uk","en"); ingest validates it (plan B)
  locator: jsonb("locator").notNull(),        // {scheme, version, anchor, display, fallback}
}, (t) => [uniqueIndex("uniq_kfrag_version_ordinal").on(t.versionId, t.ordinal)]);

export const vaultNotes = pgTable("vault_notes", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),   // md; fact lists are a projection of note_claims, body does NOT duplicate them
  kind: text("kind", { enum: ["note", "memory_topic", "index"] }).notNull().default("note"),
  // The topic's IDENTITY, and the reason it is not `title`. `getOrCreateTopicNote`
  // used to resolve on the title, so the title was simultaneously a database key and a
  // user-visible string — and renaming the default topic from one language to another
  // FORKED every topic that existed, leaving two notes holding the same claims and the
  // prompt manifest counting both. A value a translator may touch is never a key.
  // Nullable because plain notes (`kind: "note"`, plan D2) have no key; the partial
  // unique index below is what makes it required in practice for a memory topic, and
  // `getOrCreateTopicNote` is the only writer of one.
  topicKey: text("topic_key"),
  /**
   * WHICH HEADING THIS TOPIC IS LISTED UNDER on the owner's memory page.
   *
   * Four values, and they are a SHELF rather than a taxonomy: "you" is what the person is
   * like, "topic" is a subject, "area" is a part of their life or work, "person" is somebody
   * they deal with. The page groups by it and sorts by title inside each group, which is the
   * whole of what it does — nothing model-facing reads it, and it grants no authority.
   *
   * `'topic'` is the default because the writer that does not care must land somewhere honest:
   * `memory_note_write` may omit the parameter, and every topic container `resolveTopic` mints
   * while filing a fact omits it by construction. NOT NULL with a default rather than nullable,
   * so the page has no fifth "unsectioned" group to render and explain.
   *
   * A CHECK beside the enum, because the enum is TypeScript's and the check is the database's:
   * the tool schema refuses a fifth value at the provider, this refuses one from anything else.
   */
  section: text("section", { enum: ["you", "topic", "area", "person"] }).notNull().default("topic"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  /** Retention horizon, armed at insert by the note writer; null = no horizon. No note
   *  writer arms one yet — see `vaultClaims.expiresAt` for the arming rule and for why
   *  slice 4's retire job and Restore surface are a deadline dependency of it. */
  expiresAt: timestamp("expires_at"),
  /** Horizon passed, or the owner hid it. `liveNoteForModel` reads it; the note survives. */
  retiredAt: timestamp("retired_at"),
  /** Written INSIDE the mints, never by a caller — the same rule as `vaultClaims.lastUsedAt`.
   *  It sits on the note identity rather than a revision: fragmenting "when was this read"
   *  across a note's history answers a different question than the one retention asks. */
  lastUsedAt: timestamp("last_used_at"),
  /**
   * The head version's id, and it is NULLABLE ON PURPOSE AND PERMANENTLY.
   *
   * Not a weaker schema — an implementable one. `vault_note_versions.note_id` references
   * this table, so every writer must insert the NOTE row before any version of it exists,
   * and Postgres evaluates NOT NULL before the insert that would satisfy it. A `SET NOT
   * NULL` here makes `resolveTopic`, `createNote`, `reviseNote` and every raw-SQL fixture
   * illegal in the same stroke. What it would have guaranteed — that the backfill created
   * a revision 1 for every note — is asserted in the migration itself, once, where it is
   * about something.
   *
   * READS DO NOT DEPEND ON IT. Head-ness is `revision = current_revision`, an integer every
   * row carries: a join condition doing duty as a predicate would drop every note out of
   * every note-reading mint the moment the pointer was NULL, and this column is exactly the
   * one that can be NULL for a statement or two.
   */
  currentVersionId: text("current_version_id").references((): AnyPgColumn => vaultNoteVersions.id),
  /** WHAT HEAD-NESS COMPARES AGAINST, and what the note CAS writes. */
  currentRevision: integer("current_revision").notNull().default(1),
}, (t) => [
  index("idx_vnotes_space").on(t.spaceId),
  // Identity uniqueness applies ONLY to memory topics, and to the KEY. Two topics may
  // legitimately end up showing the same title (a user-named one colliding with a
  // built-in label); they may not share a key.
  uniqueIndex("uniq_vnotes_memory_topic").on(t.spaceId, t.topicKey).where(sql`${t.kind} = 'memory_topic'`),
  /**
   * THE topic-title fold, as a DATABASE CONSTRAINT rather than a lookup convention: a
   * second producer minting "Work " beside "work" gets 23505 and is forced through
   * `resolveTopic`.
   *
   * NO `deleted_at` clause, and its absence is a decision (H4): `vault_notes` has no such
   * column and a partial index predicate cannot reference another table. So a soft-deleted
   * topic KEEPS ITS TITLE RESERVED, and a normalized-title hit on a tombstone is an
   * explicit REVIVE arm in the resolver — which is the better behavior anyway, since it
   * restores the person's existing `contains` edges instead of building a parallel topic
   * beside them.
   *
   * The expression is deliberately trivial so `topics.ts`'s `topicTitleNorm` and this can
   * be pinned by one test. NEITHER is allowed to grow: `text.ts`'s docstring already
   * records what happens when a JS normalizer and a SQL twin drift across a populated
   * index.
   *
   * `[[:space:]]`, NOT `\s`, and the difference is not cosmetic. JavaScript's `\s` matches
   * U+00A0; Postgres's does not (it follows the database's ctype, and NBSP is not
   * `[[:space:]]` under this database's ctype — measured on the live `en_US.utf8`, where
   * `chr(160) ~ '[[:space:]]'` is false; it is a ctype property, not a C-locale one). A title carrying a
   * non-breaking space would then fold on the JS side and not on the SQL side — the
   * resolver would believe it had reused a topic while the index believed the two titles
   * differ, which is a silent duplicate topic under a constraint whose whole job is to
   * make one impossible. Both sides are pinned to ASCII whitespace, and the parity test
   * carries a non-ASCII case so the agreement is asserted where it actually broke.
   *
   * THE CASE FOLD IS NOT PINNED AND CANNOT BE (review HIGH-1): `lower()` follows the
   * database's collation and JavaScript's follows Unicode default casing, and they disagree
   * on U+0130 and on a word-final capital sigma. `topics.ts` answers that by computing the
   * fold IN SQL on both sides of every lookup, so this expression has no JS twin on the
   * read path at all — see `topicTitleNorm`'s docstring, which enumerates all three
   * operations and says which one is which.
   *
   * drizzle-kit 0.45.2 emits this expression verbatim (migration `0066`) and a second
   * `generate` finds nothing to do, so the hand-written form `0064` needed is unnecessary
   * here. What proves the emitted SQL is what `topics.ts` compares against is neither this
   * comment nor the generator: it is `topics.integration.test.ts`'s 23505 case, which
   * inserts a differently-spelled title and requires the DATABASE to refuse it.
   */
  uniqueIndex("uniq_vnotes_topic_title")
    .on(sql`lower(btrim(regexp_replace(${t.title}, '[[:space:]]+', ' ', 'g')))`, t.spaceId)
    .where(sql`${t.kind} = 'memory_topic'`),
  check("ck_vnotes_section", sql`${t.section} in ('you','topic','area','person')`),
  // Child -> parent, so NO `onDelete`: see `knowledge_source_node_fk`.
  foreignKey({
    name: "vault_note_node_fk",
    columns: [t.spaceId, t.id],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }),
]);

/**
 * A note's CONTENT, immutable and revisioned. `vault_notes` stays the stable identity and
 * the topic container; nothing here is ever UPDATEd, which is what makes "which revision
 * said this" answerable.
 *
 * Content properties live HERE and lifecycle properties live on `vault_notes`, and the
 * split is not cosmetic: a new revision must not silently reset or inherit a retention
 * horizon, and `last_used_at` on a version would fragment "when was this note last read"
 * across its history.
 *
 * `language` is deliberately absent — the search lane is `'simple'` and language-blind by
 * design, so the column would have no producer, no consumer and no detection mechanism,
 * and adding one would be exactly the per-language machinery the universality rule bans.
 *
 * THE INVERSE: versions cascade from the note; the note NODE's soft delete is what removes
 * it from every list and from the graph. A version is never deleted on its own.
 */
export const vaultNoteVersions = pgTable("vault_note_versions", {
  id: text("id").primaryKey(),
  noteId: text("note_id").notNull().references(() => vaultNotes.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  title: text("title").notNull(),
  /** Canonical edge tokens, never `[[Title]]`. A value a person may rename is never a key,
   *  so a link stores an EDGE id and the renderer resolves it to the target's current
   *  title. */
  bodyMarkdown: text("body_markdown").notNull(),
  /** The same five values and the same rule as `vault_claims.source_class`: NOT NULL, no
   *  default, and no writer outside the note service — which takes a `ServerClass`. */
  sourceClass: text("source_class", {
    enum: ["legacy_confirmed", "owner_authored", "user_direct", "agent_inferred", "untrusted_derived"],
  }).notNull(),
  sensitive: boolean("sensitive").notNull().default(false),
  /** Generated, byte-for-byte the same expression `vault_claims` carries. Two copies of
   *  one rule, and they are pinned to each other by `schema.integration.test.ts` rather
   *  than by a shared constant: a generated column's expression is stored in the
   *  database, so a "shared" TS constant would not keep an already-created column in
   *  step. The test compares the two `pg_get_expr` outputs. */
  promptAccess: text("prompt_access", { enum: ["manifest", "memory_search", "knowledge_search", "owner_only"] })
    .notNull()
    .generatedAlwaysAs(
      sql`case when sensitive then 'owner_only'
               when source_class in ('legacy_confirmed','owner_authored','user_direct') then 'manifest'
               when source_class = 'agent_inferred' then 'memory_search'
               else 'knowledge_search' end`,
    ),
  provenance: jsonb("provenance").notNull(),          // {kind, messageId?, handles?, medium?}
  createdTaskId: text("created_task_id"),
  /** Set when a source version this note derives from is superseded. No writer until
   *  slice 3 — the column ships with the table because adding it later means an ALTER on a
   *  populated table for a value that is NULL on every existing row anyway. */
  staleSince: timestamp("stale_since"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("uniq_vnote_versions_rev").on(t.noteId, t.revision),
  check(
    "ck_vnote_versions_source_class",
    sql`${t.sourceClass} in ('legacy_confirmed','owner_authored','user_direct','agent_inferred','untrusted_derived')`,
  ),
]);

/**
 * The note-side equivalent of `claim_evidence`, and what makes `derived_from` point at a
 * SPECIFIC source version rather than at a file in the abstract.
 *
 * `on delete set null` on the fragment matches `claim_evidence` exactly: the row keeps its
 * own quote snapshot, so it is a record, not a pin. Every snapshot is taken from
 * `knowledge_fragments.model_text`, never from `text` — the rule is on the writer in slice
 * 3, which is the first slice that has a fragment to snapshot.
 */
export const noteVersionEvidence = pgTable("note_version_evidence", {
  id: text("id").primaryKey(),
  noteVersionId: text("note_version_id").notNull().references(() => vaultNoteVersions.id, { onDelete: "cascade" }),
  blockOrdinal: integer("block_ordinal").notNull(),
  fragmentId: text("fragment_id").references(() => knowledgeFragments.id, { onDelete: "set null" }),
  messageId: text("message_id"),                      // no FK, same rationale as claim_evidence
  quoteSnapshot: text("quote_snapshot"),
  locatorSnapshot: jsonb("locator_snapshot"),
  relation: text("relation", { enum: ["supports", "refutes", "derived_from"] }).notNull().default("supports"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  index("idx_nve_version").on(t.noteVersionId),
  index("idx_nve_fragment").on(t.fragmentId),
]);

export const vaultClaims = pgTable("vault_claims", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  statement: text("statement").notNull(),
  // A GROUPING AND SEARCH HINT, never an identity. It is generated by the model, and in
  // real data the same model produced divergent keys for one subject across turns
  // (`user/pet` vs `user/pets/cat`, `user/work/role` vs `profile/occupation`), so
  // keying uniqueness on it constrained bytes while the question it stands for is about
  // meaning. Nothing may assume two claims under one key are the same fact.
  slotKey: text("slot_key"),
  value: jsonb("value"),                      // the structured value (from the tool's JSON string)
  // `rule` = a standing instruction the person set; only the three manifest classes may hold one.
  kind: text("kind", { enum: ["fact", "rule"] }).notNull().default("fact"),
  origin: jsonb("origin").notNull(),          // Provenance (Task 5)
  reviewStatus: text("review_status", { enum: ["unverified", "confirmed"] }).notNull().default("unverified"),
  // WHO approved this claim, and when. `review_status` records THAT something was
  // approved and cannot say by whom; these two are written by `confirmClaim`, whose
  // only caller is the person's decision on the memory page, so they are live from the
  // day they exist. No FK: a claim outlives nothing here, and the space cascade already
  // removes the rows when an account goes.
  approvedAt: timestamp("approved_at"),
  approvedByUserId: text("approved_by_user_id"),
  sensitive: boolean("sensitive").notNull().default(false),
  validFrom: timestamp("valid_from"),
  validTo: timestamp("valid_to"),
  recordedAt: timestamp("recorded_at").notNull().defaultNow(),
  revision: integer("revision").notNull().default(1),
  supersedes: text("supersedes"),             // the predecessor's vault_claims.id (no FK: the chain outlives a forget)
  supersededAt: timestamp("superseded_at"),   // non-NULL = not the head; the text is NEVER UPDATEd
  /**
   * WHICH TRUST TIER this row came from, assigned by the server and by nothing else.
   *
   * NOT NULL with NO DEFAULT, and the absence of the default is the rule: a column
   * default is a writer, this feature has already been bitten by an unlisted one, and
   * the strongest class is what an omission would inherit. Both `createClaim` and
   * `updateClaim` take it as a required parameter — `updateClaim` too, because it is the
   * SECOND insert into this table and a supersede that inherited the predecessor's class
   * would carry `legacy_confirmed` across text the agent wrote. A superseding row is
   * stored at the REPLACEMENT's class, never the predecessor's. (The same docstring
   * already refuses to inherit `review_status`, for exactly this reason.)
   *
   * It is a TIER, not a medium: `untrusted_derived` covers a file, a fetched page, an MCP
   * connector's output, a skill's stdout and a transport nobody has built yet. The medium
   * is recorded in `origin` and drives the display tag. Classifying by an enumerated list
   * of media is precisely the failure the universality rule forbids.
   */
  sourceClass: text("source_class", {
    enum: ["legacy_confirmed", "owner_authored", "user_direct", "agent_inferred", "untrusted_derived"],
  }).notNull(),
  /**
   * WHICH CHANNEL may ever show this row to a model. Generated, so there is no write path
   * at all — not for the model, not for a future service, not for a migration, not for raw
   * SQL. A writable column with a CHECK would still be an entrance.
   *
   * Retention is deliberately NOT folded in here: a generated column cannot call `now()`,
   * so `expires_at`/`retired_at` are ANDed into the model-facing predicate in
   * `model-view.ts` instead.
   */
  promptAccess: text("prompt_access", { enum: ["manifest", "memory_search", "knowledge_search", "owner_only"] })
    .notNull()
    .generatedAlwaysAs(
      sql`case when sensitive then 'owner_only'
               when source_class in ('legacy_confirmed','owner_authored','user_direct') then 'manifest'
               when source_class = 'agent_inferred' then 'memory_search'
               else 'knowledge_search' end`,
    ),
  /** The head this claim contests. A COMPOSITE FK to `vault_nodes(space_id, id)`, not a
   *  bare text column: the conflict has to be stored and displayed, so a cross-space or
   *  dangling pointer must be unrepresentable rather than something a reader has to
   *  notice. Its reader (`readConflicts`) arrives in slice 2. */
  conflictsWith: text("conflicts_with"),
  /** norm(statement) + canonical JSON of value, sha256 hex — the exact-dedup key.
   *  Written forward by both writers; pre-existing rows stay NULL and the slice-2 reader
   *  treats NULL as "no exact match". Never backfilled: it lives under an index and must
   *  not change once chosen, which is the opposite requirement from `text.ts::norm`'s
   *  live callers. */
  normalizedHash: text("normalized_hash"),
  /** The task that wrote it — `memory_forget`'s DB-level same-task bound in slice 2. */
  createdTaskId: text("created_task_id"),
  /**
   * Retention horizon, armed at insert by the writer; null = no horizon.
   *
   * ARMED FROM SLICE 2 — `horizonFor` in `src/lib/vault/grounding.ts`, called inside
   * `createClaim` and `updateClaim`, gives an `agent_inferred` or `untrusted_derived` row
   * 90 days and leaves the three manifest classes null. NOTHING RETIRES YET: the daily
   * retire job and the "Older" group with its Restore control ship in slice 4, so until
   * then this column is a recorded horizon and nothing reads it to drop a row.
   *
   * That makes slice 4 a DEADLINE DEPENDENCY, not a nice-to-have — a horizon that passes
   * with no retire job is inert, and one that passes with a retire job but no Restore
   * surface drops rows out of the model with nothing that explains it. The clock starts at
   * the first wired agent write, not at this commit: today zero rows are armed.
   */
  expiresAt: timestamp("expires_at"),
  /** Horizon passed, or the owner hid it. The row and its provenance survive. */
  retiredAt: timestamp("retired_at"),
  /** Written INSIDE the mints, never by their callers — "one place, because two would
   *  drift" is only true if the place is the mint. */
  lastUsedAt: timestamp("last_used_at"),
}, (t) => [
  index("idx_vclaims_space_head").on(t.spaceId, t.supersededAt),
  index("idx_vclaims_supersedes").on(t.supersedes),
  // There is deliberately NO unique index on (space, slot). One used to exist
  // (`uniq_vclaims_active_slot`, dropped in `0058`) and it enforced a premise the live
  // data disproved — see the `slot_key` comment above. A unique constraint on a field
  // that is not identity does not make it one; it only turns the model's phrasing drift
  // into spurious insert failures on a path a person is waiting on. Facts do not merge
  // yet: duplicates accumulate and a person resolves them on the memory page.
  index("idx_vclaims_slot").on(t.spaceId, t.slotKey),
  // One successor per claim (a supersede race loses at the insert, not silently):
  uniqueIndex("uniq_vclaims_one_successor").on(t.supersedes).where(sql`${t.supersedes} IS NOT NULL`),
  // Child -> parent, so NO `onDelete`: see `knowledge_source_node_fk`.
  foreignKey({
    name: "vault_claim_node_fk",
    columns: [t.spaceId, t.id],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }),
  check(
    "ck_vault_claims_source_class",
    sql`${t.sourceClass} in ('legacy_confirmed','owner_authored','user_direct','agent_inferred','untrusted_derived')`,
  ),
  check("ck_vault_claims_kind", sql`${t.kind} in ('fact','rule')`),
  // A composite FK on a NULLABLE column pair is satisfied by any row whose
  // `conflicts_with` is NULL (MATCH SIMPLE, Postgres's default), which is what makes
  // "usually no conflict" legal without a second nullable-friendly constraint.
  foreignKey({
    name: "vault_claims_conflicts_with_fk",
    columns: [t.spaceId, t.conflictsWith],
    foreignColumns: [vaultNodes.spaceId, vaultNodes.id],
  }),
  index("idx_vclaims_prompt_access")
    .on(t.spaceId, t.promptAccess)
    .where(sql`${t.supersededAt} IS NULL AND ${t.retiredAt} IS NULL`),
  index("idx_vclaims_norm_hash")
    .on(t.spaceId, t.normalizedHash)
    .where(sql`${t.supersededAt} IS NULL`),
  index("idx_vclaims_conflicts_with").on(t.conflictsWith).where(sql`${t.conflictsWith} IS NOT NULL`),
]);

export const noteClaims = pgTable("note_claims", {
  noteId: text("note_id").notNull().references(() => vaultNotes.id, { onDelete: "cascade" }),
  claimId: text("claim_id").notNull().references(() => vaultClaims.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
}, (t) => [
  uniqueIndex("uniq_note_claims").on(t.noteId, t.claimId),
  index("idx_note_claims_claim").on(t.claimId),
]);

export const claimEvidence = pgTable("claim_evidence", {
  id: text("id").primaryKey(),
  claimId: text("claim_id").notNull().references(() => vaultClaims.id, { onDelete: "cascade" }),
  relation: text("relation", { enum: ["supports", "refutes", "derived_from"] }).notNull().default("supports"),
  fragmentId: text("fragment_id").references(() => knowledgeFragments.id, { onDelete: "set null" }),
  messageId: text("message_id"),
  quoteSnapshot: text("quote_snapshot"),
  locatorSnapshot: jsonb("locator_snapshot"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [index("idx_cev_claim").on(t.claimId)]);

export const memoryCandidates = pgTable("memory_candidates", {
  id: text("id").primaryKey(),
  idempotencyKey: text("idempotency_key").notNull(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  originMessageId: text("origin_message_id"),
  statement: text("statement").notNull(),
  slotKey: text("slot_key"),
  value: jsonb("value"),
  provenance: jsonb("provenance").notNull(),
  evidence: jsonb("evidence").notNull().default([]), // EvidenceInput[]: a pending candidate has no claim yet — evidence waits here
  sensitive: boolean("sensitive").notNull().default(false),
  policyState: text("policy_state", { enum: ["auto_active", "pending", "denied", "conflict"] }).notNull(),
  claimId: text("claim_id"),
  conflictsWith: text("conflicts_with"),
  createdAt: timestamp("created_at").defaultNow(),
  resolvedAt: timestamp("resolved_at"),
}, (t) => [
  uniqueIndex("uniq_mcand_idem").on(t.idempotencyKey),
  index("idx_mcand_unresolved").on(t.spaceId).where(sql`${t.resolvedAt} IS NULL`),
]);

export const messageCitations = pgTable("message_citations", {
  id: text("id").primaryKey(),                // the UUID IS /citations/<uuid> (plan C)
  messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  ordinal: integer("ordinal").notNull(),
  // INVARIANT (held by the minting service, plan C): sourceVersionId is ALWAYS derived
  // from fragment.versionId at write time — never accepted separately, or the pair can
  // drift across versions. A cross-table CHECK is impossible in PG; plan C adds a test.
  sourceVersionId: text("source_version_id").notNull().references(() => knowledgeSourceVersions.id, { onDelete: "restrict" }),
  fragmentId: text("fragment_id").notNull().references(() => knowledgeFragments.id, { onDelete: "restrict" }),
  quoteSnapshot: text("quote_snapshot").notNull(),
  locatorSnapshot: jsonb("locator_snapshot").notNull(),
  titleSnapshot: text("title_snapshot").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [
  uniqueIndex("uniq_mcit_msg_ordinal").on(t.messageId, t.ordinal),
  index("idx_mcit_fragment").on(t.fragmentId),
]);

export const auditEvents = pgTable("audit_events", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull().references(() => spaces.id, { onDelete: "cascade" }),
  actor: jsonb("actor").notNull(),            // {kind:"user"|"agent"|"system", id?}
  action: text("action").notNull(),           // claim.create | claim.supersede | claim.forget | candidate.propose | ...
  subjectType: text("subject_type").notNull(),
  subjectId: text("subject_id").notNull(),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at").defaultNow(),
}, (t) => [index("idx_audit_space_created").on(t.spaceId, t.createdAt)]);
