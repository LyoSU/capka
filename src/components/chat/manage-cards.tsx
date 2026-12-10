import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type LucideIcon, Check, Undo2, AlertTriangle, SlidersHorizontal, ShieldQuestion, ExternalLink, Stethoscope, Plug, Trash2, Power, Loader2, RefreshCw, ArrowUpRight, ArrowRight, ArrowDown, FilePen, FolderPlus } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { haptic } from "@/lib/haptics";
import { FOLDER_MAX_FILES, FOLDER_MAX_TOTAL_MB } from "@/lib/folder-bridge/filter";
import { formatSize } from "@/lib/constants";
import type { StepTranslator } from "@/lib/chat/steps";
import { INTERRUPTED_TOOL_RESULT, UNDECIDED_APPROVAL_REASON } from "@/lib/chat/tool-results";
import { describeCall, hasReadable, toolVerb, REDRAFT_APPROVAL_REASON, type ReadableCall } from "@/lib/governance/describe";

type RequiredAction = { kind: string; url?: string; label: string; description?: string };

/** The subset of a `manage` tool result the chat renders as a card. Kept loose
 *  (all optional) because it arrives as opaque tool output. */
type ManageOutput = {
  status?: string;
  render?: string;
  summary?: string;
  code?: string;
  /** Why a NOT_RUN result never ran (NotRunReason). */
  reason?: string;
  /** Opaque handle to a server-staged change (confirm). Applying it needs the
   *  session/callback — the model never holds anything replayable. */
  pendingId?: string;
  preview?: { title: string; before: string; after: string; impact?: string; details?: string; body?: string; items?: string[] };
  action?: RequiredAction;
  data?: {
    title?: string;
    controlId?: string;
    before?: string;
    after?: string;
    // choice (enum chip picker)
    value?: string;
    options?: { value: string; label: string }[];
    undoPendingId?: string;
    /** Refresh the route after apply/undo (e.g. a locale change takes effect now). */
    reload?: boolean;
    // collection
    collectionId?: string;
    items?: { id: string; title: string; subtitle?: string; enabled?: boolean; status?: string; owned?: boolean }[];
    /** The full settings page that manages this collection (quiet "Open in settings" link). */
    settingsPath?: string;
    // resource
    op?: "added" | "removed" | "enabled" | "disabled" | "editing";
    itemTitle?: string;
    action?: RequiredAction;
    // debug
    state?: string;
    detail?: string;
    hint?: string;
  };
};

const CARD_RENDERS = new Set(["confirm", "choice", "action_required"]);

/** A `manage` result becomes a prominent card only when the user must still ACT on
 *  it — a confirmation, a chip picker, or an OAuth/open-url hand-off. Everything the
 *  agent merely *did* (an applied setting, an enable/disable, a healthy diagnostic)
 *  and every internal read (a value, the registry list, a collection's items) drops
 *  to the quiet activity rail, where it reads as a one-line step (see
 *  `manageStepLabel`). Two results carry an action even though their render isn't in
 *  the always-card set, so they stay cards: a `setting` change that must refresh the
 *  route (a locale switch), and a `resource`/`debug` with a sign-in button attached. */
export function isManageCard(output: unknown): boolean {
  const o = output as ManageOutput | null;
  const r = o?.render;
  if (!r) return false;
  if (CARD_RENDERS.has(r)) return true;
  if (r === "setting") return !!o!.data?.reload; // a locale switch needs the visible card + route refresh
  if (r === "resource" || r === "debug") return !!o!.data?.action; // keep only when a sign-in button rides along
  return false;
}

/** A demoted `manage` result rendered as a quiet one-line rail step. Mutations and
 *  single-value reads carry their own localized `summary` ("Enabled X", "Language:
 *  Ukrainian"); a whole-collection read is named by its domain (Connectors/Skills/…)
 *  so it doesn't collapse into the generic "settings" step. `list`/`capabilities`
 *  are genuinely cross-domain overviews and fall back to the generic read label. */
export function manageStepLabel(output: unknown, t: StepTranslator): string | null {
  const o = output as ManageOutput | null;
  switch (o?.render) {
    case "setting":
    case "debug":
    case "value":
      return o.summary ?? null;
    case "resource":
      // `editing` (skill checked out) summarises as a long model instruction — show
      // just the item name; the rest are short localized lines ("Enabled X").
      return o.data?.op === "editing" ? (o.data.itemTitle ?? null) : (o.summary ?? null);
    case "collection":
      // Name the domain read (e.g. "Reviewed connectors"). The server `summary`
      // carries a model-facing "(you can add here)" hint, so use the clean title.
      return o.data?.title ? t("reviewedNamed", { name: o.data.title }) : null;
    default:
      return null;
  }
}

/** Consume a staged pending id via the session-authed endpoint — the ONLY path a
 *  confirm-gated change (or an undo) applies. Returns the resulting manage result. */
async function consumePending(pendingId: string): Promise<ManageOutput> {
  const res = await fetch("/api/manage/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pendingId }),
  });
  return (await res.json()) as ManageOutput;
}

