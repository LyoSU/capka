import { Markdown } from "@/components/chat/markdown";
import { Fragment, useState, useMemo } from "react";
import { useTranslations } from "next-intl";
import { failedExitCode } from "@/lib/chat/tool-results";
import type { StepInvocation, StepCategory } from "./steps";
import {
  recordsFromValue, recordsFromText, looksLikeMarkdown, readsAsTable,
  fieldsFromValue, imagesFromValue, resourcesFromValue, type TextRecord,
} from "@/lib/chat/record-list";
import { isBareUrl, type StepField } from "@/lib/chat/steps";
import { sourcesFromOutput, type NumberedSource } from "@/lib/mcp/search-normalize";
import { hostOf } from "./sources";
import { CopyButton } from "./action-button";

/** Extract human-readable text from tool output (handles MCP nested formats) */
export function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") {
    if (!value.trim()) return "";
    try {
      return formatValue(JSON.parse(value));
    } catch {
      return value;
    }
  }
  if (typeof value !== "object") return String(value);

  const obj = value as Record<string, unknown>;

  // MCP format: { structuredContent: { content: "..." } } or { structuredContent: { ... } }
  if (obj.structuredContent && typeof obj.structuredContent === "object") {
    const sc = obj.structuredContent as Record<string, unknown>;
    if (typeof sc.content === "string" && sc.content.trim()) return sc.content;
    if (typeof sc.text === "string" && sc.text.trim()) return sc.text;
    // structuredContent without content/text — stringify the whole thing
    const scStr = JSON.stringify(sc, null, 2);
    if (scStr !== "{}") return scStr;
  }
  // MCP format: { content: [{ text: "...", type: "text" }] }
  if (Array.isArray(obj.content)) {
    const texts = (obj.content as { text?: string; type?: string }[])
      .filter((c) => c.type === "text" && c.text?.trim())
      .map((c) => c.text!);
    if (texts.length > 0) return texts.join("\n");
  }
  // Common fields
  if (typeof obj.content === "string" && obj.content.trim()) return obj.content;
  if (typeof obj.text === "string" && obj.text.trim()) return obj.text;
  if (typeof obj.result === "string" && obj.result.trim()) return obj.result;
  if (typeof obj.message === "string" && obj.message.trim()) return obj.message;

  // Capka sandbox tool shapes — show the human-meaningful field, never the
  // raw { output, exitCode, success } wrapper (that JSON is dev noise).
  if (typeof obj.output === "string") return obj.output.trim(); // execute_bash/python/node
  if (typeof obj.listing === "string") return obj.listing.trim(); // list_files
  if (typeof obj.matches === "string") return obj.matches.trim(); // search_files
  if (typeof obj.error === "string" && obj.error.trim()) return obj.error; // tool-reported error
  if (typeof obj.stdout === "string" || typeof obj.stderr === "string") {
    return [obj.stdout, obj.stderr].filter((s) => typeof s === "string" && s.trim()).join("\n");
  }
  // write_file / str_replace success: { success: true, path } — no body to show.
  if (obj.success === true) return "";

  // If isError is false and everything is empty, it's just a success with no output
  if (obj.isError === false) return "";

  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

// --- Tool detail renderer ---

/** The small ref view_file persists (bytes never touch the DB) — detected by
 *  shape so we can render the rendered pages as thumbnails instead of its JSON.
 *  Shape-checked inline (not imported from view-file.ts, which is server-only). */
type MediaRefLike = { kind: "media"; pages: { page: number; path: string }[] };
function asMediaRef(v: unknown): MediaRefLike | null {
  const o = v as MediaRefLike | null;
  return o && typeof o === "object" && o.kind === "media" && Array.isArray(o.pages) ? o : null;
}

/** How much of a result is shown before the reader has to ask for the rest.
 *  The value matters less than the fact that overrunning it is now STATED — the
 *  old code sliced at this size and appended an ellipsis, which is indistinguishable
 *  from an output that genuinely ended there. A result that misreports its own
 *  completeness is worse than one that is merely long. Tool output is already
 *  clamped to ~30k server-side (see clampOutput), so "show all" cannot be huge. */
