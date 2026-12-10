/**
 * Where a finished task's result is delivered beyond the web UI (which always
 * gets it via realtime + the stored message). Today only Telegram needs an
 * outbound push; the sink interface keeps room for more channels (email,
 * Slack…) without the runner knowing any channel's specifics.
 *
 * Telegram delivery rides Bot API 10.1 Rich Messages: the agent's Markdown is
 * sent verbatim (`{ markdown }`) — Telegram renders headings, lists, tables,
 * code and quotes itself, so there is NO Markdown→HTML conversion here. Live
 * streaming uses `sendRichMessageDraft` (an ephemeral, animated 30s preview);
 * the final answer is persisted with `sendRichMessage`.
 */
import { splitReplies, withoutReplies } from "@/lib/chat/quick-replies";
import { replyTextFrom } from "@/lib/chat/steps";
import { describeCall, hasReadable, toolVerb, type ReadableCall, type Verb } from "@/lib/governance/describe";
import { createHash } from "node:crypto";
import { InputFile, InlineKeyboard, GrammyError } from "grammy";
import { log } from "@/lib/log";
import { getTranslator, type Translator } from "@/lib/i18n/translator";
import type { Modality } from "@/lib/providers/registry";
import type { AskForm } from "@/lib/ask/types";
import { planLines, type PlanStep } from "@/lib/chat/plan";

// `locale` carries the originating Telegram client's language so the bot's
// outbound text (status header, collapsed log, error fallbacks) matches what the
// user sees in the chat — falling back to English for anything we don't ship.
// `promptsOnly`: a web turn in a main conversation the person also reaches from
// Telegram. Its DM gets only an approval or question that blocks the conversation:
// the reply itself stays in the window it was asked in (see `mainConversationOrigin`
// in runner.ts). `branchTitle`: the turn runs in a branch of that main conversation,
// so the prompt is headed by the branch's name.
/** A `settings` key prefix (+ user id): its row means the person turned off copying
 *  their questions and approvals to Telegram. Absent = on, so no row is the default. */
export const TELEGRAM_PROMPTS_OFF = "telegram_prompts_off:";
// `automation`: an automation's run — its messages open with the line the web's run
// header shows ("<name> · on schedule").
export type TaskOrigin = {
  platform: "telegram"; telegramChatId: number; locale?: string; promptsOnly?: boolean; branchTitle?: string;
  automation?: { title: string; via: "schedule" | "manual" | "webhook" };
};

export interface TaskResult {
  status: "completed" | "failed" | "cancelled";
  text: string;
  /** The model's thinking, folded into a collapsed <details> block above the
   *  answer (mirrors the web, which shows reasoning collapsed). */
  reasoning?: string;
  /** The sources this reply actually cited (the [N] markers resolved against the
   *  turn's search results — the same subset the web footer lists). Rendered as
   *  a quoted "Sources:" block under the answer, so the naked [N] markers in the
   *  Telegram text mean something. URLs are http(s)-vetted upstream
   *  (sourcesFromOutput); titles are still web-page strings and are flattened
   *  here before touching Markdown. */
  sources?: { n: number; title: string; url: string }[];
  /** Friendly, user-facing error (set when status is "failed"). English fallback;
   *  prefer `errorCategory` for a localized message. */
  error?: string;
  /** LLM error category (e.g. "rate_limited") so the Telegram sink can localize the
   *  message via errors.llm.<category>, matching the web path — instead of shipping
   *  the English `error` string to a non-English user. */
  errorCategory?: string;
  /** Raw technical detail of a failure — surfaced in-chat to admins only, in a
   *  collapsed <details>, so they never have to open the web UI to diagnose. */
  errorDetail?: string;
  /** Whether the linked user is an admin (gates the technical error detail). */
  isAdmin?: boolean;
  /** Media modalities the chosen model couldn't take natively this turn (e.g. a
   *  voice note on a text-only model). Surfaced as a calm one-line heads-up above
   *  the answer, pointing at /model — the user otherwise can't tell the model
   *  never heard them. */
  blindModalities?: Modality[];
  /** A tool call the SDK SUSPENDED for the user's approval (native HITL) — a
   *  `manage` change, or any connector/skill call under a governance "ask".
   *  On Telegram the final message carries Approve/Reject buttons keyed to the
   *  assistant `messageId` — the tap (not the model) records the decision and
   *  resumes the turn, so this channel gets the same real approval boundary as web.
   *  The preview (`title`/before→after, the ⚠️ `impact`, and `body`/`items` — the
   *  full text/set being approved) travels too, so nobody approves a change blind.
   *  A gated tool has no staged diff: it sends `tool` (the human label of what
   *  would run) instead of `title`, and the title is localized here. `toolCallId`
   *  pins the tap to the exact suspended call (a step can hold several);
   *  `truncated` means the arguments did not fit the preview — the buttons are
   *  then withheld, because a cut argument list cannot be consented to. */
  approval?: ApprovalPreview & { messageId: string; toolCallId?: string };
  /** The assistant message this result is — what a quick-reply button points back to. */
  messageId?: string;
  /** The turn was an automation run that found nothing worth the owner's
   *  attention (it called `nothing_to_report`). Set only on a completed run.
   *  This channel delivers NOTHING for it — no message, no notification — which
   *  is the entire promise of "tell me only when there is something to say". */
  quiet?: boolean;
  /** An `ask` tool call the runner SUSPENDED for a human answer. On Telegram this
   *  starts a sequential field-by-field collection (see ask-collect); `userId` owns
   *  the answer submission, `messageId` is the suspended assistant message. */
  ask?: { messageId: string; form: AskForm; userId: string };
}

/** What an approval shows. A connector call also carries `app`, `verb` and the
 *  readable `call`, so the preview says it in the web card's words (see `gatedApproval`). */