/** OAuth / open-url handoff — the agent can't click, so the user does. For an
 *  OAuth sign-in we open a POPUP and wait for the callback page to postMessage
 *  back (see the oauth callback route) — then close it and re-check, so the user
 *  never leaves the chat. If the popup is blocked we fall back to a full-page
 *  navigation (the callback redirects instead). `open_url` stays a plain link. */
function ConnectLink({ action, onConnected }: { action: RequiredAction; onConnected?: () => void }) {
  const onClick = (e: React.MouseEvent) => {
    if (action.kind !== "oauth" || !action.url) return; // open_url: let the anchor navigate normally
    e.preventDefault();
    const popup = window.open(action.url, "capka-oauth", "popup,width=520,height=680");
    if (!popup) { window.location.href = action.url; return; } // blocked → full navigation
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if ((ev.data as { type?: string } | null)?.type !== "capka:oauth") return;
      window.removeEventListener("message", onMsg);
      try { popup.close(); } catch { /* already closed */ }
      onConnected?.();
    };
    window.addEventListener("message", onMsg);
  };
  return (
    <a
      href={action.url}
      onClick={onClick}
      className={`${buttonVariants({ size: "default" })} self-start`}
    >
      <Plug />
      {action.label}
    </a>
  );
}

/** The agent asked the user to pick a folder from their own computer — only the
 *  browser can open that picker. Opens it, creates the folder row, and runs a
 *  first sync (all in the bridge). Needs the chatId to key the sandbox side. */
