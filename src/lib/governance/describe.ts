// Pure, client-importable: how a person reads a tool call and a connector's tools.
// No db imports — the approval card and the settings page both use it.

/** What a call carries in a person's terms, picked out of its arguments by
 *  well-known names. Everything not recognised stays in `rest` (the card's
 *  "Details"), so nothing a call would send is hidden. */
export interface ReadableCall {
  /** The call puts content in front of someone else (a message, a post, an invite). */
  outgoing: boolean;
  to: string[];
  cc: string[];
  bcc: string[];
  /** Where a post goes when it has no person as recipient: a channel, a chat. */
  where: string | null;
  subject: string | null;
  body: string | null;
  start: string | null;
  end: string | null;
  attachments: string[];
  rest: Record<string, unknown>;
}

/** What the model reads when the person pressed "Change" on an outgoing call. The
 *  arguments are NOT edited in place: an edit would have to be exactly what runs,
 *  schema-checked, audited, and announced in the tool result — and the result is
 *  produced inside the SDK's resume, past this module. So "Change" declines and the
 *  agent redrafts from the person's own words. The card matches on this exact text. */
export const REDRAFT_APPROVAL_REASON = "The user wants to change this before it is sent, so nothing was sent. Ask them in one short sentence what to change, then show the new version for approval. Do not send the old version.";

type Field = "to" | "cc" | "bcc" | "where" | "subject" | "body" | "start" | "end" | "attachments";

/** Argument name (lowercased, separators dropped) → the field it fills. The first
 *  argument to fill a single-valued field wins; a later one stays in `rest`. */
const NAMES: Record<string, Field> = {
  to: "to", recipient: "to", recipients: "to", toaddress: "to", toaddresses: "to", toemails: "to",
  attendees: "to", invitees: "to", participants: "to", guests: "to",
  cc: "cc", bcc: "bcc",
  channel: "where", channelid: "where", chat: "where", chatid: "where", conversation: "where", conversationid: "where",
  subject: "subject", title: "subject", summary: "subject", topic: "subject",
  body: "body", text: "body", message: "body", content: "body", htmlbody: "body", textbody: "body",
  description: "body", comment: "body", note: "body", caption: "body",
  start: "start", starttime: "start", startdate: "start", startdatetime: "start",
  end: "end", endtime: "end", enddate: "end", enddatetime: "end",
  attachments: "attachments", attachment: "attachments", files: "attachments",
};

/** Verbs in a tool name that mean "this goes out to someone". */
const SEND_RE = /(^|_)(send|reply|forward|post|publish|share|invite|notify|tweet|comment|sms|broadcast)(_|$)/;
/** A name that opens on a reading verb (`get_comment`, `list_invites`) reads. */
const READ_RE = /^(get|list|search|read|fetch|find|query|lookup|view|describe|show|download|count|check|browse|export|retrieve|preview)(_|$)/;
const sends = (n: string) => SEND_RE.test(n) && !READ_RE.test(n);

/** `create_event`, `sendMessage`, `Send-Mail` → `create_event`, `send_message`, `send_mail`. */
function snake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
}

/** The tool's own name, without the `mcp__<server>__` prefix the model sees. */
export function bareToolName(toolName: string): string {
  return /^mcp__.+?__(.+)$/.exec(toolName)?.[1] ?? toolName;
}

/** One recipient as a person reads it: "Name <mail>", the mail, or the plain value. */
function person(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const mail = [o.email, o.address, o.emailAddress, o.id].find((x) => typeof x === "string") as string | undefined;
    const name = [o.name, o.displayName].find((x) => typeof x === "string") as string | undefined;
    if (name && mail && name !== mail) return `${name} <${mail}>`;
    return name ?? mail ?? null;
  }
  return null;
}

function people(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]\s*/) : [v];
  return list.map(person).filter((x): x is string => !!x);
}

/** A time as written, or Google Calendar's `{dateTime|date, timeZone}`. */
function when(v: unknown): string | null {
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const at = [o.dateTime, o.date, o.time].find((x) => typeof x === "string") as string | undefined;
    if (at) return typeof o.timeZone === "string" ? `${at} (${o.timeZone})` : at;
  }
  return null;
}

/** An attachment by its name — never its contents (a base64 blob is not a name). */
function fileName(v: unknown): string | null {
  const raw = typeof v === "string" ? v
    : v && typeof v === "object"
      ? ([(v as Record<string, unknown>).filename, (v as Record<string, unknown>).name, (v as Record<string, unknown>).title, (v as Record<string, unknown>).path]
        .find((x) => typeof x === "string") as string | undefined)
      : undefined;
  if (!raw || raw.length > 300) return null;
  return raw.split(/[\\/]/).pop() || null;
}

