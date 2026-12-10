import { SYSTEM_PROMPT, buildSandboxPrompt } from "@/lib/agents/chat-agent";
import { ASSISTANT_PROFILE, type AgentProfile } from "@/lib/agents/profile";
import { type FileRef } from "@/lib/constants";
import { acceptsNativeFile, modelSupportsModality, mimeToModality, type Modality } from "@/lib/providers/registry";
import { formatAvailableSkills } from "@/lib/skills/fmt";
import { QUIET_PROMPT } from "@/lib/automations/quiet-tool";

/**
 * The system prompt split into THREE cache tiers (see runner.ts):
 *
 * 1. `stable`  — base persona + sandbox + project instructions + skills.
 *    Identical across every user and chat, so it carries the first cache
 *    breakpoint and is reused by everyone (highest hit rate).
 * 2. `session` — who the user is + when THIS conversation started. Constant
 *    for the whole conversation. It has no breakpoint of its own: the history
 *    breakpoints (`markCacheTail`) cover it on every turn of that chat.
 *    CACHE-CRITICAL: it must be derived from the conversation start time, never
 *    a live clock — a per-turn value here would change the prefix and bust the
 *    cache for everything after it.
 * 3. `volatile` — the current date/time, memories, workspace snapshot, just-attached files. Changes
 *    per run, so it is NOT a system message: the runner sends it after the
 *    conversation history, as the turn context following the user's own words
 *    in the latest user message (see wrapTurnContext), so churn invalidates
 *    neither the tiers above nor the history.
 */
export interface BuiltPrompt {
  stable: string;
  session: string;
  volatile: string;
}

/** Makes the agent AWARE of the `manage` control plane so it uses it proactively
 *  when a user asks to change something, rather than saying "open settings".
 *  Only the proactive TRIGGERS live here — the behavioral rules (permission
 *  model, approvals, collections) live in the tool's own description, so the
 *  two can't drift apart. Role is enforced server-side inside the tool, so this
 *  stays role-neutral and cache-stable — a non-admin's attempt at an org
 *  setting simply fails. */
// Connector search results arrive pre-numbered (`[N] Title — URL`, see
// mcp/search-normalize.ts). One static sentence teaches the convention; the
// result itself repeats it, so this is reinforcement, not the sole carrier.
const CITATIONS_PROMPT = `## Citing sources
When a tool result lists numbered search results ("[N] Title — URL"), cite them inline as [N] immediately after each claim that uses them. Only cite numbers that actually appear in this conversation's results — never invent one. Write the marker as exactly [N] (or [N, M]): no extra or escaped brackets, no link around it, and no source name, URL or "Source:" label next to it — the interface turns [N] into a link and lists the sources itself.`;

const MANAGE_PROMPT = `## Managing settings & configuration
- When the user asks to change a preference or setting (their language/timezone, connectors, skills, or — for admins — platform-wide configuration), do it yourself with the \`manage\` tool instead of pointing them at a settings page, following that tool's rules: discover with \`list\`/\`capabilities\` (never invent a control id), then CALL the matching action and react to its result — permission is decided entirely by the server, so never refuse up front.
- When the user asks for something to happen on a schedule ("every morning at 9 send me…", "every Monday", "remind me", "keep an eye on"), in whatever language, propose it straight away with \`add\` on \`automations\` rather than asking first — the person confirms on a card that shows what, when and where in plain words. Translate the time into a cron in the user's timezone yourself and never show cron. If they only want to hear when something changed ("only if there are new files", "tell me if"), pass notify_mode "when_needed" with thread_mode "single". Once it is confirmed, restate it in one short sentence with "about" before the time (a run starts within a minute or two of it), add "I won't write if there is nothing new" only when you set notify_mode "when_needed", and never promise anything else about how runs behave. For "remind me once at X" use \`once_at\`.`;

/**
 * Friendly local date+time with the IANA id appended (dateStyle/timeStyle can't
 * carry a tz label, and the id is unambiguous). A stored-but-invalid tz would make
 * Intl throw, so fall back to UTC rather than crash a run. The id shown is the one
 * actually used.
 */