function PickFolderButton({ chatId, action, onPicked }: { chatId?: string; action: RequiredAction; onPicked?: (name: string) => void }) {
  const t = useTranslations("chat.folders");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!chatId) return null;
  const onClick = async () => {
    setBusy(true);
    setErr("");
    try {
      const { pickAndCreate } = await import("@/lib/folder-bridge/bridge");
      const { chatTarget } = await import("@/lib/workspace-target");
      const folder = await pickAndCreate(chatTarget(chatId));
      if (folder) {
        // The composer's folder sync lists folders on mount only — tell it this one exists.
        window.dispatchEvent(new Event("folders:changed"));
        onPicked?.(folder.name);
      }
    } catch (e) {
      // The bridge's errors are English and technical — the same localized lines the
      // composer menu shows for the same picker, never the raw message. A folder whose
      // row exists is attached: once the composer lists it, the next turn's sync retries it.
      if (e instanceof Error && e.name === "FolderTooLargeError") {
        const m = e as Error & { count?: number; bytes?: number };
        setErr(t("tooLarge", { count: m.count ?? 0, size: formatSize(m.bytes ?? 0), maxFiles: FOLDER_MAX_FILES, maxMb: FOLDER_MAX_TOTAL_MB }));
      } else if (e instanceof Error && "attached" in e) {
        window.dispatchEvent(new Event("folders:changed"));
        setErr(t("syncFailed"));
      } else setErr(t("attachFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <Button onClick={onClick} disabled={busy}>
        {busy ? <Loader2 className="animate-spin" /> : <FolderPlus />}
        {action.label}
      </Button>
      {err && <div className="mt-1.5 text-caption text-state-err">{err}</div>}
    </div>
  );
}

const OP_ICON = { added: Plug, removed: Trash2, enabled: Power, disabled: Power, editing: FilePen } as const;

/** Quiet client-side link from a chat card to the full settings page that manages
 *  the same thing — the card is a summary; the page is the richer UI (#12). */
function SettingsLink({ href, t }: { href: string; t: T }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-control items-center gap-1 self-start text-meta text-muted-foreground transition-colors hover:text-foreground"
    >
      {t("openInSettings")}
      <ArrowUpRight className="size-4" />
    </Link>
  );
}

/** "-" / "—" / empty: a side of the change that has no value (a first-time set, a removal). */
const blank = (v: string) => /^\s*[-–—]?\s*$/.test(v);

/** before → after as the mockup's proposal (Main, "Пропозиція"): the old value as a
 *  struck-out chip, an arrow, the new one as a blue chip. A side with no value is
 *  left out, so a first-time set doesn't read as "nothing → x" and a removal is the
 *  struck item alone. Short values sit on one line; longer ones stack, the arrow
 *  pointing down, and stop at three lines (the full text rides in `body`). */
function Diff({ before, after }: { before: string; after: string }) {
  const chip = "line-clamp-3 max-w-full whitespace-pre-line break-words rounded-inner px-3 py-1.5 text-body";
  const old = !blank(before) && before !== after;
  const stack = old && before.length + after.length > 36;
  const Arrow = stack ? ArrowDown : ArrowRight;
  return (
    <div className={stack ? "flex flex-col items-start gap-1.5" : "flex flex-wrap items-center gap-2.5"}>
      {old && <del className={`${chip} bg-fill text-muted-foreground`}>{before}</del>}
      {old && !blank(after) && <Arrow aria-hidden className={`size-5 shrink-0 text-state-work ${stack ? "ml-3" : ""}`} />}
      {!blank(after) && <ins className={`${chip} bg-state-work-surface font-medium text-state-work no-underline`}>{after}</ins>}
    </div>
  );
}

/** The paper every card here sits on (Components: "Погодження"). */
function CardShell({ children }: { children: React.ReactNode }) {
  return <Card data-edge="" className="animate-blur-rise my-2 flex w-md max-w-full flex-col gap-3 p-4">{children}</Card>;
}

/** The card's head as in the mockup: a tinted icon tile and the subject in bold.
 *  Blue while it waits for the person, quiet once settled. */
function Head({ icon: Icon, title, live }: { icon: LucideIcon; title: React.ReactNode; live?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-inner ${live ? "bg-state-work-surface text-state-work" : "bg-fill text-muted-foreground"}`}>
        <Icon className="size-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 break-words text-ui font-semibold text-foreground">{title}</span>
    </div>
  );
}

/** Everything a preview carries besides the head: the change, the set it installs,
 *  what it is, its full text behind a fold, and its knock-on effect. */
function PreviewBody({ p, t }: { p: Preview; t: T }) {
  return (
    <>
      <Diff before={p.before} after={p.after} />
      {/* The full SET being approved (e.g. every skill a repo would install) — so a
          bulk install is never confirmed as an opaque "add repo". */}
      {p.items && p.items.length > 0 && (
        <ul className="space-y-1 text-meta text-muted-foreground">
          {p.items.map((it) => (
            <li key={it} className="flex items-center gap-2">
              <span className="size-1 shrink-0 rounded-full bg-muted-foreground/50" aria-hidden />
              {it}
            </li>
          ))}
        </ul>
      )}
      {p.details && <div className="text-meta text-muted-foreground">{p.details}</div>}
      {/* What the user is actually approving — the full text (a SKILL.md, long
          standing instructions), collapsed — so it is never confirmed blind. */}
      {p.body && (
        <details className="text-meta">
          <summary className="flex min-h-control cursor-pointer items-center text-muted-foreground hover:text-foreground">{t("viewInstructions")}</summary>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-inner bg-fill p-3 font-sans text-meta text-muted-foreground">{p.body}</pre>
        </details>
      )}
      {p.impact && (
        <div className="flex items-start gap-2 rounded-row bg-state-need-surface p-3 text-meta text-state-need">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{p.impact}</span>
        </div>
      )}
    </>
  );
}

type T = ReturnType<typeof useTranslations>;

/** A terminal one-line footer (applied / reverted / expired / cancelled / error)
 *  the confirm & setting cards collapse to after the user acts. */
function Outcome({ kind, text }: { kind: "done" | "expired" | "cancelled" | "error"; text: string }) {
  const tone =
    kind === "done" ? "text-state-done"
    : kind === "error" ? "text-state-err"
    : "text-muted-foreground";
  const Icon = kind === "done" ? Check : kind === "error" ? AlertTriangle : Undo2;
  return (
    <div className={`flex items-center gap-1.5 text-meta ${tone}`}>
      <Icon className="size-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

function Working({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />{text}
    </div>
  );
}

/** Staged change awaiting the USER's confirmation. Confirm/Cancel act via the
 *  session-authed endpoint (never the model), then the card collapses to its
 *  outcome — so a button can't be clicked twice and a stale card reads clearly. */
function ConfirmCard({ o, t, onSend, chatId }: { o: ManageOutput; t: T; onSend?: (text: string) => void; chatId?: string }) {
  // Start "checking": on mount we ask the server whether this pending is still
  // open, so a RELOADED card shows "confirmed"/"expired" instead of live buttons
  // for a change that already happened (React state doesn't survive a reload).
  const [phase, setPhase] = useState<"checking" | "idle" | "applying" | "done" | "expired" | "cancelled" | "error">(
    o.pendingId ? "checking" : "idle",
  );
  const [errText, setErrText] = useState("");
  // A follow-up the apply result carries (e.g. an OAuth sign-in for a just-added
  // connector) — surfaced right in this card so the user doesn't have to ask again.
  const [followUp, setFollowUp] = useState<RequiredAction | null>(null);

  useEffect(() => {
    if (!o.pendingId) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/manage/confirm?pendingId=${encodeURIComponent(o.pendingId!)}`);
        const { status } = (await res.json()) as { status: "open" | "applied" | "expired" | "gone" };
        if (!alive) return;
        // "gone" = the user cancelled it (or it was cleaned up) — show "cancelled",
        // not "expired", so a declined change reads correctly after a reload.
        setPhase(status === "open" ? "idle" : status === "applied" ? "done" : status === "gone" ? "cancelled" : "expired");
      } catch {
        if (alive) setPhase("idle"); // fall back to buttons; a click will resolve it
      }
    })();
    return () => { alive = false; };
  }, [o.pendingId]);

  const confirm = async () => {
    if (!o.pendingId || phase !== "idle") return;
    setPhase("applying");
    haptic("tap"); // press acknowledgement — NOT success; the server hasn't applied it yet
    try {
      const r = await consumePending(o.pendingId);
      if (r.status === "ok") { haptic("success"); setFollowUp(r.data?.action ?? r.action ?? null); setPhase("done"); }
      else if (r.code === "confirm_expired") setPhase("expired");
      else { haptic("error"); setErrText(r.summary || t("applyError")); setPhase("error"); }
    } catch {
      haptic("error");
      setErrText(t("applyError"));
      setPhase("error");
    }
  };

  // Cancel must DROP the staged pending on the server, not just hide the buttons —
  // otherwise a reload re-offers Confirm for a change the user already declined.
  const cancel = async () => {
    if (!o.pendingId || phase !== "idle") return;
    setPhase("cancelled");
    haptic("tap");
    await fetch(`/api/manage/confirm?pendingId=${encodeURIComponent(o.pendingId)}`, { method: "DELETE" }).catch(() => {});
  };

  return (
    <CardShell>
      <Head icon={SlidersHorizontal} title={o.preview!.title} live={phase === "idle" || phase === "checking"} />
      <PreviewBody p={o.preview!} t={t} />
      {phase === "idle" && (
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <Button variant="fill" onClick={cancel}>{t("cancel")}</Button>
          <Button onClick={confirm}>{t("apply")}</Button>
        </div>
      )}
      {phase === "applying" && <Working text={t("applying")} />}
      {phase === "done" && <Outcome kind="done" text={t("confirmed")} />}
      {/* e.g. "Connect" after adding an OAuth connector, or "Choose a folder"
          after attaching a PC folder — resolved without leaving chat. */}
      {phase === "done" && followUp && (
        followUp.kind === "pick_folder"
          ? <PickFolderButton chatId={chatId} action={followUp} onPicked={onSend ? (name) => onSend(t("folderPicked", { name })) : undefined} />
          : <ConnectLink action={followUp} onConnected={onSend ? () => onSend(t("signedIn")) : undefined} />
      )}
      {phase === "expired" && <Outcome kind="expired" text={t("expired")} />}
      {phase === "cancelled" && <Outcome kind="cancelled" text={t("cancelled")} />}
      {phase === "error" && <Outcome kind="error" text={errText} />}
    </CardShell>
  );
}