const OUTPUT_LIMIT = 2000;

/** The same disclosure applied to the INVOCATION, and it is load-bearing for a
 *  different reason than the result's.
 *
 *  Nothing clamps a tool's INPUT anywhere — `clampOutput` bounds what comes back,
 *  not what was sent — and until this panel existed that was harmless, because
 *  `part.input` only ever reached `describeStep`, which clips it to 48 characters
 *  for the row's chip. Rendering it in full put an unbounded string through the
 *  markdown renderer's syntax highlighter, so a `write_file` carrying a large body
 *  would highlight the whole thing the moment the step was expanded. Higher than
 *  OUTPUT_LIMIT because code is the thing you actually came here to read; the rest
 *  is one click away, and that click is the user choosing to pay for it. */
const INVOCATION_LIMIT = 4000;

/** Everything that came BACK from a call: output, or the error that replaced it.
 *
 *  Takes the step's `category` rather than its tool name. The previous version
 *  sniffed the name for substrings — `lower.includes("read")`, `.includes("exec")` —
 *  which quietly mis-rendered any tool whose name happened to contain one of those
 *  words (an MCP `read_spreadsheet` got source-code treatment). `describeStep`
 *  already decides what kind of thing a tool is, under test; this uses that answer
 *  instead of guessing a second time from a different signal. */