function formatWhen(date: Date, tz: string, locale: string): string {
  const fmt = (timeZone: string) =>
    `${new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(date)} (${timeZone})`;
  try {
    return fmt(tz);
  } catch {
    return fmt("UTC");
  }
}

/**
 * Per-conversation context block (tier 2). Fixed for the whole conversation.
 *
 * Returning "" is safe — the caller then skips the breakpoint and the extra
 * system message entirely.
 *
 * CACHE RULE: only feed values that are constant across the conversation.
 * `startedAt` is the chat's creation time, NOT `new Date()` — see BuiltPrompt.
 */
export function buildSessionContext(opts: {
  user?: { name?: string | null; timezone?: string | null; isAdmin?: boolean } | null;
  startedAt?: Date | null;
  locale?: string | null;
}): string {
  const name = opts.user?.name?.trim();
  const startedAt = opts.startedAt ?? null;
  // Nothing worth a whole cached system message → let the caller skip it.
  if (!name && !startedAt && !opts.user?.isAdmin) return "";

  const tz = opts.user?.timezone || "UTC";
  const locale = opts.locale || "en";

  const lines: string[] = [];
  if (name) lines.push(`- Name: ${name}`);
  // Tool results and errors are worded for any user ("an administrator can enable it");
  // relayed to the administrator themselves, that sentence sends them to themselves.
  if (opts.user?.isAdmin) lines.push("- They administer this Capka. Never tell them to ask an administrator: say what to change, or change it for them.");
  if (startedAt) {
    lines.push(`- This conversation started on ${formatWhen(startedAt, tz, locale)}. The current date and time is given in the turn context; use it, not this, for "today" and "now".`);
  }
  return `## Who you're talking to\n${lines.join("\n")}`;
}

