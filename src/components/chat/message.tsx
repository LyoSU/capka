import { type UIMessage } from "ai";
import {
  Copy, RotateCcw, Pencil, Info, TriangleAlert,
  ChevronDown, ChevronLeft, ChevronRight, GitBranch,
  BookMarked, BellOff, Reply, Check, CheckCheck, Clock, Pin, PinOff,
} from "lucide-react";
import { toast } from "sonner";
import { Button, IconButton } from "@/components/ui/button";
import { Bubble } from "@/components/ui/bubble";
import { Card } from "@/components/ui/card";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ActionMenu, type ActionItem } from "@/components/ui/action-menu";
import { Markdown, markdownCopy } from "@/components/chat/markdown";
import { withHardBreaks } from "@/lib/chat/user-markdown";
import { staggerIndex } from "@/lib/chat/motion";
import { haptic } from "@/lib/haptics";
import { useLongPress } from "@/hooks/use-long-press";
import { useState, useMemo, useEffect, useLayoutEffect, useRef, memo, type ReactNode } from "react";
import { useTranslations, useLocale, useTimeZone } from "next-intl";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { previewKind } from "@/lib/file-kinds";
import { editStatsFromParts, type EditStat } from "@/lib/chat/edit-stats";
import { cleanReasoning, hasVisibleReasoning } from "@/lib/chat/reasoning";
import { stripPseudoToolCalls, isKnownToolName } from "@/lib/chat/pseudo-tool-call";
import { splitReplies, withoutReplies } from "@/lib/chat/quick-replies";
import { useDisclosureAnchor, useScrollActions } from "@/components/chat/use-chat-scroll";
import { activityHeader } from "@/lib/chat/duration";
import { CONNECTOR_SIGNIN_RE, failedExitCode } from "@/lib/chat/tool-results";
import { LLM_ERROR_CATEGORIES, type LLMErrorCategory } from "@/lib/errors/friendly";
import { SandboxFileTile, FileThumb, usePreview, useFileStatus, type PreviewFile } from "./file-preview";
import { ReplyFiles } from "./files/reply-files";
import { replyFiles } from "@/lib/chat/artifacts";
import { MessageEditor } from "./message-editor";
import type { FileRef } from "@/lib/constants";
import { describeStep, describeInvocation, type StepDescriptor } from "./steps";
import { replyTextFrom } from "@/lib/chat/steps";
import { sourcesFromOutput, type NumberedSource } from "@/lib/mcp/search-normalize";
import { CitedSourcesFooter, CitationOrdinals, groupByUrl } from "./sources";
import { citedSources } from "@/lib/chat/citations";
import type { TurnWrite } from "@/lib/vault/turn-writes";
import { clampQuote, type AuxRecord, type MessageMeta, type ReplyTo, type WrapUpReason } from "@/lib/chat/contracts";
import { edited, undoRequest } from "@/lib/chat/memory-notice";
import { AskCard } from "./ask-card";
import { PlanTrace } from "./plan-checklist";
import { PLAN_TOOL, latestPlan } from "@/lib/chat/plan";
import { ManageCard, ApprovalCard, isManageCard, manageStepLabel } from "./manage-cards";
import { BranchCard } from "@/components/branches/branch-card";
import { useBranchListIfAny } from "@/hooks/use-branch-list";
import { useRouter } from "next/navigation";
import { copyToClipboard, richCopy } from "@/lib/clipboard";
import { formatValue, ToolDetails, Invocation } from "./tool-details";
import { MessageDetails, hasDetails, type TurnDetails } from "./message-details";
import { replyLayout } from "./conversation/reply-doc";
import { ReplyDocCard } from "./conversation/reply-doc-card";
import { SwipeReply } from "./swipe-reply";
import { plainSnippet } from "@/lib/plain-snippet";
import { describeCall } from "@/lib/governance/describe";
import { ScheduleCard, RunHeader, isScheduleProposal } from "./automation-cards";

/** useLayoutEffect warns during SSR; these are client components still rendered on
 *  the server, so fall back there. Stable per render. */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// --- Helpers ---

// The server stores the failure category in message metadata; the user-facing
// text is rendered here (localized) instead of the English string baked in at
// runtime. Read off the shared list rather than re-typed, so a new category
// can't quietly lose its localized copy — the catalog parity test guards the
// other half.
const LOCALIZED_ERROR_CATEGORIES = new Set<string>(LLM_ERROR_CATEGORIES);

/** Failures that left work standing: the turn stopped part-way, so the move is to
 *  carry on, not to regenerate and rewrite what is already on screen. Each is the
 *  partial half of a two-way split the runner makes from the turn's saved parts. */
const PARTIAL_ERROR_CATEGORIES = new Set<string>([
  "provider_unresponsive_partial",
  "response_truncated",
  "no_reply_partial",
  "timed_out_partial",
  "interrupted_partial",
] satisfies LLMErrorCategory[]);


/** Tools whose results are the turn's memory writes (`metadata.memoryWrites`). */
const MEMORY_WRITE_TOOLS = new Set(["memory_fact_write", "memory_note_write"]);

// --- Tool types ---

type ToolPart = {
  type: string;
  toolCallId: string;
  toolName?: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  approval?: { id: string; approved?: boolean; reason?: string };
  askForm?: import("@/lib/ask/types").AskForm;
  askValue?: import("@/lib/ask/types").AskAnswer;
};

function isToolPart(part: { type: string }): part is ToolPart {
  return part.type === "dynamic-tool" || (part.type.startsWith("tool-") && part.type !== "tool");
}

/** A tool call the SDK suspended for native approval — `manage`, or any
 *  connector/skill call under a governance "ask". While the user's decision is
 *  the required action (or the call was declined), it renders as the prominent
 *  approval card, never the quiet activity rail. `manage` keeps the card through
 *  its resolved states too (the applied change IS the outcome); a gated ordinary
 *  tool returns to the timeline once it has run, so its result renders with the
 *  full shape ladder instead of being trapped in a consent card. One that was
 *  approved but never ran (its turn could not continue — a `NOT_RUN` result) has
 *  no step to show, and in the rail would read as done: it keeps the card, which
 *  says it did not run. One that ran and failed is a real step and goes to the rail. */
export function isApprovalPart(part: ToolPart): boolean {
  if (getToolName(part) === "manage") {
    return part.state === "approval-requested" || part.state === "approval-responded" || !!part.approval;
  }
  return part.state === "approval-requested" || part.state === "approval-responded"
    || (!!part.approval && (part.output as { code?: unknown } | undefined)?.code === "NOT_RUN")
    || (part.approval?.approved === true && describeCall(getToolName(part), part.input).outgoing);
}

/** An `ask` tool call the runner suspended for a human answer — it (and its
 *  answered state) always renders as the prominent question card. */
function isAskPart(part: ToolPart): boolean {
  return getToolName(part) === "ask" && !!part.askForm;
}

function getToolName(part: ToolPart): string {
  if (part.toolName) return part.toolName;
  if (part.type.startsWith("tool-")) return part.type.slice(5);
  return "unknown";
}

/** The file a step acted on, as a chip you can open.
 *
 *  Rendered as a SIBLING of the row's disclosure trigger, never inside it: the
 *  trigger is a <button>, and a button within a button is invalid HTML and
 *  unreachable by keyboard — a lesson this codebase already paid for once, in
 *  FileTile's `overlay` slot. The trigger covers the row from underneath instead
 *  (see StepRow), so both controls get their own tab stop and the whole row still
 *  expands. */
function StepFileChip({ path, name, chatId, settled }: { path: string; name: string; chatId: string; settled: boolean }) {
  const t = useTranslations("chat.tool");
  const { open } = usePreview();
  const file: PreviewFile = useMemo(() => ({ path, name, chatId }), [path, name, chatId]);
  // The shared existence probe (one request per file, cached) — only once the step
  // is over, since a step that writes the file has not made it yet. An agent often
  // deletes its scratch files afterwards; a link to one only opens "no such file".
  const status = useFileStatus(file, settled);
  if (status === "gone") return <span className="relative z-10 min-w-0 truncate text-meta">{name}</span>;
  return (
    <button
      type="button"
      onClick={() => open([file], 0)}
      title={t("openFile", { name })}
      aria-label={t("openFile", { name })}
      className="relative z-10 flex min-w-0 items-center gap-1.5 rounded-mark text-meta underline decoration-border underline-offset-2 transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <FileThumb file={file} className="size-4 shrink-0 overflow-hidden rounded-mark" />
      <span className="truncate">{name}</span>
    </button>
  );
}

// --- Sub-components ---

/** The model's reasoning — a node on the same rail as the tool actions, marked
 *  with a lightbulb. The thought text shows inline: the surrounding ActivityGroup
 *  owns the collapse, so once a run is expanded the user reads the thinking
 *  directly (no second click). The badge tops-aligns to the first line so it
 *  reads as a paragraph annotation rather than a centred single-line row.
 *
 *  The text renders plainly, with no "still arriving" treatment: a reasoning part
 *  carries no streaming/done state (`contracts.ts`), so the dissolving tail this
 *  used to have was driven by position in the rail and sat frozen over final text
 *  whenever the model paused before answering. Liveness is already carried by the
 *  group header's ticking duration and the running step's spinner.
 *
 *  It renders as markdown, not as a pre-wrapped text node: models write `**bold**`
 *  pseudo-headings, lists and fenced code straight into their thoughts, and left
 *  unparsed those markers are the loudest thing on the row. `reasoning-prose`
 *  (globals.css) flattens the heading scale back to this row's own size —
 *  Streamdown types an `h1` at `text-page`, which would set a thought bigger than
 *  the answer it precedes. No `chatId`: /workspace chips belong to the answer,
 *  where a file mention is something to act on, not to a thought about one. */
function ReasoningRow({ text, isStreaming, live, stagger }: { text: string; isStreaming?: boolean; live?: boolean; stagger?: number }) {
  // Kept from the mount, not re-read: the rail's `mountedBefore` moves under every
  // later render, and a running animation whose delay changes snaps its progress.
  // A negative step means "already on screen": rendered still, no entrance.
  const [i] = useState(stagger ?? 0);
  const t = useTranslations("chat.message");
  // Strip leaked chain-of-thought wrapper tags and the extra leading break some
  // models open a thought with — recomputed only when the streamed text grows.
  const clean = useMemo(() => cleanReasoning(text), [text]);
  // While the turn runs, a thought is a TICKER: a three-line window onto its newest
  // words, following them as they arrive. Streamed in full, a model's thinking
  // (often English, often paraphrasing our own instructions back) was the loudest
  // thing on screen and pushed the plan and the answer down a line at a time. The
  // window caps that growth at three lines and fades its top edge so cut-off text
  // reads as "earlier", not as a clipping fault. A press opens it to the full text
  // on the app's reveal timing; once the turn ends the row is plain prose again
  // (the group around it folds away as before, and reopened history reads in full).
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [full, setFull] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  // The live window shows only the paragraph being written: a bottom-anchored cut
  // through several leaves the tail of the previous one stranded under the fade, a
  // lone "the director for it." that reads as a rendering fault. (Not when the text
  // holds a code fence: splitting at its blank lines would cut the block in two.)
  const current = useMemo(
    () => (live && !clean.includes("```") ? clean.trimEnd().split(/\n\s*\n/).pop()! : clean),
    [clean, live],
  );
  const cut = !!live && !open && current !== clean;
  const shown = live && !open ? current : clean;
  // The window follows the newest words without scrolling anything: it is a
  // bottom-anchored flex column, so text past three lines overflows UPWARD and is
  // clipped. No scroll position to keep, nothing to animate under reduced motion,
  // and nothing here competes with the transcript's scroll engine. Measured only to
  // know whether there is more than fits (the fade and the press need it) and how
  // tall the full text is for the reveal.
  useIsomorphicLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const h = el.offsetHeight;
    setFull(h);
    setOverflow(h > (el.parentElement?.clientHeight ?? h) + 1);
  }, [shown, live, open]);
  // A thought watched live keeps its window when the turn ends (now onto its whole
  // text, never shorter): shrinking it then would pull the reply up after its last
  // word. Opened from history, it is two quiet lines (its beginning, fading out)
  // that a press opens.
  const [watched] = useState(!!live);
  const ticker = !!live || watched;
  const clamp = !ticker;
  return (
    <div className={i < 0 ? "py-1.5" : "animate-fade-up py-1.5"} style={{ "--i": i } as React.CSSProperties}>
      <div className="relative">
        {/* The press target lies UNDER the text, as in StepRow: the thought is
            markdown and may hold its own buttons (a code block's copy), which
            cannot sit inside a <button>. While shut the text above is inert, so a
            press anywhere on the window lands here. */}
        {(ticker ? overflow || cut : overflow) && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t("hideReasoning") : t("showReasoning")}
            onClick={() => setOpen((o) => !o)}
            className="absolute -inset-x-2 inset-y-0 z-0 rounded-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        {/* A thought reads as prose in the answer's column, unboxed, but one step
            down in size and ink: at the answer's own size and colour a long thought
            read AS the answer, and the reader could not tell where the reply began.
            No icon, no pulse: the running step carries the one spinner. */}
        {/* Not italic: Onest ships no true italic, so Cyrillic reasoning came out
            mechanically slanted — the same reason blockquotes dropped italic in
            globals.css. */}
        <div
          // The ticker rewrites itself many times a second; a screen reader should
          // not narrate every word of it. The step labels announce progress.
          aria-live={ticker ? "off" : undefined}
          className={[
            "reasoning-prose min-w-0 text-meta text-muted-foreground",
            clamp && "relative z-10 overflow-hidden text-caption text-muted-foreground/80",
            clamp && !open && "pointer-events-none max-h-[2lh]",
            clamp && !open && overflow && "[mask-image:linear-gradient(to_bottom,black_55%,transparent)]",
            ticker && "relative z-10 flex flex-col justify-end overflow-hidden",
            ticker && !open && "pointer-events-none max-h-[3lh]",
            ticker && !open && overflow && "[mask-image:linear-gradient(to_bottom,transparent,black_1.25rem)]",
          ].filter(Boolean).join(" ")}
          style={ticker || clamp ? { maxHeight: open && full ? full : undefined, transition: "max-height var(--collapse-dur) var(--ease-strong)" } : undefined}
        >
          <div ref={body} className="min-w-0 shrink-0">
            <Markdown isStreaming={isStreaming}>{shown}</Markdown>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The 16px glyph that opens a step row: the category icon, a branded letter for
 *  a connected app (MCP), or the spinner while the step runs. Inline, never
 *  ringed — a circle around every icon is a frame the row does not need. */
