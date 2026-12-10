"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Choice } from "@/components/ui/choice";
import { Bubble } from "@/components/ui/bubble";
import { haptic } from "@/lib/haptics";
import { readDecisionReply } from "./manage-cards";
import type { AskForm, AskField, AskAnswer } from "@/lib/ask/types";

/**
 * Renders a suspended `ask` question (or an MCP elicitation) as an inline form and
 * posts the user's answer, which resumes the SAME turn. Mirrors ApprovalCard: the
 * card owns the form; the composer stays free, and a message sent from it instead
 * goes past the question (see useConvSend). When answered it collapses to a quiet
 * summary line. One width on every step, so paging never moves the card's edges.
 *
 * `kind` routes the answer: "ask" (default) resolves a suspended tool call;
 * "elicitation" writes the block-and-poll row an MCP tool is waiting on. For an
 * elicitation there is no persisted tool-call part, so `toolCallId` is omitted and
 * the server matches by messageId.
 */
export function AskCard({
  messageId, toolCallId, form, value, state, kind = "ask", stopped, onReload,
}: {
  messageId: string; toolCallId?: string; form: AskForm; value?: AskAnswer; state: string; kind?: "ask" | "elicitation";
  /** The turn failed with nothing after this answer: it was kept, but the turn did not go on. */
  stopped?: boolean;
  /** Reloads the chat's history — called when the question turns out no longer current. */
  onReload?: () => void;
}) {
  const t = useTranslations("chat.ask");
  const tHook = useTranslations("chat.hook");
  // Progress survives a reload (and leaving and coming back) for this tab: what was
  // picked and which question was open, keyed by the message.
  const key = `ask:${messageId}:${toolCallId ?? ""}`;
  const [saved] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(key) ?? "null") as { values: Record<string, string | string[]>; page: number } | null; } catch { return null; }
  });
  const [values, setValues] = useState<Record<string, string | string[]>>(saved?.values ?? {});
  const [page, setPage] = useState(saved?.page ?? 0);
  useEffect(() => {
    try {
      if (state === "input-available" && !value) sessionStorage.setItem(key, JSON.stringify({ values, page }));
      else sessionStorage.removeItem(key);
    } catch { /* storage full or blocked: progress just isn't kept */ }
  }, [key, values, page, state, value]);
  const [submitting, setSubmitting] = useState(false);
  // Why the last answer was refused, that the question is no longer current, or
  // that it was kept but its turn could not continue ("stopped") — the one note
  // still shown once the card has settled: a refusal is stale by then (the
  // question was answered elsewhere, e.g. Telegram).
  const [note, setNote] = useState<ReturnType<typeof readDecisionReply>["note"]>(null);
  const refusal = note && (note === "busy" || note === "stopped" || note === "gone" ? t(note) : tHook(note));
  const awaiting = state === "input-available" && !value;

  // Turn a stored answer value into its human label (choice → option label,
  // boolean → yes/no, multi → joined) for the settled view.
  const display = (field: AskField, v: string | string[] | undefined): string => {
    if (v == null || v === "") return "—";
    const one = (val: string) =>
      field.kind === "boolean" ? (val === "true" ? t("yes") : t("no"))
      : field.kind === "choice" ? (field.options?.find((o) => o.value === val)?.label ?? val)
      : val;
    return Array.isArray(v) ? v.map(one).join(", ") : one(v);
  };

  const set = (id: string, v: string | string[]) => setValues((prev) => ({ ...prev, [id]: v }));
  const toggle = (id: string, v: string) => {
    const cur = Array.isArray(values[id]) ? (values[id] as string[]) : [];
    set(id, cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]);
  };

  // One question at a time (Components: "Одне запитання"), with "1 of 2" and a bar
  // saying how much is left. No auto-advance on a tap: a mis-tap must stay correctable.
  const total = form.fields.length;
  const field = form.fields[Math.min(page, total - 1)];
  const onLastPage = page >= total - 1;

  const complete = form.fields.filter((f) => !f.optional).every((f) => {
    const v = values[f.id];
    return Array.isArray(v) ? v.length > 0 : (v ?? "") !== "";
  });

  const send = async (action: "submit" | "skip") => {
    if (submitting) return;
    setSubmitting(true);
    setNote(null);
    haptic("tap"); // success only once the server keeps the answer, below
    try {
      const r = await fetch("/api/ask/answer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, toolCallId, action, values: action === "submit" ? values : {}, kind }),
      });
      // The resume turn (ask) or the unblocked MCP tool (elicitation) now runs; its
      // realtime updates + the finish reload settle this card. No local phase.
      //
      // A refusal comes back as 200 + {ok:false}, so read the body: otherwise the
      // buttons stay disabled on an answer the server never kept. See
      // readDecisionReply for which refusals bring them back and what each says.
      const reply = readDecisionReply(r.status, await r.json().catch(() => ({ ok: r.ok })));
      setNote(reply.note);
      if (reply.note === "gone") onReload?.();
      if (reply.landed) {
        if (action === "submit") haptic("success");
      } else {
        if (reply.note !== "gone") haptic("error"); // "gone" reads calm, not as a failure
        if (reply.retry) setSubmitting(false);
      }
    } catch {
      setSubmitting(false); // let the user retry the click
    }
  };

  return (
    // While it waits, the run is suspended: the one moment the interface must
    // interrupt, so it is a paper card. Answered, it drops back to
    // the question and the answer as a bubble, woven into the conversation.
    <Card data-edge="" className="animate-blur-rise my-2 w-md max-w-full p-4">
      {form.title && <p className="mb-2 text-meta text-muted-foreground">{form.title}</p>}
      {awaiting ? (
        <>
          {total > 1 && <p className="text-caption text-faint">{t("progress", { current: page + 1, total })}</p>}
          <Field
            key={field.id}
            field={field}
            value={values[field.id]}
            onSet={set}
            onToggle={toggle}
            // Enter moves forward the way it does in the composer: next, then submit.
            onEnter={() => {
              if (submitting) return;
              if (!onLastPage) setPage((p) => p + 1);
              else if (complete) void send("submit");
            }}
          />
          {total > 1 && (
            <div aria-hidden className="mt-3 h-1 overflow-hidden rounded-full bg-fill">
              <div className="h-full rounded-full bg-state-work transition-[width] duration-300 ease-out" style={{ width: `${((page + 1) / total) * 100}%` }} />
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {page > 0 && <Button variant="fill" onClick={() => setPage((p) => p - 1)} disabled={submitting}>{t("prev")}</Button>}
            {onLastPage ? (
              <Button onClick={() => send("submit")} disabled={submitting || !complete}>
                {/* The spinner lives inside the button that caused it. */}
                {submitting && note !== "gone" && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t("submit")}
              </Button>
            ) : (
              <Button onClick={() => setPage((p) => p + 1)} disabled={submitting}>{t("next")}</Button>
            )}
            <Button variant="ghost" onClick={() => send("skip")} disabled={submitting}>{t("skip")}</Button>
            {/* Never disable a primary action without saying why. */}
            {onLastPage && !complete && !submitting && <span className="text-caption text-muted-foreground">{t("needsAnswer")}</span>}
            {/* Mounted empty and filled later, so the note is announced. */}
            <span role="status" className="text-caption text-muted-foreground">{note === "gone" ? refusal : null}</span>
          </div>
          {refusal && note !== "gone" && <p role="alert" className="mt-2 text-caption text-state-err">{refusal}</p>}
        </>
      ) : (
        <div className="space-y-3">
          {form.fields.map((f) => (
            <div key={f.id} className="space-y-1.5">
              <p className="text-ui font-semibold text-foreground">{f.label}</p>
              {value?.action === "submit" && (
                <div className="flex justify-end">
                  <Bubble from="me" className="whitespace-pre-wrap break-words">{display(f, value.values[f.id])}</Bubble>
                </div>
              )}
            </div>
          ))}
          {value?.action === "skip" && <p className="text-meta text-muted-foreground">{t(value.movedPast ? "notAnswered" : "skipped")}</p>}
          {(stopped || note === "stopped") && <p role="alert" className="text-caption text-state-err">{t("stopped")}</p>}
        </div>
      )}
    </Card>
  );
}

/** Option colours, in order: the state hues, so a dot never reads as an error. */
const DOTS = ["var(--state-work)", "var(--state-done)", "var(--state-need)", "var(--faint)"];

/** One question: options as full-width rows with a coloured dot (single choice and
 *  yes/no through `Choice`, several-of as toggled rows), or a text field. */
function Field({ field, value, onSet, onToggle, onEnter }: {
  field: AskField;
  value: string | string[] | undefined;
  onSet: (id: string, v: string) => void;
  onToggle: (id: string, v: string) => void;
  onEnter?: () => void;
}) {
  const t = useTranslations("chat.ask");
  const options = field.kind === "boolean"
    ? [{ value: "true", label: t("yes") }, { value: "false", label: t("no") }]
    : field.kind === "choice" ? field.options ?? [] : null;
  return (
    <div className="mt-1">
      <p className="mb-3 text-ui font-semibold text-foreground">{field.label}</p>
      {options && field.multi ? (
        <div role="group" aria-label={field.label} className="flex flex-col gap-1.5">
          {options.map((op, i) => {
            const on = Array.isArray(value) && value.includes(op.value);
            return (
              <Button key={op.value} variant={on ? "solid" : "fill"} aria-pressed={on} className="w-full justify-start rounded-tile px-4" onClick={() => { haptic("tap"); onToggle(field.id, op.value); }}>
                <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: on ? "currentColor" : DOTS[i % DOTS.length] }} />
                {op.label}
              </Button>
            );
          })}
        </div>
      ) : options ? (
        <Choice
          label={field.label}
          value={typeof value === "string" ? value : null}
          onChange={(v) => { haptic("tap"); onSet(field.id, v); }}
          options={options.map((op, i) => ({ key: op.value, label: op.label, dot: DOTS[i % DOTS.length] }))}
        />
      ) : (
        <Input
          aria-label={field.label}
          inputMode={field.kind === "number" ? "decimal" : undefined}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onSet(field.id, e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey) return;
            e.preventDefault();
            onEnter?.();
          }}
        />
      )}
    </div>
  );
}