type Preview = { title: string; before: string; after: string; impact?: string; details?: string; body?: string; items?: string[] };

/**
 * Native human-in-the-loop approval for a suspended `manage` tool call. Unlike the
 * old ConfirmCard (which drove a staged pending id), this card is a renderer of the
 * tool part's own approval state — Approve/Reject POST a decision that RESUMES the
 * agent turn (it re-runs the tool and finishes, or acknowledges the denial), and
 * the resolved state arrives back as a normal part update. While awaiting, it
 * fetches the before→after preview from the call's input (the same rich data the
 * confirm card showed, incl. a connector's live tool-count probe). The composer is
 * blocked meanwhile (see useBackgroundChat.awaitingApproval), so this is the one
 * next action — no "press confirm" prose, no stale card.
 */
/** The raw arguments of a gated call, behind a fold. Serialized only once the
 *  fold is opened: a model can hand a tool megabytes of arguments, and mounting
 *  them inside a closed <details> still builds (and re-builds on every render)
 *  the whole DOM string. */
function GatedArgsFold({ input, label }: { input: unknown; label: string }) {
  const [open, setOpen] = useState(false);
  const args = useMemo(() => {
    if (!open) return "";
    try {
      const s = JSON.stringify(input, null, 2) ?? "";
      return s === "{}" ? "" : s;
    } catch { return ""; }
  }, [open, input]);
  // Cheap emptiness probe, so an argument-less call gets no dead fold.
  if (input == null || (typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 0)) return null;
  return (
    <details className="text-meta" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="flex min-h-control cursor-pointer items-center text-muted-foreground hover:text-foreground">{label}</summary>
      {open && args && (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-inner bg-fill p-3 text-caption text-muted-foreground">{args}</pre>
      )}
    </details>
  );
}

/** The human label of a gated (governance-"ask") tool call: a connector's tool
 *  reads "server: tool", a skill reads as its own name — mirrors the label the
 *  runner builds for the Telegram side of the same card. */
function gatedToolLabel(toolName: string, input: unknown): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return `${mcp[1]}: ${mcp[2]}`;
  if (toolName === "skill" && input && typeof input === "object" && typeof (input as { name?: unknown }).name === "string") {
    return (input as { name: string }).name;
  }
  return toolName;
}

/** The content a call carries, laid out the way a person reads a message: who it
 *  goes to, the subject, the text itself, when, and attachments by name. Everything
 *  else the call would send stays under "Details" (GatedArgsFold over `rest`). */
function CallContent({ c }: { c: ReadableCall }) {
  const ta = useTranslations("chat.approval");
  const [all, setAll] = useState(false);
  // Long text folds behind "Show all" — never cut off silently.
  const long = !!c.body && (c.body.length > 420 || c.body.split("\n").length > 7);
  const rows: [string, string][] = [];
  if (c.to.length) rows.push([ta("field.to"), c.to.join(", ")]);
  if (c.cc.length) rows.push([ta("field.cc"), c.cc.join(", ")]);
  if (c.bcc.length) rows.push([ta("field.bcc"), c.bcc.join(", ")]);
  if (c.where) rows.push([ta("field.where"), c.where]);
  if (c.subject) rows.push([ta("field.subject"), c.subject]);
  if (c.start || c.end) rows.push([ta("field.when"), [c.start, c.end].filter(Boolean).join(" – ")]);
  return (
    <div className="flex flex-col gap-2 rounded-inner bg-fill p-3 text-meta">
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.body && (
        <div>
          <div className={`whitespace-pre-wrap break-words text-foreground ${long && !all ? "line-clamp-6" : ""}`}>{c.body}</div>
          {long && (
            <button type="button" onClick={() => setAll((v) => !v)} className="flex min-h-11 items-center text-muted-foreground hover:text-foreground">
              {all ? ta("showLess") : ta("showAll")}
            </button>
          )}
        </div>
      )}
      {c.attachments.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">{ta("field.attachments")}</span>
          {c.attachments.map((a, i) => <span key={`${a}-${i}`} className="max-w-full break-all rounded-full bg-card px-3 py-1 text-caption text-foreground">{a}</span>)}
        </div>
      )}
    </div>
  );
}