export function buildSystemPrompt(opts: {
  project?: { systemPrompt?: string | null } | null;
  /** The vault's memory manifest for this turn — topics, recent facts, and any
   *  not-yet-migrated legacy document, already assembled and fenced by
   *  `buildMemoryManifest`. Injected verbatim (it brings its own `## ` headers); an
   *  empty string is skipped. */
  memoryManifest?: string;
  skills?: { name: string; description: string | null; body?: string | null }[];
  workspaceSnapshot?: string;
  user?: { name?: string | null; timezone?: string | null; isAdmin?: boolean } | null;
  /** Server host folders bind-mounted into this session at /folders/<name>.
   *  Listed so the model knows they exist without probing the filesystem. */
  attachedFolders?: { name: string; readOnly: boolean }[];
  /** PC folders synced to the user's own computer, living at /workspace/<name>.
   *  Files the model writes there flow back to the user after the turn. */
  syncedFolders?: { name: string }[];
  conversationStartedAt?: Date | null;
  /** The real current time, for the volatile tier. Defaults to `new Date()`. */
  now?: Date;
  locale?: string | null;
  /** The operator's very first message right after finishing setup — adds a
   *  one-time concierge nudge so the agent welcomes them and offers to configure
   *  the optional bits (language, Telegram, a first connector) via `manage`. */
  concierge?: boolean;
  /** Compact per-connector index for progressive tool disclosure (tool-search.ts).
   *  Present only when connector tools are being deferred this turn; "" otherwise.
   *  Deterministic (sorted, changes only on connector install/toggle), so it lives
   *  in the cached stable tier alongside skills. */
  connectorIndex?: string;
  /** This turn is an automation run whose owner asked to be told only when there
   *  is something worth their attention, so it carries the `nothing_to_report`
   *  tool. Per-RUN (the same chat's next turn may be a person typing in it), so
   *  it lives in the volatile tail and never touches a cached prefix. */
  quietRun?: boolean;
  /** Branch paragraphs (src/lib/branches): the `start_branch` instructions and the
   *  main's open branches, or a branch's note that its opening message is a brief.
   *  The branch list changes whenever a branch does, so the whole block rides the
   *  volatile tail and never touches a cached prefix. */
  branchPrompt?: string;
  /** Names — never values — of the credentials the user stored for THIS chat. They
   *  exist as environment variables inside the sandbox, so the model has to be told
   *  they are there and told, in the same breath, never to print one. Per-CHAT and
   *  changeable at any moment, so it rides the volatile tail: a cached prefix would
   *  keep naming a secret the person has since removed. */
  secretNames?: string[];
  /** Effective sandbox egress for this session (resolved in the task runner).
   *  Drives the network line in the sandbox prompt so the model knows whether it
   *  can reach the internet. Conversation-stable, so it stays in the cached
   *  prefix. Defaults to "none" — the safe assumption when egress is unknown. */
  networkMode?: "none" | "bridge";
  /** The project's capability allow-list + prompt composition (see
   *  agents/profile.ts). Defaults to Capka's normal assistant behaviour, so every
   *  existing caller and test keeps its exact output. */
  profile?: AgentProfile;
  /** Instance-wide instructions an admin wrote (settings → Agent). Occupies the
   *  persona slot together with SYSTEM_PROMPT, ABOVE anything a project says, so
   *  a project refines the org's voice rather than competing with it. */
  orgInstructions?: string | null;
}): BuiltPrompt {
  const profile = opts.profile ?? ASSISTANT_PROFILE;
  const caps = profile.capabilities;

  // Server folders bind-mounted outside /workspace. They belong to the operator,
  // not the workspace — hence the explicit warning.
  const attachedBlock = opts.attachedFolders?.length
    ? `## Attached server folders:\n${opts.attachedFolders
        .map((f) => `  - /folders/${f.name} (${f.readOnly ? "read-only" : "read-write"})`)
        .join("\n")}\nThese files belong to the operator — treat them carefully.`
    : undefined;

  // PC folders live at /workspace/<name> and sync back to the user's computer after
  // the turn — so deliverables MUST go inside that folder, not elsewhere in the
  // workspace, or the user never receives them.
  const syncedBlock = opts.syncedFolders?.length
    ? `## Folders synced to the user's computer:\n${opts.syncedFolders
        .map((f) => `  - /workspace/${f.name}`)
        .join("\n")}\nFiles you create or edit INSIDE these folders are copied back to the user's computer after you reply. To give the user a file, write it there (e.g. /workspace/${opts.syncedFolders[0].name}/result.xlsx) — files elsewhere in /workspace are NOT synced.`
    : undefined;

  // The admin's instance-wide instructions. Under "replace" they ARE the persona,
  // so they go in verbatim, exactly as a project's do — same reasoning about
  // posture, one level up.
  const orgPrompt = opts.orgInstructions?.trim();
  const orgBlock = !orgPrompt
    ? undefined
    : profile.persona === "replace"
      ? orgPrompt
      : `--- Organization Instructions ---\n${orgPrompt}`;

  // The project's own instructions. In "append" they sit under the base persona as
  // a labelled section (today's behaviour); in "replace" they ARE the persona, so
  // the label goes too — "here are instructions" and "you are X" put the model in
  // different postures, and the latter is the point of replacing.
  //
  // The label comes BACK when org instructions are also present: something else
  // already claimed the persona slot, and two unlabelled blocks glued together
  // read as one contradictory voice rather than a general rule plus a local
  // refinement.
  const projectPrompt = opts.project?.systemPrompt;
  const projectBlock = !projectPrompt
    ? undefined
    : profile.persona === "replace" && !orgBlock
      ? projectPrompt.trim()
      : `--- Project Instructions ---\n${projectPrompt}`;

  const memoryManifest = opts.memoryManifest?.trim();

  // Each tier is its non-empty layers joined by a blank line — which is exactly
  // what the hand-rolled `+=` chain this replaced produced, byte for byte (a
  // golden test in __tests__/prompt.test.ts pins that, because `prompt.stable`
  // carries the first Anthropic cache breakpoint and a one-character shift would
  // invalidate every existing user's cached prefix once).
  //
  // A PROTOCOL layer is gated by the same capability group as the tools it
  // describes, never by anything else — that's the invariant that makes "no tools"
  // coherent instead of leaving instructions for tools that aren't there.
  const tier = (layers: (string | undefined)[]) => layers.filter((t): t is string => !!t).join("\n\n");

  return {
    // ── Stable prefix (cacheable) ─────────────────────────────────────────
    stable: tier([
      profile.persona === "append" ? SYSTEM_PROMPT : undefined,
      // Above the tool protocol, because it answers "who are you" — the same slot
      // SYSTEM_PROMPT occupies. Absent by default, so a build with no org
      // instructions produces the byte-identical prefix it always did.
      orgBlock,
      caps.sandbox ? buildSandboxPrompt(opts.networkMode ?? "none") : undefined,
      projectBlock,
      // Skills are deterministic (sorted, no timestamps) and change only on
      // install/toggle, so they belong in the cached prefix, not the volatile tail.
      caps.skills ? formatAvailableSkills(opts.skills ?? []) || undefined : undefined,
      // Deferred-connector index (progressive tool disclosure). Deterministic like
      // skills, so it sits in the cached prefix rather than the volatile tail.
      caps.connectors ? opts.connectorIndex || undefined : undefined,
      // Static like MANAGE_PROMPT, so the cached prefix stays byte-stable; only
      // meaningful when connectors (the sole source of numbered results) exist.
      caps.connectors ? CITATIONS_PROMPT : undefined,
      caps.manage ? MANAGE_PROMPT : undefined,
    ]),

    // ── Session tier (cacheable, conversation-stable) ─────────────────────
    session: profile.sessionContext
      ? buildSessionContext({ user: opts.user, startedAt: opts.conversationStartedAt, locale: opts.locale })
      : "",

    // ── Volatile suffix (not cached) ──────────────────────────────────────
    // The "## User just attached these files" block lives in the task runner, not
    // here: whether a file is inline-readable is only known AFTER injection (a
    // download can fail or an oversize file can't be delivered), so building it
    // from a capability prediction here would promise files the model never got.
    volatile: tier([
      // The only live clock in the prompt. The session tier knows just when the chat
      // STARTED (cache-stable); a chat that lives for days needs the real "now", and
      // this tier is rebuilt every run and sits after the history, so it busts nothing.
      profile.sessionContext
        ? `## Current date and time\n${formatWhen(opts.now ?? new Date(), opts.user?.timezone || "UTC", opts.locale || "en")}`
        : undefined,
      // One block, not two: the manifest already splits itself into user/project
      // sections and knows which of them exist this turn.
      caps.memory && memoryManifest ? memoryManifest : undefined,
      // Workspace snapshot changes whenever a file does, hence this tier.
      caps.sandbox && opts.workspaceSnapshot
        ? `## Current workspace files:\n\`\`\`\n${opts.workspaceSnapshot}\n\`\`\``
        : undefined,
      caps.sandbox ? attachedBlock : undefined,
      caps.sandbox ? syncedBlock : undefined,
      // One-time, first-message-after-setup concierge. In the volatile tier (never
      // cached) since it fires exactly once. English — the model relays in the user's
      // language, like the rest of the prompt. Gated with `manage` because it exists
      // purely to offer configuration through that tool.
      // Rides the volatile tail with the concierge nudge and for the same reason:
      // it is true of THIS run, not of the conversation — a `single`-thread
      // automation's chat is one the person can also type in, and its next turn
      // has no quiet tool to call.
      opts.quietRun ? QUIET_PROMPT : undefined,
      opts.branchPrompt || undefined,
      // Gated on `sandbox` because an environment variable exists only where commands
      // run: naming a credential to a model that has no sandbox this turn would offer
      // it something it cannot use and invite it to ask the user for the value instead.
      caps.sandbox && opts.secretNames?.length
        ? `## Stored credentials
The user saved these for this chat, and each one is already set as an environment variable inside the sandbox: ${opts.secretNames.join(", ")}.
Use them through the variable — \`$NAME\` in a shell command, \`os.environ["NAME"]\` in Python — never by typing a value.
You have not been shown any of these values and never will be. Never print, echo, log, or write one into a file, and never ask the user to paste one into the chat: it is already there.`
        : undefined,
      caps.manage && opts.concierge
        ? `## First run
This is the operator's FIRST message right after finishing setup. Warmly welcome them in one or two sentences, then offer to help set up the optional things you can do via the \`manage\` tool: their interface language, Telegram delivery, and adding a first connector or skill. Keep it brief — don't dump a list or a wall of options. If they already asked a real question, answer it first and add the offer at the end.`
        : undefined,
    ]),
  };
}

