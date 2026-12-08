import { Pencil, X, Clock, CornerDownRight } from "lucide-react";
import { Hint } from "@/components/ui/tooltip";
import { useTranslations } from "next-intl";
import { MessageEditor } from "./message-editor";
import type { FileRef } from "@/lib/constants";
import { MessageAttachments } from "./message";

/**
 * A message the user has typed but that hasn't been sent yet — it's waiting for
 * the running reply to finish. Drawn as the real bubble it is about to become,
 * held at reduced opacity and without the `shadow-panel` that makes a landed
 * message sit on the surface: in this system depth is what says "this is real",
 * so removing it (rather than adding a dashed border, which would read as a
 * developer tool) is what makes it read as not-yet-sent.
 *
 * The geometry, the file tiles and the files-only placeholder text are all
 * deliberately identical to {@link UserBubble}, so when the queue drains nothing
 * moves — the bubble just solidifies in place.
 */
export function QueuedBubble({
  text, refs, chatId, editing, onCancel, onEdit, onEditingChange, onSteer,
}: {
  text: string;
  refs: { name: string; type: string }[];
  chatId: string;
  /** Owned by the panel, not by this bubble: the drain has to know that an edit
   *  is open so it doesn't send the message out from under the editor. */
  editing: boolean;
  /** Absent while the message is actually being sent: it's already on its way,
   *  so there is nothing left to cancel or rewrite. */
  onCancel?: () => void;
  onEdit?: (next: string, refs: FileRef[]) => void;
  onEditingChange?: (open: boolean) => void;
  /** Send this message INTO the running turn instead of waiting for it — absent
   *  when the turn can't take it (finished, awaiting the user) or when the message
   *  carries files, which a turn already under way can no longer pick up. */
  onSteer?: () => void;
}) {
  const t = useTranslations("chat");
  const hasFiles = refs.length > 0;
  // Exactly what sendMessage will put in the real bubble for a files-only turn,
  // so the text doesn't change under the user at the moment it materialises.
  const shown = text || (hasFiles ? t("hook.processFiles") : "");

  if (editing) {
    return (
      // Full opacity while editing: you cannot ask someone to type into text
      // that has been deliberately dimmed. The ghost look returns on save.
      <div className="flex justify-end px-4 md:px-6 py-4">
        <div className="w-full max-w-[85%]">
          <MessageEditor
            chatId={chatId}
            initialText={text}
            initialFiles={refs}
            onSave={(next, nextRefs) => { onEdit?.(next, nextRefs); onEditingChange?.(false); }}
            onCancel={() => onEditingChange?.(false)}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="group/queued flex animate-message-in justify-end px-4 md:px-6 py-4">
      <div className="flex max-w-[75%] items-center gap-1.5 lg:max-w-[65%]">
        {onSteer && (
          <Hint label={t("panel.steerQueued")}>
            <button
              type="button"
              onClick={onSteer}
              className="shrink-0 rounded-full p-1.5 text-muted-foreground opacity-0 transition hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/queued:opacity-100 pointer-coarse:opacity-100"
            >
              <CornerDownRight className="size-4" />
            </button>
          </Hint>
        )}
        {onEdit && (
          <Hint label={t("panel.editQueued")}>
            <button
              type="button"
              onClick={() => onEditingChange?.(true)}
              className="shrink-0 rounded-full p-1.5 text-muted-foreground opacity-0 transition hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/queued:opacity-100 pointer-coarse:opacity-100"
            >
              <Pencil className="size-4" />
            </button>
          </Hint>
        )}
        {onCancel && (
          <Hint label={t("panel.cancelQueued")}>
            <button
              type="button"
              onClick={onCancel}
              // Hover is the desktop affordance; touch has no hover, so coarse
              // pointers get it permanently rather than hiding the only way out.
              className="shrink-0 rounded-full p-1.5 text-muted-foreground opacity-0 transition hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/queued:opacity-100 pointer-coarse:opacity-100"
            >
              <X className="size-4" />
            </button>
          </Hint>
        )}
        {/* 65%, not less. Opacity dims the text AND the surface under it, so
            the two compound: measured against the real bubble's 18.6:1, this
            text lands at 5.8:1 — still plainly a ghost, but WCAG AA legible.
            At 55% it read beautifully and scored 4.1:1, which is a fail. */}
        <div className="flex min-w-0 flex-col items-end opacity-65 transition-opacity duration-200 group-hover/queued:opacity-90 group-focus-within/queued:opacity-90">
          {hasFiles && <MessageAttachments chatId={chatId} files={refs} />}
          <div className="inline-block max-w-full rounded-2xl bg-muted px-5 py-3 text-base leading-relaxed text-foreground">
            {/* The clamp lives on the INNER box: `line-clamp` sets
                `display:-webkit-box`, which would override the bubble's
                `inline-block` and stretch it to the full column width instead
                of hugging its text. Clamped at all because the composer strip
                this replaced was a single truncated line — an unclamped paste
                would push the very reply it is queued behind off the screen.
                The full text shows the moment it's sent. */}
            <div className="line-clamp-5 whitespace-pre-wrap break-words">{shown}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The one caption under a run of queued messages — what happens next, and the
 * way out of waiting for it. It belongs to the GROUP, not to any one bubble:
 * three pending messages share one turn and one explanation, not three.
 *
 * Kept outside the dimmed bubble on purpose — this is the app talking, and
 * inside the ghost it measured 2.5:1 against a 4.5:1 bar.
 */
export function QueuedCaption({
  count, held, label, onSendNow, onDrop,
}: {
  /** How many local ghosts this caption speaks for. Omitted for a server-side
   *  turn, whose `label` carries its own sentence. */
  count?: number;
  /** An editor is open, so the drain is deliberately parked. */
  held?: boolean;
  /** Replaces the ghost-run sentence. Used for a turn queued on the SERVER — a
   *  message from Telegram, another device, or an automation: there is no ghost
   *  bubble above it to count, only a sentence saying where it came from — and for
   *  local ghosts waiting behind a card, which go out only once it is answered. */
  label?: string;
  /** Absent when there is nothing to interrupt (or when interrupting would be
   *  wrong — see the panel: a turn awaiting an approval is waiting on the user,
   *  and cancelling it would throw away the very question being asked). */
  onSendNow?: () => void;
  /** Drop the waiting turn instead of waiting for it. Only the server-side
   *  follow-up has this — a local ghost is cancelled on the bubble's own ×. */
  onDrop?: () => void;
}) {
  const t = useTranslations("chat.panel");
  return (
    <div className="flex justify-end gap-2 px-4 md:px-6 pb-4 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <Clock className="size-3 shrink-0" />
        <span>{label ?? (held ? t("queuedHeld") : t("queuedHint", { count: count ?? 0 }))}</span>
      </span>
      {onSendNow && !held && (
        <button
          type="button"
          onClick={onSendNow}
          title={t("queuedSendNowTitle")}
          className="rounded-md px-1.5 underline decoration-dotted underline-offset-4 transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("queuedSendNow")}
        </button>
      )}
      {onDrop && !held && (
        <button
          type="button"
          onClick={onDrop}
          className="rounded-md px-1.5 underline decoration-dotted underline-offset-4 transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("serverQueuedDrop")}
        </button>
      )}
    </div>
  );
}