export type ApprovalPreview = {
  title: string; tool?: string; before: string; after: string; impact?: string; body?: string; items?: string[]; truncated?: boolean;
  app?: string; verb?: Verb; call?: ReadableCall;
};

/** One plain line from an untrusted name (an MCP server's, a tool's): no newlines,
 *  links, backticks or emphasis survive onto a Markdown surface. */
const plainLabel = (s: string) => s.replace(/\s+/g, " ").replace(/[^\p{L}\p{N} ._:/-]/gu, "").slice(0, 120).trim();

/**
 * The approval payload for a gated call (a connector's tool or a skill under a
 * governance "ask"): what would run, in the web card's terms, and its arguments
 * behind Details. A connector call is said by its verb and app ("wants to send this
 * through “gmail”") with recipients/subject lifted out — never its raw tool name.
 * Arguments past 1500 characters are cut and flagged `truncated`: a cut call cannot
 * be consented to, so the delivery withholds the buttons and points at the web card.
 */
export function gatedApproval(toolName: string, input: unknown): ApprovalPreview {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const raw = mcp ? `${mcp[1]}: ${mcp[2]}`
    : toolName === "skill" && input && typeof input === "object" && typeof (input as { name?: unknown }).name === "string"
      ? (input as { name: string }).name
      : toolName;
  const call = mcp ? describeCall(toolName, input) : null;
  // A readable call shows its fields; only what is left over goes behind Details.
  const shown = call && hasReadable(call) ? call.rest : input;
  let args = "";
  try { args = JSON.stringify(input, null, 2) ?? ""; } catch { /* unserializable input — approve on the label alone */ }
  const truncated = args.length > 1500;
  let details = "";
  try { details = shown === input ? args : JSON.stringify(shown, null, 2) ?? ""; } catch { /* as above */ }
  if (details.length > 1500) details = `${details.slice(0, 1500)} …`;
  return {
    title: "", tool: plainLabel(raw) || "tool", before: "", after: "",
    ...(mcp ? { app: plainLabel(mcp[1]) || "app", verb: toolVerb(toolName), call: call! } : {}),
    ...(details && details !== "{}" ? { body: details } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * The reply text a channel sends: the words the web draws for this message — after
 * the turn's last step, not the sentences it said on its way (`replyTextFrom`), and
 * without a quick-replies line. A stopped turn keeps every word: on Telegram the
 * partial was on screen as the draft, which the stop takes away.
 */
export function channelText(parts: readonly { type: string; text?: string }[], status: string): string {
  const from = status === "cancelled" ? 0 : replyTextFrom(parts, status, false);
  return withoutReplies(parts.slice(from).filter((p) => p.type === "text").map((p) => p.text?.trim() ?? "").filter(Boolean).join("\n\n"));
}

/** The transient activity shown while the answer streams in. The live reasoning
 *  text is passed alongside (see `composeDraft`), so a "thinking" status just
 *  marks the phase; `label` is the same human-readable step text the web UI shows
 *  ("Running a command…", "Creating logo.svg…"), with an optional dim `detail`
 *  (e.g. the command). */
export type StreamStatus =
  | (({ kind: "thinking" } | { kind: "tool"; label: string; detail?: string }) & { plan?: PlanStep[] })
  | undefined;

/** A draft is sent as Markdown normally, but as HTML when it needs the native
 *  <tg-thinking> block (which has no Markdown form and is draft-only). */
type DraftBody = { markdown: string } | { html: string };

// The native thinking block is the one place we emit HTML, so escape its text.
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Keep the thinking block tidy (and well under the rich-message char limit) by
// showing only the tail of a long reasoning stream.
const THINKING_MAX_CHARS = 3000;

/** A file the assistant created or edited during the run, ready to deliver. */
export interface OutFile {
  name: string;
  data: Buffer;
}

/**
 * A channel the runner streams a task into. `push` is fire-and-forget and
 * coalesces internally (the runner calls it on every flush, ~10×/s) — it updates
 * the ephemeral, animated draft preview: the live reasoning (a <tg-thinking>
 * block) until the answer starts, then the answer-so-far. `finish` persists the
 * whole turn as ONE final (notifying) rich message exactly once, with the
 * reasoning folded into a collapsed <details> above it; `sendFiles` delivers any files
 * the run produced. The web sink is a no-op — the web UI already receives
 * everything over realtime and browses sandbox files directly, and renders the
 * whole turn as a single message.
 */
export interface DeliverySink {
  push(answer: string, reasoning: string, status: StreamStatus): void;
  finish(result: TaskResult & { toolCount: number; elapsedMs: number; reasoningMs?: number }): Promise<void>;
  sendFiles(files: OutFile[]): Promise<void>;
  /** End-of-life without a delivery (a turn that stood down without finish()):
   *  stops any timers and frees per-turn state. A no-op after finish(). */
  dispose?(): void;
}

const NOOP_SINK: DeliverySink = { push() {}, async finish() {}, async sendFiles() {} };

/**
 * Whether a run may show the live draft preview at all.
 *
 * A draft is VISIBLE the moment it is sent — it is ephemeral, not invisible. So
 * a `when_needed` automation run cannot stream one: that run may end by calling
 * `nothing_to_report`, and the promise for it is no Telegram message at all, not
 * "a reasoning preview that lapses after 30 seconds". The verdict only exists at
 * finish(), long after the first draft would have been on screen, and the Bot
 * API offers no way to withdraw a draft that has been sent (there is no delete
 * counterpart to `sendRichMessageDraft` — the code only ever re-sends it, and
 * the quiet branch of finish() can do nothing but let it lapse), so the decision
 * has to be taken BEFORE streaming. The cost is a monitor run that does have
 * something to say arriving as one final message with no live preview, which is
 * the right trade for a channel nobody is watching in real time.
 */
export function mayStreamDraft(notifyMode: string | undefined): boolean {
  return notifyMode !== "when_needed";
}

export function makeDeliverySink(origin: TaskOrigin | undefined, taskId?: string, notifyMode?: string): DeliverySink {
  if (origin?.platform === "telegram")
    return new TelegramSink(origin.telegramChatId, origin.locale, taskId, mayStreamDraft(notifyMode) && !origin.promptsOnly, origin.promptsOnly, origin.branchTitle, origin.automation);
  return NOOP_SINK;
}

/** Live Telegram drafts → the task each streams, so the native stop button
 *  (`stopped_message_generation`) cancels exactly the draft it sits under —
 *  never "the newest task in the chat", which could be a queued follow-up or,
 *  after /new, a different chat's turn. Bound: an entry lives while its sink
 *  streams (finish() removes it); a crash strands at most one entry per turn,
 *  so the size cap below is a backstop that evicts oldest-first. */
const liveDrafts = new Map<string, string>();
const LIVE_DRAFTS_MAX = 500;
function registerDraft(telegramChatId: number, draftId: number, taskId: string): void {
  if (liveDrafts.size >= LIVE_DRAFTS_MAX) {
    const oldest = liveDrafts.keys().next().value;
    if (oldest !== undefined) liveDrafts.delete(oldest);
  }
  liveDrafts.set(`${telegramChatId}:${draftId}`, taskId);
}
export function taskForDraft(telegramChatId: number, draftId: number): string | undefined {
  return liveDrafts.get(`${telegramChatId}:${draftId}`);
}

const TELEGRAM_LIMIT = 4000; // plain-text fallback chunk size (under the 4096 cap)
// Don't spam draft updates: Telegram animates same-id drafts, but flooding the
// API risks 429s. One update per ~800ms is smooth and safe.
const MIN_DRAFT_INTERVAL_MS = 800;
// A streamed draft is an ephemeral ~30s preview. During a long silent step (a
// slow tool with no output) no new push arrives, so re-send the last draft well
// inside that window to keep the thinking block from vanishing mid-work.
const DRAFT_KEEPALIVE_MS = 20_000;

/**
 * Pieces of at most `size` characters, cut where a reader would pause: at a blank
 * line outside a code block, else a line break, else a space; a run with none of
 * those (one huge word) is the only thing cut hard. Never mid-word otherwise.
 */
export function chunk(text: string, size: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const window = rest.slice(0, size + 1);
    let cut = -1;
    let fenced = false;
    // Blank lines outside a ``` block, the last one that fits.
    for (let i = 0; i < window.length; ) {
      const nl = window.indexOf("\n", i);
      if (nl === -1) break;
      if (/^\s*(```|~~~)/.test(window.slice(i, nl))) fenced = !fenced;
      if (!fenced && window[nl + 1] === "\n" && nl > 0) cut = nl;
      i = nl + 1;
    }
    if (cut <= 0) cut = window.lastIndexOf("\n");
    if (cut <= 0) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = size;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest || !out.length) out.push(rest);
  return out;
}

/**
 * Whether Telegram ANSWERED and its answer proves the message was never posted —
 * the only case in which re-sending the same turn as plain text is one delivery
 * rather than two.
 *
 * A `GrammyError` IS that answer (`ok: false`), so nothing was created: rejected
 * Markdown entities (400), a Bot API server that has no rich messages at all (404 —
 * the compatibility path that makes the fallback worth having), a rate limit (429).
 * Everything else is ambiguous and must not be retried: grammY's `HttpError` means
 * no answer arrived, so the request may well have been received and the message
 * posted with only the response lost; a 5xx is the same ambiguity from the far side.
 *
 * Sending is an emission — it leaves the boundary inside which this process can undo
 * things — so an ambiguous outcome cannot be resolved by trying again. One delivery
 * that may have been missed beats two the user has to read.
 */
export function refusedDelivery(e: unknown): boolean {
  return e instanceof GrammyError && e.error_code < 500;
}

/** Stable, non-zero 31-bit draft id. Same value across one response's updates
 *  (so Telegram animates them); distinct per response to avoid clashing. */
export function draftIdFrom(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return (Math.abs(h) % 2_000_000_000) + 1;
}

/** Streaming view. While NOTHING is written yet, the whole draft is the native,
 *  animated <tg-thinking> block — live reasoning text, or the active tool's step.
 *  Once ANY answer text exists, content wins: the draft is just the answer.
 *
 *  Content-wins is deliberate. An agentic turn alternates reasoning, tool calls
 *  and answer text; if we floated a reasoning/tool block above the already-shown
 *  answer it would jump in and out and merge thinking from separate phases — a
 *  visual mess as the model thinks again after a tool. So mid-answer activity
 *  stays out of the live view, and the reasoning is dropped entirely once the
 *  turn finishes (`composeFinal` keeps only the tool-log footer). Markdown isn't
 *  parsed inside <tg-thinking> (only HTML tags are), so the reasoning is
 *  HTML-escaped. */
export function composeDraft(answer: string, reasoning: string, status: StreamStatus, t: Translator): DraftBody {
  // A quick-replies line (quick-replies.ts) is for the web's buttons, never read out here.
  answer = withoutReplies(answer);
  if (answer.trim()) return { markdown: answer };
  const think = reasoning.trim().slice(-THINKING_MAX_CHARS);
  const inner =
    status?.kind === "tool"
      ? `🔧 ${escapeHtml(status.label)}${status.detail ? ` — ${escapeHtml(status.detail)}` : ""}`
      : escapeHtml(think) || t("statusThinking");
  // The plan heads the block while the work runs; like reasoning, it is dropped
  // once answer text exists (content wins, see above).
  const plan = status?.plan?.length ? `${escapeHtml(planLines(status.plan))}\n\n` : "";
  return { html: `<tg-thinking>${plan}${inner}</tg-thinking>` };
}

/** Final view: the answer verbatim, then a light one-line tool log
 *  ("✅ N tools · Ts") as a FOOTER when the turn ran any tools. The model's
 *  thinking is deliberately NOT folded into the final message — it lives only in
 *  the ephemeral streamed draft (see `composeDraft`); a stale reasoning dump
 *  under the answer adds noise without value.
 *  Footer, not header, deliberately: Telegram clients adopt the streamed draft
 *  into the final message by matching text PREFIXES, so the final must be the
 *  draft plus appended text — a header above the answer zeroes the prefix and
 *  the whole bubble repaints from scratch instead of "typing out" the summary. A
 *  header can't stream live either: tool count and duration only settle at the
 *  end of the turn. `doneLog` is an ICU plural string, so the tool-count grammar
 *  is correct in every locale. */
export function composeFinal(
  body: string,
  toolCount: number,
  elapsedMs: number,
  t: Translator,
): string {
  const log = toolCount > 0 ? t("doneLog", { count: toolCount, secs: Math.round(elapsedMs / 1000) }) : null;
  if (log) return body ? `${body}\n\n> ${log}` : `> ${log}`;
  return body;
}

// Source titles come from arbitrary web pages — one plain line, no Markdown
// syntax left to hijack the row it lands in.
function flatTitle(title: string): string {
  return title.replace(/\s+/g, " ").replace(/[[\]()`*_~>#|^]/g, "").slice(0, 120).trim();
}

/** Rich-Markdown citations (Bot API 10.3 native footnotes): every resolvable
 *  `[N]` marker in the body becomes a `[^N]` reference and the cited sources are
 *  appended as `[^N]: Title — URL` definitions — Telegram renders superscript
 *  links plus its own footnote section instead of naked bracket numbers over a
 *  quoted URL list. Markers inside code (fenced or inline) stay literal,
 *  mirroring the web chip rule (mdast text nodes only), and a group with an
 *  unknown number stays literal entirely. If any cited source ends up with NO
 *  woven reference (its marker lives only inside code), the whole message falls
 *  back to the composeSources block — clients drop definitions nothing
 *  references, which would silently lose the source. The plain fallback always
 *  keeps the literal [N] body plus the flat lines. */
export function weaveCitations(
  body: string,
  sources: { n: number; title: string; url: string }[],
  t: Translator,
): { markdown: string; plain: string } {
  const known = new Set(sources.map((s) => s.n));
  const woven = new Set<number>();
  // Even indices are prose, odd are the captured code spans left untouched.
  const segments = body.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/);
  for (let i = 0; i < segments.length; i += 2) {
    // Same marker shape as the web's CITE_RE (lib/chat/citations.ts); the web
    // rewrites mdast text nodes so link labels are already link NODES there —
    // on a raw string the `](`-label and line-start `]:`-definition forms must
    // be excluded by hand or the rewrite corrupts them.
    segments[i] = segments[i].replace(/\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\]/g, (m, group: string, offset: number, whole: string) => {
      const next = whole[offset + m.length];
      if (next === "(") return m;
      if (next === ":" && (offset === 0 || whole[offset - 1] === "\n")) return m;
      const ns = group.split(",").map((p) => parseInt(p, 10));
      if (!ns.every((n) => known.has(n))) return m; // mixed/unknown group stays literal
      for (const n of ns) woven.add(n);
      return ns.map((n) => `[^${n}]`).join("");
    });
  }
  const flat = composeSources(sources, t);
  const plain = `${body}\n\n${flat.plain}`;
  if (!sources.every((s) => woven.has(s.n))) return { markdown: `${body}\n\n${flat.markdown}`, plain };
  const defs = sources
    .map((s) => `[^${s.n}]: ${flatTitle(s.title) ? `${flatTitle(s.title)} — ` : ""}${s.url}`)
    .join("\n");
  return { markdown: `${segments.join("")}\n\n${defs}`, plain };
}

/** The cited-sources footer: `[N] Title — URL` per line, in number order — the
 *  fallback weaveCitations uses when native footnotes can't carry the sources,
 *  and the shape the plain-text path always gets. Titles are flattened to one
 *  plain line (no newlines, links, or
 *  emphasis) before touching Markdown; the URL is sent bare and lets the client
 *  autolink it, which leaves no caption to spoof. A short list is a quoted
 *  block; past five sources it collapses behind <details> (the Bot API renders
 *  it as an expandable quotation), so a well-researched answer doesn't end in a
 *  screenful of links. The plain fallback always carries the flat lines. */
export function composeSources(
  sources: { n: number; title: string; url: string }[],
  t: Translator,
): { markdown: string; plain: string } {
  const line = (s: { n: number; title: string; url: string }) =>
    `[${s.n}] ${flatTitle(s.title) ? `${flatTitle(s.title)} — ` : ""}${s.url}`;
  const lines = sources.map(line);
  const plain = [t("sourcesHeader"), ...lines].join("\n");
  const markdown = sources.length > 5
    ? `<details><summary>${escapeHtml(t("sourcesHeader"))} (${sources.length})</summary>\n\n${lines.join("\n")}\n\n</details>`
    : [`> ${t("sourcesHeader")}`, ...lines.map((l) => `> ${l}`)].join("\n");
  return { markdown, plain };
}

/** The confirm preview shown before a staged change is approved — the same
 *  consent contract on every channel. Everything the user must SEE to approve
 *  safely (the before→after diff, the ⚠️ impact warning, a skill's full body) is
 *  rendered into BOTH the rich markdown and the plain-text fallback, so a Markdown
 *  rejection can never silently strip the impact line or the body the web card shows. */
export function composeConfirmPreview(
  c: ApprovalPreview,
  t: Translator,
  /** `chat.approval` — the web card's own sentences, for a gated call. */
  ta?: Translator,
): { markdown: string; plain: string } {
  // A gated tool call (governance "ask") arrives with only a `tool` label — the
  // localized sentence is composed here, where the channel's translator lives: a
  // connector call by its verb and app, as the web card says it; anything else as
  // "wants to use <name>". Never the raw tool name for a connector.
  const title = c.title
    || (ta && c.app && c.verb ? ta(`act.${c.verb}`, { app: c.app })
      : ta && c.tool ? ta("prompt", { tool: c.tool })
      : c.tool ? t("approveTool", { tool: c.tool }) : "");
  // With a body the new value is read whole there, so the diff line only names the
  // change — never three copies of one long text. By code point: no split emoji.
  const clamp = (v: string) => (c.body && [...v].length > 120 ? `${[...v].slice(0, 119).join("")}…` : v);
  const diff = c.before && c.before !== c.after ? `${clamp(c.before)} → ${clamp(c.after)}` : clamp(c.after);
  // Title + ⚠️ impact are consecutive blockquote lines → one quote block in rich md.
  const quote = [`> ${escapeHtml(title)}${diff ? `: ${escapeHtml(diff)}` : ""}`];
  const plain = [`${title}${diff ? `: ${diff}` : ""}`];
  if (c.impact) {
    quote.push(`> ⚠️ ${escapeHtml(c.impact)}`);
    plain.push(`⚠️ ${c.impact}`);
  }
  // What a connector call carries, in a person's terms: who it goes to, where, the
  // subject, when, attachments — one flat line each — then the text itself.
  if (ta && c.call) {
    const f = c.call;
    const one = (v: string) => flatTitle(v) || v.replace(/\s+/g, " ").slice(0, 120);
    const rows: [string, string | null][] = [
      ["to", f.to.length ? f.to.map(one).join(", ") : null],
      ["cc", f.cc.length ? f.cc.map(one).join(", ") : null],
      ["bcc", f.bcc.length ? f.bcc.map(one).join(", ") : null],
      ["where", f.where && one(f.where)],
      ["subject", f.subject && one(f.subject)],
      ["when", f.start ? [f.start, f.end].filter(Boolean).map((x) => one(x!)).join(" – ") : null],
      ["attachments", f.attachments.length ? f.attachments.map(one).join(", ") : null],
    ];
    const lines = rows.filter(([, v]) => v).map(([k, v]) => `${ta(`field.${k}`)}: ${v}`);
    for (const l of lines) quote.push(`> ${escapeHtml(l)}`);
    if (lines.length) plain.push(lines.join("\n"));
    if (f.body) {
      for (const l of f.body.trim().split("\n")) quote.push(`> ${escapeHtml(l)}`);
      plain.push(f.body.trim());
    }
  }
  // The full SET being approved (e.g. every skill a repo installs) — listed on
  // every channel so a bulk install is never confirmed as an opaque "add repo".
  if (c.items?.length) {
    for (const it of c.items) quote.push(`> • ${escapeHtml(it)}`);
    plain.push(c.items.map((it) => `• ${it}`).join("\n"));
  }
  let markdown = quote.join("\n");
  if (c.body) {
    // The full text being approved (e.g. a SKILL.md), collapsed in rich md and
    // inline in the fallback — nobody confirms an unseen permanent instruction.
    markdown += `\n\n<details><summary>${escapeHtml(t("confirmDetails"))}</summary>\n\n${escapeHtml(c.body)}\n\n</details>`;
    plain.push(c.body);
  }
  if (c.truncated) {
    // The arguments were cut to fit — this channel gets no Approve/Reject buttons
    // (a cut call cannot be consented to), so say where the decision lives.
    markdown += `\n\n${escapeHtml(t("approveOnWeb"))}`;
    plain.push(t("approveOnWeb"));
  }
  return { markdown, plain: plain.join("\n\n") };
}

/** A failure rendered entirely in-chat, so the user never has to open the web UI
 *  to learn what went wrong. Everyone sees the calm `⚠️ userMessage`; an admin
 *  additionally gets the raw provider detail in a collapsed `<details>` (a code
 *  block, tail-capped) — the same role split the web shows, but self-contained
 *  in Telegram. */
export function composeError(
  userMessage: string,
  detail: string | undefined,
  isAdmin: boolean,
  t: Translator,
): string {
  const head = `⚠️ ${userMessage}`;
  const raw = (detail ?? "").trim();
  if (!isAdmin || !raw || raw === userMessage) return head;
  const code = escapeHtml(raw.slice(-1500));
  return `${head}\n\n<details><summary>${escapeHtml(t("technicalDetails"))}</summary>\n\n\`\`\`\n${code}\n\`\`\`\n\n</details>`;
}

class TelegramSink implements DeliverySink {
  private readonly draftId: number;
  private readonly t: Translator;
  /** Locale-scoped translator for the shared errors.llm.* catalog, so a failure
   *  reaches a non-English Telegram user localized (matching the web), not in the
   *  English userMessage baked into friendly.ts. */
  private readonly tErr: Translator;
  /** The admin wording of the same categories, where one exists — as the web shows it. */
  private readonly tErrAdmin: Translator & { has(key: string): boolean };
  /** The web card's approval sentences (`chat.approval`). */
  private readonly ta: Translator;
  /** An automation run's opening line, as the web's run header says it; the turn's
   *  first message (and its live draft) start with it. */
  private header: { markdown: string; plain: string } | null = null;
  private pending: { answer: string; reasoning: string; status: StreamStatus } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight = false;
  /** The draft HTTP call currently on the wire. finish() awaits it: a draft
   *  Telegram processes AFTER the final message re-creates the "streaming"
   *  bubble client-side, and it lingers ~30s as if the turn never ended. */
  private sending: Promise<unknown> | null = null;
  /** Whether any draft actually reached Telegram (gates the finish() bridge —
   *  with no draft on screen there is nothing to adopt). */
  private streamed = false;
  private lastSentAt = 0;
  private keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDraft: DraftBody | null = null;
  // Terminal latch. Set once finish() runs; afterwards NO draft, keepalive, or
  // bubble may ever be sent again. Without this, a keepalive `refresh()` whose
  // network await was in-flight when finish() ran would re-arm itself in its
  // `finally` — an immortal timer that keeps re-pushing the (already-answered)
  // draft long after the turn ended, so the reply appears to "come back" in the
  // chat over and over. The latch makes the sink's end-of-life irreversible.
  private closed = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private bot: any = null;

  constructor(
    private readonly chatId: number,
    private readonly locale?: string,
    taskId?: string,
    /** False for a run that may end with nothing to say — see `mayStreamDraft`. */
    private readonly streamDrafts = true,
    private readonly promptsOnly = false,
    private readonly branchTitle?: string,
    private readonly automation?: TaskOrigin["automation"],
  ) {
    this.draftId = draftIdFrom(`tg:${chatId}:${Date.now()}`);
    if (taskId) registerDraft(chatId, this.draftId, taskId);
    this.t = getTranslator(locale, "telegram");
    this.ta = getTranslator(locale, "chat.approval");
    if (automation) {
      const via = getTranslator(locale, "settings.automations")(`run.${automation.via}`);
      const name = flatTitle(automation.title);
      this.header = name ? { markdown: `**${name}** · ${via}`, plain: `${name} · ${via}` } : null;
    }
    this.tErr = getTranslator(locale, "errors.llm");
    this.tErrAdmin = getTranslator(locale, "errors.llmAdmin") as Translator & { has(key: string): boolean };
  }

  // Dynamic import keeps the Telegram bot out of contexts that never deliver.
  private async getBot() {
    if (this.bot) return this.bot;
    const { getBot } = await import("@/lib/telegram/bot");
    this.bot = await getBot();
    return this.bot;
  }

  push(answer: string, reasoning: string, status: StreamStatus): void {
    if (this.closed) return; // a late push after finish must never resurrect drafts
    // A run that may end quietly shows no preview at all: dropping the push here
    // (rather than at flush) leaves nothing buffered, nothing scheduled and no
    // keepalive loop, so `streamed` stays false and finish() skips the draft
    // bridge too — the turn is either one final message or complete silence.
    if (!this.streamDrafts) return;
    this.pending = { answer, reasoning, status };
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.timer || this.inflight) return;
    const wait = Math.max(0, MIN_DRAFT_INTERVAL_MS - (Date.now() - this.lastSentAt));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  private async flush(): Promise<void> {
    if (this.closed || !this.pending) return;
    const { answer, reasoning, status } = this.pending;
    this.pending = null;
    this.inflight = true;
    try {
      const bot = await this.getBot();
      if (!bot || this.closed) return; // finish() may have latched during the await
      if (!answer.trim() && !reasoning.trim() && !status) return; // nothing to show yet
      // Ephemeral animated preview; the real message is sent on finish().
      // `can_stop` (Bot API 10.3) puts a native stop button under the draft — the
      // tap arrives as a stopped_message_generation update (bot.ts) and flips the
      // same cooperative-cancel flag as the web stop button. `keep_on_stop` keeps
      // the partial visible until finish() persists it as a real message.
      const composed = composeDraft(answer, reasoning, status, this.t);
      // The header leads the draft too: clients adopt the draft into the final by prefix.
      const draft = this.header && "markdown" in composed ? { markdown: `${this.header.markdown}\n\n${composed.markdown}` } : composed;
      const send = bot.api.sendRichMessageDraft(this.chatId, this.draftId, draft, { can_stop: true, keep_on_stop: true });
      this.sending = send;
      this.streamed = true;
      await send;
      this.lastSentAt = Date.now();
      this.lastDraft = draft;
      this.scheduleKeepalive();
    } catch (e) {
      // Non-fatal: the persisted finish() is what the user keeps.
      log.warn("telegram draft update failed", { chatId: this.chatId, err: String(e) });
    } finally {
      this.inflight = false;
      if (!this.closed && this.pending) this.schedule();
    }
  }

  // Re-send the last draft before its ~30s preview lapses, so the thinking block
  // stays put through long silent steps. Keeps rescheduling until finish().
  private scheduleKeepalive(): void {
    if (this.closed) return; // never (re)arm the loop once the turn has ended
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = setTimeout(() => {
      this.keepaliveTimer = null;
      void this.refresh();
    }, DRAFT_KEEPALIVE_MS);
  }

  private async refresh(): Promise<void> {
    // A queued push will send fresh content anyway — don't fight it. Once closed,
    // bail WITHOUT rescheduling so the loop dies for good.
    if (this.closed) return;
    if (!this.lastDraft || this.pending || this.inflight) {
      this.scheduleKeepalive();
      return;
    }
    try {
      const bot = await this.getBot();
      // finish() may have latched while we awaited the bot/network — re-check
      // before sending so we never re-push a draft for an already-ended turn.
      if (bot && !this.closed) {
        const send = bot.api.sendRichMessageDraft(this.chatId, this.draftId, this.lastDraft, { can_stop: true, keep_on_stop: true });
        this.sending = send;
        await send;
        this.lastSentAt = Date.now();
      }
    } catch (e) {
      log.warn("telegram draft keepalive failed", { chatId: this.chatId, err: String(e) });
    } finally {
      this.scheduleKeepalive(); // no-op once closed (guarded above)
    }
  }

  // Send one rich message, falling back to plain-text chunks when Telegram REFUSES
  // it (so a formatting quirk, or a Bot API server without rich messages at all,
  // never drops the message). `plain` is the markup-free text for that fallback;
  // `silent` suppresses the notification.
  private async sendRich(markdown: string, plain: string, silent: boolean, keyboard?: InlineKeyboard): Promise<void> {
    const bot = await this.getBot();
    if (!bot) return;
    if (this.header) {
      markdown = `${this.header.markdown}\n\n${markdown}`;
      plain = `${this.header.plain}\n\n${plain}`;
      this.header = null; // once per turn: the run's first message carries it
    }
    const other = silent || keyboard
      ? { ...(silent ? { disable_notification: true } : {}), ...(keyboard ? { reply_markup: keyboard } : {}) }
      : undefined;
    // Clients "adopt" the streamed draft into the arriving real message by
    // matching text prefixes (there is no draft_id on sendRichMessage); a
    // final that doesn't extend the draft — capability notice prepended, an
    // error, a turn where the draft trailed the last flush — can leave the
    // draft as an orphaned "still streaming" bubble for ~30s next to the
    // answer. Bridge it: update the draft to the exact final markdown first,
    // making adoption a full match (and the summary footer visibly types out
    // as part of the stream instead of popping in with the final).
    if (this.streamed) {
      this.streamed = false;
      try {
        await bot.api.sendRichMessageDraft(this.chatId, this.draftId, { markdown });
      } catch (e) {
        log.warn("telegram draft bridge failed", { chatId: this.chatId, err: String(e) });
      }
    }
    try {
      await bot.api.sendRichMessage(this.chatId, { markdown }, other);
    } catch (e) {
      // Only re-send when Telegram's own answer proves nothing was posted. A lost
      // response or a 5xx leaves the outcome unknown, and a plain copy sent "just in
      // case" is a SECOND delivery of one turn — a duplicate the user reads and we
      // cannot take back. Prefer a silence the logs record.
      if (!refusedDelivery(e)) {
        log.error("telegram rich send failed with an unknown outcome; not re-sending", { chatId: this.chatId, err: String(e) });
        return;
      }
      log.warn("telegram refused the rich message; falling back to plain", { chatId: this.chatId, err: String(e) });
      try {
        // Keep the buttons on the plain-text fallback too — they're the whole point.
        const parts = chunk(plain, TELEGRAM_LIMIT);
        for (let i = 0; i < parts.length; i++) {
          const isLast = i === parts.length - 1;
          await bot.api.sendMessage(this.chatId, parts[i], isLast ? other : (silent ? { disable_notification: true } : undefined));
        }
      } catch (e2) {
        log.error("telegram delivery failed", { chatId: this.chatId, err: String(e2) });
      }
    }
  }

  // The terminal latch and teardown, shared by finish() and a turn that stood
  // down without one (lost lease) — else the keepalive re-arms forever.
  dispose(): void {
    this.closed = true;
    liveDrafts.delete(`${this.chatId}:${this.draftId}`); // the draft dies with the turn
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.keepaliveTimer) {
      clearTimeout(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    this.pending = null;
    this.lastDraft = null;
  }

  async finish(result: TaskResult & { toolCount: number; elapsedMs: number; reasoningMs?: number }): Promise<void> {
    // Idempotent + terminal. Latch BEFORE any await so a keepalive/flush whose
    // network call is in-flight sees `closed` the moment it resumes and refuses
    // to re-send. A second finish() (e.g. success path then a late catch) is a
    // no-op rather than a duplicate delivery.
    if (this.closed) return;
    this.dispose();
    // Wait out a draft update already on the wire — processed after the final,
    // it would resurrect the (already-answered) streaming bubble for ~30s.
    if (this.sending) await this.sending.catch(() => {});
    // Only the prompt, and only when there is one: no reply text, stop or failure.
    if (this.promptsOnly) {
      if (result.status !== "completed" || !(result.ask || result.approval)) return;
      // A branch's prompt names the branch: the DM is the main conversation's window.
      const text = this.branchTitle === undefined ? "" : this.t("branchPrompt", { title: flatTitle(this.branchTitle) });
      result = { ...result, text, toolCount: 0, blindModalities: undefined };
    }
    if (result.status === "cancelled") {
      // A user-initiated stop (the web button, or Telegram's own stop button on
      // the draft). The web transcript keeps whatever was already written — this
      // channel now does too: the draft dies with the stop, so a non-empty
      // partial is re-sent as a real message with a quiet "stopped" footer.
      // Silent — the user just acted; a notification would echo their own tap.
      const partial = withoutReplies(result.text).trim();
      if (partial) {
        // A stopped partial can already carry [N] markers — weave its citations
        // exactly like a completed reply, so the markers stay resolvable.
        const src = result.sources?.length ? weaveCitations(partial, result.sources, this.t) : null;
        await this.sendRich(`${src ? src.markdown : partial}\n\n> ${this.t("stopped")}`, `${src ? src.plain : partial}\n\n${this.t("stopped")}`, true);
      }
      return;
    }

    // A quiet automation run: the monitor checked and found nothing worth the
    // owner's attention, so this channel stays silent — no final message, no
    // notification. The draft needs no teardown of its own: everything above
    // already ran (the terminal latch, the keepalive cancel, and the await on a
    // draft still in flight), which is exactly how a stopped turn with no partial
    // text resolves its draft — the ephemeral preview simply lapses instead of
    // lingering as a live stream.
    if (result.quiet) return;

    // A failure is delivered in-chat, never deferred to the web UI: a calm
    // notice for everyone, plus a collapsed technical detail for admins.
    if (result.status !== "completed") {
      // Prefer the localized category message (matches the web); fall back to the
      // English userMessage, then a generic line.
      const userMessage = result.errorCategory
        ? (result.isAdmin && this.tErrAdmin.has(result.errorCategory) ? this.tErrAdmin : this.tErr)(result.errorCategory)
        : result.error || this.t("genericError");
      const markdown = composeError(userMessage, result.errorDetail, result.isAdmin ?? false, this.t);
      await this.sendRich(markdown, userMessage, false);
      return;
    }

    // A quick-replies line (quick-replies.ts) is not read out here: its answers become
    // buttons under the reply (`qr:<messageId>:<n>` — an index; bot.ts re-reads the text).
    const split = splitReplies(result.text);
    const body = split.text.trim();
    // Citations ride native footnotes ([^N] refs + definitions, see
    // weaveCitations); the plain fallback carries the literal [N] body plus the
    // flat source lines, so a Markdown rejection never strips where the markers
    // point.
    const src = body && result.sources?.length ? weaveCitations(body, result.sources, this.t) : null;
    const mdBody = src ? src.markdown : body;
    const plainBody = src ? src.plain : body;
    let markdown: string | null;
    if (body) {
      // The whole answer, one message — closed with the tool-log footer.
      markdown = composeFinal(mdBody, result.toolCount, result.elapsedMs, this.t);
    } else if (result.toolCount > 0) {
      // Tools ran but the turn wrote no closing text — still cap the reply with a
      // "done" footer so it doesn't just trail off.
      markdown = composeFinal("", result.toolCount, result.elapsedMs, this.t);
    } else {
      markdown = this.promptsOnly ? null : `_${this.t("noText")}_`;
    }
    // Calm heads-up when the model couldn't see/hear an attachment — prepended so
    // the user learns it before reading a reply that ignored the file. Stands on
    // its own if there was no other text to send.
    const notice = result.blindModalities?.length
      ? this.t("capabilityNotice", {
          modalities: result.blindModalities.map((m) => this.t(`modality.${m}`)).join(", "),
        })
      : null;
    if (notice) markdown = markdown ? `${notice}\n\n${markdown}` : notice;

    // A suspended-for-answer turn (`ask`): send any preamble text, then start the
    // sequential field-by-field collection on this chat (see ask-collect). The
    // composer-block equivalent on Telegram is that a plain reply is routed to the
    // pending question until it's answered.
    if (result.ask) {
      if (body && markdown) await this.sendRich(markdown, plainBody, false);
      const bot = await this.getBot();
      if (bot) {
        const { startAskCollection } = await import("@/lib/telegram/ask-collect");
        await startAskCollection(bot, this.chatId, {
          userId: result.ask.userId, messageId: result.ask.messageId, form: result.ask.form, kind: "ask", locale: this.locale,
        });
      }
      return;
    }

    // A suspended-for-approval turn: append a compact before→after preview and
    // native Approve/Reject buttons. The tap (bound to this Telegram user) records
    // the decision and resumes the turn — the model can't, so Telegram gets the
    // same real approval boundary as web. Keyed to the assistant messageId (the
    // message has one pending call at a time), which fits the 64-byte callback.
    if (result.approval) {
      const c = result.approval;
      const { markdown: previewMd, plain: previewPlain } = composeConfirmPreview(c, this.t, this.ta);
      markdown = markdown ? `${markdown}\n\n${previewMd}` : previewMd;
      // The plain-text fallback carries the SAME preview (diff + impact + body), so
      // a Markdown rejection never drops what the user needs to approve safely.
      const plain = plainBody ? `${plainBody}\n\n${previewPlain}` : previewPlain;
      // Truncated arguments = no buttons: what this channel can show is not the
      // whole call, so the decision belongs to the web card, which always is.
      // composeConfirmPreview already appended the pointer line.
      if (c.truncated) {
        await this.sendRich(markdown, plain, false);
        return;
      }
      // The tap must decide the EXACT suspended call this preview shows. The
      // full tool-call id rarely fits Telegram's 64-byte callback_data (a UUID
      // message id leaves ~24 bytes and Anthropic ids alone are longer), and a
      // button WITHOUT the id falls back to "first undecided call" — which,
      // after a web approval resumed the turn into a SECOND gated call, is a
      // different call approved sight unseen. A `#`-marked 12-hex sha256 prefix
      // pins the call in 13 ASCII bytes, so the pin always fits (see the
      // matching digest branch in approveManageForUser).
      const pin = c.toolCallId ? `:#${createHash("sha256").update(c.toolCallId).digest("hex").slice(0, 12)}` : "";
      // The web card's buttons: Send / Don't send for a call that sends something,
      // Allow / Don't allow for another gated call, Confirm / Cancel for a staged change.
      const [yes, no] = c.call?.outgoing ? [this.ta("send"), this.ta("dontSend")]
        : c.tool ? [this.ta("allow"), this.ta("decline")]
        : [this.t("confirmApply"), this.t("confirmCancel")];
      const keyboard = new InlineKeyboard()
        .text(yes, `ma:${c.messageId}${pin}`)
        .text(no, `mr:${c.messageId}${pin}`);
      await this.sendRich(markdown, plain, false, keyboard);
      return;
    }

    let replies: InlineKeyboard | undefined;
    // Not on an automation's run: its reply lives in the automation's own thread, and a
    // tap is a message to the person's main conversation — the answer would land elsewhere.
    if (body && result.messageId && split.replies.length && !this.automation) {
      // One answer per row, as the web stacks them.
      replies = new InlineKeyboard(split.replies.map((r, i) => [InlineKeyboard.text(r, `qr:${result.messageId}:${i}`)]));
    }
    if (markdown) await this.sendRich(markdown, notice ? `${notice}\n\n${plainBody}` : plainBody || this.t("noText"), false, replies);
  }

  async sendFiles(files: OutFile[]): Promise<void> {
    if (files.length === 0 || this.promptsOnly) return;
    const bot = await this.getBot();
    if (!bot) return;
    // Sent as documents to preserve the bytes exactly (no recompression);
    // Telegram still previews images and plays media inline. Best-effort per
    // file — one rejection must not block the rest.
    for (const f of files) {
      try {
        await bot.api.sendDocument(this.chatId, new InputFile(f.data, f.name));
      } catch (e) {
        log.warn("telegram file send failed", { chatId: this.chatId, name: f.name, err: String(e) });
      }
    }
  }
}