export function ToolDetails({ category, output, errorText, chatId }: { category: StepCategory; output?: unknown; errorText?: string; chatId?: string }) {
  const t = useTranslations("chat.tool");
  const [showAll, setShowAll] = useState(false);

  const isError = !!errorText;
  const full = errorText ?? formatValue(output);
  // Machine-shaped output keeps monospace (alignment carries meaning in a file
  // listing or a traceback); prose-shaped output — a web result, an MCP reply —
  // reads better in the body face at a readable size.
  const mono = category === "exec" || category === "file";
  // A result that arrived as TEXT but is really one JSON value — a connector
  // that stringifies its payload into a text block — re-enters the same shape
  // ladder the typed path uses. Parse, don't sniff: JSON.parse is the detector,
  // and a scalar or a parse failure leaves the text exactly as it was.
  const parsed = useMemo(() => {
    if (isError) return null;
    const head = full.trimStart();
    if (!head.startsWith("{") && !head.startsWith("[")) return null;
    try {
      const v: unknown = JSON.parse(full);
      return v && typeof v === "object" ? v : null;
    } catch {
      return null;
    }
  }, [isError, full]);
  // Search results the adapter normalized (mcp/search-normalize.ts) — rendered
  // as the numbered source list the reply's [N] chips point into, ahead of the
  // generic record ladder so the numbers the model cited stay visible.
  const searchSources = useMemo(() => (isError ? null : sourcesFromOutput(output)), [isError, output]);
  // A result that is a LIST — typed records per the MCP spec, or `Key: value`
  // text blocks — renders as one. Never for errors (a traceback is a text) and
  // never for exec/file output, where the bytes themselves are the artifact.
  const records = useMemo(
    () => (isError || mono || searchSources ? null : recordsFromValue(output) ?? (parsed ? recordsFromValue(parsed) : null) ?? recordsFromText(full)),
    [isError, mono, searchSources, output, parsed, full],
  );
  // The envelope's other block types, per the MCP spec: images the tool drew,
  // resources it pointed at. They accompany whatever textual shape renders
  // below — a result can legitimately carry both.
  const images = useMemo(() => (isError ? null : imagesFromValue(output)), [isError, output]);
  const resources = useMemo(() => (isError ? null : resourcesFromValue(output)), [isError, output]);
  // A single typed object earns the same grid the params view uses — but only
  // when the text pipeline fell through to raw JSON, so a tool that answered
  // in prose never has that prose displaced by field rows.
  const fields = useMemo(
    () => (isError || mono || records || !parsed ? null : fieldsFromValue(output) ?? fieldsFromValue(parsed)),
    [isError, mono, records, parsed, output],
  );
  // Capka's own sandbox commands return { output, exitCode } — a first-party
  // shape, trusted the same way asMediaRef is. Without this, a command that
  // FAILED renders indistinguishably from one that succeeded, because the tool
  // call itself completed fine and errorText stays empty.
  const exitCode = isError ? null : failedExitCode(output);

  const extras = (images || resources) && (
    <>
      {images && (
        <div className="mb-2 flex flex-wrap gap-2">
          {images.map((im, i) => (
            // The same fixed box the view_file thumbnails reserve, for the same
            // reason: an unsized image decodes late and shoves the page.
            // eslint-disable-next-line @next/next/no-img-element -- inline data URI carried by the tool result, not a static asset
            <img key={i} src={im.src} alt="" loading="lazy" className="h-40 w-32 rounded-chip border border-border bg-fill/40 object-contain" />
          ))}
        </div>
      )}
      {resources && (
        <ul className="mb-2 flex flex-wrap gap-1.5">
          {resources.map((r, i) => (
            <li key={i} className="min-w-0">
              {isBareUrl(r.uri) ? (
                <a
                  href={r.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={r.description ?? r.uri}
                  className="flex max-w-full items-center rounded-chip border border-border bg-fill px-1.5 py-0.5 text-caption text-foreground transition-colors hover:border-primary/40"
                >
                  <span className="truncate">{r.name}</span>
                </a>
              ) : (
                // A non-web URI (file://, a custom scheme) is an identifier the
                // reader can quote, not a place a browser can go — no dead link.
                <span title={r.description ?? r.uri} className="flex max-w-full items-center rounded-chip border border-border bg-fill px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
                  <span className="truncate">{r.name}</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );

  // view_file result: show the rendered page(s) as thumbnails, served inline from
  // the workspace (no base64 in the DB or the payload). A page rotated out of the
  // sandbox 404s — hide it rather than showing a broken image.
  const media = asMediaRef(output);
  if (!errorText && media && chatId && media.pages.length) {
    return (
      <div className="flex flex-wrap gap-2">
        {media.pages.slice(0, 4).map((pg) => (
          // A box fixed in BOTH axes, with the page fitted inside it.
          //
          // An unsized image is zero-by-zero until it decodes, so a rendered page
          // landing shoved everything below it down by its full height — at a moment
          // nothing announces and React never re-renders for. Pinning only the height
          // is not enough either: the decoded WIDTH still changes, and in a wrapping
          // row that can change how many tiles fit per line and move the block by a
          // whole row. The workspace tiles elsewhere already reserve a fixed box for
          // exactly this reason; this now matches them. `object-contain` means the box
          // is a frame, not a crop, so no aspect ratio has to be guessed at.
          // eslint-disable-next-line @next/next/no-img-element -- authed same-origin workspace stream, not a static asset
          <img
            key={pg.path}
            src={`/api/sandbox/files/download?chatId=${encodeURIComponent(chatId)}&path=${encodeURIComponent(pg.path)}&inline=1`}
            alt=""
            loading="lazy"
            className="h-40 w-32 rounded-chip border border-border bg-fill/40 object-contain"
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
          />
        ))}
      </div>
    );
  }

  // One code path for output and error alike: an error IS the result of the call,
  // and the old bare <p> gave a multi-line sandbox stack trace no monospace, no
  // wrapping, no scroll and no way to copy it — the one result a user is most
  // likely to need to send to somebody else.
  if (!full) {
    return (
      <section>
        <BlockLabel>{t("result")}</BlockLabel>
        {/* An image- or resource-only result is a real result — "done" is the
            wording for a call that returned NOTHING to show, and only that. */}
        {extras || <p className="text-caption text-muted-foreground">{t("done")}</p>}
      </section>
    );
  }

  if (searchSources) {
    return (
      <section>
        <BlockLabel action={<CopyButton text={full} />}>{t("result")}</BlockLabel>
        {extras}
        <SourceList sources={searchSources} />
      </section>
    );
  }

  if (records) {
    return (
      <section>
        {/* The copy button still copies the TEXT the tool returned, not the
            rendering — what came back is the artifact, the list is a view. */}
        <BlockLabel action={<CopyButton text={full} />}>{t("result")}</BlockLabel>
        {extras}
        <RecordList records={records} />
      </section>
    );
  }

  if (fields) {
    return (
      <section>
        <BlockLabel action={<CopyButton text={full} />}>{t("result")}</BlockLabel>
        {extras}
        <div className="rounded-inner bg-fill/50 px-2.5 py-1.5">
          <FieldsGrid fields={fields} />
        </div>
      </section>
    );
  }

  const over = full.length > OUTPUT_LIMIT;
  const body = over && !showAll ? full.slice(0, OUTPUT_LIMIT) : full;

  // Markdown-shaped output (a scraped page, a connector's formatted reply) goes
  // through the SAME renderer the answers use — links click, lists indent —
  // instead of showing its own syntax as noise. `reasoning-prose` flattens the
  // heading scale: a scraped page's <h1> has no business shouting inside a step
  // panel. While clamped, the prefix renders as incomplete markdown so a cut
  // link or list does not mangle the tail.
  if (!isError && !mono && looksLikeMarkdown(full)) {
    return (
      <section>
        <BlockLabel action={<CopyButton text={full} />}>{t("result")}</BlockLabel>
        {extras}
        <div
          tabIndex={0}
          className="reasoning-prose max-h-72 overflow-auto rounded-inner bg-fill/50 px-3 py-2 text-meta leading-relaxed text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary/40 [&_img]:max-h-40 [&_img]:rounded-chip"
        >
          <Markdown isStreaming={over && !showAll}>{body}</Markdown>
        </div>
        {over && (
          <TruncationNotice shown={OUTPUT_LIMIT} total={full.length} showAll={showAll} onToggle={() => setShowAll((v) => !v)} />
        )}
      </section>
    );
  }

  // When nothing structured matched but the text IS one JSON value, at least
  // show it re-indented, in mono: machine text earns the machine face, and a
  // single-line payload is unreadable at any font. Display shape only — the
  // copy button keeps the artifact byte-for-byte as the tool sent it.
  const pretty = parsed ? JSON.stringify(parsed, null, 2) : null;
  const shownText = pretty ?? full;
  const overPre = shownText.length > OUTPUT_LIMIT;
  const preBody = overPre && !showAll ? shownText.slice(0, OUTPUT_LIMIT) : shownText;

  return (
    <section>
      <BlockLabel action={<CopyButton text={full} />}>{t("result")}</BlockLabel>
      {extras}
      {/* A failed command is a fact worth one calm sentence, not a red flood:
          exit code 1 is routine (grep with no match), so the surface below
          stays neutral and only this line carries the signal. */}
      {exitCode !== null && <p className="mb-1 text-caption text-state-err">{t("exitCode", { code: exitCode })}</p>}
      {/* A quiet tinted surface, nothing more. It used to carry a 2px left rule,
          but an edge butted against a rounded-chip corner reads as a printing defect,
          not a device — the label above already says "this came back", and the
          tint alone separates it from the page. A failure warms the tint by a
          shade and leaves the text in its own colour: a stack trace set entirely
          in red was the loudest thing in the transcript, on a surface that is
          usually just "grep found nothing". */}
      <div className={`rounded-inner px-2.5 py-1.5 ${isError ? "bg-state-err/5" : "bg-fill/50"}`}>
        {/* tabIndex on a scrollable region: without it a keyboard user cannot reach
            the part of a long output that is scrolled out of view (WCAG 2.1 AA). */}
        {/* A tool that answered in a sentence gets the body face at reading size,
            in ink: "Saved to memory" is a reply to the reader, not machine text,
            and setting it small, grey and monospaced told them to skip the one
            line that says what happened. Mono stays for bytes — command output,
            file contents, a JSON value. */}
        <pre
          tabIndex={0}
          className={`max-h-56 overflow-auto whitespace-pre-wrap break-words leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-primary/40 ${
            mono || pretty ? "font-mono text-caption text-muted-foreground" : "font-sans text-meta text-foreground"
          }`}
        >
          {preBody}
        </pre>
      </div>
      {overPre && (
        <TruncationNotice shown={OUTPUT_LIMIT} total={shownText.length} showAll={showAll} onToggle={() => setShowAll((v) => !v)} />
      )}
    </section>
  );
}

/** A record list result, rendered to be READ: the record's first field is its
 *  heading (linked when the record carries a URL), long fields flow as quiet
 *  text, and everything short collapses into one dim metadata line. Which field
 *  plays which role is decided by SHAPE — position, length, being a URL — never
 *  by the field's name, so an unknown tool's list renders as well as a known
 *  one's. Every field the tool sent is on screen; nothing is dropped. */

function RecordList({ records }: { records: TextRecord[] }) {
  const t = useTranslations("chat.tool");
  // Bounded like every other result surface: the container scrolls, and past
  // a page of records the tail is a stated count, not an endless render.
  const shown = records.slice(0, 25);

  // Homogeneous short records — a query's row set — read as a table; the wide
  // case scrolls inside this container, never the page.
  if (readsAsTable(shown)) {
    return (
      <div
        tabIndex={0}
        className="max-h-72 overflow-auto rounded-inner bg-fill/50 px-3 py-2 outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
      >
        <table className="min-w-full text-caption">
          <thead>
            <tr>
              {shown[0].fields.map((f) => (
                <th key={f.label} className="whitespace-nowrap px-2 py-1 text-left text-caption font-medium text-muted-foreground">
                  {f.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i} className="border-t border-border/60">
                {r.fields.map((f, j) => (
                  <td key={j} className="whitespace-nowrap px-2 py-1 text-muted-foreground">
                    {f.url ? (
                      <a href={f.value} target="_blank" rel="noopener noreferrer" className="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-current">
                        {hostOf(f.value) ?? f.value}
                      </a>
                    ) : (
                      f.value
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {records.length > shown.length && (
          <p className="mt-2 text-caption text-muted-foreground">{t("more", { count: records.length - shown.length })}</p>
        )}
      </div>
    );
  }

  return (
    <div
      tabIndex={0}
      className="max-h-72 overflow-auto rounded-inner bg-fill/50 px-3 py-2 outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
    >
      <ol className="space-y-3">
        {shown.map((r, i) => {
          const [head, ...rest] = r.fields;
          const link = r.fields.find((f) => f.url)?.value;
          const body = rest.filter((f) => !f.url && !f.mono && f.value.length > 80);
          const meta = rest.filter((f) => !body.includes(f));
          return (
            <li key={i} className="min-w-0">
              {link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-meta font-medium leading-snug text-foreground [overflow-wrap:anywhere] underline decoration-border underline-offset-2 transition-colors hover:decoration-current"
                >
                  {head.value}
                </a>
              ) : (
                <div className="text-meta font-medium leading-snug text-foreground [overflow-wrap:anywhere]">{head.value}</div>
              )}
              {body.map((f, j) => (
                <p key={j} className="mt-0.5 text-caption leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                  {f.value}
                  {f.clipped ? ` ${t("clippedField")}` : ""}
                </p>
              ))}
              {meta.length > 0 && (
                <p className="mt-0.5 text-caption text-muted-foreground [overflow-wrap:anywhere]">
                  {meta.map((f, j) => (
                    <span key={j}>
                      {j > 0 && " · "}
                      {f.url ? (
                        // A secondary URL earns a link but not its whole address:
                        // the hostname is the part a reader acts on.
                        <a href={f.value} target="_blank" rel="noopener noreferrer" className="underline decoration-border underline-offset-2 hover:text-foreground">
                          {hostOf(f.value) ?? f.label}
                        </a>
                      ) : (
                        `${f.label} ${f.value}`
                      )}
                    </span>
                  ))}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {records.length > shown.length && (
        <p className="mt-2 text-caption text-muted-foreground">{t("more", { count: records.length - shown.length })}</p>
      )}
    </div>
  );
}

/** "Showing 2,000 of 18,240 characters · Show all" — the line that stops a
 *  clamped block from passing itself off as a complete one. Shared by the two
 *  blocks that clamp, so they cannot drift into describing the same thing
 *  differently. */
function TruncationNotice({ shown, total, showAll, onToggle }: { shown: number; total: number; showAll: boolean; onToggle: () => void }) {
  const t = useTranslations("chat.tool");
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
      {!showAll && <span>{t("truncated", { shown, total })}</span>}
      <button
        type="button"
        onClick={onToggle}
        className="rounded-chip font-medium underline-offset-2 transition-colors hover:text-foreground hover:underline"
      >
        {showAll ? t("showLess") : t("showAll")}
      </button>
    </div>
  );
}

/** The heading over one block inside a step's panel. Sentence case and muted —
 *  deliberately not the uppercase letter-spaced "eyebrow", which is on CLAUDE.md's
 *  list of the generic-SaaS tells this product avoids. It has exactly one job:
 *  say which of the two things you are looking at, the one that was sent or the
 *  one that came back. */
function BlockLabel({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-1 flex min-h-[22px] items-center justify-between gap-2">
      <span className="text-caption font-medium text-muted-foreground">{children}</span>
      {action}
    </div>
  );
}

/** Wrap text in a fence long enough that its own content cannot break out.
 *  A fixed ``` is not safe here: file contents and command output routinely
 *  contain backticks, and a file that merely DOCUMENTS a code block would
 *  otherwise terminate its own display halfway and spill the rest as markdown. */
function fence(text: string, lang: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const bar = "`".repeat(longest + 1);
  return `${bar}${lang}\n${text}\n${bar}`;
}

/** One side of an edit. */
function DiffPane({ label, text, tone }: { label: string; text: string; tone: "before" | "after" }) {
  return (
    <div className={tone === "before" ? "bg-state-err/10" : "bg-state-done/10"}>
      <div className="px-2.5 pt-1.5 text-caption font-medium text-muted-foreground">{label}</div>
      <pre
        tabIndex={0}
        className="max-h-40 overflow-auto whitespace-pre-wrap break-words px-2.5 pb-2 font-mono text-caption leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
      >
        {/* A replacement that DELETES text leaves this side genuinely empty, which
            is the honest thing to show; the space only keeps the pane's height so
            the pair still reads as two panes rather than one with a stray label. */}
        {text || "\u00a0"}
      </pre>
    </div>
  );
}

/** What the model SENT, above what came back.
 *
 *  A result you cannot connect to a request explains nothing, and `execute_python`
 *  was the extreme case: the row said "Ran Python", the panel showed output, and
 *  the code itself appeared NOWHERE in the interface. Rendered through the app's
 *  own <Markdown>, so highlighting, both colour themes and a copy button come from
 *  the same renderer the answers use rather than a second one written here. */
export function Invocation({ inv }: { inv: StepInvocation }) {
  const t = useTranslations("chat.tool");
  const [showAll, setShowAll] = useState(false);

  if (inv.kind === "diff") {
    return (
      <section>
        <BlockLabel>{t("sent.changes")}</BlockLabel>
        {/* Two labelled panes, not an interleaved diff: the tool hands over whole
            before/after strings, so there is no line-level diff to draw without
            inventing one. The tints are a SECOND channel only — "Before"/"After"
            carry the meaning on their own, for a reader who cannot separate them. */}
        <div className="divide-y divide-border overflow-hidden rounded-chip border border-border">
          <DiffPane label={t("before")} text={inv.before} tone="before" />
          <DiffPane label={t("after")} text={inv.after} tone="after" />
        </div>
      </section>
    );
  }

  // Generic tools (MCP connectors, plugins, anything new): their arguments come
  // pre-shaped as label/value fields, so a non-technical reader gets "query —
  // AI news this week" instead of a syntax-highlighted JSON block. The verbatim
  // JSON is still one click away — tucked, not gone, because it is the one
  // artifact an admin can act on.
  if (inv.kind === "fields") {
    return (
      <section>
        <BlockLabel>{t("sent.params")}</BlockLabel>
        <FieldsGrid fields={inv.entries} />
        <TechDetails json={inv.json} />
      </section>
    );
  }

  const over = inv.text.length > INVOCATION_LIMIT;
  const body = over && !showAll ? inv.text.slice(0, INVOCATION_LIMIT) : inv.text;

  return (
    <section>
      <BlockLabel>{t(`sent.${inv.titleKey}`)}</BlockLabel>
      <Markdown>{fence(body, inv.lang)}</Markdown>
      {over && (
        <TruncationNotice shown={INVOCATION_LIMIT} total={inv.text.length} showAll={showAll} onToggle={() => setShowAll((v) => !v)} />
      )}
    </section>
  );
}

/** Label/value rows for typed fields — the params view AND a single-object
 *  result share this one rendering, so "what was sent" and "what one entity
 *  came back as" read identically. fit-content caps the label column so one
 *  long name cannot shove every value off the readable line. */
function FieldsGrid({ fields }: { fields: StepField[] }) {
  const t = useTranslations("chat.tool");
  return (
    <dl className="grid grid-cols-[fit-content(10rem)_1fr] gap-x-4 gap-y-1 text-meta">
      {fields.map((f, i) => (
        <Fragment key={i}>
          <dt className="truncate text-muted-foreground">{f.label}</dt>
          <dd className={`min-w-0 [overflow-wrap:anywhere] ${f.mono ? "font-mono text-caption leading-relaxed text-muted-foreground" : "text-foreground"}`}>
            {f.url ? (
              <a href={f.value} target="_blank" rel="noopener noreferrer" className="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-current">
                {f.value}
              </a>
            ) : (
              f.value
            )}
            {/* A stated cut, never a silent one — the same contract the
                clamped blocks keep via TruncationNotice. */}
            {f.clipped && <span className="text-muted-foreground"> {t("clippedField")}</span>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The verbatim JSON behind a fields view — folded by default because its only
 *  audience is someone debugging a connector, and rendered as a plain <pre>
 *  rather than through <Markdown>: the highlighter's header chrome (language
 *  tag, floating action pill) is exactly the "code editor in the chat" look the
 *  fields view exists to remove. */
function TechDetails({ json }: { json: string }) {
  const t = useTranslations("chat.tool");
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const over = json.length > INVOCATION_LIMIT;
  const body = over && !showAll ? json.slice(0, INVOCATION_LIMIT) : json;
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="rounded-chip text-caption text-muted-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {t("techDetails")}
      </button>
      {open && (
        <>
          <div className="relative mt-1.5">
            <div className="absolute right-1 top-1"><CopyButton text={json} /></div>
            <pre
              tabIndex={0}
              className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-inner bg-fill/50 px-2.5 py-1.5 font-mono text-caption leading-relaxed text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
            >
              {body}
            </pre>
          </div>
          {over && (
            <TruncationNotice shown={INVOCATION_LIMIT} total={json.length} showAll={showAll} onToggle={() => setShowAll((v) => !v)} />
          )}
        </>
      )}
    </div>
  );
}

/** Numbered search results inside a step panel — the list the reply's [N]
 *  chips point into: number, linked title, domain, clamped snippet. */
function SourceList({ sources }: { sources: NumberedSource[] }) {
  return (
    <ol className="space-y-1.5 rounded-inner bg-fill/50 px-3 py-2">
      {sources.map((s) => (
        <li key={s.n} className="flex min-w-0 items-baseline gap-2 text-meta">
          {/* bg-background inverts against the panel's muted/50 so the number is
              findable when matching a [N] chip back to its source; the min-width
              keeps one- and two-digit rows left-aligned. */}
          <span className="min-w-[1.5rem] shrink-0 rounded-full border border-border bg-background px-1 text-center text-caption font-medium tabular-nums text-muted-foreground">{s.n}</span>
          <span className="min-w-0">
            <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-current">{s.title}</a>
            {hostOf(s.url) && <span className="ml-1.5 text-caption text-muted-foreground">{hostOf(s.url)}</span>}
            {s.date && <span className="ml-1.5 text-caption text-muted-foreground">· {s.date}</span>}
            {s.snippet && <span className="line-clamp-2 block text-caption leading-relaxed text-muted-foreground">{s.snippet}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