function StepGlyph({ d, state }: { d: StepDescriptor; state: "running" | "error" | "done" }) {
  const running = state === "running";
  // A step that finishes ON SCREEN crossfades: the spinner stays mounted under the
  // incoming glyph for its 150ms fade-out and unmounts on transitionend, inside the
  // fixed 20px glyph box so nothing beside it moves. A step that mounts finished
  // (history, a spoiler opened later) never had a spinner and gets its glyph still.
  const [live] = useState(running);
  const [spinner, setSpinner] = useState(running);
  if (running && !spinner) setSpinner(true);
  const fade = live ? "animate-step-in " : "";
  const Icon = d.Icon;
  return (
    <>
      {spinner && (
        <span
          className={`spinner-ring absolute size-3.5 animate-spin rounded-full ${running ? "" : "step-glyph-out"}`}
          onTransitionEnd={running ? undefined : () => setSpinner(false)}
        />
      )}
      {running ? null : d.category === "mcp" && d.brand?.color ? (
        <span
          className={`${fade}grid size-4 place-items-center rounded-mark text-caption font-bold leading-none text-white`}
          style={{ backgroundColor: d.brand.color }}
        >
          {d.brand.letter}
        </span>
      ) : (
        <Icon className={`${fade}size-4`} />
      )}
    </>
  );
}

/** One step: a small glyph, the intent label, and the literal thing acted on
 *  right after it — one quiet line, the way Grok draws a run. Consecutive steps
 *  are joined by a hairline under the glyph (`connect`), so a burst of actions
 *  reads as one sequence and a thought between them breaks it. The whole row
 *  expands to the payload beneath; the chevron only shows under the cursor. */