/**
 * The volatile tier plus this turn's attachment list, wrapped as the platform's own
 * block. The runner sends it as a second part of the latest user message.
 *
 * Nearly every value in it is someone else's text: file and folder names are the
 * sandbox's or a sender's to choose, a memory fact was written by a person or an
 * agent, a secret's name by the user. A path can spell the closing tag (directory
 * names split it across a `/`) and go on as text outside the block. Renaming the tag
 * inside the body was a blocklist — a Unicode hyphen or a zero-width joiner spelled
 * it past the rename, and a real `turn-context.md` came out renamed. So no `<` is
 * left in the body at all: without one no tag opens or closes, whatever a name
 * spells. `‹` keeps a path readable, and the platform's own text here has no `<`.
 */
export function wrapTurnContext(blocks: string[]): string {
  return `<turn-context>\nAdded by the platform for this turn, not written by the user.\n\n${neutralizeTags(blocks.join("\n\n"))}\n</turn-context>`;
}

/**
 * Every `<` in someone else's text, as `‹`, so it cannot open or close a tag in a
 * platform-authored block. Also the fullwidth and small forms, which NFKC — the
 * normalization some tokenizers apply before encoding — folds into `<` itself. Not
 * the CJK and mathematical angle brackets (U+3008, U+2329, U+27E8): no normalization
 * turns them into `<`, and they are ordinary punctuation in a Chinese or Japanese
 * file name the model has to copy back into a tool call exactly.
 */