/** How a card reads the reply to a decision it posted (`/api/manage/approve`,
 *  `/api/ask/answer`): whether it `landed` (the turn runs on — success feedback),
 *  whether the buttons come back (`retry`: nothing was kept), and which refusal or
 *  outcome to say. A 429 is the spending limit or the flood guard; "busy" is the
 *  chat finishing another turn; "failed" was kept, but its turn could not continue.
 *  "gone" is final: the request is no longer current (the chat moved past it, a
 *  branch was switched, or it was settled elsewhere), so no tap can help — the card
 *  says so and reloads the chat to show how it really ended. Anything else — an
 *  outcome this build does not know, a server error — is no success: the buttons
 *  come back, and the turn's own reload settles the card. */
export function readDecisionReply(
  status: number,
  body: { ok?: boolean; code?: string; outcome?: string },
): { landed: boolean; retry: boolean; note: "budgetReached" | "rateLimited" | "busy" | "stopped" | "gone" | null } {
  if (status === 429) return { landed: false, retry: true, note: body.code === "BUDGET_EXCEEDED" ? "budgetReached" : "rateLimited" };
  if (status >= 200 && status < 300 && body.ok) return { landed: true, retry: false, note: null };
  if (body.outcome === "failed") return { landed: false, retry: false, note: "stopped" };
  if (body.outcome === "gone") return { landed: false, retry: false, note: "gone" };
  return { landed: false, retry: true, note: body.outcome === "busy" ? "busy" : null };
}

/** The card's line for each `reason` a NOT_RUN result carries. */
const NOT_RUN_COPY: Record<string, "notRunStopped" | "notRunUnavailable" | "notRunRuleChanged"> = {
  stopped: "notRunStopped", tool_unavailable: "notRunUnavailable", rule_changed: "notRunRuleChanged",
};