function StepRow({ part, chatId, isAdmin, connect, stagger }: { part: ToolPart; chatId?: string; isAdmin?: boolean; connect?: boolean; stagger?: number }) {
  // See ReasoningRow: the cascade step is fixed at mount.
  const [i] = useState(stagger ?? 0);
  const tSteps = useTranslations("steps");
  const anchorDisclosure = useDisclosureAnchor();
  const t = useTranslations("chat.tool");
  const rawName = getToolName(part);
  const d = describeStep(tSteps, rawName, part.input);
  const state: "running" | "error" | "done" =
    part.state === "output-error" ? "error" : part.state.startsWith("output-") ? "done" : "running";
  const isRunning = state === "running";
  const isError = state === "error";
  // A command that ran and exited non-zero: the call completed, so `state` is "done",
  // but "Ran Python" would be false. Routine for an agent that then recovers — the
  // label and ink change, quietly, with none of the alarm of a call that errored.
  const ranFailed = state === "done" && failedExitCode(part.output) !== null;
  // A demoted `manage` result (an applied change / diagnostic that isn't a card)
  // carries a ready, localized one-liner — show it as the label and drop the raw
  // JSON expander, so the timeline reads cleanly instead of "Manage" + a blob.
  const manageLabel = !isRunning && !isError && rawName === "manage" ? manageStepLabel(part.output, tSteps) : null;
  // A branch that was not started (limit, budget, too many at once): its title, said
  // plainly; the agent's reply carries why.
  const refused = rawName === "start_branch" && !!(part.output as { error?: unknown } | undefined)?.error;
  const doneLabel = manageLabel ?? (refused ? t("branchNotStarted", { title: d.label }) : d.label);
  // A step the model named itself keeps its name when it fails — "which one" is the
  // useful half — and says so in words, not by ink alone.
  const summary = (part.input as { summary?: unknown } | undefined)?.summary;
  const named = typeof summary === "string" && summary.trim() && !d.detail;
  const label = isRunning ? d.activeLabel : ranFailed ? (named ? t("ranFailedNamed", { step: d.label }) : t("ranFailed")) : doneLabel;

  // The two halves of the panel, each computed once. `inv` is suppressed while the
  // call is still in an input-* state: arguments stream in character by character,
  // so a running step's args are a prefix of themselves, and showing a prefix of a
  // program as though it were the program is worse than showing nothing.
  // A connector's raw arguments ("time range: day", "query: …") are the tool
  // author's vocabulary, not the reader's: admins get them, everyone else gets the
  // row's sentence alone. Code and diffs stay — they ARE what the step did.
  const signIn = part.errorText?.match(CONNECTOR_SIGNIN_RE);
  const inv = useMemo(() => {
    const v = part.state.startsWith("input-") ? null : describeInvocation(rawName, part.input);
    return v?.kind === "fields" && !isAdmin ? null : v;
  }, [part.state, rawName, part.input, isAdmin]);
  const outText = useMemo(() => formatValue(part.output), [part.output]);

  // Now true when there is only an INVOCATION and no output: "Ran Python" with an
  // empty result used to be an inert row with nothing behind it, which is exactly
  // the step whose code you most want to see.
  const expandable = !isRunning && rawName !== "manage" && (!refused || !!isAdmin) && (!!outText || !!inv || !!part.errorText);

  // A failed step opens itself for an admin — the error text is something they
  // can act on. Initial state covers a row that mounts already failed (no closed
  // first paint); the effect covers one that fails while on screen. For everyone
  // else the row's "· failed" already says all the panel would.
  const [open, setOpen] = useState(!!isAdmin && isError);
  useEffect(() => {
    if (isAdmin && isError) setOpen(true);
  }, [isAdmin, isError]);

  const fileChip =
    d.file && d.detail && chatId ? <StepFileChip path={d.file} name={d.detail} chatId={chatId} settled={!isRunning} /> : null;

  const row = (
    <div
      className={`${i < 0 ? "" : "animate-fade-up "}group/step relative flex min-h-8 w-fit max-w-full items-center gap-2.5 py-1 transition-micro ${
        isError || ranFailed ? "text-state-err" : "text-muted-foreground has-[button:hover]:text-foreground"
      }`}
      style={{ "--i": i } as React.CSSProperties}
    >
      {/* The disclosure trigger lies UNDER the row's content rather than wrapping
          it. Wrapping was fine while the row held only text, but the file chip is
          a real button now, and a button inside a button is invalid HTML and
          unreachable by keyboard. As siblings, each control gets its own tab stop
          and the whole row still expands. The content above it is inert
          (`pointer-events-none`) so clicks fall through to this. */}
      {expandable && (
        <CollapsibleTrigger
          aria-label={label}
          // No hover wash. The row is as wide as its words (`w-fit` above), and a
          // grey slab behind four words in a wide column read as a misplaced
          // block; the hover is the row's ink stepping up from grey to
          // foreground (see `has-[button:hover]` on the row) plus the chevron
          // appearing — the same hover the group header above has. The ring
          // bleeds 8px so keyboard focus frames the words with a margin.
          className="absolute -inset-x-2 inset-y-0 z-0 rounded-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      <span className="pointer-events-none relative z-10 flex size-5 shrink-0 items-center justify-center">
        <StepGlyph d={d} state={state} />
        {/* The hairline to the next step, hung from this glyph so it exists only
            between two actions and never trails off after the last one. Its
            height is exactly the gap between two glyph boxes (row min-h-8, py-1),
            so it fades out while the row is open: the payload panel sits in that
            gap then, and a stub of line pointing into a panel read as a cut. A fade,
            not an unmount — removing it in the same frame the panel starts to grow
            was the one hard cut in an otherwise moving disclosure. */}
        {connect && (
          <span
            aria-hidden
            className={`${i < 0 ? "" : "animate-rail-grow "}absolute left-1/2 top-full h-4 w-px -translate-x-1/2 bg-border transition-opacity ${open ? "opacity-0" : ""}`}
          />
        )}
      </span>
      {/* The running step's label carries the shimmer — the one place on the rail
          that says "this, right now"; reduced motion freezes it legible. */}
      <span className={`pointer-events-none relative z-10 min-w-0 truncate text-meta leading-snug ${isRunning ? "text-shimmer" : ""}`}>
        {label}
        {isError ? ` · ${t("failed")}` : ""}
      </span>
      {/* The literal thing acted on — a filename, a command — follows the sentence
          on the same baseline, no chip; a command in mono (the typeface change alone
          says "machine detail"), a file name in the sentence's own face.
          When we know WHICH file it is, it gets a thumbnail and opens the file. */}
      {fileChip ??
        ((d.detail ?? (isAdmin ? d.adminDetail : undefined)) && (
          <span className={`pointer-events-none relative z-10 min-w-0 truncate text-meta ${d.file ? "" : "font-mono"}`}>
            {d.detail ?? d.adminDetail}
          </span>
        ))}
      {/* Present only under the cursor (and while open): at rest the run should
          read as a quiet list of what happened, not as a stack of controls. */}
      {expandable && (
        <ChevronRight
          className={`pointer-events-none relative z-10 size-3.5 shrink-0 transition-[opacity,transform] ${
            open ? "rotate-90 opacity-100" : "opacity-0 group-hover/step:opacity-100"
          }`}
        />
      )}
    </div>
  );

  return (
    // Controlled, because the chevron's rotation now has to be driven from React:
    // it is a SIBLING of the trigger, not a descendant, so the old
    // `[&[data-panel-open]_.chevron]` descendant selector can no longer reach it.
    // The same tree whether or not the step is expandable yet: a running step
    // becomes expandable the moment it returns, and a branch that returned the bare
    // row before remounted it then — replaying its entrance and dropping the
    // spinner's crossfade on every completed step.
    <Collapsible
      open={open && expandable}
      onOpenChange={(next, details) => {
        setOpen(next);
        anchorDisclosure(details);
      }}
    >
      <div className="group/step">{row}</div>
      {expandable && <CollapsibleContent>
        {/* Sent, then returned, in that order — the order they happened in. */}
        <div className="mb-2 ml-[30px] mt-1 space-y-2.5 rounded-row border border-border bg-card px-3 py-2.5">
          {inv && <Invocation inv={inv} />}
          {/* The raw error is a provider's or connector's own wording — for an
              admin only; anyone else gets one calm sentence. */}
          {/* …except a connector that needs signing in again: that sentence is
              ours, and the one useful move is the same for both roles. */}
          {signIn ? (
            <p className="text-meta text-muted-foreground">{t("connectorSignIn", { name: signIn[1] })}</p>
          ) : part.errorText && !isAdmin ? (
            <p className="text-meta text-muted-foreground">{t("stepFailed")}</p>
          ) : (
            <ToolDetails category={d.category} output={part.output} errorText={part.errorText} chatId={chatId} />
          )}
        </div>
      </CollapsibleContent>}
    </Collapsible>
  );
}

/** A single unit of work on the rail — either the model thinking or a tool call. */
type ActivityItem =
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; part: ToolPart };

// Rows are memoized: a streamed delta rebuilds the item list, but every part except
// the one that changed keeps its identity (use-background-chat maps parts
// immutably), so only the row being written re-renders.
const MemoStepRow = memo(StepRow);
const MemoReasoningRow = memo(ReasoningRow);

/** Renders an interleaved run of reasoning + tool calls the way the run actually
 *  went: thoughts as prose, actions as small glyph rows between them, consecutive
 *  actions joined by a hairline. No container and no cap — the group header is
 *  the frame. */
function ActivityRail({ items, writes = [], onUndone, isStreaming, chatId, isAdmin, sandboxPending, quiet }: { items: ActivityItem[]; writes?: TurnWrite[]; onUndone?: (id: string) => void; isStreaming?: boolean; chatId?: string; isAdmin?: boolean; sandboxPending?: boolean; quiet?: boolean }) {
  const tStatus = useTranslations("chat.taskStatus");
  // How many rows were on screen at the previous commit. Rows above that count are
  // new in THIS commit and cascade from zero; rows at or below it are not new and
  // get no delay. Opening a finished spoiler mounts everything at once (a
  // cascade); a live turn adds one row every few seconds (never a wait). Read
  // during render, written after commit, so every row in one commit sees the same
  // baseline.
  const mountedBefore = useRef(0);
  const base = mountedBefore.current;
  // Rows that were already there when this rail first rendered inside a group that
  // mounted OPEN — a live turn rejoined after a reload or a chat switch — are
  // history, not arrivals: they render still (step -1) instead of cascading in. A
  // fresh live turn mounts its rail with one row, which does fade in; a spoiler the
  // reader opens is not `quiet` and cascades.
  const [still] = useState(!!quiet && items.length + writes.length > 1);
  const step = (i: number) => (still && base === 0 ? -1 : staggerIndex(i, base));
  useIsomorphicLayoutEffect(() => {
    mountedBefore.current = items.length + writes.length;
  });
  const rows = items.map((it, i) =>
    it.kind === "reasoning"
      // Only the rail's last row can still be receiving text; an earlier thought is
      // finished, so it skips the live-markdown path (and its per-word fade).
      // Every thought of a running turn is a ticker (its tail, three lines), not only
      // the one being written: a finished thought shown in full mid-turn is just as loud.
      ? <MemoReasoningRow key={`r${i}`} text={it.text} isStreaming={isStreaming && i === items.length - 1} live={isStreaming} stagger={step(i)} />
      : <MemoStepRow key={it.part.toolCallId} part={it.part} chatId={chatId} isAdmin={isAdmin} connect={items[i + 1]?.kind === "tool" || (i === items.length - 1 && writes.length > 0)} stagger={step(i)} />,
  );
  // What the turn wrote to memory closes the rail: it is the one action of the turn
  // that outlives it, so it is listed last, after the steps that produced it, and
  // joined to them by the same hairline.
  const memoryRows = writes.map((w, j) => (
    <MemoryRow key={w.id} item={w} connect={j < writes.length - 1} stagger={step(items.length + j)} onUndone={onUndone} />
  ));
  // Why the longest pause in the product gets a footnote and not a node: the
  // container is built FOR the step above — the first tool call that needs it —
  // so it is that step taking a while, not a separate thing happening. A node
  // would put a second spinner on screen for one piece of work, which is the
  // "pile of loaders" failure; a dim line at the tail adds the missing sentence
  // and nothing else.
  const note = isStreaming && sandboxPending ? (
    <div className="animate-step-in pl-[30px] pt-1 text-caption text-muted-foreground">{tStatus("sandbox")}</div>
  ) : null;

  return (
    <>
      <div className="my-1">
        {rows}
        {memoryRows}
      </div>
      {note}
    </>
  );
}

/** Wraps a run of reasoning + tool calls in a single quiet spoiler whose header
 *  reads, Grok-style, how long the run took — "Reasoned for 58s ›". Folded from
 *  its first frame, live or loaded, and opened only by a press: a run that opened
 *  itself live and mounted folded after a reload was one reply in two shapes, and
 *  folding it on screen would take height back from under the reader.
 *
 *  `timing` is present on the ONE group that owns the turn's measured span (see
 *  the call site); every other group shows its action count and no duration,
 *  because no honest number exists for it. */
function ActivityGroup({ items, writes, isStreaming, timing, chatId, isAdmin, sandboxPending }: { items: ActivityItem[]; writes?: TurnWrite[]; isStreaming?: boolean; timing?: { measuredMs?: number; startedAt: number }; chatId?: string; isAdmin?: boolean; sandboxPending?: boolean }) {
  const t = useTranslations("chat.message");
  const tDuration = useTranslations("chat.duration");
  const anchorDisclosure = useDisclosureAnchor();
  const streaming = !!isStreaming;
  // Items the person has undone from this rail. Held here, above the rows, because the
  // header's count has to fall with each undo and vanish with the last one: a header
  // still reading "1 in memory" over an empty list is the promise the row just broke.
  const [gone, setGone] = useState<string[]>([]);
  const shown = (writes ?? []).filter((w) => !gone.includes(w.id));
  const timed = timing != null;
  const { measuredMs, startedAt } = timing ?? {};
  const [open, setOpen] = useState(false);
  // True only for the rail mounted by this group's own first render (see
  // ActivityRail's `quiet`); a rail mounted by a later open is the reader's.
  const firstRender = useRef(true);
  useEffect(() => { firstRender.current = false; }, []);

  // Live stopwatch for the turn in flight, from the turn's start (`startedAt`, not this
  // run's first paint: the model thinks before its first step), frozen on the moment the
  // run ends — the same span the server stores as `reasoningMs`, so nothing jumps. A
  // layout effect, so the frozen value replaces the last tick before that frame paints.
  const [elapsed, setElapsed] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (startedAt == null || !streaming) return;
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const id = setInterval(tick, 1000);
    return () => { clearInterval(id); tick(); };
  }, [startedAt, streaming]);

  // The server's own measurement wins the moment it exists — it timed the same
  // span in the one place that can see the whole run, whatever the client was
  // doing. The stopwatch above is only an estimate for a turn still in flight;
  // letting a frozen estimate outlive the real number is what left a wrong
  // duration sitting in the transcript for good.
  const ms = timed ? (streaming ? elapsed : measuredMs ?? elapsed) : null;
  const hasReasoning = items.some((it) => it.kind === "reasoning");
  // One verb whatever the run held, and one rule for duration and count — see
  // `activityHeader`.
  const toolCount = items.reduce((n, it) => (it.kind === "tool" ? n + 1 : n), 0);
  const header = items.length ? activityHeader(t, tDuration, { ms, streaming, toolCount, hasReasoning }) : null;
  const label = header?.label ?? null;
  const countLabel = header?.count ?? null;
  // The label changes KIND once per turn — the live stopwatch or "Thinking…"
  // becomes "Reasoned for 58s" — and that swap fades in, the way the status row's
  // label already does, instead of snapping. Keyed on the phase and never on the
  // text: the live label also changes every second as the stopwatch ticks, and a
  // fade on each tick would flicker under the reader's eye.
  const labelPhase = `${streaming}:${timed}:${hasReasoning}`;
  // What the header looked like when it mounted. Only a CHANGE from that fades: a
  // finished turn loaded from history renders its header still, while a live turn
  // ending on screen crossfades "12s" into "Worked for 14s · 3 actions".
  const [mounted] = useState({ phase: labelPhase, writes: shown.length > 0 });
  const swap = labelPhase !== mounted.phase ? "animate-step-in " : "";

  return (
    <Collapsible
      open={open}
      // A deliberate press is always animated — the reader is looking straight at
      // what they clicked, and that is the one place the growing-lid motion earns
      // its keep — and it hands the scroll position to the pressed row, so the
      // panel grows downward out of a control that does not move. Base UI tells us
      // the reason and the trigger, so a press and a collapse the app performed on
      // the reader's behalf are told apart by the library, not guessed at.
      onOpenChange={(v, details) => {
        anchorDisclosure(details);
        setOpen(v);
      }}
    >
      {/* No pulse on the label while live: the rail below is already open and
          shows a spinning node on the running step, so a pulsing header is the
          same fact stated a second time. `tabular-nums` keeps the ticking duration
          from reflowing the row a digit at a time. */}
      <CollapsibleTrigger className="group/act hit inline-flex max-w-full items-center gap-1.5 py-1 text-left text-meta text-muted-foreground transition-micro hover:text-foreground active:text-foreground [&[data-panel-open]_.chevron]:rotate-180">
        {label && <span key={labelPhase} className={`${swap}min-w-0 truncate tabular-nums`}>{label}</span>}
        {countLabel && (
          <span className={`${swap}shrink-0 text-muted-foreground tabular-nums`}>{label ? "· " : ""}{countLabel}</span>
        )}
        {/* The visible half of "additive, visible, undoable": a turn that wrote memory
            says so in its own header, collapsed or not. The glyph is the same bookmark
            the rail's memory steps wear, in the brand tint, so the header and the row it
            opens onto read as one object at two sizes. On a phone the words go and the
            glyph and the count stay — a third clause in this row is what pushed the
            duration into an ellipsis — while the sentence stays for a screen reader. */}
        {shown.length > 0 && (
          <span className={`${mounted.writes ? "" : "animate-step-in "}inline-flex shrink-0 items-center gap-1 tabular-nums`}>
            {label && <span aria-hidden className="text-muted-foreground/70">·</span>}
            <BookMarked aria-hidden className="size-3.5 text-state-work" />
            {/* One phrase, said once: the number alone on a phone, the sentence beside it. */}
            <span aria-hidden className="sm:hidden">{shown.length}</span>
            <span className="sr-only sm:not-sr-only">{t("memoryCount", { count: shown.length })}</span>
          </span>
        )}
        <ChevronDown className="chevron size-4 shrink-0 opacity-60 transition-[opacity,transform] duration-200 group-hover/act:opacity-100" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-0.5">
          <ActivityRail items={items} writes={shown} onUndone={(id) => setGone((g) => [...g, id])} isStreaming={isStreaming} chatId={chatId} isAdmin={isAdmin} sandboxPending={sandboxPending} quiet={firstRender.current} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One row on the rail for one thing the turn wrote to memory, with its Undo.
 *
 * ON THE RAIL, NOT IN A CARD UNDER THE ANSWER. The confirmation gate is gone: the assistant
 * saves what it learns without asking, and what makes that safe is that the write is
 * ADDITIVE, VISIBLE and UNDOABLE — visible in the turn that made it, not on a settings page
 * the person may never open. Saving is an action of the turn like a search or a command, so
 * it is listed where the turn's actions are, and the group header carries the count. The
 * card this replaces said again what the answer had just said, weighed as much as a failure
 * notice, and needed a hide button and a per-viewer dismissal store to be bearable; a rail
 * row needs none of that.
 *
 * UNDO IS THE OWNER'S ACT, not `memory_forget`. That tool is bounded to the task that wrote
 * the row, because a model holding a handle has not shown that the person asked. Here the
 * person IS asking, from their own session — so the bound does not apply, and the audit
 * event records `user`, which is the difference the log exists to show. WHAT it undoes — a
 * delete for a fact or a file this turn created, a revert for a file it only edited — is
 * decided in `memory-notice.ts`, where it can be tested; the sentence uses the same
 * predicate, so the verb and the button never disagree.
 */
function MemoryRow({ item, connect, stagger, onUndone }: { item: TurnWrite; connect?: boolean; stagger?: number; onUndone?: (id: string) => void }) {
  // See ReasoningRow: the cascade step is fixed at mount.
  const [i] = useState(stagger ?? 0);
  const t = useTranslations("chat.memory");
  // A latch, not a spinner: a second click while the first is in flight would send a
  // revert with a revision the first one has already moved, and read back a 409 that
  // blames the file for changing.
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    const { path, method, body } = undoRequest(item);
    setBusy(true);
    try {
      const res = await fetch(path, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      // 404 is "already gone" — undone in another tab, or deleted from the memory page.
      // The row is not there either way, so the item leaves the rail: a button that
      // reports failure for a state the person wanted is a button that looks broken.
      //
      // 409 IS THE OPPOSITE CASE AND MUST NOT BE SWALLOWED WITH IT. A revert answers 409
      // when the file has been edited since this row rendered, and then the edit is still
      // there: removing the item would report success for a change that did not happen,
      // and take away the only control that could ask again. It says so in its own words,
      // because "please try again" is false advice here — the request would carry the same
      // stale revision and fail the same way.
      if (res.status === 409) {
        toast.error(t("undoMoved"));
        return;
      }
      if (!res.ok && res.status !== 404) throw new Error();
      onUndone?.(item.id);
    } catch {
      toast.error(t("undoFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Same anatomy as a StepRow — the 20px glyph box, the 32px row, the hairline hung
    // from the glyph — so the rail stays one line of one kind of thing. Top-aligned
    // rather than centred because this row's text is a title the person wrote and may
    // wrap on a phone; the glyph stays on the first line and Undo trails the last word,
    // dropping to the next line when it must instead of forcing the row wider than the
    // screen.
    <div className={`${i < 0 ? "" : "animate-fade-up "}relative flex min-h-8 max-w-full items-start gap-2.5 py-1.5 text-muted-foreground`} style={{ "--i": i } as React.CSSProperties}>
      <span className="flex size-5 shrink-0 items-center justify-center text-state-work">
        <BookMarked className="size-4" />
      </span>
      {/* Hung from the ROW, not the glyph as on a StepRow: this row can be three lines
          tall, and a fixed 16px stub under the glyph left a gap before the next glyph.
          Starts where the glyph box ends (6px padding + 20px box) and overshoots the
          row's edge by the same 4px a StepRow's stub does, so the two kinds of row draw
          one continuous line. */}
      {connect && <span aria-hidden className={`${i < 0 ? "" : "animate-rail-grow "}absolute -bottom-2.5 left-2.5 top-[26px] w-px -translate-x-1/2 bg-border`} />}
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 text-meta leading-snug">
        {/* A sensitive statement is not printed here. The memory page has a reveal
            control and the shoulder-surfing argument that justifies one; a chat
            transcript scrolls past on its own and has neither, so the row names the
            CATEGORY and the item is read where it can be read deliberately. */}
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {t.rich(item.rule ? (edited(item) ? "ruleUpdated" : "ruleSaved") : edited(item) ? "updated" : "saved", {
            sensitive: item.sensitive ? "yes" : "no",
            text: item.text,
            b: (chunks) => <span className="text-foreground">{chunks}</span>,
          })}
        </span>
        <button
          type="button"
          onClick={undo}
          disabled={busy}
          className="shrink-0 rounded-chip text-meta underline decoration-border underline-offset-[3px] transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 motion-reduce:transition-none"
        >
          {t("undo")}
        </button>
      </span>
    </div>
  );
}

// --- The bubbles ---

/** A reply's prose, in bubbles (Dense), laid out by `replyLayout` — the same decision
 *  while it streams as at the end, so the reply grows into its final shape instead of
 *  jumping into it: a table being written is its card growing row by row, and from the
 *  line a reply becomes a document on, the rest is the document card, writing.
 *  `data-answer` marks text a reader may highlight and hand to the agent
 *  (selection-actions.tsx); `data-copy`, what Copy puts on the clipboard. Only the
 *  reply's last bubble carries the tail. `held`: the reply was cut off (stopped,
 *  failed) — its unfinished last block stays held as it was while streaming, never
 *  shown as raw Markdown. */
function TextContent({ text, isStreaming, held, chatId, touched, files, names, sources, editStats, tail, updated }: { text: string; isStreaming?: boolean; held?: boolean; chatId?: string; touched?: string[]; files?: string; names?: string[]; sources?: NumberedSource[]; editStats?: Map<string, EditStat> ; tail?: boolean; updated?: { paths: string; at: string } }) {
  const { segments, doc } = useMemo(() => replyLayout(text, { live: !!isStreaming || !!held, files: !!chatId }), [text, isStreaming, held, chatId]);
  const last = segments.length - 1;
  // A reply with a wide block (a table, code, a diagram) is one column: every bubble of
  // it takes the column's width, so the blocks share both edges and read as one reply,
  // while its prose still wraps at the measure inside them. The column is the turn's
  // whole allowance (86% of the row, see TurnActions), not what the prose would take.
  const wide = segments.some((s) => s.kind === "table" || /^ {0,3}(`{3,}|~{3,})/m.test(s.text));
  return (
    <div className={`chat-prose flex flex-col items-start gap-1.5 text-read ${wide ? "w-[86cqw] max-w-full max-sm:w-[100cqw]" : ""}`} data-answer="" data-doc={doc ? "" : undefined}>
      {segments.map((s, i) =>
        s.kind === "table" ? (
          <div key={i} data-copy="" className={`w-full ${isStreaming ? "animate-in fade-in duration-200" : ""}`}>
            <Markdown reply isStreaming={isStreaming && i === last} held={held && i === last} chatId={chatId} sources={sources} files={names}>{s.text}</Markdown>
          </div>
        ) : (
          <Bubble
            key={i}
            from="agent"
            data-edge=""
            data-copy=""
            // A bubble born mid-stream fades in with its first word, or its shell shows
            // empty for the frames that word is still transparent.
            className={`chat-prose-flush min-w-0 break-words ${wide ? "w-full [&_:is(p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6)]:max-w-(--container-measure)" : "w-fit max-w-[min(100%,var(--container-measure))] has-[pre,[data-streamdown=mermaid-block]]:w-full has-[pre,[data-streamdown=mermaid-block]]:max-w-full"} ${tail && !doc && i === last ? "rounded-bl-mark" : ""} ${isStreaming ? "animate-in fade-in duration-200" : ""}`}
          >
            <Markdown reply isStreaming={isStreaming && !doc && i === last} held={held && !doc && i === last} chatId={chatId} sources={sources} files={names}>{s.text}</Markdown>
          </Bubble>
        ),
      )}
      {doc && <ReplyDocCard text={doc.text} title={doc.title} words={doc.words} chatId={chatId} live={isStreaming} />}
      {chatId && <ReplyFiles text={files ?? text} chatId={chatId} live={isStreaming} touched={touched} stats={editStats} updated={updated} />}
    </div>
  );
}

/** Failure card (States, "Гілка зупинилася"): "Зупинилося на кроці 3 · Зроблене
 *  збережено", a solid Продовжити, and in a branch a quiet Скасувати гілку. Everyone
 *  reads plain words; admins (or the owner of the failing resource) can open the raw
 *  `detail` behind a disclosure. A turn with work standing carries on from it; one that
 *  lost everything runs again. `calm`: nothing to redo (a deleted project). */
export function ErrorNotice({ message, detail, isAdmin, ownsResource, partial, calm, step, branchId, onContinue, onRetry }: { message: string; detail?: string; isAdmin?: boolean; ownsResource?: boolean; partial?: boolean; calm?: boolean; step?: number; branchId?: string; onContinue?: (text: string) => void | Promise<boolean | void>; onRetry?: () => void }) {
  const t = useTranslations("chat.tool");
  const anchorDisclosure = useDisclosureAnchor();
  const inList = !!useBranchListIfAny();
  // One-shot: the press sends a real user turn; until it lands this card is still
  // mounted, and a double press would ask twice. Re-armed if the send did not land.
  const [busy, setBusy] = useState(false);
  const title = calm ? message : step ? t("stoppedAtStep", { step }) : partial ? message : t("stoppedAtStart");
  // The cause in plain words always stays (errors.llm / errors.llmAdmin); a partial
  // message already says the work stands.
  const sub = calm || (partial && !step) ? null : step && !partial ? `${message} ${t("savedSoFar")}` : message;
  const carryOn = onContinue
    ? () => {
        setBusy(true);
        haptic("tap");
        void Promise.resolve(onContinue(t("continuePrompt"))).then((ok) => { if (ok === false) setBusy(false); }, () => setBusy(false));
      }
    : null;
  const retry = onRetry ? () => { setBusy(true); onRetry(); } : null;
  const action = calm ? null : partial || step ? carryOn ?? retry : retry ?? carryOn;
  return (
    <Card role="alert" data-edge="" className="mt-2 w-md max-w-full p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden className={`grid size-11 shrink-0 place-items-center rounded-row bg-state-need-surface ${calm ? "text-state-need" : "text-state-err"}`}>
          <TriangleAlert className="size-5" />
        </span>
        <div className="min-w-0 flex-1 py-0.5">
          <p className="text-ui font-semibold text-foreground">{title}</p>
          {sub && <p className="mt-0.5 text-meta text-muted-foreground">{sub}</p>}
        </div>
      </div>
      {(action || (branchId && inList)) && (
        <div className="mt-3 flex flex-col gap-2">
          {action && <Button disabled={busy} onClick={action}>{t("continueTurn")}</Button>}
          {branchId && inList && <CancelBranch branchId={branchId} />}
        </div>
      )}
      {(isAdmin || ownsResource) && detail && detail !== message && (
        <Collapsible onOpenChange={(_, d) => anchorDisclosure(d)}>
          <CollapsibleTrigger className="mt-2 flex min-h-11 items-center gap-1 rounded-chip text-caption text-muted-foreground hover:text-foreground active:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&[data-panel-open]>.chevron]:rotate-90">
            <ChevronRight className="chevron size-3.5 transition-transform" />
            {t("technicalDetails")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p className="mb-1.5 text-caption text-muted-foreground">{t("providerSaid")}</p>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-row bg-fill p-3 font-mono text-caption text-muted-foreground">{detail}</pre>
          </CollapsibleContent>
        </Collapsible>
      )}
    </Card>
  );
}

/** "‹ 2 з 3 ›" — only when an edit or a regenerate left alternative versions. */
function BranchSwitcher({ index, count, messageId, onSwitch, disabled }: { index: number; count: number; messageId: string; onSwitch: (messageId: string, direction: "prev" | "next") => void; disabled?: boolean }) {
  const t = useTranslations("chat.message");
  if (count <= 1) return null;
  return (
    <div className="flex items-center text-caption text-muted-foreground" aria-label={t("versions", { count })}>
      <IconButton size="icon-dense" label={t("prevVersion")} onClick={() => onSwitch(messageId, "prev")} disabled={disabled || index <= 0}>
        <ChevronLeft />
      </IconButton>
      <span className="tabular-nums">{index + 1}/{count}</span>
      <IconButton size="icon-dense" label={t("nextVersion")} onClick={() => onSwitch(messageId, "next")} disabled={disabled || index >= count - 1}>
        <ChevronRight />
      </IconButton>
    </div>
  );
}

/** Same files, same order? An edit that changed nothing should not cost a turn. */
function sameRefs(a: FileRef[], b?: { name: string; type: string }[]): boolean {
  const other = b ?? [];
  return a.length === other.length && a.every((r, i) => r.name === other[i].name);
}

/** The files a person attached, as the same tiles the agent's files get. */
export function MessageAttachments({ chatId, files }: { chatId: string; files: { name: string; type: string }[] }) {
  const viewable: PreviewFile[] = files
    .filter((f) => previewKind(f.name) !== null)
    .map((f) => ({ path: f.name, name: f.name, chatId }));
  return (
    <div className="mb-1.5 flex max-w-full flex-wrap justify-end gap-3">
      {files.map((f) => (
        <SandboxFileTile key={f.name} file={{ path: f.name, name: f.name, chatId }} viewable={viewable} />
      ))}
    </div>
  );
}

/**
 * The actions of a turn, never a permanent row: on a mouse they fade in at the foot of
 * the turn's LAST bubble or card (`data-edge`), beside its edge — not beside the widest
 * thing in the turn, which left them floating far from the bubble they belong to — on
 * hover or keyboard focus; on touch a long press opens the same list as a sheet. Placed
 * when the pointer arrives and again whenever the turn or the pane resizes. Nothing here
 * takes layout space, and the wrapper is the same while the turn streams and after, so
 * the end of a reply re-wraps nothing.
 */
function TurnActions({ items, label, title, open, onOpenChange, side, children, extra }: { items: ActionItem[]; label: string; title?: string; open: boolean; onOpenChange: (o: boolean) => void; side: "start" | "end"; children: ReactNode; extra?: ReactNode }) {
  const visible = items.filter((it) => !it.hidden);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ style: React.CSSProperties; float?: boolean }>();
  const place = () => {
    const r = root.current?.getBoundingClientRect();
    const edges = root.current?.querySelectorAll<HTMLElement>("[data-edge]");
    const e = edges?.[edges.length - 1]?.getBoundingClientRect();
    if (!r || !e) return setAt(undefined);
    const w = bar.current?.offsetWidth ?? 0;
    const h = bar.current?.offsetHeight ?? 0;
    // Measured against the conversation pane, not the window: a docked reader or the
    // branches panel beside it would otherwise cover the bar.
    const p = root.current?.closest("[role=log]")?.getBoundingClientRect() ?? { left: 0, right: window.innerWidth };
    const start = side === "start";
    if (start ? e.right + 4 + w <= p.right - 8 : e.left - 4 - w >= p.left + 8) {
      return setAt({ style: start ? { left: e.right - r.left + 4, bottom: r.bottom - e.bottom } : { right: r.right - e.left + 4, bottom: r.bottom - e.bottom } });
    }
    // No room beside it (a full-width card, a narrow pane): in the wide gap between
    // turns, never on text — under a reply (before the next question; lifted over the
    // composer's fade, which is what lies under the last turn), over a question.
    const top = start ? e.bottom - r.top + 2 : -2 - h;
    setAt({ float: true, style: start ? { right: r.right - e.right + 8, top } : { left: e.left - r.left + 8, top } });
  };
  // Re-placed whenever the turn or the pane changes size under a resting pointer: a
  // card growing a continuation, a reader docking or closing beside the conversation.
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => placeRef.current());
    ro.observe(el);
    const pane = el.closest("[role=log]");
    if (pane) ro.observe(pane);
    return () => ro.disconnect();
  }, []);
  return (
    <ActionMenu open={open} onOpenChange={onOpenChange} title={title} ariaLabel={label} items={items} contentProps={{ align: side, side: "bottom", className: "min-w-48" }}>
      <div ref={root} onPointerEnter={place} onFocus={place} className={`relative flex w-fit min-w-0 max-w-[86%] flex-col max-sm:max-w-full ${side === "end" ? "items-end self-end" : "items-start"} [-webkit-touch-callout:none]`}>
        {/* Anchor for the long-press menu; never opened by a tap. */}
        <DropdownMenuTrigger aria-hidden tabIndex={-1} nativeButton={false} render={<span />} className={`pointer-events-none absolute bottom-1 size-0 ${side === "end" ? "right-2" : "left-2"}`} />
        {children}
        {(visible.length > 0 || extra) && (
          <div
            ref={bar}
            role="toolbar"
            aria-label={label}
            style={at?.style}
            className={`pointer-events-none absolute flex items-center opacity-0 transition-opacity duration-150 pointer-coarse:hidden group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 ${at?.float ? "z-20 rounded-full bg-popover shadow-float" : "z-10"} ${at ? "" : side === "end" ? "bottom-0 right-full mr-1" : "bottom-0 left-full ml-1"}`}
          >
            {extra}
            {visible.map((it) => (
              <IconButton key={it.key} size="icon-dense" label={it.label} disabled={it.disabled} onClick={it.onSelect}>
                {it.icon}
              </IconButton>
            ))}
          </div>
        )}
      </div>
    </ActionMenu>
  );
}

/** The person's message. With `onEdit` it gains the inline editor (text and files
 *  together); saving re-runs the conversation from there. */
/** Where a message of the person's is: on its way, saved on the server, taken in by
 *  the agent (its turn started, or the running reply folded it in), or not sent. */
export type Delivery = "sending" | "saved" | "read" | "failed";

/** Messenger ticks, beside the bubble's foot so they add no height. Not sent: a calm
 *  line under it with a retry instead. */
const TICKS_ROOM = "pr-6";

function Ticks({ delivery, onRetry }: { delivery: Delivery; onRetry?: () => void }) {
  const t = useTranslations("chat.message.delivery");
  if (delivery === "failed") {
    return (
      <span role="status" className="mt-1 flex items-center gap-2 text-caption text-muted-foreground">
        {t("failed")}
        {onRetry && <Button variant="ghost" size="dense" onClick={onRetry}>{t("retry")}</Button>}
      </span>
    );
  }
  const Icon = delivery === "sending" ? Clock : delivery === "read" ? CheckCheck : Check;
  // Inside the bubble, in its bottom-right corner (a messenger's), in the right padding
  // the bubble widens for it (`TICKS_ROOM`): never over a word, never a line of its own,
  // so sending → delivered changes nothing but the glyph.
  return (
    <span role="img" aria-label={t(delivery)} title={t(delivery)} className="absolute right-1.5 bottom-4 text-bubble-foreground/85">
      <Icon className="size-3.5" aria-hidden />
    </span>
  );
}

/** The quoted bubble above the person's words. A press goes back to the original, if it
 *  is still loaded, and marks it a moment. */
function ReplyQuote({ replyTo }: { replyTo: ReplyTo }) {
  const t = useTranslations("chat.message");
  const scroll = useScrollActions();
  const go = () => {
    // The scroll engine is the one writer of the transcript's position: it brings the
    // original to the reading line; the mark is ours.
    const row = document.querySelector(`[data-msg-id="${CSS.escape(replyTo.messageId)}"]`);
    const el = (replyTo.part != null && row?.querySelector(`[data-reply-part="${replyTo.part}"]`)) || row;
    if (!el) return;
    scroll?.jumpToMessage(replyTo.messageId, replyTo.part);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.animate([{ backgroundColor: "var(--quote-flash, color-mix(in oklab, currentColor 10%, transparent))" }, { backgroundColor: "transparent" }], { duration: still ? 0 : 1400, easing: "ease-out" });
  };
  return (
    <button
      type="button"
      onClick={go}
      data-reply-to={replyTo.messageId}
      aria-label={t("replyQuoteGo", { quote: plainSnippet(replyTo.quote).slice(0, 80) })}
      className="hit mb-1.5 block w-full rounded-sm border-l-2 border-bubble-foreground/40 pl-2 text-left text-caption text-bubble-foreground/80"
    >
      {/* Clamped inside, not on the button: the clamp's overflow would clip `hit`'s 44px. */}
      <span className="line-clamp-2 [overflow-wrap:anywhere]">{plainSnippet(replyTo.quote)}</span>
    </button>
  );
}

/** The person's own bubble inside a reply: what they wrote while it ran. */
export function OwnBubble({ text, replyTo, delivery, onRetry, chatId, files }: { text: string; replyTo?: ReplyTo; delivery: Delivery; onRetry?: () => void; chatId?: string; files?: { name: string; type: string }[] }) {
  // Drawn as its own row will be (UserBubble): the file tiles above the words.
  const hasFiles = !!chatId && !!files?.length;
  return (
    <>
      {hasFiles && <MessageAttachments chatId={chatId!} files={files!} />}
      {(text || !hasFiles) && (
        <div className="flex max-w-full">
          <Bubble from="me" data-edge="" className={`chat-prose relative min-w-0 max-w-[min(100%,var(--container-measure))] break-words text-left ${TICKS_ROOM}`}>
            {delivery !== "failed" && <Ticks delivery={delivery} />}
            {replyTo && <ReplyQuote replyTo={replyTo} />}
            <div className="chat-prose-flush"><Markdown>{withHardBreaks(text || "…")}</Markdown></div>
          </Bubble>
        </div>
      )}
      {delivery === "failed" && <Ticks delivery="failed" onRetry={onRetry} />}
    </>
  );
}

function UserBubble({
  text, messageId, siblingIndex, siblingCount, chatId, attachedFiles, onEdit, onSwitchBranch, onFork, actionsDisabled, enter, replyTo, delivery, onReply, pinned, onPin,
}: Pick<ChatMessageProps, "pinned" | "onPin"> & {
  replyTo?: ReplyTo;
  delivery?: Delivery;
  onReply?: (replyTo: ReplyTo) => void;
  text: string;
  messageId: string;
  siblingIndex: number;
  siblingCount: number;
  chatId?: string;
  attachedFiles?: { name: string; type: string }[];
  onEdit?: (messageId: string, newText: string, refs: FileRef[]) => void;
  onSwitchBranch?: (messageId: string, direction: "prev" | "next") => void;
  onFork?: (messageId: string) => void;
  actionsDisabled?: boolean;
  enter?: boolean;
}) {
  const tMsg = useTranslations("chat.message");
  const [editing, setEditing] = useState(false);
  // Opening and closing the editor changes this row's height: the reader's place is
  // handed to the scroll engine, as a disclosure's is.
  const anchorDisclosure = useDisclosureAnchor();
  // An edit opened from the composer (Up) hands the focus back there when it closes,
  // not to the page.
  const returnTo = useRef<HTMLElement | null>(null);
  const toggleEditor = (on: boolean) => {
    setEditing(on);
    anchorDisclosure({ reason: "trigger-press" });
    if (!on) returnTo.current?.focus();
    returnTo.current = null;
  };
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => { setMenuOpen(true); haptic("tap"); });
  // Up in an empty composer edits the person's last message (chat-input.tsx), through
  // the same door as the menu's Edit.
  const rowRef = useRef<HTMLDivElement>(null);
  const canEdit = !!onEdit && !!text && !actionsDisabled;
  useEffect(() => {
    const el = rowRef.current;
    if (!el || !canEdit) return;
    const edit = () => { returnTo.current = document.activeElement as HTMLElement | null; setEditing(true); anchorDisclosure({ reason: "trigger-press" }); };
    el.addEventListener("capka:edit", edit);
    return () => el.removeEventListener("capka:edit", edit);
    // `editing`: the row is a different element while the editor is open.
  }, [canEdit, editing, anchorDisclosure]);

  // A long message (a pasted brief) folds to six lines with a toggle, measured where
  // it actually wraps, before paint, and re-measured on a width change.
  const bodyRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useIsomorphicLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > (parseFloat(getComputedStyle(el).lineHeight) || 26) * 8);
    measure();
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, editing]);

  if (editing) {
    return (
      <div className="flex justify-end px-4 py-3 md:px-6">
        <div className="w-full max-w-[min(86%,var(--container-measure))]">
          <MessageEditor
            chatId={chatId ?? ""}
            initialText={text}
            initialFiles={attachedFiles}
            onSave={(next, refs) => {
              if (!(next === text && sameRefs(refs, attachedFiles))) onEdit?.(messageId, next, refs);
              toggleEditor(false);
            }}
            onCancel={() => toggleEditor(false)}
          />
        </div>
      </div>
    );
  }

  const hasFiles = !!chatId && !!attachedFiles && attachedFiles.length > 0;
  const items: ActionItem[] = [
    { key: "reply", icon: <Reply />, label: tMsg("reply"), hidden: !onReply || !text, onSelect: () => onReply?.({ messageId, quote: clampQuote(text), from: "user" }) },
    { key: "copy", icon: <Copy />, label: tMsg("copy"), hidden: !text, onSelect: () => void copyToClipboard(text) },
    { key: "pin", icon: pinned ? <PinOff /> : <Pin />, label: tMsg(pinned ? "unpin" : "pin"), hidden: !onPin, onSelect: () => onPin?.({ id: messageId, text, files: attachedFiles }, !pinned) },
    { key: "edit", icon: <Pencil />, label: tMsg("edit"), hidden: !onEdit || !text, disabled: actionsDisabled, onSelect: () => toggleEditor(true) },
    { key: "fork", icon: <GitBranch />, label: tMsg("fork"), hidden: !onFork, disabled: actionsDisabled, onSelect: () => onFork?.(messageId) },
  ];

  return (
    // `enter === false`: it was already on screen as a queued ghost, so it solidifies
    // in place instead of replaying an entrance from opacity 0.
    <div ref={rowRef} data-own-msg="" className={`group/msg flex flex-col items-end px-4 pt-3 pb-1.5 md:px-6 pointer-coarse:select-none ${enter === false ? "" : "animate-message-in"}`} {...longPress}>
      <TurnActions items={items} label={tMsg("actions")} title={text ? text.slice(0, 120) : undefined} open={menuOpen} onOpenChange={setMenuOpen} side="end">
        <SwipeReply className="flex max-w-full flex-col items-end" disabled={!onReply || !text} onReply={() => onReply?.({ messageId, quote: clampQuote(text), from: "user" })}>
          {hasFiles && <MessageAttachments chatId={chatId!} files={attachedFiles!} />}
          {(text || !hasFiles) && (
            <div className="flex max-w-full">
            <Bubble from="me" data-edge="" className={`chat-prose relative min-w-0 max-w-[min(100%,var(--container-measure))] break-words text-left ${delivery ? TICKS_ROOM : ""}`}>
              {delivery && delivery !== "failed" && <Ticks delivery={delivery} />}
              {replyTo && <ReplyQuote replyTo={replyTo} />}
              {/* The same renderer as a reply, so typed Markdown reads as meant; hard
                  breaks keep Enter as a new line. */}
              <div className={long ? "reveal" : undefined} data-shut={long && !expanded ? "" : undefined} style={long ? { opacity: 1 } : undefined}>
                <div
                  ref={bodyRef}
                  className={`chat-prose-flush${long && !expanded ? " [mask-image:linear-gradient(to_bottom,black_calc(100%_-_2lh),transparent)]" : ""}`}
                  style={long ? { minHeight: "6lh" } : undefined}
                >
                  <Markdown>{withHardBreaks(text || "…")}</Markdown>
                </div>
              </div>
              {long && (
                <Button
                  variant="ghost"
                  size="dense"
                  aria-expanded={expanded}
                  className="-ml-3 mt-1 text-bubble-foreground hover:bg-bubble-foreground/10"
                  onClick={(e) => {
                    setExpanded((v) => !v);
                    anchorDisclosure({ reason: "trigger-press", trigger: e.currentTarget });
                  }}
                >
                  {expanded ? tMsg("collapse") : tMsg("expand")}
                </Button>
              )}
            </Bubble>
            </div>
          )}
        </SwipeReply>
      </TurnActions>
      {onSwitchBranch && <BranchSwitcher index={siblingIndex} count={siblingCount} messageId={messageId} onSwitch={onSwitchBranch} disabled={actionsDisabled} />}
    </div>
  );
}

// --- Main component ---

interface ChatMessageProps {
  message: UIMessage;
  isStreaming?: boolean;
  /** The turn waits on its sandbox being built — a dim note under the running step. */
  sandboxPending?: boolean;
  chatId?: string;
  isAdmin?: boolean;
  /** Show the model's thinking — this person's choice or the admin default. */
  showReasoning?: boolean;
  /** The main conversation: no progress in it (Components: "progress lives in the
   *  branches panel and the branch header") — its runs of steps stay out of sight. */
  main?: boolean;
  /** Only on the latest reply — re-runs the same prompt. */
  onRegenerate?: () => void;
  onEdit?: (messageId: string, newText: string, refs: FileRef[]) => void;
  onSwitchBranch?: (messageId: string, direction: "prev" | "next") => void;
  onFork?: (messageId: string) => void;
  /** A turn is streaming: the actions render disabled rather than vanishing. */
  actionsDisabled?: boolean;
  /** Sends a message as the person — a manage card's confirm/undo. */
  onSend?: (text: string) => void;
  /** Reloads the history — a card whose request is no longer current calls it. */
  onReload?: () => void;
  /** False for a message already drawn as a queued ghost: no entrance. */
  enter?: boolean;
  /** Only on the latest reply: "continue" after a part-way stop. */
  onContinue?: (text: string) => void | Promise<boolean | void>;
  /** Only on the conversation's last row, with nothing of the person's on its way and
   *  the composer open: sends a quick reply the finished reply offers (quick-replies.ts). */
  onQuickReply?: (text: string) => void | Promise<boolean | void>;
  /** Messages sent INTO this reply that the server has not shown back yet. */
  pendingSteers?: { id: string; text: string; replyTo?: ReplyTo; refs?: FileRef[]; state: Delivery }[];
  /** A user row's delivery state (its ticks). */
  delivery?: Delivery;
  /** Starts a reply to this bubble in the composer. */
  onReply?: (replyTo: ReplyTo) => void;
  /** Sends a failed message again, under the same id. */
  onRetrySend?: (id: string) => void;
  /** Pinned to the bar under the header. */
  pinned?: boolean;
  /** The files this reply's tiles show that an earlier reply already showed, "\n"-joined (filesShownBefore). */
  updated?: string;
  /** Pins or unpins this message (its words and files name it in the bar). */
  onPin?: (m: { id: string; text: string; files?: { name: string }[] }, pinned: boolean) => void;
  /** A branch report right under the reply that started these branches: their line
   *  there already says how each ended, so the report does not draw it again. */
  repeatedBranches?: ReadonlySet<string>;
}

/** A compaction checkpoint (Carry "Довга розмова"): a "Раніше — коротко" pill that opens
 *  what the model now keeps in place of the turns above. */
function CompactionDivider({ summary, createdAt }: { summary: string; createdAt?: string | null }) {
  const t = useTranslations("chat.message");
  const locale = useLocale();
  const timeZone = useTimeZone();
  const anchorDisclosure = useDisclosureAnchor();
  const date = createdAt ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone }).format(new Date(createdAt)) : "";
  return (
    <Collapsible className="my-4 flex flex-col items-center px-4 md:px-6" onOpenChange={(_, d) => anchorDisclosure(d)}>
      <CollapsibleTrigger render={<Button variant="fill" size="dense" />} className="[&[data-panel-open]_svg]:rotate-180">
        {t("compacted")}
        <ChevronDown className="transition-transform" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 w-full">
        <Card className="px-5 py-4 text-meta text-muted-foreground">
          {date && <p className="mb-2 font-medium text-foreground">{t("compactedHeader", { date })}</p>}
          <div className="reasoning-prose"><Markdown>{summary}</Markdown></div>
          <p className="mt-2">{t("compactedKeeps")}</p>
        </Card>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A monitor run that deliberately said nothing: one muted line, the whole run folded
 *  behind it so "nothing new" can be audited. */
function QuietRow({ reason, children }: { reason: string; children: ReactNode }) {
  const t = useTranslations("chat.message");
  const anchorDisclosure = useDisclosureAnchor();
  return (
    <Collapsible className="animate-message-in" onOpenChange={(_, d) => anchorDisclosure(d)}>
      <CollapsibleTrigger
        aria-label={t("quiet.showRun")}
        className="mx-4 my-1 flex min-h-11 w-[calc(100%-2rem)] items-center gap-2 rounded-row text-left text-caption text-muted-foreground hover:text-foreground active:text-foreground md:mx-6 md:w-[calc(100%-3rem)]"
      >
        <BellOff className="size-4 shrink-0" aria-hidden />
        <span className="shrink-0">{t("quiet.title")}</span>
        <span className="min-w-0 flex-1 truncate">{reason}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A branch's opening task. The conversation's agent wrote it and it may quote what the
 *  agent read, so it is never drawn as the person's bubble: a quiet labelled paper card
 *  heading the branch (Case), with nothing to edit or fork; the header leads back. */
function BranchBrief({ message }: { message: UIMessage }) {
  const t = useTranslations("branches");
  const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
  return (
    <div className="animate-message-in px-4 pt-3 pb-1.5 md:px-6">
      <Card className="px-5 py-4 break-words">
        <p className="mb-1 text-caption font-medium text-muted-foreground">{t("brief")}</p>
        <div className="chat-prose chat-prose-flush text-ui text-foreground"><Markdown>{withHardBreaks(text)}</Markdown></div>
      </Card>
    </div>
  );
}

function ChatMessageImpl({ message, isStreaming, sandboxPending, chatId, isAdmin, showReasoning, main, onRegenerate, onEdit, onSwitchBranch, onFork, actionsDisabled, onSend, onReload, onContinue, onQuickReply, enter, pendingSteers, delivery, onReply, onRetrySend, pinned, onPin, updated }: ChatMessageProps) {
  const t = useTranslations("chat.message");
  const tErr = useTranslations("errors.llm");
  const tErrAdmin = useTranslations("errors.llmAdmin");
  const tDetails = useTranslations("chat.details");
  const isUser = message.role === "user";
  const metadata = message.metadata as
    | { createdAt?: string | null; platform?: string | null; taskStatus?: string | null; error?: string | null; errorDetail?: string | null; errorCategory?: string | null; errorOwned?: boolean | null; siblingIndex?: number; siblingCount?: number; regenerable?: boolean; attachedFiles?: { name: string; type: string }[]; durationMs?: number; reasoningMs?: number; runningMs?: number; model?: string; usage?: { input: number; output: number; cached: number; cacheWrite?: number; reasoning?: number; estimated?: boolean }; aux?: AuxRecord[]; llmCalls?: number; costUsd?: number; costSource?: "provider" | "catalog"; upstreamProvider?: string; hasGeneration?: boolean; touchedFiles?: string[]; citedSources?: { n: number; title: string; url: string }[]; compaction?: { summary: string; summarizedUpTo: string; tokensSaved?: number }; memoryWrites?: TurnWrite[]; steers?: { id: string; text: string; afterToolCallId: string | null; replyTo?: ReplyTo }[]; inbox?: { id: string; text: string; replyTo?: ReplyTo }[]; replyTo?: ReplyTo; wrapUp?: WrapUpReason }
    | undefined;

  const [createdAt] = useState(() => metadata?.createdAt ?? new Date().toISOString());
  // When the turn began, on this clock: the row's birth (task:start), or a running row's
  // age as the server measured it. The span `reasoningMs` measures starts there too.
  const [bornAt] = useState(() => Date.now() - (metadata?.runningMs ?? 0));
  const siblingIndex = metadata?.siblingIndex ?? 0;
  const siblingCount = metadata?.siblingCount ?? 1;
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // A quick reply on its way: the buttons hold (disabled) until the person's row lands.
  const [replying, setReplying] = useState(false);
  const longPress = useLongPress(() => { setMenuOpen(true); haptic("tap"); });
  // Lines written per file (`+N −M` under a text file's card). Above the user return:
  // hooks run on every path.
  const edits = useMemo(() => editStatsFromParts(message.parts.filter(isToolPart)), [message.parts]);
  // The plan from the latest `update_plan` call. `sawLive`: this row watched the turn
  // run, so its checklist (opened by a press) animates new rows and the current step.
  const plan = isUser ? null : latestPlan(message.parts as { type: string; toolName?: string; input?: unknown }[], !!isStreaming);
  const [sawLive, setSawLive] = useState(!!isStreaming);
  if (isStreaming && !sawLive) setSawLive(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const replyPart = useRef<number | null>(null);

  if (isUser) {
    const text = message.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    return (
      <UserBubble
        text={text}
        messageId={message.id}
        siblingIndex={siblingIndex}
        siblingCount={siblingCount}
        chatId={chatId}
        attachedFiles={metadata?.attachedFiles}
        onEdit={onEdit}
        onSwitchBranch={onSwitchBranch}
        onFork={onFork}
        actionsDisabled={actionsDisabled}
        enter={enter}
        replyTo={metadata?.replyTo}
        delivery={delivery}
        onReply={onReply}
        pinned={pinned}
        onPin={onPin}
      />
    );
  }

  // Assistant — consecutive parts grouped: answer text on its own, runs of reasoning +
  // tool calls merged into one rail.
  const parts = message.parts;
  type Group =
    | { kind: "text"; text: string }
    | { kind: "activity"; items: ActivityItem[] }
    | { kind: "manage"; output: unknown }
    | { kind: "branch"; branchId: string; title: string }
    | { kind: "approval"; part: ToolPart }
    | { kind: "ask"; part: ToolPart }
    | { kind: "steer"; id: string; text: string; replyTo?: ReplyTo; files?: FileRef[]; state: Delivery };
  const groups: Group[] = [];
  // What the person said WHILE this ran: their own bubble, in its place in the reply.
  // Read once the turn took it in; until then it waits at the tail.
  const pushSteer = (s: { id: string; text: string; replyTo?: ReplyTo; attachedFiles?: FileRef[]; refs?: FileRef[] }, state: Delivery = "read") => {
    groups.push({ kind: "steer", id: s.id, text: s.text, replyTo: s.replyTo, files: s.attachedFiles ?? s.refs, state });
  };
  // Where each steer landed, keyed by the part it goes AFTER (`-1`: before anything).
  // An anchor not on screen yet falls to the tail with the pending ones.
  const persistedSteers = metadata?.steers ?? [];
  const inbox = (metadata?.inbox ?? []).filter((p) => !persistedSteers.some((s) => s.id === p.id));
  const liveSteers = (pendingSteers ?? []).filter((p) => !persistedSteers.some((s) => s.id === p.id) && !inbox.some((s) => s.id === p.id));
  const steerAt = new Map<number, typeof persistedSteers>();
  const strandedSteers: typeof persistedSteers = [];
  for (const s of persistedSteers) {
    const at = s.afterToolCallId === null
      ? -1
      : parts.findIndex((p) => isToolPart(p) && (p as ToolPart).toolCallId === s.afterToolCallId);
    if (at === -1 && s.afterToolCallId !== null) { strandedSteers.push(s); continue; }
    const bucket = steerAt.get(at);
    if (bucket) bucket.push(s); else steerAt.set(at, [s]);
  }
  const listsWrites = !isStreaming && !!metadata?.memoryWrites?.length;
  // Only the words after the last step are the reply, and only once the turn is over
  // (replyTextFrom); the rest live in the typing line while it runs.
  const textFrom = replyTextFrom(parts, metadata?.taskStatus, !!isStreaming);
  // Every word, for the files the turn's text names (their tiles stay whatever is shown).
  const allText = parts.map((p) => (p.type === "text" ? withoutReplies(stripPseudoToolCalls(p.text, isKnownToolName)) : "")).filter((s) => s.trim()).join("\n\n");
  // The answers the reply's last words offer as buttons: only a finished turn's.
  let replies: string[] = [];
  // The files the turn made or changed, which its words may call by name (chips).
  // Shown words arrive with `touchedFiles` (the reload at the turn's end), so a name
  // is never drawn as text first and turned into a chip after.
  const turnFiles = chatId ? replyFiles(allText, metadata?.touchedFiles) : undefined;
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    // Flushed at the top of the next iteration: the card branches below `continue`.
    for (const s of steerAt.get(pi - 1) ?? []) pushSteer(s);
    if (isToolPart(part) && getToolName(part as ToolPart) === PLAN_TOOL) continue;
    // The user's one required action — always its own card.
    if (isToolPart(part) && isApprovalPart(part as ToolPart)) {
      groups.push({ kind: "approval", part: part as ToolPart });
      continue;
    }
    if (isToolPart(part) && isAskPart(part as ToolPart)) {
      groups.push({ kind: "ask", part: part as ToolPart });
      continue;
    }
    if (isToolPart(part) && getToolName(part as ToolPart) === "manage" && isManageCard((part as ToolPart).output)) {
      groups.push({ kind: "manage", output: (part as ToolPart).output });
      continue;
    }
    // A branch this turn started: its inline link, live, in place of the step.
    const branch = isToolPart(part) && getToolName(part as ToolPart) === "start_branch" ? (part as ToolPart).output as { branchId?: string; title?: string } | undefined : undefined;
    if (branch?.branchId) {
      groups.push({ kind: "branch", branchId: branch.branchId, title: branch.title ?? "" });
      continue;
    }
    if (part.type === "text") {
      if (pi < textFrom) continue;
      // A tool call the model wrote out as text instead of making — see pseudo-tool-call.ts.
      const split = splitReplies(stripPseudoToolCalls((part as { text: string }).text, isKnownToolName));
      const text = split.text;
      // The last words' line wins; an earlier one offered something since answered.
      if (text.trim() || split.replies.length) replies = metadata?.taskStatus === "completed" ? split.replies : [];
      // A bare "\n\n" between two tool calls is truthy and would split the rail.
      if (text.trim()) groups.push({ kind: "text", text });
    } else if (part.type === "reasoning") {
      const text = (part as { text: string }).text;
      // Hidden unless this person (or the admin, for everyone) turned it on — and
      // then the server sends none of it either (reasoning-visibility.ts).
      if (!showReasoning || !text) continue;
      const last = groups[groups.length - 1];
      const lastItem = last?.kind === "activity" ? last.items[last.items.length - 1] : undefined;
      // Continuing a thought: append as-is (a bare "\n\n" is its paragraph break).
      if (lastItem?.kind === "reasoning") { lastItem.text += text; continue; }
      // Opening one: only if something would actually display.
      if (!hasVisibleReasoning(text)) continue;
      if (last?.kind === "activity") last.items.push({ kind: "reasoning", text });
      else groups.push({ kind: "activity", items: [{ kind: "reasoning", text }] });
    } else if (isToolPart(part)) {
      // A write the turn's memory rows already list (one row per fact, with its undo)
      // is not listed a second time as a step.
      // Its place in the turn is kept (an empty run): the run's memory rows hang there.
      if (listsWrites && MEMORY_WRITE_TOOLS.has(getToolName(part as ToolPart))) {
        if (groups[groups.length - 1]?.kind !== "activity") groups.push({ kind: "activity", items: [] });
        continue;
      }
      const last = groups[groups.length - 1];
      if (last?.kind === "activity") last.items.push({ kind: "tool", part: part as ToolPart });
      else groups.push({ kind: "activity", items: [{ kind: "tool", part: part as ToolPart }] });
    }
  }
  for (const s of steerAt.get(parts.length - 1) ?? []) pushSteer(s);
  for (const s of strandedSteers) pushSteer(s);
  for (const s of inbox) pushSteer(s, "saved");
  for (const s of liveSteers) pushSteer(s, s.state);
  const lastTextIdx = groups.reduce((acc, g, i) => g.kind === "text" ? i : acc, -1);
  const lastIdx = groups.length - 1;
  // The run the turn's measured span belongs to: start → first words (`reasoningMs`), so
  // only a run with no words before it.
  const timedIdx = groups.findIndex((g) => g.kind === "activity" || g.kind === "text");
  const lastActivityIdx = groups.reduce((acc, g, i) => g.kind === "activity" ? i : acc, -1);
  // What the turn wrote to memory, once it is over — listed on the LAST rail.
  const memoryWrites = !isStreaming && metadata?.memoryWrites?.length ? metadata.memoryWrites : undefined;

  // Every numbered source the turn's searches produced, plus the persisted snapshot
  // (numbers are unique across the branch). The footer lists only the cited ones.
  const turnSources: NumberedSource[] = [];
  for (const part of parts) {
    if (!isToolPart(part)) continue;
    const s = sourcesFromOutput((part as ToolPart).output);
    if (s) turnSources.push(...s);
  }
  for (const s of metadata?.citedSources ?? []) {
    if (!turnSources.some((t) => t.n === s.n)) turnSources.push(s);
  }
  const cited = turnSources.length
    ? citedSources(groups.filter((g) => g.kind === "text").map((g) => g.text).join("\n"), turnSources)
    : [];
  const ordinals = new Map(groupByUrl(cited).map((r, i) => [r.source.url, i + 1]));

  // A turn that "completed" with nothing to read reads as a hang: same notice as a failure.
  const noReply =
    !isStreaming &&
    metadata?.taskStatus === "completed" &&
    !groups.some((g) => g.kind === "text" || g.kind === "ask" || g.kind === "approval" || g.kind === "manage" || g.kind === "branch");
  const failure = metadata?.taskStatus === "failed"
    ? metadata.errorCategory ?? ""
    : noReply ? (groups.length ? "no_reply_partial" : "no_reply") : null;

  // Still warming up: the panel's one "working…" row owns that state.
  if (groups.length === 0 && !plan && isStreaming && metadata?.taskStatus !== "failed") {
    return null;
  }

  const steps = parts.filter(isToolPart).length;
  // Cut off part-way: stopped by the person (or frozen at the click, not yet settled)
  // or failed mid-reply.
  const stoppedByYou = metadata?.taskStatus === "cancelled";
  const held = !isStreaming && (stoppedByYou || metadata?.taskStatus === "running" || metadata?.taskStatus === "failed");
  const copyText = groups.filter((g) => g.kind === "text").map((g) => g.text).join("\n\n").trim();
  // The reply as rendered, so a paste keeps its tables and lists. A document card holds
  // only its title in the transcript: such a reply is rendered off-screen for the copy.
  const copy = () => {
    const root = bodyRef.current;
    const rich = !root ? null : root.querySelector("[data-doc]") ? markdownCopy(copyText) : richCopy([...root.querySelectorAll("[data-copy]")]);
    void copyToClipboard(rich?.text || copyText, rich?.text ? rich.html : undefined);
  };
  const details: TurnDetails = { durationMs: metadata?.durationMs, model: metadata?.model, usage: metadata?.usage, aux: metadata?.aux, llmCalls: metadata?.llmCalls, costUsd: metadata?.costUsd, costSource: metadata?.costSource, upstreamProvider: metadata?.upstreamProvider, hasGeneration: metadata?.hasGeneration, messageId: message.id };
  // Reply to one bubble of the reply: its text, by its ordinal among the text bubbles.
  const texts = groups.flatMap((g) => (g.kind === "text" ? [g.text] : []));
  const textOrdinal = (gi: number) => groups.slice(0, gi).filter((g) => g.kind === "text").length;
  const replyToPart = () => {
    const part = replyPart.current != null && replyPart.current < texts.length ? replyPart.current : texts.length - 1;
    onReply?.({ messageId: message.id, part, quote: clampQuote(texts[part] ?? ""), from: "assistant" });
  };
  const items: ActionItem[] = [
    { key: "reply", icon: <Reply />, label: t("reply"), hidden: !onReply || !texts.length || !!isStreaming, onSelect: replyToPart },
    { key: "copy", icon: <Copy />, label: t("copy"), hidden: !copyText, onSelect: copy },
    { key: "pin", icon: pinned ? <PinOff /> : <Pin />, label: t(pinned ? "unpin" : "pin"), hidden: !onPin || !!isStreaming, onSelect: () => onPin?.({ id: message.id, text: copyText }, !pinned) },
    { key: "regenerate", icon: <RotateCcw />, label: t("regenerate"), hidden: !onRegenerate || metadata?.regenerable === false || metadata?.errorCategory === "project_deleted", disabled: actionsDisabled, onSelect: () => onRegenerate?.() },
    { key: "fork", icon: <GitBranch />, label: t("fork"), hidden: !onFork, disabled: actionsDisabled, onSelect: () => onFork?.(message.id) },
    { key: "details", icon: <Info />, label: tDetails("show"), hidden: !hasDetails(details), onSelect: () => setDetailsOpen(true) },
  ];

  // Messages the reply has not taken in yet stand under everything it says, its
  // stopped line and notices included: they become rows right after it, in place.
  let waitingFrom = groups.length;
  while (waitingFrom > 0 && groups[waitingFrom - 1].kind === "steer" && (groups[waitingFrom - 1] as { state: Delivery }).state !== "read") waitingFrom--;
  // Spaced exactly as a row of its own would be, so it stands still when the server
  // turns it into one, and nothing after it moves.
  const steerEl = (g: Extract<Group, { kind: "steer" }>, gi: number) => (
    // The row's width (cqw: its content box), not the reply's column: the person's side is the right edge.
    // Gaps as between rows: after the reply's words 12 + 12, after a bubble of theirs 6 + 12.
    <div key={g.id} data-steer-id={g.id} className={`flex w-[100cqw] flex-col items-end ${gi === 0 ? "mt-1.5" : groups[gi - 1].kind === "steer" ? "mt-3" : "mt-6"} ${gi === lastIdx ? "-mb-1.5" : "mb-1.5"}`}>
      <OwnBubble text={g.text} replyTo={g.replyTo} files={g.files} chatId={chatId} delivery={g.state} onRetry={onRetrySend ? () => onRetrySend(g.id) : undefined} />
    </div>
  );
  // The first group this reply draws (a run of steps a main hides is not drawn).
  const firstShown = groups.findIndex((g, gi) => g.kind === "steer" ? gi < waitingFrom
    : g.kind !== "activity" || !(((main && !showReasoning) || !g.items.length) && !(gi === lastActivityIdx && memoryWrites)));
  const body = (
    <CitationOrdinals.Provider value={ordinals}>
      {plan && <PlanTrace steps={plan} live={sawLive} />}
      {groups.map((g, gi) => {
        if (g.kind === "text") {
          const part = textOrdinal(gi);
          return (
            <div
              key={gi}
              data-scroll-anchor="text"
              data-reply-part={part}
              // The bubble a hover or a long-press is on is the one "Reply" answers.
              onPointerEnter={() => { replyPart.current = part; }}
              onPointerDown={() => { replyPart.current = part; }}
              className={`animate-message-in ${gi > 0 ? "mt-1.5" : ""}`}
            >
              {/* `touchedFiles` belongs to the whole turn, so it hangs off the LAST text. */}
              <SwipeReply disabled={!onReply || !!isStreaming} onReply={() => onReply?.({ messageId: message.id, part, quote: clampQuote(g.text), from: "assistant" })}>
              <TextContent
                text={g.text}
                isStreaming={isStreaming && gi === lastTextIdx}
                held={held && gi === lastTextIdx}
                chatId={chatId}
                touched={gi === lastTextIdx ? metadata?.touchedFiles : undefined}
                files={gi === lastTextIdx ? allText : undefined}
                names={turnFiles}
                editStats={gi === lastTextIdx ? edits : undefined}
                updated={gi === lastTextIdx && updated ? { paths: updated, at: createdAt } : undefined}
                tail={gi === lastTextIdx}
                sources={turnSources.length ? turnSources : undefined}
              />
              </SwipeReply>
            </div>
          );
        }
        if (g.kind === "steer") return gi < waitingFrom ? steerEl(g, gi) : null;
        if (g.kind === "approval") {
          if (isScheduleProposal(getToolName(g.part), g.part.input)) return <ScheduleCard key={gi} messageId={message.id} toolCallId={g.part.toolCallId} input={g.part.input} state={g.part.state} approval={g.part.approval} output={g.part.output} onReload={onReload} />;
          return <ApprovalCard key={gi} messageId={message.id} toolCallId={g.part.toolCallId} toolName={getToolName(g.part)} input={g.part.input} state={g.part.state} approval={g.part.approval} output={g.part.output} errorText={g.part.errorText} onSend={onSend} onReload={onReload} />;
        }
        if (g.kind === "ask") {
          // `elicit:` marks a block-and-poll MCP elicitation: the answer goes to the row writer.
          const kind = g.part.toolCallId?.startsWith("elicit:") ? "elicitation" : "ask";
          const stopped = metadata?.taskStatus === "failed" && gi === groups.length - 1;
          return <AskCard key={gi} messageId={message.id} toolCallId={g.part.toolCallId} form={g.part.askForm!} value={g.part.askValue} state={g.part.state} kind={kind} stopped={stopped} onReload={onReload} />;
        }
        if (g.kind === "manage") return <ManageCard key={gi} output={g.output} onSend={onSend} chatId={chatId} />;
        // Nothing of the reply drawn above it: it hangs from the person's message instead.
        // The row's width (cqw), as a steer's: the person's side is the row's right edge.
        if (g.kind === "branch") return !plan && gi === firstShown
          ? <div key={gi} className="flex w-[100cqw] justify-end"><BranchCard branchId={g.branchId} title={g.title} live={isStreaming} fromOwn /></div>
          : <BranchCard key={gi} branchId={g.branchId} title={g.title} live={isStreaming} />;
        // In the main conversation a run of steps is not shown — unless the person asked
        // to see the thinking, or it carries what the turn saved to memory, whose undo
        // must stay in sight.
        if (((main && !showReasoning) || !g.items.length) && !(gi === lastActivityIdx && memoryWrites)) return null;
        return (
          <div key={gi} data-scroll-anchor="activity" className={gi > 0 ? "mt-1.5" : ""}>
            <ActivityGroup
              items={g.items}
              isStreaming={isStreaming && gi === lastIdx}
              // Only the run before the first words gets a duration; later runs show
              // their own count.
              timing={gi === timedIdx ? { measuredMs: metadata?.reasoningMs, startedAt: bornAt } : undefined}
              writes={gi === lastActivityIdx ? memoryWrites : undefined}
              chatId={chatId}
              isAdmin={isAdmin}
              sandboxPending={sandboxPending}
            />
          </div>
        );
      })}
      {/* Not for a row still running: its words are on their way with the reload. */}
      {!isStreaming && failure == null && groups.length === 0 && metadata?.taskStatus !== "running" && (
        <span className="text-meta text-muted-foreground">{stoppedByYou ? t("cancelled") : "…"}</span>
      )}
      {/* No words shown (stopped, or ended on a card): the turn's files still stand. */}
      {chatId && !isStreaming && lastTextIdx < 0 && metadata?.taskStatus !== "running" && <ReplyFiles text={allText} chatId={chatId} touched={metadata?.touchedFiles} stats={edits} updated={updated ? { paths: updated, at: createdAt } : undefined} />}
      {cited.length > 0 && !isStreaming && <CitedSourcesFooter list={cited} />}
      {/* Drawn with the words they belong to (both wait for the turn's end), and only
          while this is the last row: the person's next message takes them away. */}
      {onQuickReply && !isStreaming && replies.length > 0 && lastIdx === lastTextIdx && (
        <div role="group" aria-label={t("quickReplies")} className="mt-3 flex flex-wrap gap-2">
          {replies.map((r) => (
            <Button
              key={r}
              variant="fill"
              size="dense"
              className="max-w-full"
              disabled={replying}
              onClick={() => {
                setReplying(true);
                void Promise.resolve(onQuickReply(r)).then((ok) => { if (ok === false) setReplying(false); }, () => setReplying(false));
              }}
            >
              <span className="truncate">{r}</span>
            </Button>
          ))}
        </div>
      )}
      {failure != null && (
        <ErrorNotice
          message={
            failure && LOCALIZED_ERROR_CATEGORIES.has(failure)
              ? isAdmin && tErrAdmin.has(failure) ? tErrAdmin(failure) : tErr(failure)
              : metadata?.error || t("genericError")
          }
          detail={metadata?.errorDetail || undefined}
          isAdmin={isAdmin}
          ownsResource={metadata?.errorOwned ?? undefined}
          // The reply stops mid-way but stands: carry on, never regenerate over it.
          partial={PARTIAL_ERROR_CATEGORIES.has(failure)}
          // A deleted project: nothing to redo.
          calm={failure === "project_deleted"}
          step={steps}
          branchId={main ? undefined : chatId}
          onContinue={onContinue}
          onRetry={metadata?.regenerable === false ? undefined : onRegenerate}
        />
      )}
      {/* Written with its tools withdrawn (out of steps, time or tool output): the same
          part-way notice and Continue, the limit behind the admin details. */}
      {failure == null && !isStreaming && metadata?.wrapUp && (
        <ErrorNotice message={t("wrapUp")} detail={t(`wrapUpDetail.${metadata.wrapUp}`)} isAdmin={isAdmin} partial onContinue={onContinue} />
      )}
      {/* Memory written with no rail to list it on still owes the visible half. */}
      {memoryWrites && lastActivityIdx < 0 && (
        <div className="mt-1.5"><ActivityGroup items={[]} writes={memoryWrites} chatId={chatId} /></div>
      )}
      {/* A reply the person stopped says so, quietly, under whatever it got to say — in
          the 24px gap that already follows a reply (to the next row, or to a message of
          theirs still waiting below), taking no height: it appears at the click and
          stays through the settle, and nothing under it moves either time. */}
      {!isStreaming && failure == null && stoppedByYou && groups.length > 0 && (
        <div className="relative h-0">
          <span className="absolute top-1 left-1 whitespace-nowrap text-meta leading-4 text-muted-foreground">{t("cancelled")}</span>
        </div>
      )}
      {groups.map((g, gi) => (gi >= waitingFrom && g.kind === "steer" ? steerEl(g, gi) : null))}
    </CitationOrdinals.Provider>
  );

  return (
    // `--table-bleed`: this row's own padding, which a table's scroll strip pulls out by
    // on a phone so it runs edge to edge.
    <div className="group/msg @container px-4 pt-1.5 pb-3 md:px-6 [--table-bleed:1rem] md:[--table-bleed:0px] pointer-coarse:select-none [-webkit-touch-callout:none]" {...(isStreaming ? {} : longPress)}>
      <TurnActions
        items={isStreaming ? [] : items}
        label={t("actions")}
        open={menuOpen && !isStreaming}
        onOpenChange={setMenuOpen}
        side="start"
        extra={!isStreaming && onSwitchBranch && <BranchSwitcher index={siblingIndex} count={siblingCount} messageId={message.id} onSwitch={onSwitchBranch} disabled={actionsDisabled} />}
      >
        <div ref={bodyRef} className="flex w-full min-w-0 flex-col">{body}</div>
      </TurnActions>
      {!isStreaming && hasDetails(details) && (
        <MessageDetails open={detailsOpen} onOpenChange={setDetailsOpen} details={details} createdAt={createdAt} isAdmin={isAdmin} steps={steps} viaTelegram={metadata?.platform === "telegram"} />
      )}
    </div>
  );
}

/** A stopped branch the person no longer wants: archived, the way the branch's own menu
 *  archives it, and they go back to the conversation — with "Повернути" on the toast,
 *  so a mis-press costs nothing (Undo over confirm, as the mockups do for anything that
 *  can be taken back). Links to it then read "скасовано", quietly. Mounted only under a
 *  branch list. */
function CancelBranch({ branchId }: { branchId: string }) {
  const t = useTranslations("chat.tool");
  const router = useRouter();
  const list = useBranchListIfAny();
  const [busy, setBusy] = useState(false);
  const archive = (archived: boolean) =>
    fetch(`/api/chats/${branchId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived }) }).then((r) => r.ok, () => false);
  const cancel = async () => {
    setBusy(true);
    const ok = await archive(true);
    setBusy(false);
    if (!ok) return void toast.error(t("cancelBranchFailed"));
    list?.reload();
    toast(t("branchCancelledToast"), {
      duration: 8000,
      action: { label: t("branchRestore"), onClick: () => void archive(false).then((back) => { list?.reload(); if (back) router.push(`/chat/${branchId}`); }) },
    });
    // Back to where the branch lives: its project's conversation, else the main one.
    const chat = await fetch(`/api/chats/${branchId}`).then((r) => (r.ok ? (r.json() as Promise<{ projectId: string | null }>) : null)).catch(() => null);
    router.push(chat?.projectId ? `/projects/${chat.projectId}` : "/");
  };
  return <Button variant="fill" disabled={busy} onClick={cancel}>{t("cancelBranch")}</Button>;
}

/** The branches a report notice is about, each with the state it reported, as the
 *  server recorded them. A notice written before `branches` was recorded still gets its
 *  (unlinked) titles from its own "Branch \"<title>\" finished|failed." lines — never
 *  from a line inside a branch's fenced summary, which is the branch's text, not ours. */
export function reportedBranches(message: UIMessage, branches?: { id: string; title: string; state?: "done" | "failed" }[]): { id?: string; title: string; state?: "done" | "failed" }[] {
  if (branches?.length) return branches;
  const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("").replace(/^(`{3,})$[\s\S]*?^\1$/gm, "");
  return [...text.matchAll(/^Branch ("(?:[^"\\]|\\.)*") (finished|failed)\./gm)].flatMap((m) => {
    try {
      const title = JSON.parse(m[1]) as string;
      return title ? [{ title, state: m[2] === "failed" ? ("failed" as const) : ("done" as const) }] : [];
    } catch {
      return [];
    }
  });
}

// Memoized: a keystroke or another message's token does not re-render the history.
// Rows of a different kind branch here, in the hook-free wrapper.
export const ChatMessage = memo(function ChatMessage(props: ChatMessageProps) {
  const rowMeta = props.message.metadata as { compaction?: { summary: string }; quiet?: { reason: string }; jobNotice?: MessageMeta["jobNotice"]; platform?: string; createdAt?: string | null; automation?: { id: string; title: string; via?: string } } | undefined;
  if (rowMeta?.compaction) return <CompactionDivider summary={rowMeta.compaction.summary} createdAt={rowMeta.createdAt} />;
  // A branch's report: never the notice itself, only the line into each branch, right
  // above the agent's reply that relays it (Main: "◌ Звіт за листопад ›" over its bubble).
  const reported = rowMeta?.jobNotice?.outcome === "branch" ? reportedBranches(props.message, rowMeta.jobNotice.branches).filter((b) => !b.id || !props.repeatedBranches?.has(b.id)) : [];
  if (reported.length) {
    return (
      <div className="px-4 pt-1.5 md:px-6">
        {reported.map((b, i) => <BranchCard key={b.id ?? i} branchId={b.id} title={b.title} state={b.state} />)}
      </div>
    );
  }
  // Capka's own notice turns (a job or branch that ended) are user-role rows so the agent
  // can answer them, but nobody said them. Known by where the server put them, never by
  // their text: a person who types the same words still sees their message.
  if (rowMeta?.jobNotice || rowMeta?.platform === "job") return null;
  if (rowMeta?.platform === "branch" && props.message.role === "user") return <BranchBrief message={props.message} />;
  if (rowMeta?.platform === "automation" && props.message.role === "user" && rowMeta.automation) return <RunHeader automation={rowMeta.automation} createdAt={rowMeta.createdAt} />;
  if (rowMeta?.quiet) {
    return (
      <QuietRow reason={rowMeta.quiet.reason}>
        <ChatMessageImpl {...props} />
      </QuietRow>
    );
  }
  return <ChatMessageImpl {...props} />;
});