/**
 * Pick the readable parts out of a call's arguments. Only top-level string-ish
 * values are lifted; a value of the wrong shape (an object where text belongs)
 * stays in `rest`, so it is still shown — under Details — rather than dropped.
 */
export function describeCall(toolName: string, input: unknown): ReadableCall {
  const out: ReadableCall = { outgoing: false, to: [], cc: [], bcc: [], where: null, subject: null, body: null, start: null, end: null, attachments: [], rest: {} };
  const args = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(args)) {
    const f = NAMES[k.toLowerCase().replace(/[^a-z0-9]/g, "")];
    let used = false;
    if (f === "to" || f === "cc" || f === "bcc") {
      const list = people(v);
      if (list.length) { out[f].push(...list); used = true; }
    } else if (f === "attachments") {
      const list = (Array.isArray(v) ? v : [v]).map(fileName);
      if (list.length && list.every((x) => x)) { out.attachments.push(...(list as string[])); used = true; }
    } else if (f === "start" || f === "end") {
      const w = out[f] === null ? when(v) : null;
      if (w) { out[f] = w; used = true; }
    } else if (f === "where" || f === "subject" || f === "body") {
      if (out[f] === null && (typeof v === "string" || typeof v === "number") && String(v).trim()) { out[f] = String(v); used = true; }
    }
    if (!used) out.rest[k] = v;
  }
  // A recipient makes a call outgoing unless its name says it reads
  // (`get_channel_history {channel}` names a place, it sends nothing there).
  const n = snake(bareToolName(toolName));
  out.outgoing = sends(n)
    || (!READ_RE.test(n) && (out.to.length + out.cc.length + out.bcc.length > 0 || out.where !== null));
  return out;
}

/** Whether the readable layout has anything to show beyond the raw arguments. */
export function hasReadable(c: ReadableCall): boolean {
  return c.to.length + c.cc.length + c.bcc.length + c.attachments.length > 0
    || [c.where, c.subject, c.body, c.start, c.end].some((x) => x !== null);
}

// ── Tools grouped into plain verbs ──────────────────────────────────────────

export type Verb = "read" | "draft" | "send" | "change" | "delete" | "other";
export const VERB_ORDER: Verb[] = ["read", "draft", "send", "change", "delete", "other"];

/** The MCP tool annotations a server may declare. All optional; per the spec an
 *  unannotated tool is assumed to write, so absence never makes a tool "read". */
export interface ToolHints { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; idempotentHint?: boolean }

const DELETE_RE = /(^|_)(delete|remove|trash|purge|destroy|erase|drop|unsubscribe|revoke|cancel)(_|$)/;
const DRAFT_RE = /(^|_)drafts?(_|$)/;
const CHANGE_RE = /(^|_)(create|update|edit|write|set|add|move|rename|upload|modify|patch|insert|archive|label|mark|append|replace|save|put|copy|import|schedule|assign|close|open|merge|run|execute|apply)(_|$)/;

/**
 * Which plain verb a tool falls under. The more consequential reading wins when
 * the signals disagree (a tool named `send_x` that calls itself read-only is still
 * "send"): this page tells a person what the agent CAN do, so it must never make a
 * tool look safer than its name says. A tool nothing classifies is "other" — shown
 * as "Other actions", never under its raw name.
 */
export function toolVerb(name: string, hints?: ToolHints): Verb {
  const n = snake(bareToolName(name));
  if (DELETE_RE.test(n)) return "delete";
  if (READ_RE.test(n)) return "read";
  if (sends(n)) return "send";
  if (DRAFT_RE.test(n)) return "draft";
  if (CHANGE_RE.test(n)) return "change";
  if (hints?.readOnlyHint === true) return "read";
  if (hints?.destructiveHint === true) return "change";
  return "other";
}

/** "allow": runs without asking; "ask": asks every time; "deny": the admin turned it off.
 *  `mine` counts the tools the person allowed themselves ("don't ask again"), and
 *  `ids` are those rows — the only thing this page lets them change. */
export type AbilityRow = { verb: Verb | "all"; state: "allow" | "ask" | "deny"; mine: number; total: number; ids: string[] };
export type Abilities = {
  apps: { name: string; rows: AbilityRow[] }[];
  /** Remembered allows whose tool is not among the connectors' known tools now. */
  stray: string[];
  builtins: { files: boolean; branches: boolean; memory: boolean };
};