export function ApprovalCard({
  messageId, toolCallId, toolName, input, state, approval, output, errorText, onSend, onReload,
}: {
  messageId: string; toolCallId: string; toolName: string; input: unknown; state: string;
  approval?: { id: string; approved?: boolean; reason?: string }; output?: unknown; errorText?: string; onSend?: (text: string) => void;
  /** Reloads the chat's history — called when the request turns out no longer current. */
  onReload?: () => void;
}) {
  const t = useTranslations("chat.manage");
  const ta = useTranslations("chat.approval");
  const tHook = useTranslations("chat.hook");
  // A gated ordinary tool (connector/skill under a governance "ask") has no staged
  // change to preview — the card asks about the CALL: what would run, with what
  // arguments. `manage` keeps its rich before→after preview below.
  const gated = toolName !== "manage";
  // A connector call in a person's terms: what it would send, and to whom.
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const call = useMemo(() => (toolName.startsWith("mcp__") ? describeCall(toolName, input) : null), [toolName, input]);
  const readable = !!call && hasReadable(call);
  const outgoing = !!call?.outgoing;
  const awaiting = state === "approval-requested";
  const [preview, setPreview] = useState<Preview | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Why the last decision was refused, that it was kept but its turn could not
  // continue, or that it is no longer current — until a reload settles the card.
  const [note, setNote] = useState<ReturnType<typeof readDecisionReply>["note"]>(null);
  const refusal = note && (note === "busy" || note === "stopped" || note === "gone" ? ta(note) : tHook(note));
  // "Don't ask me again" is offered only where the server says it would honour it
  // (governance/remember.ts) — a connector tool, never `manage` or a skill.
  const [canRemember, setCanRemember] = useState(false);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    if (!awaiting || !toolName.startsWith("mcp__")) return;
    let alive = true;
    fetch(`/api/manage/approve?${new URLSearchParams({ messageId, toolCallId })}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { eligible?: boolean } | null) => { if (alive) setCanRemember(b?.eligible === true); })
      .catch(() => {});
    return () => { alive = false; };
  }, [awaiting, toolName, messageId, toolCallId]);

  // Fetch the preview only while awaiting — a resolved card shows the applied
  // result's own summary instead, so we never re-probe a connector after the fact.
  useEffect(() => {
    if (!awaiting || gated) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/manage/preview", {
          method: "POST", headers: { "Content-Type": "application/json" },
          // messageId lets the server recover the run's sandbox session so a
          // workspace-path preview (skill add {path}) lists the real skills; toolCallId
          // is what a preview of a moving target pins its resolved commit against, so
          // approving this card applies the plan the card actually showed.
          body: JSON.stringify({ input, messageId, toolCallId }),
        });
        const { preview } = (await res.json()) as { preview: Preview | null };
        if (alive && preview) setPreview(preview);
      } catch { /* fall back to the header alone */ }
    })();
    return () => { alive = false; };
  }, [awaiting, gated, input, messageId, toolCallId]);

  const decide = async (approved: boolean, reason?: string) => {
    if (submitting) return;
    setSubmitting(true);
    setNote(null);
    haptic("tap"); // press acknowledgement — success only once the server accepts, below
    try {
      const r = await fetch("/api/manage/approve", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, toolCallId, approved, ...(reason ? { reason } : {}), ...(approved && canRemember && remember ? { remember: true } : {}) }),
      });
      // Confirm the decision landed before any success feedback — never fire it
      // optimistically ahead of the response. The resume turn now runs; its
      // realtime updates (and the finish reload) flip this part to its resolved
      // state, which re-renders the card. No local phase.
      //
      // A logical refusal arrives as 200 + {ok:false}, so the HTTP status alone can't
      // be the test: without reading the body the button would sit disabled forever
      // on a decision the server never recorded. See readDecisionReply for which
      // refusals bring the buttons back and what each one says.
      const reply = readDecisionReply(r.status, await r.json().catch(() => ({ ok: r.ok })));
      setNote(reply.note);
      if (reply.note === "gone") onReload?.();
      if (reply.landed) {
        if (approved) haptic("success");
      } else {
        if (reply.note !== "gone") haptic("error"); // "gone" reads calm, not as a failure
        if (reply.retry) setSubmitting(false);
      }
    } catch {
      haptic("error");
      setSubmitting(false); // let the user retry the click
    }
  };

  const oo = output as ManageOutput | null;
  const followUp = oo?.data?.action ?? oo?.action ?? null;
  // A result can itself report failure — the tool's own error, or an approved call
  // that never ran because its turn could not start — and must not read "Confirmed".
  const failed = state === "output-error" || oo?.status === "error";

  // The subject in bold: what would run (a gated call), or the setting a change
  // touches — from the preview while it waits, from the applied result after.
  const subject = gated ? (outgoing ? ta("titleSend") : ta("title")) : (preview?.title ?? oo?.data?.title ?? t("confirmTitle"));
  const settled = oo?.render === "setting" && oo.data ? { before: oo.data.before ?? "", after: oo.data.after ?? "" } : null;
  // What would run, in plain words: a connector call by its verb and app, never the
  // raw tool name (that stays under Details); a skill by its own name.
  const promptLine = mcp ? ta(`act.${toolVerb(toolName)}`, { app: mcp[1] }) : ta("prompt", { tool: gatedToolLabel(toolName, input) });
  const redrafted = approval?.approved === false && approval.reason === REDRAFT_APPROVAL_REASON;

  // An outgoing call, once decided, settles to ONE quiet line — "Sent · to · subject",
  // "Not sent" — that opens to show exactly what went (or would have gone). Built from
  // the stored call alone, so a reload renders the very same line.
  if (outgoing && call && !awaiting && !(approval?.approved === true && state !== "output-available" && state !== "output-error")) {
    const sent = approval?.approved === true && state === "output-available" && !failed;
    const head = sent ? ta("sent")
      : failed ? (oo?.code === "NOT_RUN" ? ta(NOT_RUN_COPY[oo.reason ?? ""] ?? "notRun") : t("applyError"))
      : redrafted ? ta("redrafted")
      : approval?.reason === UNDECIDED_APPROVAL_REASON ? ta("notDecided") : ta("notSent");
    const who = call.to.length > 1 ? `${call.to[0]} +${call.to.length - 1}` : call.to[0] ?? call.where;
    const line = [head, who, call.subject].filter(Boolean).join(" · ");
    const Icon = sent ? Check : failed ? AlertTriangle : Undo2;
    return (
      <Card data-edge="" className="my-2 w-md max-w-full px-4 py-1">
        <details className="group text-meta">
          <summary className={`flex min-h-11 cursor-pointer list-none items-center gap-1.5 ${sent ? "text-state-done" : failed ? "text-state-err" : "text-muted-foreground"}`}>
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{line}</span>
          </summary>
          <div className="flex flex-col gap-2 pb-3">
            {readable && <CallContent c={call} />}
            <GatedArgsFold input={readable ? call.rest : input} label={ta("showArgs")} />
          </div>
        </details>
      </Card>
    );
  }

  return (
    <CardShell>
      <Head icon={gated ? ShieldQuestion : SlidersHorizontal} title={subject} live={awaiting} />
      {/* A gated tool keeps its "what would run" line in every state, so the outcome
          names its subject (its approved+executed state never reaches this card —
          the part returns to the activity rail, see isApprovalPart — unless it never ran). */}
      {gated && <div className="text-meta text-muted-foreground">{promptLine}</div>}
      {awaiting && readable && <CallContent c={call!} />}
      {/* The skill's only argument IS the label, so a details fold would repeat it. */}
      {awaiting && gated && toolName !== "skill" && <GatedArgsFold input={readable ? call!.rest : input} label={ta("showArgs")} />}
      {awaiting && !gated && (preview ? <PreviewBody p={preview} t={t} /> : <Working text={t("checking")} />)}
      {awaiting && (
        <div>
          {canRemember && <RememberToggle checked={remember} onChange={setRemember} label={ta("remember")} disabled={submitting} />}
          {/* "Change" declines and asks the agent to redraft: nothing is sent, and the
              person says what to change in their own reply. Editing the arguments in
              place is deliberately not offered (see REDRAFT_APPROVAL_REASON). */}
          <div className={`grid gap-2 ${outgoing ? "grid-cols-2 sm:grid-cols-[1fr_1fr_1.4fr]" : "grid-cols-[1fr_2fr]"}`}>
            <Button variant="fill" onClick={() => decide(false)} disabled={submitting}>{outgoing ? ta("dontSend") : gated ? ta("decline") : t("cancel")}</Button>
            {outgoing && <Button variant="fill" onClick={() => decide(false, REDRAFT_APPROVAL_REASON)} disabled={submitting}>{ta("edit")}</Button>}
            {/* On a phone the three do not fit one row: Send takes its own, full width. */}
            <Button className={outgoing ? "col-span-2 sm:col-span-1" : undefined} onClick={() => decide(true)} disabled={submitting}>{outgoing ? ta("send") : gated ? ta("allow") : t("apply")}</Button>
          </div>
          {/* "gone" is not a failure, just a request that has passed: a quiet line.
              The status region is mounted empty and filled later: one inserted
              already filled is often not announced. */}
          <div role="status" className={note === "gone" ? "mt-1.5 text-caption text-muted-foreground" : undefined}>{note === "gone" ? refusal : null}</div>
          {refusal && note !== "gone" && <div role="alert" className="mt-1.5 text-caption text-state-err">{refusal}</div>}
        </div>
      )}

      {/* Resolved states — the agent's follow-up text carries the details, so the
          card settles into a quiet confirmation. Approved-but-still-running shows a
          spinner; a denied call reads "declined"; an applied change shows itself. */}
      {!awaiting && approval?.approved === true && state !== "output-available" && state !== "output-error" && (
        <Working text={outgoing ? ta("sending") : gated ? ta("running") : t("applying")} />
      )}
      {/* A card the chat moved past was never decided, so it must not read as declined. */}
      {!awaiting && approval?.approved === false && <Outcome kind="cancelled" text={approval.reason === UNDECIDED_APPROVAL_REASON ? ta("notDecided") : gated ? ta("declined") : t("declined")} />}
      {!awaiting && state === "output-available" && !failed && (
        <>
          {settled ? <Diff {...settled} /> : oo?.summary && <div className="text-meta text-muted-foreground">{oo.summary}</div>}
          <Outcome kind="done" text={t("confirmed")} />
          {followUp && <ConnectLink action={followUp} onConnected={onSend ? () => onSend(t("signedIn")) : undefined} />}
        </>
      )}
      {/* An output-error is a call cut off by Stop or a failed turn (sealed as
          interrupted: the change may already have landed, so not a plain "try
          again"), or the rare throw, which ended on its own error. A NOT_RUN result
          says why the call never ran when it knows; a failed turn's own notice
          already says why the turn could not continue. */}
      {!awaiting && failed && <Outcome kind="error" text={
        state === "output-error" ? (errorText && errorText !== INTERRUPTED_TOOL_RESULT ? t("applyError") : t("interrupted"))
        : oo?.code === "NOT_RUN" ? ta(NOT_RUN_COPY[oo.reason ?? ""] ?? "notRun")
        : oo?.summary || t("applyError")
      } />}
    </CardShell>
  );
}

/** The card's "don't ask me again": a native checkbox inside its label, so the whole
 *  44px row is the target and the label is its accessible name. */
function RememberToggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-meta text-muted-foreground has-disabled:cursor-default has-disabled:opacity-60">
      <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** An applied setting (before → after) with an Undo that also travels the
 *  human-authed endpoint (the model can't trigger an undo either). */
function SettingCard({ o, t }: { o: ManageOutput; t: T }) {
  const { title = "", controlId = "", before = "", after = "", undoPendingId, reload } = o.data!;
  const [phase, setPhase] = useState<"idle" | "applying" | "done" | "error">("idle");
  const router = useRouter();

  // A reloadOnApply change (locale) already applied server-side before this card
  // rendered, but the page was sent in the OLD language — refresh once so the UI
  // catches up. Guarded by a per-transition sessionStorage marker so it can't loop
  // (the refresh remounts this card) and doesn't re-fire for a historical card.
  useEffect(() => {
    if (!reload) return;
    const key = `capka:reloaded:${controlId}:${after}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
    router.refresh();
  }, [reload, controlId, after, router]);

  const undo = async () => {
    if (!undoPendingId || phase !== "idle") return;
    setPhase("applying");
    haptic("tap");
    try {
      const r = await consumePending(undoPendingId);
      if (r.status === "ok") {
        setPhase("done");
        if (reload) router.refresh(); // revert the language too, immediately
      } else setPhase("error");
    } catch {
      setPhase("error");
    }
  };

  return (
    <CardShell>
      <Head icon={SlidersHorizontal} title={title} />
      <Diff before={before} after={after} />
      {phase === "idle" && <Outcome kind="done" text={t("settingTitle")} />}
      {undoPendingId && phase === "idle" && (
        <Button variant="fill" className="self-start" onClick={undo}>
          <Undo2 />
          {t("undo")}
        </Button>
      )}
      {phase === "applying" && <Working text={t("applying")} />}
      {phase === "done" && <Outcome kind="done" text={t("reverted")} />}
      {phase === "error" && <Outcome kind="error" text={t("applyError")} />}
    </CardShell>
  );
}