export const neutralizeTags = (text: string) => text.replace(/[<\uFF1C\uFE64]/g, "‹");

/**
 * Classify attached files into native multimodal vs tool-only, gated by what
 * the resolved model/provider actually accepts inline (see `acceptsNativeFile`).
 * Per-model modalities win when known; otherwise the provider's static caps
 * apply. An unknown/empty provider falls back to the safe side — images stay
 * native, everything else degrades to tool-only — so a missing provider never
 * reintroduces the `content[].type` rejection.
 */
export function classifyFiles(
  files?: FileRef[],
  provider?: string,
  modelInput?: Modality[] | null,
): { nativeFiles: FileRef[]; hasToolOnly: boolean } {
  const nativeFiles: FileRef[] = [];
  let hasToolOnly = false;
  for (const f of files ?? []) {
    if (acceptsNativeFile(f.type, provider ?? "", modelInput)) nativeFiles.push(f);
    else hasToolOnly = true;
  }
  return { nativeFiles, hasToolOnly };
}

/**
 * The distinct media modalities present in the attachments that the resolved
 * model CANNOT take natively — i.e. files the model is "blind/deaf" to. Only
 * real media modalities (image/pdf/audio/video) count; a plain document has no
 * modality and is correctly handled by sandbox tools, so it never warns. Drives
 * the capability notice that tells the user to switch to a capable model instead
 * of the model silently pretending it processed the file. First-seen order,
 * deduped.
 *
 * Blindness is a MODALITY question, not a format one: it asks whether the model
 * can take this kind of media at all. A supported modality in an undeliverable
 * container (e.g. an SVG on a vision model) is NOT blind — the model reads
 * images fine; the file is simply routed to the tool path by `classifyFiles`.
 * Gating on `acceptsNativeFile` here would wrongly tell the user to switch
 * models for an SVG the current model handles perfectly well via tools.
 */
export function findBlindModalities(
  files?: FileRef[],
  provider?: string,
  modelInput?: Modality[] | null,
): Modality[] {
  const blind: Modality[] = [];
  for (const f of files ?? []) {
    const mod = mimeToModality(f.type);
    if (!mod) continue;
    if (modelSupportsModality(mod, provider ?? "", modelInput)) continue;
    if (!blind.includes(mod)) blind.push(mod);
  }
  return blind;
}
