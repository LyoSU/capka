import { Clock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Bubble } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { MessageEditor } from "./message-editor";
import type { FileRef } from "@/lib/constants";
import { MessageAttachments } from "./message";

/**
 * A message typed while Capka works, waiting for the reply to finish: the
 * person's bubble drawn as an outline — the shape it will take, not yet filled —
 * with what can still be done with it underneath. Same geometry as the real
 * bubble, so nothing moves when it is sent.
 */
export function QueuedBubble({
  text, refs, chatId, editing, onCancel, onEdit, onEditingChange, onSteer,
}: {
  text: string;
  refs: { name: string; type: string }[];
  chatId: string;
  /** Owned by the panel: the drain must not send the message out from under an open editor. */
  editing: boolean;
  /** Absent while the message is already on its way. */
  onCancel?: () => void;
  onEdit?: (next: string, refs: FileRef[]) => void;
  onEditingChange?: (open: boolean) => void;
  /** Send it INTO the running turn — absent when the turn cannot take it or it carries files. */
  onSteer?: () => void;
}) {
  const t = useTranslations("chat");
  const tc = useTranslations("common");
  // Exactly what the real bubble will say for a files-only turn.
  const shown = text || (refs.length > 0 ? t("hook.processFiles") : "");

  if (editing) {
    return (
      <div className="flex justify-end px-4 py-2 md:px-6">
        <div className="w-full max-w-[86%]">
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
    <div className="flex animate-message-in flex-col items-end gap-2 px-4 py-2 md:px-6">
      {refs.length > 0 && <MessageAttachments chatId={chatId} files={refs} />}
      <Bubble from="me" className="border border-dashed border-border bg-transparent text-muted-foreground">
        {/* Clamped: an unclamped paste would push the reply it waits behind off the screen. */}
        <div className="line-clamp-5 whitespace-pre-wrap break-words">{shown}</div>
      </Bubble>
      {(onEdit || onCancel || onSteer) && (
        <div className="flex flex-wrap justify-end gap-2">
          {onEdit && <Button variant="ghost" size="dense" onClick={() => onEditingChange?.(true)}>{tc("edit")}</Button>}
          {onCancel && <Button variant="fill" size="dense" onClick={onCancel}>{tc("cancel")}</Button>}
          {onSteer && <Button size="dense" title={t("panel.steerQueued")} onClick={onSteer}>{t("panel.queuedSendNow")}</Button>}
        </div>
      )}
    </div>
  );
}

/**
 * The one caption under a run of queued messages — what happens next and the way
 * out of waiting. It belongs to the group, and stays outside the outlined bubbles
 * so it reads at full contrast.
 */
export function QueuedCaption({
  count, held, label, onSendNow, onDrop,
}: {
  /** How many local ghosts this caption speaks for; omitted for a server-side turn. */
  count?: number;
  /** An editor is open, so the drain is parked. */
  held?: boolean;
  /** Replaces the ghost-run sentence (a turn queued on the server, or ghosts waiting behind a card). */
  label?: string;
  /** Absent when there is nothing (or nothing right) to interrupt. */
  onSendNow?: () => void;
  /** Drop a server-side waiting turn. */
  onDrop?: () => void;
}) {
  const t = useTranslations("chat.panel");
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 px-4 pb-4 text-meta text-muted-foreground md:px-6">
      <Clock className="size-4 shrink-0" aria-hidden />
      <span>{label ?? (held ? t("queuedHeld") : t("queuedHint", { count: count ?? 0 }))}</span>
      {onSendNow && !held && <Button variant="ghost" size="dense" title={t("queuedSendNowTitle")} onClick={onSendNow}>{t("queuedSendNow")}</Button>}
      {onDrop && !held && <Button variant="ghost" size="dense" onClick={onDrop}>{t("serverQueuedDrop")}</Button>}
    </div>
  );
}