/** A control whose value is one of a fixed set, shown as pickable chips (current
 *  one marked). Picking a chip doesn't apply anything directly — it asks the agent
 *  to `set` that value, so a safe control applies and a risky one still surfaces a
 *  confirm card (the barrier holds; a chip is just a shortcut to typing it). */
function ChoiceCard({ o, t, onSend }: { o: ManageOutput; t: T; onSend?: (text: string) => void }) {
  const { title = "", value, options = [] } = o.data!;
  return (
    <CardShell>
      <Head icon={SlidersHorizontal} title={title} live />
      <div className="flex flex-wrap gap-2">
        {options.map((op) => {
          const active = op.value === value;
          return (
            <Button
              key={op.value}
              variant={active ? "solid" : "fill"}
              size="dense"
              disabled={active || !onSend}
              aria-pressed={active}
              onClick={() => { haptic("tap"); onSend?.(t("setInstruction", { title, value: op.label })); }}
            >
              {op.label}
            </Button>
          );
        })}
      </div>
    </CardShell>
  );
}

/** A colored dot + localized word for a connector's state — no raw "oauth"/on/off
 *  jargon (PRODUCT.md forbids it for the non-technical audience). */
export function ManageCard({ output, onSend, chatId }: { output: unknown; onSend?: (text: string) => void; chatId?: string }) {
  const t = useTranslations("chat.manage");
  const o = output as ManageOutput;

  if (o?.render === "confirm" && o.preview) return <ConfirmCard o={o} t={t} onSend={onSend} chatId={chatId} />;

  if (o?.render === "setting" && o.data) return <SettingCard o={o} t={t} />;

  if (o?.render === "choice" && o.data?.options) return <ChoiceCard o={o} t={t} onSend={onSend} />;

  // OAuth / browser hand-off — the agent returned an action only the user can do
  // (open an OAuth URL, or pick a folder from their own computer).
  if (o?.render === "action_required" && o.action) {
    const isPick = o.action.kind === "pick_folder";
    return (
      <CardShell>
        <Head icon={isPick ? FolderPlus : ExternalLink} title={o.action.description ?? (isPick ? t("pickFolderHint") : t("openHint"))} live />
        {isPick
          ? <PickFolderButton chatId={chatId} action={o.action} onPicked={onSend ? (name) => onSend(t("folderPicked", { name })) : undefined} />
          : <ConnectLink action={o.action} onConnected={onSend ? () => onSend(t("signedIn")) : undefined} />}
      </CardShell>
    );
  }

  // A connector was added/removed/enabled/disabled — with an optional follow-up
  // (e.g. "now sign in" after adding an OAuth connector).
  if (o?.render === "resource" && o.data) {
    const Icon = OP_ICON[o.data.op ?? "added"] ?? Check;
    return (
      <CardShell>
        <Head icon={Icon} title={o.summary} live={!!o.data.action} />
        {o.data.action && (
          <>
            {o.data.action.kind === "pick_folder"
              ? <PickFolderButton chatId={chatId} action={o.data.action} onPicked={onSend ? (name) => onSend(t("folderPicked", { name })) : undefined} />
              : <ConnectLink
                  action={o.data.action}
                  onConnected={onSend ? () => onSend(t("recheckMsg", { name: o.data!.itemTitle ?? "" })) : undefined}
                />}
          </>
        )}
        {o.data.settingsPath && <SettingsLink href={o.data.settingsPath} t={t} />}
      </CardShell>
    );
  }

  if (o?.render === "debug" && o.data) {
    const itemTitle = o.data.itemTitle;
    return (
      <CardShell>
        <Head icon={Stethoscope} title={`${t("debugTitle")}: ${itemTitle ?? ""}`} live />
        <Badge className="self-start">{o.data.state}</Badge>
        {(o.data.detail || o.data.hint) && (
          <div className="space-y-1 text-meta text-muted-foreground">
            {o.data.detail && <div>{o.data.detail}</div>}
            {o.data.hint && <div>{o.data.hint}</div>}
          </div>
        )}
        {o.data.action && (
          <ConnectLink
            action={o.data.action}
            onConnected={onSend && itemTitle ? () => onSend(t("recheckMsg", { name: itemTitle })) : undefined}
          />
        )}
        {/* Close the OAuth loop: one tap re-runs the live probe via the agent. */}
        {onSend && itemTitle && (
          <Button variant="fill" className="self-start" onClick={() => onSend(t("recheckMsg", { name: itemTitle }))}>
            <RefreshCw />
            {t("recheck")}
          </Button>
        )}
      </CardShell>
    );
  }

  return null;
}
